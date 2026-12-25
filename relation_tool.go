package main

import (
	"fmt"
	"regexp"
	"strings"
)

// 内置查询工具：模型在回复里写一个标记，BAB查本机记忆 / 功能目录，
// 把结果回灌给模型做第二次回复。只有一次回灌，不递归。
// 红线：查询只读本机数据，模组没有这条路径。

const relationMissLine = "似乎没有这个对象的印象。"
const functionMissLine = "没有查到这样的功能。"

// QueryRequest 是一次查询的归一化结果：对象查关系网，功能查BAB或某个
// 模组注册到当前智能体的功能。
type QueryRequest struct {
	Kind   string // object / function
	Scope  string // 关系网 / BAB / 模组:<id或名字>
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

const relationQueryDetailBudgetRunes = 600

// QueryRelation 在关系卡里按 id/显示名/关系/感觉/facts/位置片找对象（第二步：我对[对象]的了解）。
// 返回命中卡的完整位置片详情（按位置逐片列出；最多 5 张卡、整段 ≤600 字）；找不到返回 false。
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
		if relationUserObject(card) {
			continue
		}
		ensureRelationSlices(&card)
		hayParts := []string{card.ID, card.Display, card.Kind, card.Relation, card.Feel}
		for _, fact := range card.Facts {
			hayParts = append(hayParts, fact.Key, fact.Value)
		}
		for _, sl := range card.Slices {
			hayParts = append(hayParts, sl.Module, sl.Instance, sl.Function, sl.PositionLabel(), sl.Relation, sl.Feel)
			for _, fact := range sl.Facts {
				hayParts = append(hayParts, fact.Key, fact.Value)
			}
		}
		hay := strings.ToLower(strings.Join(hayParts, "\n"))
		if !strings.Contains(hay, lower) {
			continue
		}
		out = append(out, relationCardDetail(card))
		if len(out) >= 5 {
			break
		}
	}
	if len(out) == 0 {
		return "", false
	}
	return trimRunes(strings.Join(out, "\n"), relationQueryDetailBudgetRunes), true
}

