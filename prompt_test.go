package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func sampleAgent() Agent {
	return Agent{
		Slug:         "xiaolan",
		Name:         "小兰",
		SelfName:     "我",
		Relation:     "搭档",
		UserNickname: "阿辰",
		UserTitle:    "您 / 大人",
		Style:        "温柔共情",
	}
}

func TestBuildPromptLayerOrder(t *testing.T) {
	now := time.Date(2026, 11, 19, 23, 5, 0, 0, time.Local)
	p := BuildPrompt(sampleAgent(), "        # 我是谁\n\n我是小兰。", "11 月 18 日 聊了工作。", "我有点开心。", now)
	want := []string{"system", "strict", "closing", "persona", "relation", "memory"}
	got := p.LayerIDs()
	if len(got) != len(want) {
		t.Fatalf("layers = %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("layer %d = %q, want %q (%v)", i, got[i], want[i], got)
		}
	}
	for _, needle := range []string{
		"我是小兰。",
		"我叫小兰。",
		"对方是阿辰，我把对方当作搭档。",
		"说出口的时候，我叫对方「您」。",
		"# 我记得的最近\n11 月 18 日 聊了工作。",
		"每个 [功能] 就是一个窗口",
		"[时间][模组][功能][对象]：正文",
		"模组：记录事件所在的位置；本地功能写当前场景名（默认 BAB），拓展功能写所属模组名。",
		"你写作「我」",
		"查询、回想的答案写作「结果」",
		"严禁任何形式的自述行为",
		"以上是关于此系统的所有设定，你在该系统下是第一人称「我」或你的名字，文本与此系统无关。",
	} {
		if !strings.Contains(p.System, needle) {
			t.Fatalf("system missing %q:\n%s", needle, p.System)
		}
	}
	for _, bad := range []string{
		"# 能做与不能做", "不能做的：上网、查资料",
		"# 说话规矩", "动作只放在全角〖〗里", "不超过 8 个字",
		"# 所在场景", "# 身体\n", "# 对方现在的状态",
		"# 现在\n2026 年 11 月 19 日", "# 此刻\n我有点开心。",
		"# 信息统筹\n最近发生的事，按时间顺序：",
	} {
		if strings.Contains(p.System, bad) {
			t.Fatalf("legacy block leaked (%q):\n%s", bad, p.System)
		}
	}
	if p.Chars != runeLen(p.System) {
		t.Fatalf("chars = %d, system runes = %d", p.Chars, runeLen(p.System))
	}
}

func TestRecentMemoryLayerUsesNewTitle(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 0, 0, 0, time.Local)
	p := BuildPromptWithMemoryLayers(sampleAgent(), "我是小兰。", "", "", "", "", "", nil,
		"", "## 今天\n- 今天的事", "", time.Time{}, nil, now)
	if strings.Contains(p.System, "信息统筹日志摘要") || !strings.Contains(p.System, "# 最近摘要") {
		t.Fatalf("summary layer still uses the old title:\n%s", p.System)
	}
	found := false
	for _, l := range p.Layers {
		if l.ID == "summary" {
			found = true
			if l.Title != "最近摘要" {
				t.Fatalf("summary layer title = %q", l.Title)
			}
		}
	}
	if !found {
		t.Fatal("summary layer missing")
	}
}

func TestBuildPromptSkipsEmptyLayers(t *testing.T) {
	now := time.Date(2026, 11, 19, 9, 0, 0, 0, time.Local)
	p := BuildPrompt(Agent{Slug: "x"}, "", "", "", now)
	for _, id := range p.LayerIDs() {
		if id == "persona" || id == "relation" || id == "mood" || id == "memory" || id == "presence" {
			t.Fatalf("empty layer %q should be skipped: %v", id, p.LayerIDs())
		}
	}
	if strings.Contains(p.System, "# 我和对方") {
		t.Fatalf("empty relation block leaked:\n%s", p.System)
	}
	if strings.Contains(p.System, "# 现在\n") || strings.Contains(p.System, "上午 9 点 00 分") {
		t.Fatalf("retired time block came back:\n%s", p.System)
	}
}

