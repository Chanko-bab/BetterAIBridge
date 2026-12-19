package main

import (
	"fmt"
	"strings"
	"time"
)

// The resident prompt is assembled from small named layers instead of one
// opaque string. Order is stable on purpose: identity first, then the moment,
// then the rules. The layered form is also what docs/prompt-layers.md and the
// /prompt endpoint show, so a change here is visible without reading code.
const (
	promptBudgetRunes        = 6800
	personaBudgetRunes       = 3000
	memoryBudgetRunes        = 1500
	hubBudgetRunes           = 2000
	moodBudgetRunes          = 400
	presenceBudgetRunes      = 200
	driveBudgetRunes         = 80
	hintsBudgetRunes         = 120
	actionsPromptBudgetRunes = 420
	bodyPromptBudgetRunes    = 200
	summaryBudgetRunes       = 900
	mineBudgetRunes          = 600
)

// Every program-written sentence in the prompt is a template. Values that the
// user did not fill render to nothing, so the sentence around them is skipped
// by its builder — no default, no invented relation.
const (
	tplIdentity  = "我叫{{agent}}。"
	tplUser      = "对方是{{user}}。"
	tplKnown     = "对方是{{user}}，我把对方当作{{relation}}。"
	tplAddress   = "说出口的时候，我叫对方「{{address}}」。"
	tplTime      = "# 现在\n%d 年 %d 月 %d 日，星期%s，%s %d 点 %02d 分。"
	tplMood      = "# 此刻\n{{mood}}"
	tplDrive     = "# 现在想干什么\n{{drive}}"
	tplMemory    = "# 我记得的最近\n{{summary}}"
	tplEventLine = "[{{date}}][{{time}}][{{project}}][{{function}}][{{actor}}]：{{text}}"
)

// firstMeetWindow is how long the agent still counts as "just met". It starts
// at the first chat (lifecycle.json metAt), not at creation: an agent that sat
// in the picker for a week still gets its first three hours when someone talks
// to it. Wall clock, not talk time — 初见 is a sense of time, not a counter.
const firstMeetWindow = 3 * time.Hour

// PromptLayer is one block of the system prompt.
type PromptLayer struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Body  string `json:"body"`
	Chars int    `json:"chars"`
}

// Prompt is the exact system message for one turn plus its named layers.
type Prompt struct {
	System string        `json:"system"`
	Layers []PromptLayer `json:"layers"`
	Chars  int           `json:"chars"`
	At     string        `json:"at"`
}

// BuildPrompt assembles the resident prompt. mood is the emotion engine's
// first-person line (usually empty); memory is the newest digest written by the
// small brain, which does not exist yet, so it is normally empty too.
func BuildPrompt(a Agent, persona, memory, mood string, now time.Time) Prompt {
	return BuildPromptWithRecall(a, persona, memory, mood, "", now)
}

// BuildPromptWithRecall is BuildPrompt plus the one-off recall block. recall is
// empty for ordinary turns, so the layer disappears and the prompt is byte-for-
// byte the resident one.
func BuildPromptWithRecall(a Agent, persona, memory, mood, recall string, now time.Time) Prompt {
	return BuildPromptWithState(a, persona, memory, mood, recall, "", nil, now)
}

// BuildPromptWithState is BuildPromptWithRecall plus the two launcher-owned
// facts: the user's presence and the "how long has it been" lines. Both are
// plain strings prepared by the caller (kernel) from files on disk, so this
// function stays pure and testable.
func BuildPromptWithState(a Agent, persona, memory, mood, recall, presence string, timeExtra []string, now time.Time) Prompt {
	return BuildPromptWithDrive(a, persona, memory, mood, recall, presence, "", timeExtra, now)
}

// BuildPromptWithDrive adds the drives layer: at most one sentence describing
// what she currently feels like doing. The kernel only passes it when the urge
// is strong enough and has not been repeated recently, so most turns do not
// carry this layer at all.
func BuildPromptWithDrive(a Agent, persona, memory, mood, recall, presence, drive string, timeExtra []string, now time.Time) Prompt {
	return BuildPromptWithHints(a, persona, memory, mood, recall, presence, drive, nil, timeExtra, now)
}

