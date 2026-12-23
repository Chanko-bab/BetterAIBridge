package main

import (
	"fmt"
	"strings"
	"time"
)

// 功能=窗口。一个 FunctionWindow 是一个来源位置（模组 + 功能）；智能体在哪个
// 窗口发出的消息，就归到哪个 [模组][功能] 位置，由系统生成行头。正文不写
// [对话]/[查询]/[身体] 等标签，也不靠正文里的标签选择功能。
//
// 当前接线范围：查询窗口（本地/查询）。DispatchWindow 是结构化窗口入口：
// 调用方（以后的模型窗口选择层 / 工具调用层 / 测试）明确传入窗口与消息；
// 正文只是该窗口里的内容。对话仍走 Chat/回复会话；别的窗口尚无执行器时
// 明确返回“未接线”，不偷偷按正文猜功能，也不写假记录。
//
// 旧历史兼容：ExtractQuery / legacyQueryIntentFromReply 只给旧行和旧测试读取，
// 不会被 Chat 或 DispatchWindow 调用，因此普通对话里出现 [查询]… 只是聊天文字。

// FunctionWindow identifies one agent function window: the source position
// that owns every message sent in it. Module is the first slot of [模组];
// local builtins use 本地. Empty Module means local.
type FunctionWindow struct {
	Module   string `json:"module,omitempty"`
	Function string `json:"function"`
}

// LocalFunctionWindow returns the local window for a builtin function.
func LocalFunctionWindow(function string) FunctionWindow {
	return FunctionWindow{Module: LocalModuleName, Function: function}
}

// QueryWindow is the agent's own query function window. The agent talks here
// to ask its own memory/function catalog; this is not a user-role action and
// does not imply a "user asks → query → answers user" sequence.
func QueryWindow() FunctionWindow {
	return LocalFunctionWindow(FuncTool)
}

// QueryCall is an optional structured query instruction. Supplying Kind/Target/
// Scope lets the caller avoid encoding the query type in prose; Question is the
// body recorded on the [查询][我] line. Action is "ask" (default) or "dismiss".
type QueryCall struct {
	Action   string `json:"action,omitempty"`
	Kind     string `json:"kind,omitempty"` // object / objects / function / modules / unknown
	Scope    string `json:"scope,omitempty"`
	Target   string `json:"target,omitempty"`
	Question string `json:"question,omitempty"`
}

// WindowMessage is one message the agent sends into a function window. The
// window (not Text) decides [模组][功能]; Text is the plain message body.
// For the query window, bare Text "停用" is the dismiss command; any other Text
// is the query question. The old [查询]… prefix is NOT recognised here.
type WindowMessage struct {
	Text  string     `json:"text,omitempty"`
	Query *QueryCall `json:"query,omitempty"`
}

// WindowDispatchResult reports what one window dispatch recorded/executed.
type WindowDispatchResult struct {
	Window      FunctionWindow `json:"window"`
	Action      string         `json:"action"` // query | dismiss
	Recorded    []string       `json:"recorded,omitempty"`
	ResultID    string         `json:"resultId,omitempty"`
	DismissedID string         `json:"dismissedId,omitempty"`
}

type queryIntent struct {
	Kind     string // object / objects / function / modules / unknown
	Scope    string
	Target   string
	Question string
	Legacy   bool
}

type queryOutcome struct {
	Text    string
	Found   bool
	Target  string
	Pending bool
}

// DispatchWindow routes one agent message to a function window. The function
// position is supplied structurally by the caller and validated against the
// function catalog (replyable/callable capability); it is never parsed from
// the message text. Only the query window has a wired executor in this slice.
func (k *Kernel) DispatchWindow(window FunctionWindow, msg WindowMessage, now time.Time) (WindowDispatchResult, error) {
	res := WindowDispatchResult{Window: window}
	if k == nil {
		return res, fmt.Errorf("内核未就绪")
	}
	module := infoModuleName(window.Module)
	function := displayFunction(strings.TrimSpace(window.Function))
	window.Module, window.Function = module, function
	res.Window = window
	if function == "" {
		return res, fmt.Errorf("功能窗口缺少功能")
	}
	spec, ok := functionSpecFor(function)
	if !ok {
		return res, fmt.Errorf("未知功能窗口：%s/%s", module, function)
	}
	if !windowCapable(spec) {
		return res, fmt.Errorf("功能窗口不可回复或调用：%s", function)
	}
	if module != LocalModuleName {
		return res, fmt.Errorf("模组功能窗口尚未接线：%s/%s", module, function)
	}
	switch function {
	case FuncTool:
		return k.dispatchQueryWindow(msg, now)
	case FuncRecall:
		return k.dispatchRecallWindow(msg, now)
	default:
		return res, fmt.Errorf("功能窗口已登记但还没有执行器：%s", function)
	}
}

