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

// P3 事件上行：PBAB 把外部世界的一条事件交给启动器，启动器校验后转给内核写 hub。
// 网关只做鉴权与准入（绑定/启用/实例状态/“进入上下文”权限），hub 的唯一写者仍是内核。

// moduleEventRequest 是 PBAB 调 /v1/modules/event 的请求体。
type moduleEventRequest struct {
	Instance   string   `json:"instance"`
	Text       string   `json:"text"`
	Intent     string   `json:"intent,omitempty"`
	References []string `json:"references,omitempty"`
	Visibility string   `json:"visibility,omitempty"`
	Importance int      `json:"importance,omitempty"`
	Summary    string   `json:"summary,omitempty"`
	Actor      string   `json:"actor,omitempty"`
}

// kernelEventPayload 是启动器 → 内核 /v1/modules/event 的请求体（字段已补齐）。
type kernelEventPayload struct {
	Project    string   `json:"project"`
	Function   string   `json:"function"`
	Actor      string   `json:"actor"`
	Text       string   `json:"text"`
	Intent     string   `json:"intent,omitempty"`
	References []string `json:"references,omitempty"`
	Visibility string   `json:"visibility,omitempty"`
	Importance int      `json:"importance,omitempty"`
	Summary    string   `json:"summary,omitempty"`
	Source     string   `json:"source"`
}

// moduleEventGate 回答“这条事件能不能进 hub”，失败时给出能直接展示的原因。
func (s *Store) moduleEventGate(moduleID, instanceID string) (ModuleManifest, FunctionInstance, error) {
	m, err := s.getModule(moduleID)
	if err != nil {
		return ModuleManifest{}, FunctionInstance{}, fmt.Errorf("模块不存在：%s", moduleID)
	}
	b := s.loadBindings()[moduleID]
	if strings.TrimSpace(b.Agent) == "" {
		return m, FunctionInstance{}, fmt.Errorf("模组还没绑定到任何智能体")
	}
	if !b.Enabled {
		return m, FunctionInstance{}, fmt.Errorf("模组未启用（启停开关关着）")
	}
	instances, err := s.loadFunctionInstances(moduleID)
	if err != nil {
		return m, FunctionInstance{}, err
	}
	var inst FunctionInstance
	found := false
	for _, it := range instances {
		if it.ID == instanceID {
			inst, found = it, true
			break
		}
	}
	if !found {
		return m, FunctionInstance{}, fmt.Errorf("实例不存在：%s", instanceID)
	}
	switch inst.Status {
	case FunctionActive:
	case FunctionPending:
		return m, inst, fmt.Errorf("实例还在等审批")
	case FunctionRejected:
		return m, inst, fmt.Errorf("实例已被拒绝")
	case FunctionRemoved:
		return m, inst, fmt.Errorf("实例已注销")
	default:
		return m, inst, fmt.Errorf("实例状态不可用：%s", inst.Status)
	}
	perm := FunctionPermission{}
	if b.Permissions != nil {
		perm = b.Permissions[instanceID]
	}
	if !perm.Context {
		return m, inst, fmt.Errorf("实例没开「进入上下文」权限")
	}
	return m, inst, nil
}

// logModuleEvent 把接收/拒绝都记一行：模块 logs/module_events.log + 全局 debug.log。
func (s *Store) logModuleEvent(moduleID, result, detail string) {
	line := fmt.Sprintf("%s %s %s", time.Now().Format("2006-01-02 15:04:05"), result, detail)
	s.rpcLog(moduleID, "event "+line)
	debugLog(s, "module event %s: %s", moduleID, line)
}

// handleModuleEvent 是网关 /v1/modules/event 的实现。
func (s *Store) handleModuleEvent(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	if moduleID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	var req moduleEventRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	if strings.TrimSpace(req.Text) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "text 不能为空"})
		return
	}
	m, inst, err := s.moduleEventGate(moduleID, strings.TrimSpace(req.Instance))
	if err != nil {
		s.logModuleEvent(moduleID, "REJECT", fmt.Sprintf("%s: %v", req.Instance, err))
		writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error()})
		return
	}
	actor := strings.ToLower(strings.TrimSpace(req.Actor))
	if actor == "" {
		actor = "user"
	}
	switch actor {
	case "user":
		actor = ActorUser
	case "agent":
		actor = ActorAgent
	case "guest", "hint":
		actor = ActorGuest
	default:
		s.logModuleEvent(moduleID, "REJECT", "actor 非法："+actor)
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "actor 只能是 user/agent/guest（hint 请放 intent）"})
		return
	}
	importance := req.Importance
	if importance <= 0 {
		importance = 1
	}
	visibility := strings.ToLower(strings.TrimSpace(req.Visibility))
	if visibility == "" {
		visibility = VisibilityAgent
	}
	switch visibility {
	case VisibilityAgent, VisibilityDebug:
	default:
		s.logModuleEvent(moduleID, "REJECT", "visibility 非法："+visibility)
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "visibility 只能是 agent/debug"})
		return
	}
	payload := kernelEventPayload{
		Project:    m.Name,
		Function:   inst.Kind,
		Actor:      actor,
		Text:       strings.TrimSpace(req.Text),
		Intent:     strings.TrimSpace(req.Intent),
		References: req.References,
		Visibility: visibility,
		Importance: importance,
		Summary:    req.Summary,
		Source:     "pbab:" + moduleID,
	}
	raw, _ := json.Marshal(payload)
	target := strings.TrimSuffix(s.KernelURL(), "/") + "/v1/modules/event"
	httpReq, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(raw))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	httpReq.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Do(httpReq)
	if err != nil {
		s.logModuleEvent(moduleID, "REJECT", "内核不可用："+err.Error())
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "内核不可用：" + err.Error()})
		return
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode != http.StatusOK {
		s.logModuleEvent(moduleID, "REJECT", fmt.Sprintf("内核 HTTP %d：%s", resp.StatusCode, strings.TrimSpace(string(body))))
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": fmt.Sprintf("内核拒绝：%s", strings.TrimSpace(string(body)))})
		return
	}
	var out map[string]any
	_ = json.Unmarshal(body, &out)
	s.logModuleEvent(moduleID, "OK", fmt.Sprintf("%s %s id=%v", inst.Kind, req.Instance, out["id"]))
	// P4：进聚合窗口，等窗口静默或凑批后请内核回一句并回传模组。
	hubID, _ := out["id"].(string)
	s.enqueueModuleEvent(moduleID, m.Name, inst.Kind, req.Instance, hubID, actor, strings.TrimSpace(req.Text), strings.TrimSpace(req.Intent), importance)
	writeJSON(w, http.StatusOK, out)
}