// An empty relation is a hole, not a state: the block may say who the user is
// but must never claim closeness the user did not choose.
func TestRelationEmptyMakesNoClaim(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "阿辰", UserTitle: ""}
	got := relationBlock(a)
	if !strings.Contains(got, "对方是阿辰") {
		t.Fatalf("missing user line: %q", got)
	}
	for _, bad := range []string{"当作", "称呼"} {
		if strings.Contains(got, bad) {
			t.Fatalf("empty relation leaked %q: %q", bad, got)
		}
	}
}

func TestRelationPresetAndCustom(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "阿辰", Relation: "青梅竹马"}
	got := relationBlock(a)
	if !strings.Contains(got, "我把对方当作青梅竹马") {
		t.Fatalf("custom relation: %q", got)
	}
}

func TestRelationWithoutUserOnlyNamesAgent(t *testing.T) {
	got := relationBlock(Agent{Name: "小兰", Relation: "搭档"})
	if got != "# 我和对方\n我叫小兰。" {
		t.Fatalf("relation without user = %q", got)
	}
}

// 初见 is a wall-clock window from the first chat: present inside three hours,
// gone after, and absent when there was never a first chat.
func TestBuildPromptFirstMeetWindow(t *testing.T) {
	now := time.Date(2026, 12, 1, 20, 0, 0, 0, time.Local)
	a := sampleAgent()
	a.Relation = "搭档"

	p := BuildPromptWithFirstMeet(a, "# 我是谁\n我是小兰。", "", "", "", "", "", nil, "", now.Add(-2*time.Hour), nil, now)
	if !strings.Contains(p.System, "# 初见") || !strings.Contains(p.System, "搭档") {
		t.Fatalf("初见层该在 3 小时内出现并带上身份:\n%s", p.System)
	}
	if !strings.Contains(p.System, "不会自来熟") {
		t.Fatalf("初见层缺少行为约束:\n%s", p.System)
	}

	gone := BuildPromptWithFirstMeet(a, "# 我是谁\n我是小兰。", "", "", "", "", "", nil, "", now.Add(-4*time.Hour), nil, now)
	if strings.Contains(gone.System, "# 初见") {
		t.Fatalf("超过 3 小时不该还有初见层:\n%s", gone.System)
	}

	never := BuildPromptWithFirstMeet(a, "# 我是谁\n我是小兰。", "", "", "", "", "", nil, "", time.Time{}, nil, now)
	if strings.Contains(never.System, "# 初见") {
		t.Fatalf("没聊过不该有初见层:\n%s", never.System)
	}
}

func TestBuildPromptFirstMeetWithoutRelation(t *testing.T) {
	now := time.Date(2026, 12, 1, 20, 0, 0, 0, time.Local)
	a := sampleAgent()
	a.Relation = ""
	p := BuildPromptWithFirstMeet(a, "# 我是谁\n我是小兰。", "", "", "", "", "", nil, "", now.Add(-time.Hour), nil, now)
	if !strings.Contains(p.System, "身份还没定下来") {
		t.Fatalf("没有身份时初见层该说明只知道称呼:\n%s", p.System)
	}
}

// The resident "# 对方现在的状态" layer was removed: state is a soft hint, not
// a per-turn behavioural rule. Legacy presence text passed by old callers must
// not leak into the system prompt; the launcher-owned time extras still do.
func TestBuildPromptHasNoResidentPresenceLayer(t *testing.T) {
	now := time.Date(2026, 11, 28, 0, 12, 0, 0, time.Local)
	legacyPresence := "# 对方现在的状态\n对方正忙。少说两句，别主动开口。"
	extra := []string{"距离上一次说话已经 5 小时。", "距离上一次关闭启动器已经 2 小时，这是重新打开后的第一句话。"}
	p := BuildPromptWithState(sampleAgent(), "# 我是谁\n我是小兰。", "", "", "", legacyPresence, extra, now)

	for _, id := range p.LayerIDs() {
		if id == "presence" {
			t.Fatalf("常驻 presence 层不应再出现: %v", p.LayerIDs())
		}
	}
	for _, needle := range []string{"# 对方现在的状态", "对方正忙", "别主动开口", "只在被叫到时", "可以正常聊", legacyPresence} {
		if strings.Contains(p.System, needle) {
			t.Fatalf("状态行为规范泄漏进 system（%q）:\n%s", needle, p.System)
		}
	}
	for _, needle := range []string{"距离上一次说话已经 5 小时。", "这是重新打开后的第一句话", "# 现在\n"} {
		if strings.Contains(p.System, needle) {
			t.Fatalf("retired time layer %q came back:\n%s", needle, p.System)
		}
	}

	plain := BuildPromptWithState(sampleAgent(), "# 我是谁\n我是小兰。", "", "", "", "", nil, now)
	for _, id := range plain.LayerIDs() {
		if id == "presence" {
			t.Fatalf("没有状态时不该有 presence 层: %v", plain.LayerIDs())
		}
	}
	if strings.Contains(plain.System, "距离上一次") {
		t.Fatalf("没有间隔时不该有时间补充句:\n%s", plain.System)
	}
}

