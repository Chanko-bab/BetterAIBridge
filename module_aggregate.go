package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// P4：聚合与回复。
//
// 触发回复的只有「用户 / 第三方」两类事件；智能体自己的上行（agent）只落 hub，
// 否则会自己回自己。聚合窗口取功能表 aggregate.windowMs（默认 5s），
// 条数上限取 aggregate.maxBatch（默认 20）；重要度 >= 3 视为急件，立即 flush。

const (
	defaultAggWindowMs = 5000
	defaultAggMaxBatch = 20
	urgentImportance   = 3
	replyCallTimeout   = 90 * time.Second
)

type aggKey struct {
	Module   string
	Instance string
}

type aggEvent struct {
	ID    string `json:"id"`
	Actor string `json:"actor"`
	Text  string `json:"text"`
}

type aggBatch struct {
	key      aggKey
	project  string
	function string
	events   []aggEvent
	timer    *time.Timer
}

var aggMu sync.Mutex

func (s *Store) aggState() map[aggKey]*aggBatch {
	if s.agg == nil {
		s.agg = map[aggKey]*aggBatch{}
	}
	return s.agg
}

// enqueueModuleEvent 把一条已落 hub 的事件放进聚合窗口。
// hubID 为空时不参与回复，只当记录。
func (s *Store) enqueueModuleEvent(moduleID, moduleName, function, instance, hubID, actor, text, intent string, importance int) {
	if strings.TrimSpace(hubID) == "" || text == "" {
		return
	}
	if actor == ActorAgent || intent == "hint" {
		return // 只对用户/第三方说话回应；hint 只进上下文（见文件头）
	}
	key := aggKey{Module: moduleID, Instance: instance}
	window, maxBatch := s.aggregateSettings(moduleID, function)

	aggMu.Lock()
	b := s.aggState()[key]
	if b == nil {
		b = &aggBatch{key: key, project: moduleName, function: function}
		s.aggState()[key] = b
	}
	b.events = append(b.events, aggEvent{ID: hubID, Actor: actor, Text: text})
	if b.timer == nil {
		batch := b
		b.timer = time.AfterFunc(time.Duration(window)*time.Millisecond, func() { s.flushAggregate(batch) })
	}
	urgent := importance >= urgentImportance
	full := len(b.events) >= maxBatch
	aggMu.Unlock()

	if urgent || full {
		s.flushAggregate(b)
	}
}

// aggregateSettings 读功能表上的 aggregate（windowMs/maxBatch），缺省用常量。
func (s *Store) aggregateSettings(moduleID, function string) (int, int) {
	window, maxBatch := defaultAggWindowMs, defaultAggMaxBatch
	m, err := s.getModule(moduleID)
	if err != nil {
		return window, maxBatch
	}
	for _, f := range m.Functions {
		if f.Key != function || f.Aggregate == nil {
			continue
		}
		if f.Aggregate.WindowMs > 0 {
			window = f.Aggregate.WindowMs
		}
		if f.Aggregate.MaxBatch > 0 {
			maxBatch = f.Aggregate.MaxBatch
		}
		break
	}
	return window, maxBatch
}

// flushAggregate 取走当前批次（同批只发一次）。
func (s *Store) flushAggregate(b *aggBatch) {
	aggMu.Lock()
	cur := s.aggState()[b.key]
	if cur != b {
		aggMu.Unlock()
		return
	}
	if len(b.events) == 0 {
		aggMu.Unlock()
		return
	}
	events := b.events
	delete(s.aggState(), b.key)
	aggMu.Unlock()

	if b.timer != nil {
		b.timer.Stop()
	}
	go s.replyToBatch(b, events)
}

// callToken 匹配回复末尾的「动作调用」：<<call:动作名 {"参数":...}>>
// 与 live2d 的 <<act:id>> 同一思路：只认整行、只认最后一行，正文里的不执行。
var callTokenRE = regexp.MustCompile(`^<<call:([a-zA-Z][a-zA-Z0-9_-]*)\s*(\{.*\})?>>$`)

