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
	toolNameQuery  = "query"
	toolNameBody   = "body"
	toolNameRecall = "recall"
	toolNameChat   = "chat"
)

// agentToolOutcome counts which function windows a model turn used. It decides
// the ChatReply mode for tool-only turns.
type agentToolOutcome struct {
	QueryCalls  int
	BodyCalls   int
	RecallCalls int
	WindowCalls int
	ChatCalls   int
}

func (o agentToolOutcome) executed() int {
	return o.QueryCalls + o.BodyCalls + o.RecallCalls + o.WindowCalls + o.ChatCalls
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
	case o.RecallCalls > 0:
		return "tool/recall"
	default:
		return "tool"
	}
}

func queryToolDefinition() map[string]any {
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name": toolNameQuery,
			"description": "在查询窗口中查询自己的信息（可用功能、模组、具体对象等）。" +
				"这里只提交问题；系统会自动执行查询并把请求与结果记回信息统筹，正文不需要写任何功能标签。",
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
	hint := "控制屏幕上的化身做一个目标动作。"
	if len(lines) > 0 {
		hint += "当前可用动作：" + strings.Join(lines, "；") + "。"
	} else {
		hint += "当前没有可用动作，不要调用。"
	}
	actionProp := map[string]any{
		"type":        "string",
		"description": "要做的目标动作（语义名，不是内部形 id）。" + hint,
	}
	if len(ids) > 0 {
		actionProp["enum"] = ids
	}
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name":        toolNameBody,
			"description": hint + "只能在主动机模式使用；系统会校验并让化身执行，同时把这条目标动作记入 [身体] 窗口。",
			"parameters": map[string]any{
				"type":       "object",
				"properties": map[string]any{"action": actionProp},
				"required":   []string{"action"},
			},
		},
	}
}

func recallToolDefinition() map[string]any {
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name": toolNameRecall,
			"description": "在回想窗口中翻更早的记忆（一月内及更早）和记事本里重要的事。" +
				"只在这里提交你想回想什么；系统会把请求与结果记回信息统筹，正文不需要写功能标签。",
			"parameters": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"question": map[string]any{
						"type":        "string",
						"description": "想回想的事，例如：春节一起做了什么？以前答应过我的事。",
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
			"name": toolNameChat,
			"description": "在本地 [对话] 窗口说一句话。用于你正在别的窗口（身体或模块会话窗口）时，主动回到 [对话] 里对用户说话；" +
				"如果你当前本来就在 [对话] 窗口，直接用正文回复即可，不要调用本工具来重复说话。" +
				"调用只把话发到 [对话] 窗口，不会顶替你在当前窗口的正文回复；当前窗口也可以不回。",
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

// agentToolDefs is the OpenAI-compatible tools list for one main-chat call.
// query is always available; body is offered only in active mode.
func (k *Kernel) agentToolDefs() []map[string]any {
	tools := []map[string]any{queryToolDefinition(), recallToolDefinition(), chatToolDefinition()}
	if k.BodyMode() == BodyModeActive {
		tools = append(tools, bodyToolDefinition(k.ActiveBodyActions()))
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
		return fmt.Errorf("回想工具参数无效：%w", err)
	}
	question := strings.TrimSpace(args.Question)
	if question == "" {
		return errors.New("回想工具缺少 question")
	}
	if _, err := k.DispatchWindow(RecallFunctionWindow(), WindowMessage{Text: question}, now); err != nil {
		return fmt.Errorf("回想窗口执行失败：%w", err)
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
	}
	if err := decodeToolCallArgs(call.Arguments, &args); err != nil {
		return fmt.Errorf("身体工具参数无效：%w", err)
	}
	action := strings.TrimSpace(args.Action)
	if action == "" {
		return errors.New("身体工具缺少 action")
	}
	if k.BodyMode() != BodyModeActive {
		return errors.New("当前不是主动机，不能调用身体工具")
	}
	if _, err := k.RunBodyAction(action); err != nil {
		return fmt.Errorf("身体动作执行失败：%w", err)
	}
	id, ok := k.recordAgentOutbound(HubEvent{
		Function: FuncBody, Text: action,
		Intent: IntentReply, Knowledge: KnowledgeInteroception, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "body-tool",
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
		default:
			if strings.HasPrefix(strings.TrimSpace(call.Name), "window_") {
				if err := k.runWindowTool(call, now); err != nil {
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
