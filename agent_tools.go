package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// OpenAI-compatible tool names exposed to the main chat model. The model picks
// a function window through tools; no [查询]/[身体] text label is parsed from
// the prose.
const (
	toolNameQuery      = "query"
	toolNameBody       = "body"
	toolNameBodyDetail = "body_detail"
	toolNameRecall     = "recall"
	toolNameChat       = "chat"
)

// agentToolOutcome counts which function windows a model turn used. It decides
// the ChatReply mode for tool-only turns.
type agentToolOutcome struct {
	QueryCalls  int
	BodyCalls   int
	DetailCalls int
	RecallCalls int
	WindowCalls int
	ChatCalls   int
	ReplyCalls  int
	// ChatReplies / ModuleReplies are generic reply(target=…) texts addressed
	// to the current window of this turn. They are deferred so the outer turn
	// can keep its normal ack/reference/module-forward semantics.
	ChatReplies   []string
	ModuleReplies []string
}

func (o agentToolOutcome) executed() int {
	return o.QueryCalls + o.BodyCalls + o.DetailCalls + o.RecallCalls + o.WindowCalls + o.ChatCalls + o.ReplyCalls
}

func (o agentToolOutcome) replyMode() string {
	switch {
	case o.WindowCalls > 0:
		return "tool/window"
	case o.ChatCalls > 0:
		return "tool/chat"
	case o.QueryCalls > 0:
		return "tool/query"
	case o.BodyCalls > 0:
		return "tool/body"
	case o.DetailCalls > 0:
		return "tool/detail"
	case o.RecallCalls > 0:
		return "tool/recall"
	case o.ReplyCalls > 0:
		return "tool/reply"
	default:
		return "tool"
	}
}

func queryToolDefinition() map[string]any {
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        toolNameQuery,
			"description": "在 [查询] 窗口里查自己的信息（模组、功能、对象等）。与 reply(target=local:query) 等价；新回复优先用 reply。",
			"parameters": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"question": map[string]any{
						"type":        "string",
						"description": "要查询的问题，例如：我的功能有哪些？我的模组有哪些？某个对象的信息。",
					},
				},
				"required": []string{"question"},
			},
		},
	}
}

func bodyToolDefinition(actions []BodyActionInfo) map[string]any {
	ids := make([]string, 0, len(actions))
	lines := make([]string, 0, len(actions))
	for _, a := range actions {
		if strings.TrimSpace(a.Action) == "" {
			continue
		}
		ids = append(ids, a.Action)
		if strings.TrimSpace(a.Description) != "" {
			lines = append(lines, a.Action+"："+a.Description)
		} else {
			lines = append(lines, a.Action)
		}
	}
	hint := "让屏幕上的化身做一个目标动作。"
	if len(lines) > 0 {
		hint += "当前可用动作：" + strings.Join(lines, "；") + "。"
	} else {
		hint += "当前没有可用动作，不要调用。"
	}
	actionProp := map[string]any{
		"type":        "string",
		"description": "要做的目标动作。",
	}
	atProp := map[string]any{
		"type":        "string",
		"description": "可选：回复正文里读到哪个连续的字/词时再做这个动作（必须从你这次回复的原句里原样摘一个词，如「点点头」）。不填则语音一开始就做。",
	}
	if len(ids) > 0 {
		actionProp["enum"] = ids
	}
	description := hint + " 动作名只能从上面的列表里选。"
	if len(lines) == 0 {
		description = hint
	}
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        toolNameBody,
			"description": description,
			"parameters": map[string]any{
				"type":       "object",
				"properties": map[string]any{"action": actionProp, "at": atProp},
				"required":   []string{"action"},
			},
		},
	}
}

// bodyDetailToolDefinition 是主动机专属的细节开关工具。description 才携带可用细节与状态；
// detail/state 都是作者标签，内部参数 id（key1/Clothes1…）绝不进模型可见内容。
func bodyDetailToolDefinition(switches []Live2DSwitch) map[string]any {
	labels := make([]string, 0, len(switches))
	states := []string{"开", "关"}
	stateSeen := map[string]bool{"开": true, "关": true}
	lines := make([]string, 0, len(switches))
	labelSeen := map[string]bool{}
	for _, sw := range switches {
		label := strings.TrimSpace(sw.Label)
		if label == "" || labelSeen[label] {
			continue
		}
		labelSeen[label] = true
		labels = append(labels, label)
		opts := detailStateLabels(sw)
		for _, st := range opts {
			if !stateSeen[st] {
				stateSeen[st] = true
				states = append(states, st)
			}
		}
		lines = append(lines, label+"（"+strings.Join(opts, "/")+"）")
	}
	description := "设置屏幕化身的一个外观细节开关。只在用户明确要求换装、换表情细节、加/去配饰时使用；" +
		"一次只设一个，不要主动试探或反复改。可用细节（括号内是 state 可选项）：" + strings.Join(lines, "；") + "。"
	detailProp := map[string]any{
		"type":        "string",
		"description": "要改的外观细节名，只能从工具说明的可用细节里选。",
	}
	stateProp := map[string]any{
		"type":        "string",
		"description": "目标状态：toggle 用 开/关；多选一用括号里的选项名。",
	}
	if len(labels) > 0 {
		detailProp["enum"] = labels
	}
	if len(states) > 0 {
		stateProp["enum"] = states
	}
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        toolNameBodyDetail,
			"description": description,
			"parameters": map[string]any{
				"type":       "object",
				"properties": map[string]any{"detail": detailProp, "state": stateProp},
				"required":   []string{"detail", "state"},
			},
		},
	}
}