// QueryFunctions 列出一个范围内注册到该智能体的功能。BAB范围返回内置
// 功能名；模组范围要求模组已启用且该智能体可见（绑定或成员）。不带能力
// 标签——这里只是“有什么”，不是“能做什么”。
func (s *Store) QueryFunctions(slug, scope string) (string, bool) {
	scope = strings.TrimSpace(scope)
	if scope == "启动器" {
		// 旧称兼容：历史对话/旧提示词里可能仍写“启动器”。
		scope = "BAB"
	}
	if scope == "" || scope == "BAB" {
		names := make([]string, 0, len(builtinFunctions))
		for _, f := range builtinFunctions {
			names = append(names, f.DisplayName)
		}
		return "BAB：" + strings.Join(names, "、"), true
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

func relationKindLabel(kind string) string {
	switch strings.TrimSpace(kind) {
	case "user":
		return "用户"
	case "agent":
		return "其他智能体"
	case "third":
		return "第三方"
	case "group":
		return "群"
	default:
		return strings.TrimSpace(kind)
	}
}

// relationCardDetail 是「我对[对象]的了解」：按位置片逐片列出关系/感觉/知道的事/最近见到。
func relationCardDetail(card RelationCard) string {
	ensureRelationSlices(&card)
	name := strings.TrimSpace(card.Display)
	if name == "" {
		name = card.ID
	}
	header := "「" + name + "」"
	if kind := relationKindLabel(card.Kind); kind != "" {
		header += "（" + kind + "）"
	}
	lines := make([]string, 0, len(card.Slices)+1)
	lines = append(lines, header)
	for _, sl := range card.Slices {
		parts := make([]string, 0, 4)
		if r := strings.TrimSpace(sl.Relation); r != "" {
			parts = append(parts, "关系："+r)
		}
		if f := strings.TrimSpace(sl.Feel); f != "" {
			parts = append(parts, "感觉："+f)
		}
		if facts := relationFactsBrief(sl.Facts, relationFactLimit); facts != "" {
			parts = append(parts, "知道："+facts)
		}
		if seen := relationSeenDate(sl.LastSeenAt); seen != "" {
			parts = append(parts, "最近："+seen)
		}
		line := "- " + sl.PositionLabel() + "："
		if len(parts) == 0 {
			line += "还没形成印象"
		} else {
			line += strings.Join(parts, "；")
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

func relationSeenDate(at string) string {
	at = strings.TrimSpace(at)
	if at == "" {
		return ""
	}
	if len(at) >= 10 {
		return at[:10]
	}
	return at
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

// QueryObjects 列全部对象与它们出现过的位置（第一步：我认识哪些人）。
// 同名对象各占一行、不合并；第二步用 QueryRelation 取某对象各位置片的详情。
func (s *Store) QueryObjects(slug string) (string, bool) {
	cards, err := s.RelationCards(slug)
	visible := make([]RelationCard, 0, len(cards))
	for _, c := range cards {
		if !relationUserObject(c) {
			visible = append(visible, c)
		}
	}
	cards = visible
	if err != nil || len(cards) == 0 {
		return "还没有记录任何对象。", true
	}
	var b strings.Builder
	fmt.Fprintf(&b, "我认识的对象（共 %d 个）：", len(cards))
	for _, c := range cards {
		ensureRelationSlices(&c)
		name := strings.TrimSpace(c.Display)
		if name == "" {
			name = c.ID
		}
		line := "\n- 「" + name + "」"
		if kind := relationKindLabel(c.Kind); kind != "" {
			line += "（" + kind + "）"
		}
		labels := make([]string, 0, len(c.Slices))
		seen := map[string]bool{}
		for _, sl := range c.Slices {
			label := sl.PositionLabel()
			if label == "" || seen[label] {
				continue
			}
			seen[label] = true
			labels = append(labels, label)
		}
		if len(labels) > 0 {
			line += "：" + strings.Join(labels, "、")
		}
		b.WriteString(line)
	}
	return b.String(), true
}

// RelationTargetMatches 精确匹配对象（id 或显示名，忽略大小写）；同名多张都返回、不合并。
func (s *Store) RelationTargetMatches(slug, target string) []RelationCard {
	target = strings.TrimSpace(target)
	if target == "" {
		return nil
	}
	cards, err := s.RelationCards(slug)
	if err != nil {
		return nil
	}
	out := make([]RelationCard, 0, 2)
	for _, c := range cards {
		if relationUserObject(c) {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(c.Display), target) || strings.EqualFold(strings.TrimSpace(c.ID), target) {
			out = append(out, c)
		}
	}
	return out
}

var relationQuestionLead = []string{"我想了解一下", "我想了解", "我对", "查一下", "查询一下", "查询", "查看一下", "查看", "查一查", "查查", "看看", "关于", "告诉我"}
var relationQuestionTail = []string{"的详细信息", "的详细情况", "的详细资料", "的情况", "的资料", "的印象", "的了解", "的信息", "详细信息", "详细情况", "是什么样的人", "是谁", "详情", "吗", "呢", "？", "?", "。", "！", "!"}

// ResolveRelationQuestion 把「查一下库容」「关于库容」「库容是谁」这类自然问法归一到对象查询。
// 只有精确命中某对象的显示名/id 时才返回 ok；不命中不抢别的查询类型。
func (s *Store) ResolveRelationQuestion(slug, question string) (target string, pending bool, ok bool) {
	q := strings.TrimSpace(question)
	q = strings.Trim(q, " \t\r\n「」『』\"'“”‘’")
	stripLead := func() bool {
		for _, p := range relationQuestionLead {
			if strings.HasPrefix(q, p) {
				q = strings.TrimSpace(strings.TrimPrefix(q, p))
				q = strings.Trim(q, "：:，, ")
				return true
			}
		}
		return false
	}
	for stripLead() {
	}
	stripTail := func() bool {
		for _, suf := range relationQuestionTail {
			if strings.HasSuffix(q, suf) {
				q = strings.TrimSpace(strings.TrimSuffix(q, suf))
				q = strings.Trim(q, "：:，, ")
				return true
			}
		}
		return false
	}
	for stripTail() {
	}
	q = strings.TrimSpace(q)
	if q == "" || q == "对象" || q == "关系网" || q == "我" {
		return "", false, false
	}
	matches := s.RelationTargetMatches(slug, q)
	if len(matches) == 0 {
		return "", false, false
	}
	if len(matches) == 1 {
		if id := strings.TrimSpace(matches[0].ID); id != "" {
			return id, false, true
		}
	}
	return q, true, true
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
		if relationUserObject(c) {
			continue
		}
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