// parseCallToken 从回复里取动作：返回去掉标记的正文、动作名与参数。
func parseCallToken(reply string) (clean, action string, params map[string]any) {
	lines := strings.Split(strings.ReplaceAll(reply, "\r\n", "\n"), "\n")
	last := len(lines) - 1
	for last >= 0 && strings.TrimSpace(lines[last]) == "" {
		last--
	}
	if last < 0 {
		return reply, "", nil
	}
	m := callTokenRE.FindStringSubmatch(strings.TrimSpace(lines[last]))
	if m == nil {
		return reply, "", nil
	}
	if strings.TrimSpace(m[2]) != "" {
		if err := json.Unmarshal([]byte(m[2]), &params); err != nil {
			return reply, "", nil // 参数坏了就整条不执行，正文照发
		}
	}
	clean = strings.TrimSpace(strings.Join(append(lines[:last], lines[last+1:]...), "\n"))
	if clean == "" {
		return reply, "", nil
	}
	return clean, m[1], params
}

// replyToBatch 请内核生成一句回复，再把回复回传给模组（run 动词）。
// 回复里若带 <<call:动作 {...}>>，先执行一次动作（run + 注册建议），再回传正文。
func (s *Store) replyToBatch(b *aggBatch, events []aggEvent) {
	ids := make([]string, 0, len(events))
	for _, e := range events {
		ids = append(ids, e.ID)
	}
	reply, hubID, err := s.callModuleReply(b, events)
	if err != nil {
		s.logModuleEvent(b.key.Module, "REJECT", "回复失败："+err.Error())
		return
	}
	s.logModuleEvent(b.key.Module, "OK", fmt.Sprintf("reply %s id=%s refs=%d", b.key.Instance, hubID, len(ids)))

	clean, action, params := parseCallToken(reply)
	if action != "" {
		payload := map[string]any{"instance": b.key.Instance, "action": action, "params": params}
		if out, aerr := newModuleRPC(s, b.key.Module).call("run", payload); aerr != nil {
			s.logModuleEvent(b.key.Module, "REJECT", "动作失败："+aerr.Error())
		} else {
			s.logModuleEvent(b.key.Module, "OK", "action "+action)
			s.applyRegisterSuggestions(b.key.Module, out)
		}
	}

	// 阶段二：回传模组。模组没运行/没实现 run 只记日志，不影响 hub 已写下的回复。
	s.forwardReply(b, clean, ids)
}

// forwardReply 把最终正文交给模组 run。
func (s *Store) forwardReply(b *aggBatch, reply string, ids []string) {
	payload := map[string]any{
		"instance":   b.key.Instance,
		"reply":      reply,
		"references": ids,
	}
	if out, err := newModuleRPC(s, b.key.Module).call("run", payload); err != nil {
		s.logModuleEvent(b.key.Module, "REJECT", "回传模组失败："+err.Error())
		return
	} else {
		s.applyRegisterSuggestions(b.key.Module, out)
	}
}

// callModuleReply 调内核 /v1/modules/reply，拿回一句回复与它的 hub 行 id。
func (s *Store) callModuleReply(b *aggBatch, events []aggEvent) (string, string, error) {
	m, err := s.getModule(b.key.Module)
	if err != nil {
		return "", "", err
	}
	desc, prompt := "", ""
	for _, f := range m.Functions {
		if f.Key == b.function {
			desc, prompt = f.Description, f.AgentPrompt
			break
		}
	}
	body := map[string]any{
		"project":     b.project,
		"function":    b.function,
		"instance":    b.key.Instance,
		"description": desc,
		"prompt":      prompt,
		"source":      b.key.Module,
		"events":      events,
	}
	raw, _ := json.Marshal(body)
	target := strings.TrimSuffix(s.KernelURL(), "/") + "/v1/modules/reply"
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(raw))
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: replyCallTimeout}
	resp, err := client.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	var out struct {
		OK    bool   `json:"ok"`
		Reply string `json:"reply"`
		ID    string `json:"id"`
		Error string `json:"error"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", "", err
	}
	if !out.OK || strings.TrimSpace(out.Reply) == "" {
		if out.Error == "" {
			out.Error = "内核没给回复"
		}
		return "", "", fmt.Errorf("%s", out.Error)
	}
	return out.Reply, out.ID, nil
}