func recallToolDefinition() map[string]any {
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        toolNameRecall,
			"description": "在 [回忆] 窗口里翻更早的旧事：可按日期（如 2026年12月10日、上个月）、按功能（对话、思考……）查，也可以问「总目」看有哪些日子；记事本里的重要事也能找回。与 reply(target=local:recall) 等价；新回复优先用 reply。",
			"parameters": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"question": map[string]any{
						"type":        "string",
						"description": "想回忆的事，例如：2026年12月10日发生了什么？上个月聊了什么？回忆总目。",
					},
				},
				"required": []string{"question"},
			},
		},
	}
}

func chatToolDefinition() map[string]any {
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        toolNameChat,
			"description": "兼容旧工具：回到 [对话] 窗口说一句话。新回复优先用 reply(target=local:chat)；普通正文只作未使用 reply 时的兼容回退。",
			"parameters": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"text": map[string]any{
						"type":        "string",
						"description": "要发到 [对话] 窗口里的正文。",
					},
				},
				"required": []string{"text"},
			},
		},
	}
}

// agentToolDefs is the compatibility wrapper (no specific turn/current
// window). Actual model turns use agentToolDefsForTurn so the generic reply
// tool offers the full current replyable roster.
func (k *Kernel) agentToolDefs() []map[string]any {
	return k.agentToolDefsForTurn(time.Now(), agentTurnContext{})
}

// agentToolDefsForTurn is the OpenAI-compatible tools list for one main model
// call: the generic reply tool (with every currently replyable window) plus
// the migration-period function tools.
func (k *Kernel) agentToolDefsForTurn(now time.Time, turn agentTurnContext) []map[string]any {
	targets := k.replyTargetsForTurn(now, turn)
	tools := []map[string]any{replyToolDefinition(targets), queryToolDefinition(), recallToolDefinition(), chatToolDefinition()}
	if k.BodyMode() == BodyModeActive {
		tools = append(tools, bodyToolDefinition(k.ActiveBodyActions()))
		if details := k.activeLive2DDetails(); len(details.Switches) > 0 {
			tools = append(tools, bodyDetailToolDefinition(details.Switches))
		}
	}
	for _, target := range k.moduleWindowTargets() {
		tools = append(tools, moduleWindowToolDefinition(target))
	}
	return tools
}

// runRecallTool submits the question into the recall window. Like query, the
// result is recorded into the information hub and is visible from the next
// turn; there is no second model call in this turn.
func (k *Kernel) runRecallTool(call chatFunctionCall, now time.Time) error {
	var args struct {
		Question string `json:"question"`
	}
	if err := decodeToolCallArgs(call.Arguments, &args); err != nil {
		return fmt.Errorf("回忆工具参数无效：%w", err)
	}
	question := strings.TrimSpace(args.Question)
	if question == "" {
		return errors.New("回忆工具缺少 question")
	}
	if _, err := k.DispatchWindow(RecallFunctionWindow(), WindowMessage{Text: question}, now); err != nil {
		return fmt.Errorf("回忆窗口执行失败：%w", err)
	}
	return nil
}

// applyBodyConditionToPrompt prepares an active-mode turn through the prompt
// layer's own helper: the default self-narration ban is lifted and the [身体]
// condition prompt is inserted before the closing sentence. Auto mode leaves
// the prompt (and its ban) unchanged.
func (k *Kernel) applyBodyConditionToPrompt(p *Prompt) {
	if p == nil || k.BodyMode() != BodyModeActive {
		return
	}
	*p = p.WithActiveBody(k.BodyConditionPrompt())
}

// decodeToolCallArgs parses the JSON object carried in tool_call arguments.
func decodeToolCallArgs(raw string, dst any) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return errors.New("参数为空")
	}
	if err := json.Unmarshal([]byte(raw), dst); err != nil {
		return fmt.Errorf("参数不是合法 JSON：%w", err)
	}
	return nil
}

// runQueryTool dispatches the query question into the existing query window.
// DispatchWindow records [查询][我] and [查询][结果]; nothing is parsed from the
// chat prose and no second model call is made.
func (k *Kernel) runQueryTool(call chatFunctionCall, now time.Time) error {
	var args struct {
		Question string `json:"question"`
	}
	if err := decodeToolCallArgs(call.Arguments, &args); err != nil {
		return fmt.Errorf("查询工具参数无效：%w", err)
	}
	question := strings.TrimSpace(args.Question)
	if question == "" {
		return errors.New("查询工具缺少 question")
	}
	if _, err := k.DispatchWindow(QueryWindow(), WindowMessage{Text: question}, now); err != nil {
		return fmt.Errorf("查询窗口执行失败：%w", err)
	}
	return nil
}

