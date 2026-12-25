package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// 共处类模组的多人房间需要知道“本模组选中的成员里，此刻哪些真的在线”，
// 并把一轮发言依次交回各成员自己的内核。这两个接口只给带模块 id 的本地
// 网关调用使用；内核地址不出宿主。成员是否被选中、实例权限和功能可回复性
// 仍以宿主登记为准。

type ModuleRosterMember struct {
	Slug    string `json:"slug"`
	Name    string `json:"name"`
	Status  string `json:"status"` // online | busy | away | offline
	Online  bool   `json:"online"`
	Running bool   `json:"running"`
}

type ModuleRosterView struct {
	OK         bool                 `json:"ok"`
	ModuleID   string               `json:"moduleId"`
	ModuleName string               `json:"moduleName"`
	Instance   string               `json:"instance"`
	Members    []ModuleRosterMember `json:"members"`
}

// memberActivity 把“内核活着 + 用户状态”合成窗口可用的在线判断。
// loadPresence 对没有状态文件的新智能体默认 online。
func (s *Store) memberActivity(slug string) (status string, running bool) {
	if strings.TrimSpace(s.liveKernelURL(slug)) == "" {
		return "offline", false
	}
	state := loadPresence(s.AgentDir(slug)).State
	switch state {
	case PresenceBusy:
		return "busy", true
	case PresenceAway:
		return "away", true
	case PresenceOnline:
		return "online", true
	}
	return "online", true
}

func (s *Store) moduleRosterFor(moduleID, instanceID string) (ModuleRosterView, error) {
	m, inst, err := s.moduleEventGate(strings.TrimSpace(moduleID), strings.TrimSpace(instanceID))
	if err != nil {
		return ModuleRosterView{}, err
	}
	agents, err := s.Agents()
	if err != nil {
		return ModuleRosterView{}, err
	}
	names := make(map[string]string, len(agents))
	for _, a := range agents {
		names[a.Slug] = a.Name
	}
	b := s.loadBindings()[m.ID]
	members := cleanSlugs(b.Members)
	out := ModuleRosterView{
		OK: true, ModuleID: m.ID, ModuleName: m.Name, Instance: inst.ID,
		Members: make([]ModuleRosterMember, 0, len(members)),
	}
	for _, slug := range members {
		name := strings.TrimSpace(names[slug])
		if name == "" {
			name = slug
		}
		status, running := s.memberActivity(slug)
		out.Members = append(out.Members, ModuleRosterMember{
			Slug: slug, Name: name, Status: status,
			Online: running && status == "online", Running: running,
		})
	}
	return out, nil
}

// handleModuleRoster 是 GET /v1/modules/roster?instance=...。
func (s *Store) handleModuleRoster(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 GET"})
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	if moduleID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	view, err := s.moduleRosterFor(moduleID, r.URL.Query().Get("instance"))
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, view)
}

type moduleAgentReplyRequest struct {
	Agent string `json:"agent"`
	moduleReplyBody
}

// handleModuleAgentReply 是 POST /v1/modules/agent-reply：
// 模组点名请一位选中的在线成员回答，宿主校验后转给该成员自己的内核。
func (s *Store) handleModuleAgentReply(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	if moduleID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	var req moduleAgentReplyRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	agent := strings.TrimSpace(req.Agent)
	if agent == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 agent"})
		return
	}
	body := req.moduleReplyBody
	m, inst, err := s.moduleEventGate(moduleID, strings.TrimSpace(body.Instance))
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error()})
		return
	}
	if inst.Origin != "source" && !moduleFunctionAllows(m, inst.Kind, CapReplyable) {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "这个功能不可回复"})
		return
	}
	b := s.loadBindings()[moduleID]
	if !containsSlug(b.Members, agent) {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "这位智能体不在本模组的选中成员里"})
		return
	}
	status, running := s.memberActivity(agent)
	if !running || status != "online" {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": fmt.Sprintf("「%s」当前不在线（%s）", s.memberActor(agent), status),
		})
		return
	}
	kernelURL := s.liveKernelURL(agent)
	if kernelURL == "" {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": fmt.Sprintf("「%s」当前不在线（内核不可达）", s.memberActor(agent)),
		})
		return
	}

	// 不信任模组填写的归属字段：一律以当前模组、当前实例、当前成员为准。
	body.Project = m.ID
	body.Function = moduleWindowLabel(inst)
	body.Instance = inst.ID
	body.Source = moduleID
	body.Member = agent
	if strings.TrimSpace(body.Window) == "" {
		body.Window = moduleWindowLabel(inst)
	}
	body.Capabilities = nil
	// 房间入站先进目标内核的信息统筹；agent-reply 不再作为绕过 Hub 的上下文旁路。
	body.IngestEvents = true
	if m.Protocol >= 2 {
		// 桥模型只认宿主用已验证功能/身份生成的唯一概览，不信任模组转发来的说明。
		body.Overview = s.modulePromptContext(moduleID, inst.ID, agent)
		body.ModulePrompt, body.Description, body.Prompt, body.Identity = "", "", "", ""
		// 功能对象提示词由宿主按事件对象解析、从本智能体的关系网位置片生成；
		// 用户不是功能对象，不在此列。
		body.ObjectRelation = s.moduleObjectRelationForEvents(m, inst, agent, body.Events)
		// 回复成功后异步关系观察器可更新对象级简要摘要；仍只含非用户对象。
		body.Objects = s.moduleReplyObjectsForEvents(m, inst, agent, body.Events)
		body.Capabilities = []string{CapReplyable}
	} else {
		for _, f := range m.Functions {
			if f.Key == inst.Kind {
				body.Capabilities = append([]string(nil), f.Capabilities...)
				break
			}
		}
	}
	raw, err := json.Marshal(body)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "整理回复请求失败"})
		return
	}
	up, err := http.NewRequestWithContext(r.Context(), http.MethodPost,
		kernelURL+"/v1/modules/reply", bytes.NewReader(raw))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "构造内核请求失败"})
		return
	}
	up.Header.Set("Content-Type", "application/json; charset=utf-8")
	client := &http.Client{Timeout: replyCallTimeout + 5*time.Second}
	resp, err := client.Do(up)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"ok": false, "error": fmt.Sprintf("「%s」的内核不可用：%v", s.memberActor(agent), err),
		})
		return
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	} else {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(out)
}
