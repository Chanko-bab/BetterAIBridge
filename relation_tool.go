package main

import (
	"regexp"
	"strings"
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

// QueryModules lists the modules enabled and visible to this agent.
func (s *Store) QueryModules(slug string) (string, bool) {
	mods, err := s.ListModules()
	if err != nil {
		return "", false
	}
	names := make([]string, 0, len(mods))
	for _, m := range mods {
		if !m.Enabled || !moduleVisibleTo(m, slug) {
			continue
		}
		label := strings.TrimSpace(m.Name)
		if label == "" {
			label = m.ID
		}
		if strings.TrimSpace(m.ID) != "" && m.ID != label {
			names = append(names, label+"（"+m.ID+"）")
		} else {
			names = append(names, label)
		}
	}
	if len(names) == 0 {
		return "还没有可用的模组。", true
	}
	return "可用模组：" + strings.Join(names, "、"), true
}

// QueryAllFunctions lists local builtins plus every enabled module function
// visible to this agent. Modules with no visible function are omitted.
func (s *Store) QueryAllFunctions(slug string) (string, bool) {
	parts := make([]string, 0, 8)
	local := make([]string, 0, len(builtinFunctions))
	for _, f := range builtinFunctions {
		local = append(local, f.DisplayName)
	}
	parts = append(parts, "本地："+strings.Join(local, "、"))
	mods, err := s.ListModules()
	if err == nil {
		for _, m := range mods {
			if !m.Enabled || !moduleVisibleTo(m, slug) {
				continue
			}
			names := make([]string, 0, len(m.Functions))
			for _, f := range m.Functions {
				name := strings.TrimSpace(f.Name)
				if name == "" {
					name = strings.TrimSpace(f.Key)
				}
				if name != "" {
					names = append(names, name)
				}
			}
			if len(names) > 0 {
				parts = append(parts, "「"+m.Name+"」："+strings.Join(names, "、"))
			}
		}
	}
	return "可用功能：" + strings.Join(parts, "；"), true
}

// QueryObjects lists all relation cards by display name (first step of the
// two-step object query: list, then detail).
func (s *Store) QueryObjects(slug string) (string, bool) {
	cards, err := s.RelationCards(slug)
	if err != nil || len(cards) == 0 {
		return "还没有记录任何对象。", true
	}
	names := make([]string, 0, len(cards))
	for _, c := range cards {
		name := strings.TrimSpace(c.Display)
		if name == "" {
			name = c.ID
		}
		if name != "" {
			names = append(names, "「"+name+"」")
		}
	}
	return "我认识的对象：" + strings.Join(names, "、"), true
}

// RelationTargetIdentity resolves an object query target to a stable card ID
// when exactly one card matches. Multiple same-name cards are left pending
// (recorded, not resolved): pending=true and canonical falls back to the raw
// target.
func (s *Store) RelationTargetIdentity(slug, target string) (canonical string, pending bool) {
	target = strings.TrimSpace(target)
	if target == "" {
		return "", false
	}
	cards, err := s.RelationCards(slug)
	if err != nil {
		return target, false
	}
	matches := make([]RelationCard, 0, 2)
	for _, c := range cards {
		if strings.EqualFold(strings.TrimSpace(c.Display), target) || strings.EqualFold(strings.TrimSpace(c.ID), target) {
			matches = append(matches, c)
		}
	}
	if len(matches) > 1 {
		return target, true
	}
	if len(matches) == 1 {
		if id := strings.TrimSpace(matches[0].ID); id != "" {
			return id, false
		}
	}
	return target, false
}