// runBodyTool invokes the body-mode action resolver, then records the agent's
// target action as [身体][我] in the information hub. The actual shape event is
// still written later by the renderer's BodyReport.
func (k *Kernel) runBodyTool(call chatFunctionCall, now time.Time) error {
	var args struct {
		Action string `json:"action"`
		At     string `json:"at"`
	}
	if err := decodeToolCallArgs(call.Arguments, &args); err != nil {
		return fmt.Errorf("身体工具参数无效：%w", err)
	}
	return k.deliverBodyReply(args.Action, "body-tool", now, args.At)
}

// runBodyDetailTool 执行主动机的 body_detail：按作者标签解析成内部开关/选项，
// 再沿现有 body:command 事件交给立绘页写状态（页面调用 SetLive2DSwitch 落盘并广播）。
// 不写记忆、不占动作槽；只做显式 set，不做 toggle/read-then-write。
func (k *Kernel) runBodyDetailTool(call chatFunctionCall, now time.Time) error {
	_ = now
	var args struct {
		Detail string `json:"detail"`
		State  string `json:"state"`
	}
	if err := decodeToolCallArgs(call.Arguments, &args); err != nil {
		return fmt.Errorf("细节工具参数无效：%w", err)
	}
	if k.BodyMode() != BodyModeActive {
		return errors.New("当前不是主动机，不能改外观细节")
	}
	details := k.activeLive2DDetails()
	if !details.Available || len(details.Switches) == 0 {
		return errors.New("当前模型没有可用的细节开关")
	}
	sw, opt, err := resolveLive2DDetailSelection(details.Switches, args.Detail, args.State)
	if err != nil {
		return err
	}
	if ok, reason := k.DispatchBodyCommand(BodyCommand{
		Kind: "detail", ID: sw.ID, Value: opt.ID, Source: "detail-tool",
	}); !ok {
		if reason == "" {
			reason = "渲染器未连接"
		}
		return errors.New("细节开关执行失败：" + reason)
	}
	return nil
}

// deliverBodyReply is the shared [身体] reply handler (old body tool and the
// generic reply tool both route here). Only active mode accepts target actions.
func (k *Kernel) deliverBodyReply(action, source string, now time.Time, at ...string) error {
	action = strings.TrimSpace(action)
	if action == "" {
		return errors.New("身体回复缺少动作名")
	}
	if k.BodyMode() != BodyModeActive {
		return errors.New("当前不是主动机，不能回复 [身体]")
	}
	cue := ""
	if len(at) > 0 {
		cue = strings.TrimSpace(at[0])
	}
	if _, err := k.RunBodyActionWithCue(action, cue); err != nil {
		return fmt.Errorf("身体动作执行失败：%w", err)
	}
	id, ok := k.recordAgentOutbound(HubEvent{
		Function: FuncBody, Text: action,
		Intent: IntentReply, Knowledge: KnowledgeInteroception, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: source,
	}, now)
	if !ok || id == "" {
		return errors.New("写 [身体] 信息统筹失败")
	}
	return nil
}

// runAgentToolCalls executes every tool call in order. Errors from one call do
// not stop later calls; the first error is returned for callers to report when
// no tool executed and no prose was produced. There is no automatic second
// model call after tool execution.
func (k *Kernel) runAgentToolCalls(calls []chatFunctionCall, now time.Time) (agentToolOutcome, error) {
	return k.runAgentToolCallsForTurn(agentTurnContext{}, calls, now)
}

// runAgentToolCallsForTurn executes every tool call in order. The generic
// reply tool is routed through each target window's own handler; the existing
// function tools remain as migration-period compatibility.
func (k *Kernel) runAgentToolCallsForTurn(turn agentTurnContext, calls []chatFunctionCall, now time.Time) (agentToolOutcome, error) {
	var out agentToolOutcome
	var firstErr error
	for _, call := range calls {
		switch strings.TrimSpace(call.Name) {
		case toolNameQuery:
			if err := k.runQueryTool(call, now); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			out.QueryCalls++
		case toolNameBody:
			if err := k.runBodyTool(call, now); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			out.BodyCalls++
		case toolNameBodyDetail:
			if err := k.runBodyDetailTool(call, now); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			out.DetailCalls++
		case toolNameRecall:
			if err := k.runRecallTool(call, now); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			out.RecallCalls++
		case toolNameChat:
			if err := k.runChatTool(call, now); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			out.ChatCalls++
		case toolNameReply:
			if err := k.runReplyTool(turn, &out, call, now); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			out.ReplyCalls++
		default:
			if strings.HasPrefix(strings.TrimSpace(call.Name), "window_") {
				if err := k.runWindowTool(turn, &out, call, now); err != nil {
					if firstErr == nil {
						firstErr = err
					}
					continue
				}
				out.WindowCalls++
				continue
			}
			if firstErr == nil {
				firstErr = fmt.Errorf("未知工具：%s", strings.TrimSpace(call.Name))
			}
		}
	}
	return out, firstErr
}