func windowCapable(spec FunctionSpec) bool {
	for _, c := range spec.Capabilities {
		if c == CapReplyable || c == CapCallable {
			return true
		}
	}
	return false
}

// isDismissWord is the whole message in the query window. It is not a prefix:
// "停用" / "停用。" / " 停用 " dismiss; "[查询]停用" and "请停用" do not.
func isDismissWord(text string) bool {
	s := strings.TrimSpace(text)
	s = strings.Trim(s, "。．.!！")
	return s == "停用"
}

func (k *Kernel) dispatchQueryWindow(msg WindowMessage, now time.Time) (WindowDispatchResult, error) {
	res := WindowDispatchResult{Window: QueryWindow(), Action: "query"}
	action := "query"
	if msg.Query != nil {
		switch strings.TrimSpace(msg.Query.Action) {
		case "", "ask", "query":
			action = "query"
		case "dismiss", "stop":
			action = "dismiss"
		default:
			return res, fmt.Errorf("未知查询动作：%s", msg.Query.Action)
		}
	} else if isDismissWord(msg.Text) {
		action = "dismiss"
	}

	if action == "dismiss" {
		res.Action = "dismiss"
		// 停用命令也是智能体在查询窗口发出的功能回复：先按统一出站记录，
		// 但它不可见（Admit 直接以灰态落日志，不进入活动上下文）。
		id, ok := k.recordAgentOutbound(HubEvent{
			Function: FuncTool, Text: "停用",
			Intent: IntentReply, Knowledge: KnowledgeInteroception, Importance: 1,
			Visibility: VisibilityAgent, Memory: MemorySkip, Source: "query-window",
			QueryKind: "dismiss", GrayOnAdmit: GrayReasonCommand,
		}, now)
		if !ok {
			return res, fmt.Errorf("写停用命令失败")
		}
		res.Recorded = append(res.Recorded, id)
		if k.info != nil {
			if tid, dismissed := k.info.DismissPrevious(); dismissed {
				res.DismissedID = tid
			}
		}
		return res, nil
	}

	qi, err := intentFromWindowQuery(msg)
	if err != nil {
		return res, err
	}
	// 两步查询的自然问法：分类器判不了时，若文本精确命中某对象（或「查一下X」这类），
	// 按对象详情处理；不命中不抢其它查询类型。
	if qi.Kind == "unknown" {
		if target, _, ok := (&Store{Root: k.dataRoot}).ResolveRelationQuestion(k.slug, qi.Question); ok {
			qi.Kind = "object"
			qi.Target = target
		}
	}
	reqID, ok := k.recordAgentOutbound(HubEvent{
		Function: FuncTool, Text: qi.Question,
		Intent: IntentReply, Knowledge: KnowledgeInteroception, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "query-window",
		QueryKind: qi.Kind, QueryTarget: strings.TrimSpace(qi.Target),
	}, now)
	if !ok {
		return res, fmt.Errorf("写查询请求失败")
	}
	res.Recorded = append(res.Recorded, reqID)

	out := k.executeQueryIntent(qi)
	body := strings.TrimRight(strings.TrimSpace(out.Text), "\n")
	if body == "" {
		body = functionMissLine
	}
	resultText := body + "\n" + QueryDismissHint
	result := HubEvent{
		At: queryStamp(now), Function: FuncTool, Actor: ActorResult, Text: resultText,
		Intent: IntentHint, Knowledge: KnowledgeObserved, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "query-result",
		QueryKind: qi.Kind, QueryTarget: out.Target, QueryPending: out.Pending,
	}
	if reqID != "" {
		result.References = []string{reqID}
	}
	if rid, hubOK, _ := k.recordRef(result); hubOK {
		res.Recorded = append(res.Recorded, rid)
		res.ResultID = rid
	}
	return res, nil
}