// 预览与真实 Chat 走同一个 builder；Busy 落盘后预览也不得再出现常驻状态层。
func TestPromptPreviewOmitsPresence(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if err := savePresence(k.agentDir, PresenceBusy, "panel", time.Now()); err != nil {
		t.Fatal(err)
	}
	p := k.PromptPreview()
	for _, id := range p.LayerIDs() {
		if id == "presence" {
			t.Fatalf("PromptPreview 不应再含 presence 层: %v", p.LayerIDs())
		}
	}
	for _, bad := range []string{"# 对方现在的状态", "对方正忙", "别主动开口", "只在被叫到时"} {
		if strings.Contains(p.System, bad) {
			t.Fatalf("PromptPreview 泄漏旧状态行为规范 %q:\n%s", bad, p.System)
		}
	}
}

func TestBuildPromptTimePeriods(t *testing.T) {
	cases := []struct {
		at   time.Time
		want string
	}{
		{time.Date(2026, 1, 2, 0, 30, 0, 0, time.Local), "凌晨 12 点 30 分"},
		{time.Date(2026, 1, 2, 6, 0, 0, 0, time.Local), "上午 6 点 00 分"},
		{time.Date(2026, 1, 2, 12, 15, 0, 0, time.Local), "中午 12 点 15 分"},
		{time.Date(2026, 1, 2, 13, 0, 0, 0, time.Local), "下午 1 点 00 分"},
		{time.Date(2026, 1, 2, 18, 30, 0, 0, time.Local), "傍晚 6 点 30 分"},
		{time.Date(2026, 1, 2, 23, 59, 0, 0, time.Local), "夜晚 11 点 59 分"},
	}
	for _, c := range cases {
		if got := timeBlock(c.at); !strings.Contains(got, c.want) {
			t.Fatalf("%s: %q missing %q", c.at, got, c.want)
		}
	}
}

func TestBuildPromptCapsPersonaAndTotal(t *testing.T) {
	huge := strings.Repeat("人", 9000)
	now := time.Date(2026, 11, 19, 23, 5, 0, 0, time.Local)
	p := BuildPrompt(sampleAgent(), huge, strings.Repeat("记", 5000), strings.Repeat("情", 2000), now)
	if p.Chars > promptBudgetRunes {
		t.Fatalf("prompt %d runes over budget %d", p.Chars, promptBudgetRunes)
	}
	for _, l := range p.Layers {
		if l.ID == "persona" && l.Chars > personaBudgetRunes {
			t.Fatalf("persona layer %d runes over %d", l.Chars, personaBudgetRunes)
		}
		if l.ID == "memory" && l.Chars > memoryBudgetRunes+12 {
			t.Fatalf("memory layer %d runes over %d", l.Chars, memoryBudgetRunes)
		}
		if l.ID == "mood" && l.Chars > moodBudgetRunes+6 {
			t.Fatalf("mood layer %d runes over %d", l.Chars, moodBudgetRunes)
		}
	}
}

