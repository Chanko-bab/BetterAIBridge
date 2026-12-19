package main

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// 内置查询工具：模型在回复里写一个标记，启动器查本机记忆 / 功能目录，
// 把结果回灌给模型做第二次回复。只有一次回灌，不递归。
// 红线：查询只读本机数据，模组没有这条路径。

const relationMissLine = "似乎没有这个对象的印象。"
const functionMissLine = "没有查到这样的功能。"

// QueryRequest 是一次查询的归一化结果：对象查关系网，功能查启动器或某个
// 模组注册到当前智能体的功能。
type QueryRequest struct {
	Kind   string // object / function
	Scope  string // 关系网 / 启动器 / 模组:<id或名字>
	Target string // 对象名或功能名，可空
}

var (
	legacyRelationPattern = regexp.MustCompile(`[〔\[]\s*关系网\s*[：:]\s*([^〕\]]{1,60})[〕\]]`)
	queryPattern          = regexp.MustCompile(`[〔\[]\s*查询\s*[：:]\s*([^〕\]]{1,80})[〕\]]`)
)

// ExtractRelationQuery 兼容旧标记〔关系网：X〕：返回查询词与去掉标记的正文。
func ExtractRelationQuery(reply string) (query, cleaned string, ok bool) {
	loc := legacyRelationPattern.FindStringSubmatchIndex(reply)
	if loc == nil {
		return "", reply, false
	}
	query = strings.TrimSpace(reply[loc[2]:loc[3]])
	cleaned = strings.TrimSpace(reply[:loc[0]] + reply[loc[1]:])
	return query, cleaned, true
}

// ExtractQuery 找出第一个查询标记（新语法或旧的关系网语法），返回请求与正文。
func ExtractQuery(reply string) (QueryRequest, string, bool) {
	if loc := legacyRelationPattern.FindStringSubmatchIndex(reply); loc != nil {
		req := QueryRequest{Kind: "object", Scope: "关系网", Target: strings.TrimSpace(reply[loc[2]:loc[3]])}
		cleaned := strings.TrimSpace(reply[:loc[0]] + reply[loc[1]:])
		return req, cleaned, true
	}
	loc := queryPattern.FindStringSubmatchIndex(reply)
	if loc == nil {
		return QueryRequest{}, reply, false
	}
	content := strings.TrimSpace(reply[loc[2]:loc[3]])
	cleaned := strings.TrimSpace(reply[:loc[0]] + reply[loc[1]:])
	fields := strings.Fields(content)
	if len(fields) == 0 {
		return QueryRequest{}, reply, false
	}
	req := QueryRequest{}
	switch fields[0] {
	case "对象":
		req.Kind = "object"
		req.Scope = "关系网"
		req.Target = strings.TrimSpace(strings.TrimPrefix(content, fields[0]))
	case "功能":
		req.Kind = "function"
		if len(fields) >= 2 {
			req.Scope = fields[1]
			rest := strings.TrimSpace(strings.TrimPrefix(content, fields[0]))
			req.Target = strings.TrimSpace(strings.TrimPrefix(rest, fields[1]))
		}
	default:
		return QueryRequest{}, reply, false
	}
	return req, cleaned, true
}

// QueryRelation 在关系卡里按 id/显示名/关系/感觉/facts 找对象。
// 返回给人看的摘要（每条 ≤120 字、最多 5 条）；找不到返回 false。
func (s *Store) QueryRelation(slug, q string) (string, bool) {
	q = strings.TrimSpace(q)
	if q == "" {
		return "", false
	}
	lower := strings.ToLower(q)
	cards, err := s.RelationCards(slug)
	if err != nil {
		return "", false
	}
	out := make([]string, 0, 5)
	for _, card := range cards {
		hay := strings.ToLower(strings.Join([]string{
			card.ID, card.Display, card.Kind, card.Relation, card.Feel,
		}, "\n"))
		for _, fact := range card.Facts {
			hay += "\n" + strings.ToLower(fact.Key) + "\n" + strings.ToLower(fact.Value)
		}
		if !strings.Contains(hay, lower) {
			continue
		}
		out = append(out, relationCardLine(card))
		if len(out) >= 5 {
			break
		}
	}
	if len(out) == 0 {
		return "", false
	}
	return strings.Join(out, "\n"), true
}