// intentFromWindowQuery turns a window message into a query intent. Structured
// QueryCall fields win; otherwise the question text inside the query window is
// classified (this is question parsing, not function routing).
func intentFromWindowQuery(msg WindowMessage) (queryIntent, error) {
	text := strings.TrimSpace(msg.Text)
	if msg.Query != nil {
		call := msg.Query
		if q := strings.TrimSpace(call.Question); q != "" {
			text = q
		}
		qi := queryIntent{
			Kind: strings.TrimSpace(call.Kind), Scope: strings.TrimSpace(call.Scope),
			Target: strings.TrimSpace(call.Target), Question: strings.TrimSpace(call.Question),
		}
		if qi.Kind == "" {
			if qi.Target != "" && text == "" {
				qi.Kind = "object"
			} else if text != "" {
				qi = classifyQueryQuestion(text)
			} else {
				return queryIntent{}, fmt.Errorf("查询内容为空")
			}
		}
		if qi.Question == "" {
			qi.Question = text
		}
		return finishQueryIntent(qi, text)
	}
	if text == "" {
		return queryIntent{}, fmt.Errorf("查询内容为空")
	}
	qi := classifyQueryQuestion(text)
	qi.Question = text
	return finishQueryIntent(qi, text)
}

func finishQueryIntent(qi queryIntent, text string) (queryIntent, error) {
	switch qi.Kind {
	case "object":
		if strings.TrimSpace(qi.Target) == "" && text != "" {
			if derived := classifyQueryQuestion(text); derived.Kind == "object" {
				qi.Target = derived.Target
			}
		}
		if strings.TrimSpace(qi.Target) == "" {
			return queryIntent{}, fmt.Errorf("对象查询缺少对象")
		}
	case "objects", "modules", "unknown":
	case "function":
		if strings.TrimSpace(qi.Scope) == "" {
			qi.Scope = "全部"
		}
	default:
		return queryIntent{}, fmt.Errorf("未知查询类型：%s", qi.Kind)
	}
	if strings.TrimSpace(qi.Question) == "" {
		qi.Question = questionForIntent(qi)
	}
	return qi, nil
}

func questionForIntent(qi queryIntent) string {
	switch qi.Kind {
	case "object":
		return "对象 " + strings.TrimSpace(qi.Target)
	case "objects":
		return "对象有哪些"
	case "modules":
		return "我的模组有哪些"
	case "function":
		if s := strings.TrimSpace(qi.Scope); s != "" && s != "全部" {
			return "功能 " + s
		}
		return "我的功能有哪些"
	default:
		return "查询"
	}
}

// legacyQueryIntentFromReply parses the pre-window query markers from old data.
// It is a read/migration adapter only: Chat and DispatchWindow never call it,
// and the markers are not the new protocol.
func legacyQueryIntentFromReply(reply string) (queryIntent, string, bool) {
	req, cleaned, ok := ExtractQuery(reply)
	if !ok {
		return queryIntent{}, reply, false
	}
	return intentFromLegacyQuery(req), cleaned, true
}

func intentFromLegacyQuery(req QueryRequest) queryIntent {
	switch req.Kind {
	case "object":
		return queryIntent{Kind: "object", Target: req.Target, Question: "对象 " + req.Target, Legacy: true}
	case "function":
		scope := strings.TrimSpace(req.Scope)
		if scope == "" || scope == "启动器" {
			// 旧称兼容：历史对话/旧提示词里可能仍写“启动器”。
			scope = "BAB"
		}
		q := "功能 " + scope
		if strings.TrimSpace(req.Target) != "" {
			q += " " + strings.TrimSpace(req.Target)
		}
		return queryIntent{Kind: "function", Scope: scope, Target: req.Target, Question: q, Legacy: true}
	}
	return queryIntent{Kind: "unknown", Question: strings.TrimSpace(req.Target)}
}

func queryListCue(s string) bool {
	for _, cue := range []string{"有哪些", "有什么", "列出", "所有", "列表", "可用", "我的"} {
		if strings.Contains(s, cue) {
			return true
		}
	}
	return false
}