func TestPromptHasNoNumbersOrReason(t *testing.T) {
	now := time.Date(2026, 11, 19, 23, 5, 0, 0, time.Local)
	p := BuildPrompt(sampleAgent(), "# 我是谁\n我是小兰。", "", "", now)
	// The rules may *name* forbidden things ("不报……档位"); what must never
	// appear is the hidden reason value itself or raw emotion numbers.
	for _, bad := range []string{"理智", "7500", "8700"} {
		if strings.Contains(p.System, bad) {
			t.Fatalf("prompt leaked %q:\n%s", bad, p.System)
		}
	}
	if !strings.Contains(p.System, "不报模型名") {
		t.Fatalf("rules layer missing:\n%s", p.System)
	}
}

func TestReadMemoryDigestKeepsTailAndNewest(t *testing.T) {
	dir := t.TempDir()
	summaryDir := filepath.Join(dir, "entity", "memory", "_summary")
	if err := os.MkdirAll(summaryDir, 0o755); err != nil {
		t.Fatal(err)
	}
	oldFile := filepath.Join(summaryDir, "2026.11.18.1030.md")
	newFile := filepath.Join(summaryDir, "2026.11.20.1030.md")
	if err := os.WriteFile(oldFile, []byte("旧摘要"), 0o644); err != nil {
		t.Fatal(err)
	}
	body := "旧" + strings.Repeat("旧", 2000) + "最新的记忆"
	if err := os.WriteFile(newFile, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	got := readMemoryDigest(dir)
	if runeLen(got) > memoryBudgetRunes {
		t.Fatalf("digest %d runes over %d", runeLen(got), memoryBudgetRunes)
	}
	if !strings.HasSuffix(got, "最新的记忆") {
		t.Fatalf("digest should keep the tail: %q", got[:20])
	}
	if strings.Contains(got, "旧摘要") {
		t.Fatal("digest should read the newest file only")
	}
	if readMemoryDigest(t.TempDir()) != "" {
		t.Fatal("missing digest should be empty")
	}
}

func TestPromptMarkdownIsReadable(t *testing.T) {
	now := time.Date(2026, 11, 19, 23, 5, 0, 0, time.Local)
	p := BuildPrompt(sampleAgent(), "# 我是谁\n我是小兰。", "", "", now)
	md := p.Markdown("小兰（xiaolan）")
	for _, needle := range []string{"# 提示词预览：小兰（xiaolan）", "## 人格 ·", "## 我和对方 ·", "总字数："} {
		if !strings.Contains(md, needle) {
			t.Fatalf("markdown missing %q:\n%s", needle, md)
		}
	}
	if strings.Contains(md, "## 现在 ·") || strings.Contains(md, "## 此刻 ·") {
		t.Fatalf("retired dynamic layers came back:\n%s", md)
	}
}

func TestPromptDriveLayer(t *testing.T) {
	now := time.Date(2026, 11, 28, 14, 0, 0, 0, time.Local)
	a := Agent{Name: "小兰", UserNickname: "阿辰", UserTitle: "您"}

	p := BuildPromptWithDrive(a, "我是小兰。", "", "", "", "对方在线。", "有点想找你说说话。", nil, now)
	if !strings.Contains(p.System, "# 现在想干什么\n有点想找你说说话。") {
		t.Fatalf("缺少驱动层：\n%s", p.System)
	}
	for _, id := range p.LayerIDs() {
		if id == "presence" {
			t.Fatalf("状态常驻层已删除，不应再出现: %v", p.LayerIDs())
		}
	}
	if strings.Contains(p.System, "对方在线") || strings.Contains(p.System, "# 对方现在的状态") {
		t.Fatalf("旧状态文本泄漏进 system：\n%s", p.System)
	}

	empty := BuildPromptWithDrive(a, "我是小兰。", "", "", "", "对方在线。", "", nil, now)
	for _, id := range empty.LayerIDs() {
		if id == "drive" {
			t.Fatalf("没有念头时不该有驱动层：%v", empty.LayerIDs())
		}
	}
}

// 提示块1必须逐项讲清信息统筹、本地功能、模组与三样非信息统筹功能，而不是
// 旧的泛化 abilities/rules。这里同时锁住“功能=窗口、不写标签”的关键文案。
func TestSystemBlockIsAFunctionGuide(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 0, 0, 0, time.Local)
	p := BuildPrompt(sampleAgent(), "# 我是谁\n我是小兰。", "", "", now)
	system := promptLayerText(p, "system")
	if system == "" {
		t.Fatal("missing system layer")
	}
	for _, want := range []string{
		"# 系统与你同在",
		"每个 [功能] 就是一个窗口",
		"## 你的感知",
		"[时间][模组][功能][对象]：正文",
		"模组：记录事件所在的位置",
		"你写作「我」",
		"查询、回想的答案写作「结果」",
		"### [对话]", "### [查询]", "### [回想]",
		"### 状态与场景",
		"## 模组",
		"## 不在你感知内但可直接操控的功能",
		"关系网：", "记事本：", "文件夹：",
		"模组开放的每一处可进入会话，就是一个 [功能] 窗口",
		"同一个 [功能] 下可以有多个人",
	} {
		if !strings.Contains(system, want) {
			t.Fatalf("system guide missing %q:\n%s", want, system)
		}
	}
	// 不教模型写功能标签；不出现旧 〖〗 许可、旧能力声明、旧单句信息统筹。
	for _, bad := range []string{
		"在内容前面写上", "回复前写", "回复 [查询]", "回复 [身体]", "[查询]停用", "需停用请回复",
		"动作只放在全角〖〗里", "不超过 8 个字", "不能做的：上网", "调用外部工具",
		"# 信息统筹\n最近发生的事，按时间顺序：",
		"### [身体]", "屏幕上的化身", "主动机", // 身体/主动机只由条件提示追加，不常驻
		"## 窗口之间", "当前会话窗口", "消费层", "输入和输出", "不必须", // 机制解释不进提示词
	} {
		if strings.Contains(system, bad) {
			t.Fatalf("system guide contains legacy/tag text %q:\n%s", bad, system)
		}
	}
	if !strings.Contains(p.System, "严禁任何形式的自述行为") {
		t.Fatalf("default prompt must carry the strict self-narration ban:\n%s", p.System)
	}
	// 收束句必须只在 closing 层，并在功能说明与条件之后、生成块之前。
	if got := strings.Count(p.System, promptClosingSentence); got != 1 {
		t.Fatalf("closing sentence appears %d times, want 1", got)
	}
	sysIdx, strictIdx, closingIdx, personaIdx := promptLayerIndex(p, "system"), promptLayerIndex(p, "strict"), promptLayerIndex(p, "closing"), promptLayerIndex(p, "persona")
	if !(sysIdx >= 0 && sysIdx < strictIdx && strictIdx < closingIdx && closingIdx < personaIdx) {
		t.Fatalf("block-1 order wrong: system=%d strict=%d closing=%d persona=%d (%v)", sysIdx, strictIdx, closingIdx, personaIdx, p.LayerIDs())
	}
}

