package main

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// 每个可回复 [功能] 窗口的稳定路由 ID。模型只写这些 ID，系统按 ID 找窗口；
// 显示名可以改（场景名/模组名/回忆→其他），ID 不随之改变。
const (
	replyTargetChat     = "local:chat"
	replyTargetQuery    = "local:query"
	replyTargetRecall   = "local:recall"
	replyTargetBody     = "local:body"
	replyTargetPresence = "local:presence"
	replyTargetEmotion  = "local:emotion"

	toolNameReply = "reply"
)

// triggerKind* 是事件为什么叫起这一轮的语义标签，只用于优先级/提示词。
const (
	triggerKindDialogue     = "dialogue"
	triggerKindQueryResult  = "query-result"
	triggerKindRecallResult = "recall-result"
	triggerKindPresence     = "presence"
	triggerKindEmotion      = "emotion"
	triggerKindModule       = "module"
)

// agentTurnContext 是一次模型调用所处的回合位置。CurrentTargetID 指向本次
// “当前窗口”（本地 [对话] 或模组回复端点正在处理的窗口）：向它发 reply 时
// 不立即分发，而是由外层回合作为本轮正文/模组回传处理，保留既有回执/引用
// 语义；其它目标立即走各自的功能处理器。
type agentTurnContext struct {
	LocalChat       bool
	CurrentTargetID string
	Causes          []turnTrigger
	Depth           int
}

// replyTarget 是一个可回复的功能窗口（或本轮触发源，用于展示）。
type replyTarget struct {
	ID             string
	Kind           string // chat / query / recall / body / module
	Label          string // 如 [对话]、模组「…」的「…」
	Function       string // 本地功能显示名；模组为窗口名
	Module         *moduleWindowTarget
	Priority       int
	PriorityText   string
	Cause          bool
	LastTriggerSeq uint64
	LastTriggerAt  time.Time
}

// localReplyTargetID maps a builtin function to its stable reply/trigger ID.
func localReplyTargetID(function string) string {
	switch displayFunction(function) {
	case FuncChat:
		return replyTargetChat
	case FuncTool:
		return replyTargetQuery
	case FuncRecall:
		return replyTargetRecall
	case FuncBody:
		return replyTargetBody
	case FuncPresence:
		return replyTargetPresence
	case FuncEmotion:
		return replyTargetEmotion
	default:
		return "local:" + displayFunction(function)
	}
}

func localTargetLabel(function string) string {
	return "[" + displayFunction(function) + "]"
}

func moduleReplyTargetID(moduleID, instanceID string) string {
	return "mod:" + strings.TrimSpace(moduleID) + ":" + strings.TrimSpace(instanceID)
}

func moduleTargetLabel(t moduleWindowTarget) string {
	name := strings.TrimSpace(t.ModuleName)
	if name == "" {
		name = strings.TrimSpace(t.ModuleID)
	}
	win := strings.TrimSpace(t.Window)
	if win == "" {
		win = strings.TrimSpace(t.InstanceID)
	}
	return "模组「" + name + "」的「" + win + "」"
}

func localFunctionIsReplyable(function string) bool {
	spec, ok := functionSpecFor(displayFunction(function))
	if !ok {
		return false
	}
	for _, c := range spec.Capabilities {
		if c == CapReplyable {
			return true
		}
	}
	return false
}