// BuildPromptWithHints adds the "刚刚" layer: at most two short lines about
// what just happened to her (being interrupted, for now). It sits between the
// drive hint and the current mood, so it reads as a recent fact rather than a
// standing rule.
func BuildPromptWithHints(a Agent, persona, memory, mood, recall, presence, drive string, hints []string, timeExtra []string, now time.Time) Prompt {
	return buildPrompt(a, persona, memory, mood, recall, presence, drive, hints, "", "", "", "", "", "", "", "", timeExtra, now)
}

// BuildPromptWithFirstMeet is BuildPromptWithHints plus the "初见" layer: the
// first three hours after the first chat, where the preset relation is real but
// the familiarity is not. metAt is the lifecycle meeting time; a zero value
// (never talked to, bad file) simply drops the layer.
func BuildPromptWithFirstMeet(a Agent, persona, memory, mood, recall, presence, drive string, hints []string, hub string, metAt time.Time, timeExtra []string, now time.Time) Prompt {
	return buildPrompt(a, persona, memory, mood, recall, presence, drive, hints, "", "", "", "", hub, "", "", firstMeetBlock(a, metAt, now), timeExtra, now)
}

// BuildPromptWithMemoryLayers 是记忆三层（在读日志 / 日志摘要 / 我的记忆）的入口。
func BuildPromptWithMemoryLayers(a Agent, persona, memory, mood, recall, presence, drive string, hints []string, live, summary, mine string, metAt time.Time, timeExtra []string, now time.Time) Prompt {
	return buildPrompt(a, persona, memory, mood, recall, presence, drive, hints, "", "", "", "", live, summary, mine, firstMeetBlock(a, metAt, now), timeExtra, now)
}

// BuildPromptWithActions 在记忆三层之上加「身体」段：立绘能做的动作与表情。
// 没有立绘时 actions 为空，这一层会被整段丢掉。
func BuildPromptWithActions(a Agent, persona, memory, mood, recall, presence, drive string, hints []string, live, summary, mine string, metAt time.Time, timeExtra []string, actions string, now time.Time) Prompt {
	return buildPrompt(a, persona, memory, mood, recall, presence, drive, hints, actions, "", "", "", live, summary, mine, firstMeetBlock(a, metAt, now), timeExtra, now)
}

// BuildPromptWithObject 在 BuildPromptWithActions 之上加「我对这个对象」一层：
// 只对当前回复对象注入一次，≤300 字；object 为空时整层丢弃。
func BuildPromptWithObject(a Agent, persona, memory, mood, recall, presence, drive string, hints []string, live, summary, mine string, metAt time.Time, timeExtra []string, actions, object string, now time.Time) Prompt {
	return buildPrompt(a, persona, memory, mood, recall, presence, drive, hints, actions, object, "", "", live, summary, mine, firstMeetBlock(a, metAt, now), timeExtra, now)
}

// BuildPromptWithObjectAndBody adds the resident body layer: exactly the two
// deterministic lines 刚刚/现在. It sits after time and before presence.
func BuildPromptWithObjectAndBody(a Agent, persona, memory, mood, recall, presence, drive string, hints []string, live, summary, mine string, metAt time.Time, timeExtra []string, actions, object, body string, now time.Time) Prompt {
	return buildPrompt(a, persona, memory, mood, recall, presence, drive, hints, actions, object, body, "", live, summary, mine, firstMeetBlock(a, metAt, now), timeExtra, now)
}

// BuildPromptWithObjectBodyAndVocab adds the per-turn active-machine
// vocabulary after the body layer. The vocabulary is empty on ordinary turns.
func BuildPromptWithObjectBodyAndVocab(a Agent, persona, memory, mood, recall, presence, drive string, hints []string, live, summary, mine string, metAt time.Time, timeExtra []string, actions, object, body, bodyVocab string, now time.Time) Prompt {
	return buildPrompt(a, persona, memory, mood, recall, presence, drive, hints, actions, object, body, bodyVocab, live, summary, mine, firstMeetBlock(a, metAt, now), timeExtra, now)
}

func actionsBlock(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	return "# 身体\n" + trimRunes(body, actionsPromptBudgetRunes)
}

func bodyBlock(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	return trimRunes(body, bodyPromptBudgetRunes)
}

func bodyVocabBlock(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	return "# 身体可用词表\n" + trimRunes(body, bodyVocabPromptBudgetRunes)
}

func summaryBlock(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	return "# 信息统筹日志摘要\n" + body
}