// 查询是智能体自己的动作；结果提示不再教写 [查询] 前缀，停用按窗口/轮次说明。
func TestSystemBlockCarriesQueryStatusAndSceneRulings(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 0, 0, 0, time.Local)
	p := BuildPrompt(sampleAgent(), "# 我是谁\n我是小兰。", "", "", now)
	system := promptLayerText(p, "system")
	for _, want := range []string{
		"这是你能主动使用的自查窗口",
		"它不必等对方来问才启动",
		"要不要在 [对话] 里说、什么时候说，由你决定",
		"在查询窗口回复「停用」",
		"这条规则对所有查询都适用",
		"重名对象会先被记录",
		"[状态] 是关于对方的客观事实",
		"[场景] 不是记录",
		"它只在你所在的场景变化时，以条件提示出现",
		"今天和最近",
		"从「一月内」起",
		"没查到的，不要编",
	} {
		if !strings.Contains(system, want) {
			t.Fatalf("system guide missing ruling %q:\n%s", want, system)
		}
	}
	if strings.Contains(system, "[查询]停用") {
		t.Fatalf("system guide still teaches the old [查询]停用 tag:\n%s", system)
	}
}

// 默认必须有严格自述禁令；主动机 helper 只移除该禁令并把身体条件插到收束句前。
func TestSelfNarrationBanAndActiveBodyHelper(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 0, 0, 0, time.Local)
	a := Agent{Name: "小兰", UserNickname: "阿辰", Relation: "搭档"}
	base := BuildPromptWithHints(a, "我是小兰。", "", "我有点开心。", "", "", "有点想找你说说话。",
		[]string{"我上一句话还没说完，被打断了。"}, nil, now)

	if !strings.Contains(base.System, "严禁任何形式的自述行为") {
		t.Fatalf("default prompt lost strict ban:\n%s", base.System)
	}
	if strings.Contains(base.System, "屏幕上的化身") || strings.Contains(base.System, "### [身体]") {
		t.Fatalf("auto/default prompt must not carry the active-body condition:\n%s", base.System)
	}
	if promptLayerIndex(base, "strict") < 0 {
		t.Fatalf("default prompt lost strict layer: %v", base.LayerIDs())
	}

	cond := "[身体] 条件提示\n可用动作：向对方点点头、摇摇头"
	active := base.WithActiveBody(cond)
	if strings.Contains(active.System, "严禁任何形式的自述行为") {
		t.Fatalf("active body turn still carries the self-narration ban:\n%s", active.System)
	}
	if promptLayerIndex(active, "strict") >= 0 {
		t.Fatalf("active body turn still carries strict layer: %v", active.LayerIDs())
	}
	if !strings.Contains(active.System, cond) {
		t.Fatalf("active body condition missing:\n%s", active.System)
	}
	bodyIdx, closingIdx, personaIdx := promptLayerIndex(active, "body_active"), promptLayerIndex(active, "closing"), promptLayerIndex(active, "persona")
	if !(bodyIdx >= 0 && bodyIdx < closingIdx && closingIdx < personaIdx) {
		t.Fatalf("body condition must sit before closing and before block 2: body=%d closing=%d persona=%d (%v)", bodyIdx, closingIdx, personaIdx, active.LayerIDs())
	}
	// 旧条件与上下文不因 helper 丢失。
	for _, id := range []string{"drive", "persona", "relation"} {
		if promptLayerIndex(active, id) < 0 {
			t.Fatalf("helper dropped layer %q: %v", id, active.LayerIDs())
		}
	}
	for _, id := range []string{"hints", "time", "mood"} {
		if promptLayerIndex(active, id) >= 0 {
			t.Fatalf("retired layer %q came back: %v", id, active.LayerIDs())
		}
	}
	if active.Chars != runeLen(active.System) {
		t.Fatalf("active prompt chars=%d runes=%d", active.Chars, runeLen(active.System))
	}
	// helper 是值语义：不改原 Prompt。
	if !strings.Contains(base.System, "严禁任何形式的自述行为") || promptLayerIndex(base, "body_active") >= 0 {
		t.Fatal("WithActiveBody mutated the input Prompt")
	}
	// 幂等：重复调用不会多出重复层。
	again := active.WithActiveBody(cond)
	if len(again.Layers) != len(active.Layers) || again.System != active.System {
		t.Fatalf("WithActiveBody is not idempotent: %v vs %v", again.LayerIDs(), active.LayerIDs())
	}

	// 只去掉禁令、不加条件也成立（供调用方自行组织条件）。
	lifted := base.WithoutSelfNarrationBan()
	if strings.Contains(lifted.System, "严禁任何形式的自述行为") || promptLayerIndex(lifted, "strict") >= 0 {
		t.Fatalf("WithoutSelfNarrationBan did not lift the ban: %v", lifted.LayerIDs())
	}
	if promptLayerIndex(lifted, "closing") < 0 || promptLayerIndex(lifted, "persona") < 0 {
		t.Fatalf("lift helper dropped closing/persona: %v", lifted.LayerIDs())
	}
	if lifted.Chars != runeLen(lifted.System) {
		t.Fatalf("lifted prompt chars mismatch")
	}
}

