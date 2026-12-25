package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// P3 事件上行：PBAB 把外部世界的一条事件交给 BAB，BAB校验后转给内核写 hub。
// 网关只做鉴权与准入（绑定/启用/实例状态/“进入上下文”权限），hub 的唯一写者仍是内核。

// moduleEventRequest 是 PBAB 调 /v1/modules/event 的请求体。
type moduleEventRequest struct {
	Instance   string   `json:"instance"`
	Text       string   `json:"text"`
	Intent     string   `json:"intent,omitempty"`
	References []string `json:"references,omitempty"`
	// P4：位置与对象（function 缺省用实例 kind）、收件成员、引用/提及、回复去向。
	Function   string   `json:"function,omitempty"`
	Object     string   `json:"object,omitempty"`
	Member     string   `json:"member,omitempty"`
	Refs       []string `json:"refs,omitempty"`
	Mentions   []string `json:"mentions,omitempty"`
	ReplyTo    string   `json:"replyTo,omitempty"`
	EventID    string   `json:"eventId,omitempty"`
	Visibility string   `json:"visibility,omitempty"`
	Importance int      `json:"importance,omitempty"`
	Summary    string   `json:"summary,omitempty"`
	Actor      string   `json:"actor,omitempty"`
	// ObjectDisplay/ObjectRole 是网关按功能实例注册对象解析出的显示名/角色；
	// Object 仍是稳定对象 id（未注册时保留原值兜底）。
	ObjectDisplay string `json:"objectDisplay,omitempty"`
	ObjectRole    string `json:"objectRole,omitempty"`
}

// kernelEventPayload 是 BAB → 内核 /v1/modules/event 的请求体（字段已补齐）。
type kernelEventPayload struct {
	Project      string   `json:"project"`
	Function     string   `json:"function"`
	FunctionKind string   `json:"functionKind,omitempty"`
	Actor        string   `json:"actor"`
	Text         string   `json:"text"`
	Intent       string   `json:"intent,omitempty"`
	References   []string `json:"references,omitempty"`
	Visibility   string   `json:"visibility,omitempty"`
	Importance   int      `json:"importance,omitempty"`
	Summary      string   `json:"summary,omitempty"`
	Source       string   `json:"source"`
	// 权限（P7 B1）：由网关按 bindings.json 读出后随事件带给内核，内核不读BAB存储。
	Memory  bool `json:"memory,omitempty"`
	Emotion bool `json:"emotion,omitempty"`
	// P4 位置/对象（内核暂未读，先带上，避免以后再加一条通道）。
	Object        string   `json:"object,omitempty"`
	Member        string   `json:"member,omitempty"`
	Mentions      []string `json:"mentions,omitempty"`
	ReplyTo       string   `json:"replyTo,omitempty"`
	ObjectDisplay string   `json:"objectDisplay,omitempty"`
	ObjectRole    string   `json:"objectRole,omitempty"`
}

// moduleWindowLabel is the [功能] slot for one module conversation instance.
// A module's declared function is the conversation *kind* (e.g. 消息); the
// accessible conversation itself (instance name, e.g. a group chat) is the
// function window the agent reads and replies in. Objects (people in the
// conversation) live under that function slot.
func moduleWindowLabel(inst FunctionInstance) string {
	if name := strings.TrimSpace(inst.Name); name != "" {
		return name
	}
	if name := strings.TrimSpace(inst.Local); name != "" {
		return name
	}
	if id := strings.TrimSpace(inst.ID); id != "" {
		return id
	}
	return strings.TrimSpace(inst.Kind)
}

// moduleFunctionAllows reports whether a declared module function kind carries
// the given capability. Missing declarations keep the old permissive default
// for reply only; unknown modules are never replied to.
func moduleFunctionAllows(m ModuleManifest, kind, capability string) bool {
	kind = strings.TrimSpace(kind)
	for _, f := range m.Functions {
		if f.Key != kind {
			continue
		}
		for _, c := range f.Capabilities {
			if c == capability {
				return true
			}
		}
		return false
	}
	return false
}