// sceneBlock 只在 BAB 之外出现：默认场景不需要告诉智能体“你在哪”。
func sceneBlock(name string) string {
	text := sceneLayerText(name)
	if text == "" {
		return ""
	}
	return "# 所在场景\n" + text
}

func mineBlock(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	return "# 我的记忆\n（我翻到的旧事，按日期或重要度放着。）\n" + body
}

func buildPrompt(a Agent, persona, memory, mood, recall, presence, drive string, hints []string, actions, object, body, bodyVocab, hub, summary, mine, firstMeet string, timeExtra []string, now time.Time) Prompt {
	persona = strings.TrimSpace(persona)
	memory = tailRunes(strings.TrimSpace(memory), memoryBudgetRunes)
	hub = tailLines(strings.TrimSpace(hub), hubBudgetRunes)
	summary = tailRunes(strings.TrimSpace(summary), summaryBudgetRunes)
	mine = tailRunes(strings.TrimSpace(mine), mineBudgetRunes)
	mood = trimRunes(strings.TrimSpace(mood), moodBudgetRunes)
	recall = tailRunes(strings.TrimSpace(recall), recallBudgetRunes)
	presence = trimRunes(strings.TrimSpace(presence), presenceBudgetRunes)
	drive = trimRunes(strings.TrimSpace(drive), driveBudgetRunes)
	hintBody := hintsBlock(hints)

	rest := []PromptLayer{
		newLayer("relation", "我和对方", relationBlock(a)),
		newLayer("object", "我和这个对象", objectBlock(object)),
		newLayer("scene", "所在场景", sceneBlock(a.Scene)),
		newLayer("firstmeet", "初见", firstMeet),
		newLayer("time", "现在", timeBlockWithExtra(now, timeExtra)),
		newLayer("body", "身体", bodyBlock(body)),
		newLayer("body_vocab", "身体可用词表", bodyVocabBlock(bodyVocab)),
		newLayer("presence", "对方现在的状态", presence),
		newLayer("drive", "现在想干什么", driveBlock(drive)),
		newLayer("hints", "刚刚", hintBody),
		newLayer("actions", "身体", actionsBlock(actions)),
		newLayer("mood", "此刻", moodBlock(mood)),
		newLayer("hub", "信息统筹", hubBlock(hub)),
		newLayer("summary", "信息统筹日志摘要", summaryBlock(summary)),
		newLayer("mine", "我的记忆", mineBlock(mine)),
		newLayer("memory", "我记得的最近", memoryBlock(memory)),
		newLayer("recall", "我想起来了", recallBlock(recall)),
		newLayer("ability", "能做与不能做", abilityBlock()),
		newLayer("rules", "说话规矩", rulesBlock()),
	}
	used := 0
	for _, l := range rest {
		used += l.Chars + 2
	}
	personaBudget := promptBudgetRunes - used
	if personaBudget > personaBudgetRunes {
		personaBudget = personaBudgetRunes
	}
	if personaBudget < 0 {
		personaBudget = 0
	}
	layers := make([]PromptLayer, 0, len(rest)+1)
	layers = append(layers, newLayer("persona", "人格", trimRunes(persona, personaBudget)))
	layers = append(layers, rest...)

	var b strings.Builder
	kept := make([]PromptLayer, 0, len(layers))
	for _, l := range layers {
		if l.Body == "" {
			continue
		}
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
		b.WriteString(l.Body)
		kept = append(kept, l)
	}
	system := b.String()
	return Prompt{
		System: system,
		Layers: kept,
		Chars:  runeLen(system),
		At:     now.Format("2006-01-02 15:04:05"),
	}
}

func newLayer(id, title, body string) PromptLayer {
	return PromptLayer{ID: id, Title: title, Body: body, Chars: runeLen(body)}
}

