package main

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// P5：动作响应里的注册建议。
//
// 模组对 run 的响应可以带 `register: [{kind, local, name}]`，表示“这个动作让我发现了
// 一个新会话”。BAB按清单的 registration 策略落成实例（approval → 待审批，
// auto → 直接生效），不替模组决定名字以外的任何东西。

type registerSuggestion struct {
	Kind         string           `json:"kind"`
	Local        string           `json:"local"`
	Name         string           `json:"name"`
	Description  string           `json:"description,omitempty"`
	AgentPrompt  string           `json:"agentPrompt,omitempty"`
	Endpoint     string           `json:"endpoint,omitempty"`
	Capabilities []string         `json:"capabilities,omitempty"`
	Aggregate    *AggregatePolicy `json:"aggregate,omitempty"`
	Objects      []ModuleObject   `json:"objects,omitempty"`
}

// applyRegisterSuggestions 解析 run 响应里的 register 数组并逐条注册。
// 返回新建/已有的实例 id（失败项跳过并记日志，不影响调用本身）。
func (s *Store) applyRegisterSuggestions(moduleID string, out map[string]any) []string {
	if out == nil {
		return nil
	}
	raw, ok := out["register"]
	if !ok {
		return nil
	}
	list, ok := raw.([]any)
	if !ok {
		return nil
	}
	ids := make([]string, 0, len(list))
	for _, item := range list {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		// 先按旧三字段解析；若带完整声明/objects，则走动态注册（可后补新 kind）。
		rawItem, _ := json.Marshal(m)
		var sug registerSuggestion
		_ = json.Unmarshal(rawItem, &sug)
		sug.Kind = strings.TrimSpace(sug.Kind)
		sug.Local = strings.TrimSpace(sug.Local)
		sug.Name = strings.TrimSpace(sug.Name)
		if sug.Kind == "" || sug.Local == "" {
			s.logModuleEvent(moduleID, "REJECT", "register 建议缺 kind/local")
			continue
		}
		var inst FunctionInstance
		var err error
		extra := sug.Description != "" || sug.AgentPrompt != "" || sug.Endpoint != "" || len(sug.Capabilities) > 0 || sug.Aggregate != nil || len(sug.Objects) > 0
		if extra {
			inst, err = s.RegisterFunctionDynamic(moduleID, ModuleFunction{Key: sug.Kind, Name: sug.Name, Description: sug.Description, AgentPrompt: sug.AgentPrompt, Endpoint: sug.Endpoint, Capabilities: sug.Capabilities, Aggregate: sug.Aggregate, Objects: sug.Objects}, sug.Local, sug.Name, sug.Objects)
		} else {
			inst, err = s.RegisterFunction(moduleID, sug.Kind, sug.Local, sug.Name)
		}
		if err != nil {
			s.logModuleEvent(moduleID, "REJECT", "register 失败："+err.Error())
			continue
		}
		ids = append(ids, inst.ID)
		s.logModuleEvent(moduleID, "OK", fmt.Sprintf("register %s (%s)", inst.ID, inst.Status))
	}
	return ids
}

func asString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

// P7 B2：非回复时机的主动动作。
//
// 两个入口：智能体在想/写的时候显式写出 `<<act:动作 {参数}>>`（由回复正文里剥出来执行），
// 以及计划任务/面板直接调 `RunProactiveAction`。两者都走 `runAction`：先按
// 「模组|实例|动作」限流（每分钟 60 次），再发 run，最后记账。失败只回一句话给
// 调用方，不写 hub 正文。

var actTokenRE = regexp.MustCompile(`<<act:([a-zA-Z][a-zA-Z0-9_-]*)\s*(\{.*\})?>>`)

// actCall 是从文本里剥出来的一次主动动作。
type actCall struct {
	Action string
	Params map[string]any
}