// replyTargetsForTurn builds the full roster of currently replyable function
// windows (local builtins by their declared capability + conditional [身体]
// in active mode + replyable module windows), sorted by the adopted priority:
//
//	本轮触发源（可回复者）最高 → 其余按最近一次外部触发时间从近到远 →
//	从未触发过的最后。
//
// The roster always lists every replyable window, not only this call's causes.
func (k *Kernel) replyTargetsForTurn(now time.Time, turn agentTurnContext) []replyTarget {
	var out []replyTarget
	addLocal := func(fn, kind string, force bool) {
		if !force && !localFunctionIsReplyable(fn) {
			return
		}
		out = append(out, replyTarget{
			ID:       localReplyTargetID(fn),
			Kind:     kind,
			Label:    localTargetLabel(fn),
			Function: displayFunction(fn),
		})
	}
	// 本地可回复窗口以 hub.go 的能力声明为准；[身体] 是条件回复功能：
	// 自动机不在清单里，主动机才进入（即使它的静态能力是 hint_only）。
	addLocal(FuncChat, "chat", false)
	addLocal(FuncTool, "query", false)
	addLocal(FuncRecall, "recall", false)
	if k.BodyMode() == BodyModeActive {
		addLocal(FuncBody, "body", true)
	}
	for _, mt := range k.moduleWindowTargets() {
		m := mt
		out = append(out, replyTarget{
			ID:       moduleReplyTargetID(m.ModuleID, m.InstanceID),
			Kind:     "module",
			Label:    moduleTargetLabel(m),
			Function: m.Window,
			Module:   &m,
		})
	}

	causeOrder := map[string]int{}
	var causeLabels []string
	seenCauseLabel := map[string]bool{}
	replyable := map[string]bool{}
	for _, t := range out {
		replyable[t.ID] = true
	}
	for _, c := range turn.Causes {
		if _, ok := causeOrder[c.TargetID]; !ok {
			causeOrder[c.TargetID] = len(causeOrder)
		}
		label := strings.TrimSpace(c.Label)
		if label == "" {
			label = c.TargetID
		}
		if !replyable[c.TargetID] {
			label += "（不可回复）"
		}
		if !seenCauseLabel[label] {
			seenCauseLabel[label] = true
			causeLabels = append(causeLabels, label)
		}
	}
	for i := range out {
		out[i].LastTriggerSeq, out[i].LastTriggerAt = k.triggerHistoryFor(out[i].ID)
		_, out[i].Cause = causeOrder[out[i].ID]
	}
	// Stable sort: cause group first (cause arrival order), then last trigger
	// recency descending; ties keep catalog order, never-triggered last.
	sort.SliceStable(out, func(i, j int) bool {
		ci, iCause := causeOrder[out[i].ID]
		cj, jCause := causeOrder[out[j].ID]
		if iCause != jCause {
			return iCause
		}
		if iCause {
			return ci < cj
		}
		if out[i].LastTriggerSeq != out[j].LastTriggerSeq {
			return out[i].LastTriggerSeq > out[j].LastTriggerSeq
		}
		return false
	})
	triggeredOrdinal := 0
	for i := range out {
		out[i].Priority = i + 1
		if out[i].Cause {
			out[i].PriorityText = "本轮触发（最高）"
			continue
		}
		if out[i].LastTriggerSeq == 0 {
			out[i].PriorityText = "从未触发"
			continue
		}
		triggeredOrdinal++
		label := "上一次触发"
		switch {
		case triggeredOrdinal == 2:
			label = "上上次触发"
		case triggeredOrdinal > 2:
			label = "更早触发"
		}
		out[i].PriorityText = fmt.Sprintf("%s（#%d，%s）", label, out[i].LastTriggerSeq, out[i].LastTriggerAt.Format("2006-01-02 15:04"))
	}
	_ = causeLabels
	return out
}

// replyTargetByID looks up a reply target from the current roster. A few
// forgiving aliases cover old function labels; the canonical form stays the
// stable ID shown in the dynamic roster block.
func (k *Kernel) replyTargetByID(id string, now time.Time, turn agentTurnContext) (replyTarget, bool) {
	id = strings.TrimSpace(id)
	alias := map[string]string{
		"[对话]": replyTargetChat, "对话": replyTargetChat, "local:对话": replyTargetChat,
		"[查询]": replyTargetQuery, "查询": replyTargetQuery, "local:查询": replyTargetQuery,
		"[回忆]": replyTargetRecall, "回忆": replyTargetRecall, "回想": replyTargetRecall, "local:回忆": replyTargetRecall,
		"[身体]": replyTargetBody, "身体": replyTargetBody, "local:身体": replyTargetBody,
	}
	if v, ok := alias[id]; ok {
		id = v
	}
	for _, t := range k.replyTargetsForTurn(now, turn) {
		if t.ID == id {
			return t, true
		}
	}
	return replyTarget{}, false
}

func replyTargetIDs(targets []replyTarget) []string {
	out := make([]string, 0, len(targets))
	for _, t := range targets {
		out = append(out, t.ID)
	}
	return out
}

// replyToolDefinition is the single generic reply tool. One model call may
// invoke it several times, for different or the same targets; the function
// window's own handler decides what a reply means (speech, query, recall,
// body target action, module send...).
func replyToolDefinition(targets []replyTarget) map[string]any {
	targetProp := map[string]any{
		"type":        "string",
		"description": "目标功能窗口的稳定 ID，必须取自本轮可回复清单（如 local:chat、local:query、mod:…）。",
	}
	if ids := replyTargetIDs(targets); len(ids) > 0 {
		targetProp["enum"] = ids
	}
	return map[string]any{
		"type": "function",
		"function": map[string]any{
			"name": toolNameReply,
			"description": "向一个可回复的 [功能] 窗口发一条回复或指令。同一轮可以多次调用，向不同或同一功能回多条；不强制回复，也可以谁都不回。" +
				" [对话]=普通说话；[查询]=查询问题或「停用」；[回忆]=回忆请求；[身体]（仅主动机）=目标动作名；模组窗口=发给该窗口。",
			"parameters": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"target": targetProp,
					"text": map[string]any{
						"type":        "string",
						"description": "要发到这个功能窗口的内容；功能不同，含义不同（对话正文 / 查询 / 回忆 / 目标动作 / 模组消息）。",
					},
				},
				"required": []string{"target", "text"},
			},
		},
	}
}