// relationBlock only adds what the persona may not spell out consistently:
// who she is, who the user is, and how she calls the user. Relation is a
// preset or free text; an empty relation says only who the user is and never
// claims closeness the user did not choose.
func relationBlock(a Agent) string {
	who := strings.TrimSpace(a.Name)
	if who == "" {
		// Prefer the given name over a pronoun self-name ("我/本人"): "我叫我"
		// reads wrong, while the persona already says how she refers to herself.
		who = strings.TrimSpace(a.SelfName)
	}
	vals := map[string]string{
		"agent":    who,
		"user":     strings.TrimSpace(a.UserNickname),
		"relation": strings.TrimSpace(a.Relation),
		"address":  firstUserTitle(a.UserTitle),
	}

	var lines []string
	if vals["agent"] != "" {
		lines = append(lines, renderBlock(tplIdentity, vals))
	}
	if vals["user"] != "" {
		if vals["relation"] != "" {
			lines = append(lines, renderBlock(tplKnown, vals))
		} else {
			lines = append(lines, renderBlock(tplUser, vals))
		}
	}
	if vals["address"] != "" {
		lines = append(lines, renderBlock(tplAddress, vals))
	}
	if len(lines) == 0 {
		return ""
	}
	return "# 我和对方\n" + strings.Join(lines, "")
}

var promptWeekdays = []string{"日", "一", "二", "三", "四", "五", "六"}

// firstMeetBlock is the first-three-hours layer. Relation and familiarity are
// separate things: the preset says what the user is to this agent, 初见 says
// how much the agent actually knows about them yet. Without this layer a
// freshly created "搭档" answers like a ten-year companion on turn one.
func firstMeetBlock(a Agent, metAt, now time.Time) string {
	if metAt.IsZero() {
		return ""
	}
	elapsed := now.Sub(metAt)
	if elapsed < 0 || elapsed >= firstMeetWindow {
		return ""
	}
	rel := strings.TrimSpace(a.Relation)
	var b strings.Builder
	b.WriteString("# 初见\n")
	if rel == "" {
		b.WriteString("你和对方认识还不到三个小时，身份还没定下来，只知道该怎么称呼对方。\n")
	} else {
		b.WriteString("你和对方认识还不到三个小时。身份是你一开始就认下的（" + rel + "），但你还不知道对方的习惯、边界、说话方式。\n")
	}
	b.WriteString("你会观察、会试探，不会自来熟，也不会把没发生的事当成回忆。")
	return b.String()
}

// timeBlock gives the model a clock. Without it the persona drifts into
// "always the same evening" and cannot answer "现在几点". Extra lines are the
// launcher's gap facts ("距离上一次说话已经…"), appended as their own sentences.
func timeBlock(now time.Time) string {
	return timeBlockWithExtra(now, nil)
}

func timeBlockWithExtra(now time.Time, extra []string) string {
	h := now.Hour()
	period := "夜晚"
	switch {
	case h < 6:
		period = "凌晨"
	case h < 11:
		period = "上午"
	case h < 13:
		period = "中午"
	case h < 18:
		period = "下午"
	case h < 21:
		period = "傍晚"
	}
	h12 := h % 12
	if h12 == 0 {
		h12 = 12
	}
	return fmt.Sprintf(tplTime,
		now.Year(), int(now.Month()), now.Day(), promptWeekdays[int(now.Weekday())], period, h12, now.Minute()) + joinExtraLines(extra)
}

// joinExtraLines appends gap sentences under the clock, each on its own line.
func joinExtraLines(extra []string) string {
	if len(extra) == 0 {
		return ""
	}
	var b strings.Builder
	for _, line := range extra {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		b.WriteString("\n")
		b.WriteString(line)
	}
	return b.String()
}

func moodBlock(mood string) string {
	if mood == "" {
		return ""
	}
	return renderBlock(tplMood, map[string]string{"mood": mood})
}

// driveBlock is one sentence and nothing else: no numbers, no ids, no "驱动"
// vocabulary. An empty string means the layer disappears entirely.
func driveBlock(drive string) string {
	if drive == "" {
		return ""
	}
	return renderBlock(tplDrive, map[string]string{"drive": drive})
}

// hintsBlock is the "刚刚" layer: short first-person facts, at most two lines
// and 120 runes in total. It carries no numbers, no scores and no system
// narration — only what she could know from having just lived it.
func hintsBlock(hints []string) string {
	lines := make([]string, 0, len(hints))
	for _, h := range hints {
		h = strings.TrimSpace(h)
		if h != "" {
			lines = append(lines, "- "+h)
		}
	}
	if len(lines) == 0 {
		return ""
	}
	body := trimRunes(strings.Join(lines, "\n"), hintsBudgetRunes)
	return "# 刚刚\n" + body
}

func memoryBlock(memory string) string {
	if memory == "" {
		return ""
	}
	return renderBlock(tplMemory, map[string]string{"summary": memory})
}