// extractActTokens 把正文里的 <<act:…>> 全部剥掉，按出现顺序返回动作。
// 参数不是合法 JSON 时保留动作名、丢掉参数（模组会收到空对象），不让整段正文消失。
func extractActTokens(text string) (string, []actCall) {
	if !strings.Contains(text, "<<act:") {
		return text, nil
	}
	matches := actTokenRE.FindAllStringSubmatch(text, -1)
	out := actTokenRE.ReplaceAllString(text, "")
	var acts []actCall
	for _, m := range matches {
		act := actCall{Action: m[1]}
		if strings.TrimSpace(m[2]) != "" {
			var params map[string]any
			if err := json.Unmarshal([]byte(m[2]), &params); err == nil {
				act.Params = params
			}
		}
		acts = append(acts, act)
	}
	return strings.TrimSpace(out), acts
}

// actionReason 把 RPC 错误压成一个短原因，给指标按原因拆、给智能体一句话。
func actionReason(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	switch {
	case strings.Contains(msg, "限流"):
		return "限流"
	case strings.Contains(msg, "没有正在运行") || strings.Contains(msg, "没声明 port"):
		return "模组没运行"
	case strings.Contains(msg, "没响应") || strings.Contains(msg, "超时") || strings.Contains(msg, "timeout"):
		return "模组没响应"
	case strings.Contains(msg, "HTTP"):
		return "模组返回错误"
	case strings.Contains(msg, "token"):
		return "token 不匹配"
	default:
		return "调用失败"
	}
}

// actionFailLine 是回给智能体的那一句话（不写进 hub 正文）。
func actionFailLine(action string, err error) string {
	return fmt.Sprintf("动作「%s」没成功：%s。", action, actionReason(err))
}

// runAction 是所有主动 run 的唯一出口：限流 → 调模组 → 记账。
func (s *Store) runAction(moduleID, instance, action, source string, params map[string]any) (map[string]any, error) {
	action = strings.TrimSpace(action)
	if action == "" {
		return nil, fmt.Errorf("动作名为空")
	}
	if !s.actionRates.get(actionRateKey(moduleID, instance, action)).allowAt(time.Now(), actionLimitPerMin) {
		err := fmt.Errorf("限流：实例 %s 的动作 %s 超过每分钟 %d 次，已拒绝", instance, action, actionLimitPerMin)
		s.metricBook().actionFail(moduleID, "限流")
		s.logModuleEvent(moduleID, "REJECT", fmt.Sprintf("动作 %s 限流：超过每分钟 %d 次", action, actionLimitPerMin))
		return nil, err
	}
	out, err := newModuleRPC(s, moduleID).call("run", map[string]any{
		"instance": instance,
		"action":   action,
		"params":   params,
		"source":   source,
	})
	if err != nil {
		s.metricBook().actionFail(moduleID, actionReason(err))
		s.logModuleEvent(moduleID, "REJECT", fmt.Sprintf("动作 %s 失败：%s", action, err.Error()))
		return nil, err
	}
	s.metricBook().actionCall(moduleID)
	s.logModuleEvent(moduleID, "OK", "action "+action+" ("+source+")")
	s.applyRegisterSuggestions(moduleID, out)
	return out, nil
}

// ProactiveActionResult 是非回复时机主动 run 的回执：ok 时带模组响应，
// 失败时带一句给智能体看的话（不写进 hub 正文）。
type ProactiveActionResult struct {
	OK      bool           `json:"ok"`
	Action  string         `json:"action"`
	Message string         `json:"message"`
	Result  map[string]any `json:"result,omitempty"`
}

// RunProactiveAction 是计划任务/面板触发的主动 run；与 <<act:…>> 共用 runAction。
func (s *AppService) RunProactiveAction(id, instance, action string, params map[string]any) ProactiveActionResult {
	out := ProactiveActionResult{Action: action}
	if _, err := s.store.getModule(id); err != nil {
		out.Message = actionFailLine(action, err)
		return out
	}
	if instance == "" {
		out.Message = "动作「" + action + "」没成功：没指定实例。"
		return out
	}
	res, err := s.store.runAction(id, instance, action, "proactive", params)
	if err != nil {
		out.Message = actionFailLine(action, err)
		return out
	}
	out.OK = true
	out.Result = res
	return out
}