// 通用条件 helper：插在旧条件之后、收束句之前；同 ID 幂等；不碰禁令。
func TestConditionHelperInsertsBeforeClosing(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 0, 0, 0, time.Local)
	base := BuildPromptWithFirstMeet(sampleAgent(), "我是小兰。", "", "", "", "", "", nil, "", now.Add(-time.Hour), nil, now)
	if promptLayerIndex(base, "firstmeet") < 0 || promptLayerIndex(base, "closing") < 0 {
		t.Fatalf("base missing firstmeet/closing: %v", base.LayerIDs())
	}
	p := base.WithCondition("scene", "场景条件", SceneConditionText("家"))
	firstIdx, sceneIdx, closingIdx, personaIdx := promptLayerIndex(p, "firstmeet"), promptLayerIndex(p, "scene"), promptLayerIndex(p, "closing"), promptLayerIndex(p, "persona")
	if !(firstIdx >= 0 && firstIdx < sceneIdx && sceneIdx < closingIdx && closingIdx < personaIdx) {
		t.Fatalf("condition order wrong: firstmeet=%d scene=%d closing=%d persona=%d (%v)", firstIdx, sceneIdx, closingIdx, personaIdx, p.LayerIDs())
	}
	if !strings.Contains(p.System, "严禁任何形式的自述行为") {
		t.Fatal("generic condition must not lift the default ban")
	}
	if got := promptLayerText(p, "scene"); got != "[场景] 你现在在「家」。" {
		t.Fatalf("scene condition text = %q", got)
	}
	// 同 ID 替换，不重复加层。
	again := p.WithCondition("scene", "场景条件", SceneConditionText("学校"))
	if len(again.Layers) != len(p.Layers) {
		t.Fatalf("same-id condition duplicated: %v", again.LayerIDs())
	}
	if got := promptLayerText(again, "scene"); got != "[场景] 你现在在「学校」。" {
		t.Fatalf("scene condition not replaced: %q", got)
	}
	// 空条件/空场景 no-op。
	if empty := p.WithCondition("x", "空", "   "); empty.System != p.System {
		t.Fatal("empty condition changed prompt")
	}
	if noScene := p.WithSceneCondition("  "); noScene.System != p.System {
		t.Fatal("empty scene changed prompt")
	}
	if p.Chars != runeLen(p.System) {
		t.Fatalf("condition prompt chars mismatch")
	}
}