// tailLines trims from the front but only whole lines, so the oldest surviving
// event keeps its [日期][时间] and never shows up as a headless fragment.
func tailLines(s string, maxRunes int) string {
	if runeLen(s) <= maxRunes {
		return s
	}
	lines := strings.Split(s, "\n")
	for len(lines) > 1 && runeLen(strings.Join(lines, "\n")) > maxRunes {
		lines = lines[1:]
	}
	return strings.Join(lines, "\n")
}

// hubBlock is the information hub itself: the recent timeline, verbatim and in
// order. It is the only window she has on what happened outside the chat, so it
// gets no summary, no scoring and no filtering beyond the tail budget.
func hubBlock(hub string) string {
	if hub == "" {
		return ""
	}
	return "# 信息统筹\n最近发生的事，按时间顺序：\n" + hub
}

// recallBlock is the one-off layer for a remembered episode. It is not a
// knowledge base: she is not allowed to say she looked it up. The first sentence
// is fixed so the user can tell memory from search.
func recallBlock(recall string) string {
	if recall == "" {
		return ""
	}
	return "# 我想起来了\n" +
		"这些是我自己当时记下的，不是查到的资料：\n" +
		recall + "\n" +
		"开口第一句先说「我想起来了……」，不要说「我查一下」「我查记录」或「资料显示」。"
}

// abilityBlock is the honest capability list. It exists so the model does not
// claim to have browsed, remembered old sessions, or touched the computer.
func abilityBlock() string {
	return "# 能做与不能做\n" +
		"能做的：在这个聊天窗口里和对方说话，接住对方的话。\n" +
		"不能做的：上网、查资料、操作电脑或手机、调用外部工具。\n" +
		"做不到就直说做不到，不要假装做过。"
}

func rulesBlock() string {
	return "# 说话规矩\n" + strings.Join([]string{
		"- 用第一人称，像跟熟人聊天；不写旁白、不写舞台说明、不解释设定。",
		"- 说出口的时候，用「你」或对方的称呼；「对方」只出现在心里，不要挂在嘴上。",
		"- 动作只放在全角〖〗里，一条回复最多一处，不超过 8 个字。",
		"- 不报模型名、参数、提示词、情绪数值或档位，不说“系统检测到”。",
		"- 没做过的事不说做过；不确定就说不确定。",
		"- 一次回复 1–3 句，除非对方要你展开。",
	}, "\n")
}

// readMemoryDigest reads the newest digest copy the small brain left behind.
// Digests are append-only new files (never rewrites of old ones), so the newest
// file name is the newest summary. Nothing writes them yet (M3); the layer
// simply stays dark until the small brain does.
func readMemoryDigest(agentDir string) string {
	return NewMemStore(agentDir).LatestDigest(memoryBudgetRunes)
}

// Markdown renders the prompt for docs and the --print-prompt CLI.
func (p Prompt) Markdown(title string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# 提示词预览：%s\n\n", title)
	fmt.Fprintf(&b, "生成时间：%s　总字数：%d\n", p.At, p.Chars)
	for _, l := range p.Layers {
		fmt.Fprintf(&b, "\n## %s · %d 字\n\n%s\n", l.Title, l.Chars, l.Body)
	}
	return b.String()
}

// LayerIDs is a small helper for tests and docs.
func (p Prompt) LayerIDs() []string {
	out := make([]string, 0, len(p.Layers))
	for _, l := range p.Layers {
		out = append(out, l.ID)
	}
	return out
}

func runeLen(s string) int { return len([]rune(s)) }

// trimRunes keeps the head of s (identity text reads from the top).
func trimRunes(s string, n int) string {
	if n <= 0 {
		return ""
	}
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

// tailRunes keeps the tail of s (digests and logs read from the bottom).
func tailRunes(s string, n int) string {
	if n <= 0 {
		return ""
	}
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[len(r)-n:])
}

// firstUserTitle keeps only the first of several separators, so "您 / 大人"
// becomes "您" without inventing a title.
func firstUserTitle(s string) string {
	for _, part := range strings.FieldsFunc(s, func(r rune) bool {
		return r == '/' || r == '、' || r == '，' || r == ',' || r == ' '
	}) {
		if p := strings.TrimSpace(part); p != "" {
			return p
		}
	}
	return ""
}