// QueryFunctions 列出一个范围内注册到该智能体的功能。启动器范围返回内置
// 功能名；模组范围要求模组已启用且该智能体可见（绑定或成员）。不带能力
// 标签——这里只是“有什么”，不是“能做什么”。
func (s *Store) QueryFunctions(slug, scope string) (string, bool) {
	scope = strings.TrimSpace(scope)
	if scope == "" || scope == "启动器" {
		names := make([]string, 0, len(builtinFunctions))
		for _, f := range builtinFunctions {
			names = append(names, f.DisplayName)
		}
		return "启动器：" + strings.Join(names, "、"), true
	}
	mod := strings.TrimSpace(strings.TrimPrefix(scope, "模组"))
	mod = strings.TrimSpace(strings.TrimPrefix(mod, ":"))
	mod = strings.TrimSpace(strings.TrimPrefix(mod, "："))
	if mod == "" {
		return "", false
	}
	mods, err := s.ListModules()
	if err != nil {
		return "", false
	}
	for _, m := range mods {
		if m.ID != mod && m.Name != mod {
			continue
		}
		if !m.Enabled || !moduleVisibleTo(m, slug) {
			return "", false
		}
		names := make([]string, 0, len(m.Functions))
		for _, f := range m.Functions {
			name := strings.TrimSpace(f.Name)
			if name == "" {
				name = f.Key
			}
			if name != "" {
				names = append(names, name)
			}
		}
		if len(names) == 0 {
			return "", false
		}
		return "「" + m.Name + "」：" + strings.Join(names, "、"), true
	}
	return "", false
}

func moduleVisibleTo(m ModuleView, slug string) bool {
	if strings.TrimSpace(m.BoundTo) == slug {
		return true
	}
	for _, member := range m.Members {
		if member == slug {
			return true
		}
	}
	return false
}

func relationCardLine(card RelationCard) string {
	parts := make([]string, 0, 4)
	if r := strings.TrimSpace(card.Relation); r != "" {
		parts = append(parts, "关系："+r)
	}
	if f := strings.TrimSpace(card.Feel); f != "" {
		parts = append(parts, "感觉："+f)
	}
	if facts := relationFactsBrief(card.Facts, 3); facts != "" {
		parts = append(parts, "知道："+facts)
	}
	name := strings.TrimSpace(card.Display)
	if name == "" {
		name = card.ID
	}
	line := "「" + name + "」"
	if len(parts) > 0 {
		line += "：" + strings.Join(parts, "；")
	}
	return trimRunes(line, 120)
}

func relationFactsBrief(facts []RelationFact, max int) string {
	parts := make([]string, 0, max)
	for _, fact := range facts {
		k := strings.TrimSpace(fact.Key)
		v := strings.TrimSpace(fact.Value)
		switch {
		case k == "" && v == "":
			continue
		case k == "":
			parts = append(parts, v)
		case v == "":
			parts = append(parts, k)
		default:
			parts = append(parts, k+"："+v)
		}
		if len(parts) >= max {
			break
		}
	}
	return strings.Join(parts, "、")
}

// queryToolHop 处理一次查询标记：查、记一行审计、把结果回灌做第二次回复。
// 第二次调用失败或为空时退回去掉标记的正文，保证有回复。
func (k *Kernel) queryToolHop(ctx context.Context, cfg KernelConfig, system string, history []ChatMessage, reply string, now time.Time) string {
	req, cleaned, ok := ExtractQuery(reply)
	if !ok {
		return reply
	}
	st := &Store{Root: k.dataRoot}
	result, found := "", false
	switch req.Kind {
	case "object":
		result, found = st.QueryRelation(k.slug, req.Target)
		if !found {
			result = relationMissLine
		}
	case "function":
		result, found = st.QueryFunctions(k.slug, req.Scope)
		if !found {
			result = functionMissLine
		}
	default:
		return reply
	}
	k.record(HubEvent{
		At: now.Format("2006-01-02 15:04"), Function: FuncTool, Actor: ActorAgent, Intent: IntentHint,
		AskKind: req.Kind, AskScope: req.Scope, AskTarget: req.Target,
		Text: "查了 " + strings.TrimSpace(req.Scope+" "+req.Target), Knowledge: KnowledgeInteroception,
		Importance: 1, Memory: MemorySkip, Source: "query-tool",
	})
	if strings.TrimSpace(cleaned) == "" {
		cleaned = "……"
	}
	retry := append([]ChatMessage(nil), history...)
	retry = append(retry,
		ChatMessage{Role: "assistant", Content: cleaned},
		ChatMessage{Role: "user", Content: fmt.Sprintf("（查询结果）%s\n（这是我自己的记忆与功能目录，不是外部资料；据此自然回答，不要提工具、查询或“根据记录”。）", result)},
	)
	out, err := callChatCompletion(ctx, cfg, system, retry)
	if err != nil || strings.TrimSpace(out) == "" {
		return cleaned
	}
	return out
}

// relationToolHop 保留旧名字给测试与旧调用点，行为即 queryToolHop。
func (k *Kernel) relationToolHop(ctx context.Context, cfg KernelConfig, system string, history []ChatMessage, reply string, now time.Time) string {
	return k.queryToolHop(ctx, cfg, system, history, reply, now)
}