// classifyQueryQuestion classifies the question inside the query window. It
// never selects the function window; that is already 查询. It only decides
// which read-only query the query capability should perform.
func classifyQueryQuestion(content string) queryIntent {
	q := strings.TrimSpace(content)
	trimLead := func(rest string) string {
		rest = strings.TrimSpace(rest)
		for {
			before := rest
			rest = strings.TrimSpace(strings.TrimLeft(rest, "：:，, \t"))
			for _, p := range []string{"查询一下", "查询", "查看", "查一下", "看看"} {
				if strings.HasPrefix(rest, p) {
					rest = strings.TrimSpace(strings.TrimPrefix(rest, p))
				}
			}
			if rest == before {
				return rest
			}
		}
	}
	if strings.HasPrefix(q, "对象") || strings.HasPrefix(q, "关系网") {
		rest := q
		for _, p := range []string{"对象查询", "关系网", "对象"} {
			if strings.HasPrefix(rest, p) {
				rest = trimLead(rest[len(p):])
				break
			}
		}
		if rest == "" || strings.Contains(rest, "有哪些") || strings.Contains(rest, "所有") || strings.Contains(rest, "列出") || rest == "列表" {
			return queryIntent{Kind: "objects"}
		}
		return queryIntent{Kind: "object", Target: rest}
	}
	if strings.Contains(q, "模组") || strings.Contains(q, "拓展项目") {
		return queryIntent{Kind: "modules"}
	}
	if strings.Contains(q, "功能") {
		return queryIntent{Kind: "function", Scope: "全部"}
	}
	if strings.Contains(q, "对象") && queryListCue(q) {
		return queryIntent{Kind: "objects"}
	}
	// 关系网两步查询的自然问法（先名单，再详情）。
	if relationListQuestion(q) {
		return queryIntent{Kind: "objects"}
	}
	if target, ok := relationDetailQuestion(q); ok {
		return queryIntent{Kind: "object", Target: target}
	}
	return queryIntent{Kind: "unknown"}
}

// relationListQuestion 识别「我认识谁 / 我认识哪些人 / 对象名单」这类第一步问法。
func relationListQuestion(q string) bool {
	q = strings.TrimSpace(q)
	if !strings.Contains(q, "认识") && !strings.Contains(q, "对象名单") {
		return false
	}
	for _, cue := range []string{"哪些", "谁", "名单", "列表", "所有", "全部", "都有"} {
		if strings.Contains(q, cue) {
			return true
		}
	}
	return false
}

// relationDetailQuestion 识别「我对X的了解」这类第二步问法（X 是否命中对象由执行层判断）。
func relationDetailQuestion(q string) (string, bool) {
	q = strings.TrimSpace(q)
	if !strings.HasPrefix(q, "我对") {
		return "", false
	}
	rest := strings.TrimSpace(strings.TrimPrefix(q, "我对"))
	rest = strings.TrimSpace(strings.TrimSuffix(rest, "的了解"))
	rest = strings.Trim(rest, " \t「」『』\"'“”‘’")
	if rest == "" {
		return "", false
	}
	return rest, true
}

func (k *Kernel) executeQueryIntent(qi queryIntent) queryOutcome {
	st := &Store{Root: k.dataRoot}
	switch qi.Kind {
	case "objects":
		text, ok := st.QueryObjects(k.slug)
		if !ok || strings.TrimSpace(text) == "" {
			text = relationMissLine
		}
		return queryOutcome{Text: text, Found: ok, Target: "objects"}
	case "modules":
		text, ok := st.QueryModules(k.slug)
		if !ok || strings.TrimSpace(text) == "" {
			text = functionMissLine
		}
		return queryOutcome{Text: text, Found: ok, Target: "modules"}
	case "function":
		scope := strings.TrimSpace(qi.Scope)
		var text string
		var ok bool
		if scope != "" && scope != "全部" {
			text, ok = st.QueryFunctions(k.slug, scope)
		} else {
			text, ok = st.QueryAllFunctions(k.slug)
			if scope == "" {
				scope = "全部"
			}
		}
		if !ok || strings.TrimSpace(text) == "" {
			text = functionMissLine
		}
		return queryOutcome{Text: text, Found: ok, Target: "functions:" + scope}
	case "object":
		text, ok := st.QueryRelation(k.slug, qi.Target)
		canonical, pending := st.RelationTargetIdentity(k.slug, qi.Target)
		if !ok || strings.TrimSpace(text) == "" {
			text = relationMissLine
		}
		return queryOutcome{Text: text, Found: ok, Target: canonical, Pending: pending}
	default:
		key := strings.TrimSpace(qi.Question)
		if key == "" {
			key = "unknown"
		}
		return queryOutcome{Text: functionMissLine, Found: false, Target: "unknown:" + key}
	}
}

func queryStamp(now time.Time) string {
	if now.IsZero() {
		now = time.Now()
	}
	return now.Format("2006-01-02 15:04")
}