// 场景不再作为常驻层；旧 body 参数只保留为隔离记录，不再有旧 "# 身体" 指令。
func TestLegacySceneAndBodyLayersAreGone(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 0, 0, 0, time.Local)
	home := Agent{Name: "小兰", Scene: "家"}
	resident := BuildPrompt(home, "我是小兰。", "", "", now)
	if promptLayerIndex(resident, "scene") >= 0 || strings.Contains(resident.System, "# 所在场景") || strings.Contains(resident.System, "你所在的场景叫「家」。") {
		t.Fatalf("old resident scene layer leaked: %v\n%s", resident.LayerIDs(), resident.System)
	}
	legacyBody := "[10:00][房间][身体][我]：站得挺直\n[10:02][房间][身体][我]：歪头"
	p := BuildPromptWithObjectAndBody(home, "我是小兰。", "", "", "", "对方在线。", "", nil, "", "", "", time.Time{}, nil, "", "", legacyBody, now)
	if idx := promptLayerIndex(p, "body"); idx < 0 {
		t.Fatalf("legacy body records compatibility layer missing: %v", p.LayerIDs())
	} else if p.Layers[idx].Title != "近来的身体记录" {
		t.Fatalf("legacy body layer title = %q", p.Layers[idx].Title)
	}
	if strings.Contains(p.System, "# 身体\n") || strings.Contains(p.System, "# 身体\r") {
		t.Fatalf("old # 身体 instruction layer leaked:\n%s", p.System)
	}
	if strings.Contains(p.System, "对方在线") || strings.Contains(p.System, "# 对方现在的状态") {
		t.Fatalf("legacy presence leaked:\n%s", p.System)
	}
}

func promptLayerIndex(p Prompt, id string) int {
	for i, l := range p.Layers {
		if l.ID == id {
			return i
		}
	}
	return -1
}

func promptLayerText(p Prompt, id string) string {
	if i := promptLayerIndex(p, id); i >= 0 {
		return p.Layers[i].Body
	}
	return ""
}
