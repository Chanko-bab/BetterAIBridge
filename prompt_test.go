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
	want := []string{"persona", "relation", "time", "mood", "memory", "ability", "rules"}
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
		"2026 年 11 月 19 日，星期四，夜晚 11 点 05 分。",
		"# 此刻\n我有点开心。",
		"# 我记得的最近\n11 月 18 日 聊了工作。",
		"不能做的：上网、查资料",
		"动作只放在全角〖〗里",
	} {
		if !strings.Contains(p.System, needle) {
			t.Fatalf("system missing %q:\n%s", needle, p.System)
		}
	}
	if p.Chars != runeLen(p.System) {
		t.Fatalf("chars = %d, system runes = %d", p.Chars, runeLen(p.System))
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
	if !strings.Contains(p.System, "上午 9 点 00 分") {
		t.Fatalf("time block wrong:\n%s", p.System)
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
	for _, needle := range []string{"距离上一次说话已经 5 小时。", "这是重新打开后的第一句话"} {
		if !strings.Contains(p.System, needle) {
			t.Fatalf("system missing %q:\n%s", needle, p.System)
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
	for _, needle := range []string{"# 提示词预览：小兰（xiaolan）", "## 人格 ·", "## 现在 ·", "总字数："} {
		if !strings.Contains(md, needle) {
			t.Fatalf("markdown missing %q:\n%s", needle, md)
		}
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
