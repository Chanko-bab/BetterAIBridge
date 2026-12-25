package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

// W3-P1：成员与回合的入口。「成员」的具体含义由作者定义（群聊、联机游戏……都只是例子）。
//
// 成员 = BAB 里能被点名的对象（智能体）。模组只报「谁说话了、对谁说、引用了哪条」，
// 不自行生成 hub 行——这一步统一由 BAB写，成员表与回执号才是一份真相。
//
// 三个端点都走网关 token + 模组身份；turn / respond 还要求「主动动作」权限（默认关）。

type MemberInfo struct {
	Slug  string `json:"slug"`
	Name  string `json:"name"`
	Owner bool   `json:"owner"`
}

// memberLine 是收件箱里的「上次不在」的一句话；没读之前不覆盖。
type memberLine struct {
	Text string
	At   time.Time
}

type memberBook struct {
	mu       sync.Mutex
	inTurn   map[string]string     // module|instance -> agent slug
	lines    map[string]memberLine // module|agent -> 未读的那条
	sequence map[string]int        // module|instance -> 回合序号
}

func newMemberBook() *memberBook {
	return &memberBook{
		inTurn:   map[string]string{},
		lines:    map[string]memberLine{},
		sequence: map[string]int{},
	}
}

func memberKey(module, instance string) string {
	return module + "|" + instance
}

func (s *Store) membersBook() *memberBook {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.memBook == nil {
		s.memBook = newMemberBook()
	}
	return s.memBook
}

// actionPermissionOn 判断某模组实例是否被用户授予「主动动作」权限。
func (s *Store) actionPermissionOn(moduleID, instanceID string) bool {
	return s.instancePermissions(moduleID, instanceID).Actions
}

// moduleOwner 读绑定里的主人；没有绑定就返回空（共享模组没有单一主人）。
func (s *Store) moduleOwner(moduleID string) string {
	b, ok := s.loadBindings()[moduleID]
	if !ok {
		return ""
	}
	return strings.TrimSpace(b.Agent)
}

// memberActor 把 agent slug 翻成展示名；查不到就回落 slug。
func (s *Store) memberActor(slug string) string {
	agents, err := s.Agents()
	if err != nil {
		return slug
	}
	for _, a := range agents {
		if a.Slug == slug {
			if strings.TrimSpace(a.Name) != "" {
				return a.Name
			}
			return a.Slug
		}
	}
	return slug
}

// MembersView 是面板用的成员表（不要求上下文权限；面板本来就是主人眼前的东西）。
func (s *Store) MembersView(moduleID string) ([]MemberInfo, string, error) {
	agents, err := s.Agents()
	if err != nil {
		return nil, "", err
	}
	owner := s.moduleOwner(moduleID)
	members := make([]MemberInfo, 0, len(agents))
	for _, a := range agents {
		members = append(members, MemberInfo{
			Slug:  a.Slug,
			Name:  a.Name,
			Owner: owner != "" && a.Slug == owner,
		})
	}
	book := s.membersBook()
	book.mu.Lock()
	defer book.mu.Unlock()
	inTurn := ""
	for key, who := range book.inTurn {
		if strings.HasPrefix(key, moduleID+"|") {
			inTurn = who
			break
		}
	}
	return members, inTurn, nil
}

// AppService.ModuleMembers 给模组页的成员表用。
func (s *AppService) ModuleMembers(id string) ([]MemberInfo, string, error) {
	if _, err := s.store.getModule(id); err != nil {
		return nil, "", err
	}
	return s.store.MembersView(id)
}

// handleMembersList 列出成员（GET /v1/modules/members?instance=...）。
// 可见性按「上下文」权限：没开上下文权限的实例看不到成员表。
func (s *Store) handleMembersList(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 GET"})
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	instance := strings.TrimSpace(r.URL.Query().Get("instance"))
	if moduleID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	if _, inst, err := s.moduleEventGate(moduleID, instance); err != nil {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error()})
		return
	} else if !s.instancePermissions(moduleID, inst.ID).Context {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "上下文权限未开启"})
		return
	}
	agents, err := s.Agents()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	owner := s.moduleOwner(moduleID)
	members := make([]MemberInfo, 0, len(agents))
	for _, a := range agents {
		members = append(members, MemberInfo{
			Slug:  a.Slug,
			Name:  a.Name,
			Owner: owner != "" && a.Slug == owner,
		})
	}
	book := s.membersBook()
	book.mu.Lock()
	turn := book.inTurn[memberKey(moduleID, instance)]
	book.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "members": members, "inTurn": turn})
}