// moduleEventGate 回答“这条事件能不能进 hub”，失败时给出能直接展示的原因。
func (s *Store) moduleEventGate(moduleID, instanceID string) (ModuleManifest, FunctionInstance, error) {
	m, err := s.getModule(moduleID)
	if err != nil {
		return ModuleManifest{}, FunctionInstance{}, fmt.Errorf("模块不存在：%s", moduleID)
	}
	b := s.loadBindings()[moduleID]
	switch m.Class() {
	case ClassBound:
		if strings.TrimSpace(b.Agent) == "" {
			return m, FunctionInstance{}, fmt.Errorf("模组还没绑定到任何智能体")
		}
	case ClassSharedCommon, ClassSharedCoexist:
		if len(b.Members) == 0 {
			return m, FunctionInstance{}, fmt.Errorf("模组还没有成员")
		}
	default:
		return m, FunctionInstance{}, errUnboundNoHub
	}
	if !b.Enabled {
		return m, FunctionInstance{}, fmt.Errorf("模组未启用：先在模组页启用，再使用功能")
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

// logModuleEvent 把接收/拒绝都记一行：模块 logs/module_rpc.log（前缀 event）+ 全局 debug.log。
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
	s.metricBook().event(moduleID)
	var req moduleEventRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		s.metricBook().reject(moduleID, "请求体不是 JSON")
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	if strings.TrimSpace(req.Text) == "" {
		s.metricBook().reject(moduleID, "text 不能为空")
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "text 不能为空"})
		return
	}
	m, inst, err := s.moduleEventGate(moduleID, strings.TrimSpace(req.Instance))
	if err != nil {
		s.logModuleEvent(moduleID, "REJECT", fmt.Sprintf("%s: %v", req.Instance, err))
		s.metricBook().reject(moduleID, err.Error())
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
		s.metricBook().reject(moduleID, "actor 非法："+actor)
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
		s.metricBook().reject(moduleID, "visibility 非法："+visibility)
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "visibility 只能是 agent/debug"})
		return
	}
	// P4-2：回执去向只有两态；空=module（保持旧行为）。
	replyTo := strings.ToLower(strings.TrimSpace(req.ReplyTo))
	switch replyTo {
	case "", "module":
		replyTo = "module"
	case "host":
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "replyTo 只能是 host 或 module"})
		return
	}

	// P7 B1：把实例的「记忆/情绪」权限带进内核，内核据此决定写不写记忆、动没动情绪。
	perm := s.instancePermissions(moduleID, inst.ID)
	// P6 限流：每个「模组|实例」每分钟最多 eventLimitPerMin 条，超了直接 429，不写 hub。
	if !s.eventRates.get(eventRateKey(moduleID, inst.ID)).allowAt(time.Now(), eventLimitPerMin) {
		s.logModuleEvent(moduleID, "REJECT", fmt.Sprintf("%s 限流：超过每分钟 %d 条", inst.ID, eventLimitPerMin))
		s.metricBook().reject(moduleID, "限流")
		writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": fmt.Sprintf("事件超过每分钟 %d 条，已拒绝", eventLimitPerMin)})
		return
	}
	b := s.loadBindings()[moduleID]
	out, plan, err := s.deliverModuleEvent(m, inst, b, req, actor, visibility, importance, perm)
	if err != nil {
		if errors.Is(err, errUnboundNoHub) {
			s.logModuleEvent(moduleID, "REJECT", err.Error())
			s.metricBook().reject(moduleID, "非绑定类不写 hub")
			writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error(), "id": ""})
			return
		}
		s.logModuleEvent(moduleID, "REJECT", err.Error())
		reason := "内核不可用"
		if i := strings.Index(err.Error(), "内核 HTTP"); i >= 0 {
			reason = err.Error()[i:]
		}
		s.metricBook().reject(moduleID, reason)
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "内核") {
			status = http.StatusBadGateway
		}
		writeJSON(w, status, map[string]any{"error": err.Error()})
		return
	}
	s.logModuleEvent(moduleID, "OK", fmt.Sprintf("%s %s id=%v → %s", inst.Kind, req.Instance, out["id"], strings.Join(plan.Recipients, ",")))
	// P7 B1：按内核回报记记忆/情绪指标，原因原样落指标（权限未开 / 不值得记 / …）。
	memOK, _ := out["memory"].(bool)
	if memOK {
		s.metricBook().memWrite(moduleID)
	} else {
		reason, _ := out["memoryReason"].(string)
		if strings.TrimSpace(reason) == "" {
			reason = "未进记忆"
		}
		s.metricBook().memSkip(moduleID, reason)
	}
	emoOK, _ := out["emotion"].(bool)
	if emoOK {
		s.metricBook().emotionBump(moduleID)
	} else {
		reason, _ := out["emotionReason"].(string)
		if strings.TrimSpace(reason) == "" {
			reason = "未动情绪"
		}
		s.metricBook().emotionSkip(moduleID, reason)
	}
	// P7 B3：accepted 的事件喂给会话视图（面板列表/打开用）。
	s.noteConversation(moduleID, req.Instance, actor, strings.TrimSpace(req.Text), "")
	// P4：只有投给当前面板内核（本机在跑的那位）才进聚合窗口；离线收件箱等各自启动后再接。
	delivered, _ := out["delivered"].([]string)
	local := strings.TrimSpace(s.KernelAgent())
	if len(delivered) > 0 && (local == "" || containsSlug(delivered, local)) {
		hubID, _ := out["id"].(string)
		// P4-2：批次带上收件成员——绑定=主人；共用=点名成员；共处=本机收件人。
		memberForBatch := ""
		switch m.Class() {
		case ClassBound:
			memberForBatch = b.Agent
		case ClassSharedCommon:
			if len(plan.Recipients) == 1 {
				memberForBatch = plan.Recipients[0]
			}
		case ClassSharedCoexist:
			if local != "" {
				memberForBatch = local
			} else if len(delivered) == 1 {
				memberForBatch = delivered[0]
			}
		}
		aggObject := strings.TrimSpace(req.Object)
		if o, ok := resolveModuleObject(inst, aggObject); ok {
			aggObject = o.Display
			if aggObject == "" {
				aggObject = o.ID
			}
		}
		s.enqueueModuleEventWithObject(moduleID, m.ID, inst.Kind, req.Instance, hubID, actor, strings.TrimSpace(req.Text), strings.TrimSpace(req.Intent), importance, memberForBatch, replyTo, moduleWindowLabel(inst), aggObject, strings.TrimSpace(req.Object), aggObject)
	}
	writeJSON(w, http.StatusOK, out)
}
