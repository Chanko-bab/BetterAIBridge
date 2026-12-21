package main

import (
	"regexp"
	"strings"
	"time"
)

// Query is an ordinary information-hub function: the agent's request is one
// [查询][我] event and the capability's answer is one [查询][结果] event at the
// same position. There is no hidden second model call. The prompt does not ask
// the model to write a function prefix; the old query markers remain readable
// and the semantic control words [查询]… / [查询]停用 are recognised here.
//
// 旧协议兼容：〔查询：对象 X〕、〔查询：功能 启动器|模组:Y〕、〔关系网：X〕。
// 新语义：正文中的 [查询]<问题> 或 [查询]停用。

var (
	queryDismissToken = regexp.MustCompile(`[\[【]\s*查询\s*[\]】]\s*停用|[〔\[]\s*查询\s*[：:]\s*停用\s*[〕\]]`)
	queryBracketToken = regexp.MustCompile(`[\[【]\s*查询\s*[\]】]`)
)

type queryIntent struct {
	Kind     string // object / objects / function / modules / unknown / dismiss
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

// parseQueryIntent recognises a functional query reply. It returns the text
// that remains visible to the user (if the model mixed ordinary words with a
// query) and whether this was a functional call.
func parseQueryIntent(reply string) (queryIntent, string, bool) {
	if loc := queryDismissToken.FindStringIndex(reply); loc != nil {
		cleaned := strings.TrimSpace(reply[:loc[0]] + reply[loc[1]:])
		return queryIntent{Kind: "dismiss"}, cleaned, true
	}
	if loc := queryBracketToken.FindStringIndex(reply); loc != nil {
		content := strings.TrimSpace(reply[loc[1]:])
		cleaned := strings.TrimSpace(reply[:loc[0]])
		if content == "" {
			return queryIntent{}, reply, false
		}
		qi := classifyQueryQuestion(content)
		qi.Question = content
		return qi, cleaned, true
	}
	if req, cleaned, ok := ExtractQuery(reply); ok {
		return intentFromLegacyQuery(req), cleaned, true
	}
	return queryIntent{}, reply, false
}

func intentFromLegacyQuery(req QueryRequest) queryIntent {
	switch req.Kind {
	case "object":
		return queryIntent{Kind: "object", Target: req.Target, Question: "对象 " + req.Target, Legacy: true}
	case "function":
		scope := strings.TrimSpace(req.Scope)
		if scope == "" {
			scope = "启动器"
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
	return queryIntent{Kind: "unknown"}
}

func (k *Kernel) executeQueryIntent(qi queryIntent) queryOutcome {
	st := &Store{Root: k.dataRoot}
	switch qi.Kind {
	case "objects":
		text, ok := st.QueryObjects(k.slug)
		if !ok || strings.TrimSpace(text) == "" {
			text = relationMissLine
		}
		return queryOutcome{Text: text, Found: ok}
	case "modules":
		text, ok := st.QueryModules(k.slug)
		if !ok || strings.TrimSpace(text) == "" {
			text = functionMissLine
		}
		return queryOutcome{Text: text, Found: ok}
	case "function":
		var text string
		var ok bool
		if qi.Legacy && strings.TrimSpace(qi.Scope) != "" && qi.Scope != "全部" {
			text, ok = st.QueryFunctions(k.slug, qi.Scope)
			if !ok || strings.TrimSpace(text) == "" {
				text = functionMissLine
			}
		} else {
			text, ok = st.QueryAllFunctions(k.slug)
			if !ok || strings.TrimSpace(text) == "" {
				text = functionMissLine
			}
		}
		return queryOutcome{Text: text, Found: ok}
	case "object":
		text, ok := st.QueryRelation(k.slug, qi.Target)
		canonical, pending := st.RelationTargetIdentity(k.slug, qi.Target)
		if !ok || strings.TrimSpace(text) == "" {
			text = relationMissLine
		}
		return queryOutcome{Text: text, Found: ok, Target: canonical, Pending: pending}
	default:
		return queryOutcome{Text: functionMissLine, Found: false}
	}
}

func trimCommandRemainder(s string) string {
	s = strings.TrimSpace(s)
	s = strings.Trim(s, "。．.!！,，;；:：、 \t\r\n")
	return strings.TrimSpace(s)
}

func queryStamp(now time.Time) string {
	if now.IsZero() {
		now = time.Now()
	}
	return now.Format("2006-01-02 15:04")
}

// handleFunctionalReply is the single kernel hook for a functional call found
// in a model reply. It handles only query semantics for now; other functions
// keep their existing paths. It records the request when received and the
// capability result when produced (never one merged line).
func (k *Kernel) handleFunctionalReply(reply string, now time.Time) (string, bool) {
	qi, cleaned, ok := parseQueryIntent(reply)
	if !ok {
		return reply, false
	}
	stamp := queryStamp(now)
	if qi.Kind == "dismiss" {
		cleaned = trimCommandRemainder(cleaned)
		id, _ := k.recordAgentOutbound(HubEvent{
			Function: FuncTool, Text: "停用",
			Intent: IntentReply, Knowledge: KnowledgeInteroception, Importance: 1,
			Visibility: VisibilityAgent, Memory: MemorySkip, Source: "query-dismiss",
			QueryKind: "dismiss", GrayOnAdmit: GrayReasonCommand,
		}, now)
		if id != "" && k.info != nil {
			k.info.DismissPrevious()
		}
		return cleaned, true
	}

	rawTarget := strings.TrimSpace(qi.Target)
	reqID, _ := k.recordAgentOutbound(HubEvent{
		Function: FuncTool, Text: qi.Question,
		Intent: IntentReply, Knowledge: KnowledgeInteroception, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "query-tool",
		QueryKind: qi.Kind, QueryTarget: rawTarget,
	}, now)
	out := k.executeQueryIntent(qi)
	body := strings.TrimRight(strings.TrimSpace(out.Text), "\n")
	if body == "" {
		body = functionMissLine
	}
	resultText := body + "\n" + QueryDismissHint
	result := HubEvent{
		At: stamp, Function: FuncTool, Actor: ActorResult, Text: resultText,
		Intent: IntentHint, Knowledge: KnowledgeObserved, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "query-result",
		QueryKind: qi.Kind, QueryTarget: out.Target, QueryPending: out.Pending,
	}
	if reqID != "" {
		result.References = []string{reqID}
	}
	k.recordRef(result)
	return cleaned, true
}