// handleMemberTurn 开始/结束回合（POST /v1/modules/turn）。
// 回合状态按「模组|实例」记录；开始/结束各写一行 hub，作为成员协作历史里的边界。
func (s *Store) handleMemberTurn(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	var req struct {
		Instance string `json:"instance"`
		Agent    string `json:"agent"`
		Turn     string `json:"turn"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	turn := strings.ToLower(strings.TrimSpace(req.Turn))
	if turn != "start" && turn != "end" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "turn 只能是 start 或 end"})
		return
	}
	if msg := s.memberWriteGate(moduleID, req.Instance, req.Agent, "turn"); msg != "" {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": msg})
		return
	}
	book := s.membersBook()
	key := memberKey(moduleID, strings.TrimSpace(req.Instance))
	book.mu.Lock()
	next := book.sequence[key] + 1
	book.sequence[key] = next
	if turn == "start" {
		book.inTurn[key] = req.Agent
	} else {
		delete(book.inTurn, key)
	}
	book.mu.Unlock()
	line := fmt.Sprintf("第 %d 回合 · 开始", next)
	if turn == "end" {
		line = fmt.Sprintf("第 %d 回合 · 结束", next)
	}
	if _, err := s.writeMemberLine(moduleID, req.Instance, req.Agent, line); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "turn": turn, "seq": next})
}

// handleMemberRespond 把一句成员发言写进 hub（POST /v1/modules/respond）。
// to/ref/text 都是必填：没有引用号的发言不算「有回应」，直接 400。
func (s *Store) handleMemberRespond(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	var req struct {
		Instance string `json:"instance"`
		Agent    string `json:"agent"`
		To       string `json:"to"`
		Ref      string `json:"ref"`
		Text     string `json:"text"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	if strings.TrimSpace(req.To) == "" || strings.TrimSpace(req.Ref) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "respond 需要 to 与 ref"})
		return
	}
	if strings.TrimSpace(req.Text) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "respond 需要 text"})
		return
	}
	if msg := s.memberWriteGate(moduleID, req.Instance, req.Agent, "respond"); msg != "" {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": msg})
		return
	}
	id, err := s.writeMemberLine(moduleID, req.Instance, req.Agent, strings.TrimSpace(req.Text))
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

// memberWriteGate 是所有写成员状态的共同前置：实例 / 权限 / 限流 / 发言人身份。
func (s *Store) memberWriteGate(moduleID, instance, agent, op string) string {
	if moduleID == "" {
		return "缺少 " + moduleHeader
	}
	agent = strings.TrimSpace(agent)
	if agent == "" {
		return "缺少 agent"
	}
	if _, inst, err := s.moduleEventGate(moduleID, instance); err != nil {
		return err.Error()
	} else if !s.instancePermissions(moduleID, inst.ID).Actions {
		return "动作权限未开启"
	}
	// owner 规则（T3）：有主人时，只有主人能发言/开回合；没有主人时不过滤。
	if owner := s.moduleOwner(moduleID); owner != "" && agent != owner {
		return fmt.Sprintf("「%s」不是主人，不能替它发言", agent)
	}
	if !s.actionRates.get("member|"+moduleID).allowAt(time.Now(), 60) {
		return "限流：成员入口超过每分钟 60 次"
	}
	_ = op
	return ""
}

// writeMemberLine 把一行成员发言交给当前内核写 hub；内核不在就报错（不静默丢）。
func (s *Store) writeMemberLine(moduleID, instance, agent, text string) (string, error) {
	if strings.TrimSpace(s.KernelURL()) == "" {
		return "", fmt.Errorf("内核不可用：当前没有面板内核")
	}
	m, inst, err := s.moduleEventGate(moduleID, instance)
	if err != nil {
		return "", err
	}
	payload := kernelEventPayload{
		Project:    m.ID,
		Function:   moduleWindowLabel(inst),
		Actor:      strings.TrimSpace(agent),
		Text:       text,
		Visibility: "group",
		Source:     "pbab:" + m.ID,
	}
	out, err := s.postKernelEvent(payload)
	if err != nil {
		return "", err
	}
	id, _ := out["id"].(string)
	// 记一句「上次不在」的内容：P2 投递时如果对方不在内核里，回补这一句。
	s.noteMemberLine(moduleID, agent, text)
	return id, nil
}

// noteMemberLine 记下「上次不在」的那句（没读之前不覆盖）；P2 的投递回补用。
func (s *Store) noteMemberLine(moduleID, agent, text string) {
	if strings.TrimSpace(text) == "" {
		return
	}
	book := s.membersBook()
	book.mu.Lock()
	defer book.mu.Unlock()
	book.lines[moduleID+"|"+agent] = memberLine{Text: text, At: time.Now()}
}

// takeMemberLine 取走未读的一句；取走即清，避免重复「上次不在」。
func (s *Store) takeMemberLine(moduleID, agent string) string {
	book := s.membersBook()
	book.mu.Lock()
	defer book.mu.Unlock()
	k := moduleID + "|" + agent
	line, ok := book.lines[k]
	if !ok {
		return ""
	}
	delete(book.lines, k)
	return line.Text
}