// replyRosterBlock is the dynamic per-turn input (never static system prompt)
// that tells the model every currently replyable window, its stable target ID,
// and the adopted priority order.
func (k *Kernel) replyRosterBlock(now time.Time, turn agentTurnContext) string {
	targets := k.replyTargetsForTurn(now, turn)
	var b strings.Builder
	b.WriteString("\n\n# 本轮可回复的功能窗口（按优先级）\n")
	if len(targets) == 0 {
		b.WriteString("这一轮没有可回复的功能窗口。\n")
	} else {
		b.WriteString("下面是本轮全部可回复的功能窗口，按优先级从高到低排列。需要回复时使用 `reply` 工具，target 必须填括号里的 ID；可以多次调用 reply，向不同或同一功能回多条；也可以谁都不回。\n")
		for _, t := range targets {
			fmt.Fprintf(&b, "%d. %s（target: %s）— %s\n", t.Priority, t.Label, t.ID, t.PriorityText)
		}
	}
	var causes []string
	seen := map[string]bool{}
	replyable := map[string]bool{}
	for _, t := range targets {
		replyable[t.ID] = true
	}
	for _, c := range turn.Causes {
		label := strings.TrimSpace(c.Label)
		if label == "" {
			label = c.TargetID
		}
		key := c.TargetID
		if seen[key] {
			continue
		}
		seen[key] = true
		if !replyable[c.TargetID] {
			label += "（只读，不可回复）"
		}
		causes = append(causes, label)
	}
	if len(causes) > 0 {
		b.WriteString("本轮触发源：" + strings.Join(causes, "、") + "。\n")
	}
	b.WriteString("触发只保证模型被叫起，不强制回复：回谁、回几条、或者不回，都由你决定。")
	if hasDialogueCause(turn.Causes) {
		b.WriteString("本轮触发源包含 [对话]：如果你没有向 [对话] 发任何 reply，就视为选择沉默——不会重试、不会写空回复、不会报错，只会在保姆栏提示。")
	}
	b.WriteString("\n旧工具 query / recall / chat / body / window_* 仍兼容，但新的回复优先用 reply；普通正文只在没有用 reply 时作当前窗口的兼容回退。不要把 target 名字写成正文标签。\n")
	return b.String()
}

func hasDialogueCause(causes []turnTrigger) bool {
	for _, c := range causes {
		if c.Kind == triggerKindDialogue {
			return true
		}
	}
	return false
}

// triggerKindLabel is a short human-readable explanation of why a call woke.
func triggerKindLabel(kind string) string {
	switch kind {
	case triggerKindDialogue:
		return "对话消息"
	case triggerKindQueryResult:
		return "查询结果"
	case triggerKindRecallResult:
		return "回忆结果"
	case triggerKindPresence:
		return "状态变化"
	case triggerKindEmotion:
		return "心情强变"
	case triggerKindModule:
		return "模组消息"
	default:
		return "事件"
	}
}

// runReplyTool executes one generic reply(target, text). The target window's
// kind decides the semantics; a reply to the current window is deferred to the
// outer turn (local [对话] ack flow / module reply return) so existing
// references and module forwarding are preserved.
func (k *Kernel) runReplyTool(turn agentTurnContext, out *agentToolOutcome, call chatFunctionCall, now time.Time) error {
	var args struct {
		Target string `json:"target"`
		Text   string `json:"text"`
	}
	if err := decodeToolCallArgs(call.Arguments, &args); err != nil {
		return fmt.Errorf("reply 工具参数无效：%w", err)
	}
	target, ok := k.replyTargetByID(args.Target, now, turn)
	if !ok {
		return fmt.Errorf("没有这个可回复功能窗口：%q（请用本轮清单里的 target ID）", strings.TrimSpace(args.Target))
	}
	text := strings.TrimSpace(args.Text)
	if text == "" {
		return fmt.Errorf("回复 %s 的内容为空", target.Label)
	}
	switch target.Kind {
	case "chat":
		if turn.LocalChat && turn.CurrentTargetID == target.ID {
			out.ChatReplies = append(out.ChatReplies, text)
			return nil
		}
		return k.deliverLocalChatText(text, "reply-tool", now)
	case "query":
		if _, err := k.DispatchWindow(QueryWindow(), WindowMessage{Text: text}, now); err != nil {
			return fmt.Errorf("[查询] 回复执行失败：%w", err)
		}
		return nil
	case "recall":
		if _, err := k.DispatchWindow(RecallFunctionWindow(), WindowMessage{Text: text}, now); err != nil {
			return fmt.Errorf("[回忆] 回复执行失败：%w", err)
		}
		return nil
	case "body":
		return k.deliverBodyReply(text, "reply-tool", now)
	case "module":
		if target.Module == nil {
			return fmt.Errorf("模组窗口不可用：%s", target.ID)
		}
		if !turn.LocalChat && turn.CurrentTargetID == target.ID {
			out.ModuleReplies = append(out.ModuleReplies, text)
			return nil
		}
		return k.sendModuleWindowMessage(*target.Module, text, now)
	default:
		return fmt.Errorf("这个功能窗口还不支持回复：%s", target.Label)
	}
}
