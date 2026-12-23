package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func catalogTestNow() time.Time {
	return time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local)
}

// catalogTestTimeline builds a timeline that mixes:
//   - new items with explicit module/function/actor fields,
//   - old items whose source only exists in the canonical line header,
//   - a brain-compressed item without any header.
func catalogTestTimeline(t *testing.T) *MemoryTimeline {
	t.Helper()
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{
		{ID: "t1", At: "2026-12-22 10:00", Text: "[2026-12-22 10:00][BAB][对话][阿辰]：在吗"},
	}
	m.state.Layers[MemoryRecent] = []MemoryTimelineItem{
		{ID: "r1", At: "2026-12-20 09:00", Text: "[2026-12-20 09:00][BAB][思考][我]：想着周末去看海"},
	}
	m.state.Layers[MemoryWithinMonth] = []MemoryTimelineItem{
		{ID: "e1", At: "2026-12-10 18:00", Text: "[2026-12-10 18:00][BAB][对话][阿辰]：我们去看海吧", Module: "BAB", Function: "对话", Actor: "用户"},
		{ID: "e2", At: "2026-12-10 18:05", Text: "我把去看海的事记在了心里"},
	}
	m.state.Layers[MemoryYearAgo] = []MemoryTimelineItem{
		{ID: "y1", At: "2025-12-01 10:00", Text: "[2025-12-01 10:00][QQ][对话][阿辰]：去年也说好去看海"},
	}
	return m
}

func TestMemoryCatalogGroupsByFunctionAndDate(t *testing.T) {
	m := catalogTestTimeline(t)
	c := m.Catalog()
	if c.Total != 5 || c.DayCount != 4 {
		t.Fatalf("catalog totals = %d entries / %d days, want 5 / 4", c.Total, c.DayCount)
	}
	if c.FirstDay != "2025-12-01" || c.LastDay != "2026-12-22" {
		t.Fatalf("catalog range = %s..%s", c.FirstDay, c.LastDay)
	}
	// 对话 = BAB two + QQ one; 思考 one; header-less compressed item = 未分.
	byName := map[string]MemoryCatalogFunction{}
	for _, f := range c.Functions {
		byName[memorySourceLabel(f.Module, f.Function)] = f
	}
	if f := byName["对话"]; f.Count != 2 {
		t.Fatalf("BAB 对话 count = %+v", f)
	}
	if f := byName["QQ·对话"]; f.Count != 1 || f.FirstDay != "2025-12-01" {
		t.Fatalf("QQ 对话 = %+v", f)
	}
	if f := byName["思考"]; f.Count != 1 {
		t.Fatalf("思考 = %+v", f)
	}
	if f := byName["未分"]; f.Count != 1 {
		t.Fatalf("未分 = %+v", f)
	}
	var day10 *MemoryCatalogDay
	for i := range c.Days {
		if c.Days[i].Day == "2026-12-10" {
			day10 = &c.Days[i]
		}
	}
	if day10 == nil || day10.Count != 2 {
		t.Fatalf("2026-12-10 day = %+v", day10)
	}
	foundBare := false
	for _, e := range c.Entries {
		if e.ID == "e2" {
			foundBare = e.Module == "未分" && e.Function == "未分" && e.When == "2026年12月10日"
		}
		if e.ID == "t1" {
			if e.Actor != "阿辰" || e.Body != "在吗" || e.Module != "BAB" || e.Function != "对话" {
				t.Fatalf("parsed entry = %+v", e)
			}
		}
	}
	if !foundBare {
		t.Fatalf("header-less memory was not kept as 未分: %+v", c.Entries)
	}
	overview := c.OverviewText(0)
	for _, want := range []string{
		"共 5 条 · 4 天", "按功能：", "按日期：", "- 2026-12-22（1 条）：对话 1",
		"- 2026-12-10（2 条）：", "QQ·对话 1 条/1 天",
	} {
		if !strings.Contains(overview, want) {
			t.Fatalf("overview missing %q:\n%s", want, overview)
		}
	}
}

func TestMemoryCatalogDateQueriesAreFirstPerson(t *testing.T) {
	m := catalogTestTimeline(t)
	now := catalogTestNow()
	cases := []struct {
		q      string
		want   []string
		absent []string
	}{
		{
			q: "2026年12月10日",
			want: []string{
				"2026年12月10日，阿辰对我说：我们去看海吧",
				"2026年12月10日，我把去看海的事记在了心里",
			},
			absent: []string{"2025年12月1日", "2026年12月22日"},
		},
		{
			q:    "去年",
			want: []string{"2025年12月1日，阿辰对我说：去年也说好去看海"},
		},
		{
			q:    "上周",
			want: []string{"2026年12月10日，阿辰对我说：我们去看海吧"},
		},
		{
			q:    "12月20日",
			want: []string{"2026年12月20日，我想着周末去看海"},
		},
		{
			q:    "这个月",
			want: []string{"2026年12月22日，阿辰对我说：在吗", "2026年12月10日，我把去看海的事记在了心里"},
		},
		{
			q:      "2026年11月",
			absent: []string{"2026年12月10日"},
		},
	}
	for _, tc := range cases {
		text, handled := m.CatalogRecallText(tc.q, now, recallBudgetRunes)
		if !handled {
			t.Fatalf("%q should be a catalog query", tc.q)
		}
		for _, w := range tc.want {
			if !strings.Contains(text, w) {
				t.Errorf("%q missing %q:\n%s", tc.q, w, text)
			}
		}
		for _, w := range tc.absent {
			if strings.Contains(text, w) {
				t.Errorf("%q should not contain %q:\n%s", tc.q, w, text)
			}
		}
	}
	// A date with no memory must say so instead of inventing one.
	text, handled := m.CatalogRecallText("昨天", now, recallBudgetRunes)
	if !handled || !strings.Contains(text, "没有 昨天 这一段") {
		t.Fatalf("empty date = %q handled=%v", text, handled)
	}
}

func TestMemoryCatalogOverviewAndFunctionQueries(t *testing.T) {
	m := catalogTestTimeline(t)
	now := catalogTestNow()

	text, handled := m.CatalogRecallText("总目", now, recallBudgetRunes)
	if !handled || !strings.Contains(text, "我记得这些日子") || !strings.Contains(text, "- 2026-12-10（2 条）") {
		t.Fatalf("overview = %q handled=%v", text, handled)
	}
	// 回忆/查询 are verbs here, not function filters.
	for _, q := range []string{"回忆总目", "查询总目", "回忆一下总目"} {
		if got, ok := m.CatalogRecallText(q, now, recallBudgetRunes); !ok || !strings.Contains(got, "共 5 条") {
			t.Fatalf("%q should be an unfiltered overview, got %q ok=%v", q, got, ok)
		}
	}

	// 对话总目: catalog filtered to the 对话 function (BAB + QQ).
	text, handled = m.CatalogRecallText("对话总目", now, recallBudgetRunes)
	if !handled {
		t.Fatal("对话总目 should be handled")
	}
	if !strings.Contains(text, "共 3 条 · 3 天") || !strings.Contains(text, "对话 2 条/2 天") || !strings.Contains(text, "QQ·对话 1 条/1 天") {
		t.Fatalf("function overview = %q", text)
	}
	if strings.Contains(text, "思考") || strings.Contains(text, "未分") {
		t.Fatalf("function overview leaked other sources: %q", text)
	}

	// 思考 (function only, no catalog cue) → all 思考 memories in first person.
	text, handled = m.CatalogRecallText("思考", now, recallBudgetRunes)
	if !handled || !strings.Contains(text, "和「思考」有关的事") || !strings.Contains(text, "2026年12月20日，我想着周末去看海") {
		t.Fatalf("function query = %q handled=%v", text, handled)
	}

	// Keyword questions must stay on the classic path, not be swallowed as a
	// function filter just because they mention 对话.
	for _, q := range []string{"看海", "上次对话里说的看海", "我们以前聊过的"} {
		if _, handled := m.CatalogRecallText(q, now, recallBudgetRunes); handled {
			t.Fatalf("%q must not be treated as a catalog query", q)
		}
	}
}

func TestMemoryCatalogDateSpanUsesExistingTimeWords(t *testing.T) {
	now := catalogTestNow()
	cases := []struct {
		text     string
		from, to string
		ok       bool
	}{
		{"2026年12月10日发生了什么", "2026-12-10", "2026-12-10", true},
		{"2026-12-17 到 2026-12-19", "2026-12-17", "2026-12-19", true},
		{"12月10号", "2026-12-10", "2026-12-10", true},
		{"昨天", "2026-12-21", "2026-12-21", true},
		{"大前天", "2026-12-19", "2026-12-19", true},
		{"上周", "2026-12-09", "2026-12-15", true},
		{"这个月", "2026-12-01", "2026-12-22", true},
		{"上个月", "2026-11-01", "2026-11-30", true},
		{"2025年", "2025-01-01", "2025-12-31", true},
		{"2025年12月", "2025-12-01", "2025-12-31", true},
		{"去年", "2025-01-01", "2025-12-31", true},
		{"最近3天", "2026-12-20", "2026-12-22", true},
		{"5天前", "2026-12-17", "2026-12-17", true},
		{"看海", "", "", false},
	}
	for _, tc := range cases {
		from, to, _, ok := memoryDateSpanOf(tc.text, now)
		if ok != tc.ok || from != tc.from || to != tc.to {
			t.Errorf("memoryDateSpanOf(%q) = %s..%s ok=%v, want %s..%s ok=%v", tc.text, from, to, ok, tc.from, tc.to, tc.ok)
		}
	}
}

func TestMemoryFirstPersonRendering(t *testing.T) {
	cases := []struct {
		e    MemoryCatalogEntry
		want string
	}{
		{MemoryCatalogEntry{When: "2026年12月10日", Actor: "阿辰", Body: "在吗"}, "2026年12月10日，阿辰对我说：在吗"},
		{MemoryCatalogEntry{When: "2026年12月10日", Actor: "我", Body: "去海边"}, "2026年12月10日，我去海边"},
		{MemoryCatalogEntry{When: "2026年12月10日", Actor: "我", Body: "我们去看海"}, "2026年12月10日，我们去看海"},
		{MemoryCatalogEntry{When: "2026年12月10日", Actor: "结果", Body: "天气晴"}, "2026年12月10日，我查到：天气晴"},
		{MemoryCatalogEntry{When: "2026年12月10日", Body: "想养一只猫"}, "2026年12月10日，我想养一只猫"},
		{MemoryCatalogEntry{When: "", Body: "很久的事"}, "很久以前，我很久的事"},
	}
	for _, tc := range cases {
		if got := memoryFirstPersonEntry(tc.e); got != tc.want {
			t.Errorf("firstPerson(%+v) = %q, want %q", tc.e, got, tc.want)
		}
	}
}

func TestMemoryRecallCatalogDispatchWritesFirstPersonRecallMe(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	k.memTimeline.mu.Lock()
	k.memTimeline.state.Layers[MemoryYearAgo] = []MemoryTimelineItem{{
		ID: "old-sea", At: "2025-12-01 10:00",
		Text: "[2025-12-01 10:00][BAB][对话][阿辰]：我们说好周末去看海",
	}}
	k.memTimeline.mu.Unlock()
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.Local)
	res, err := k.DispatchWindow(RecallFunctionWindow(), WindowMessage{Text: "2025年"}, now)
	if err != nil || res.ResultID == "" {
		t.Fatalf("recall dispatch = %+v err=%v", res, err)
	}
	hub := k.hub.PromptHistory(10)
	if !strings.Contains(hub, "[BAB][回忆][我]：2025年") {
		t.Fatalf("request not recorded as [回忆][我]: %s", hub)
	}
	if !strings.Contains(hub, "[BAB][回忆][我]：2025年12月1日，阿辰对我说：我们说好周末去看海") {
		t.Fatalf("recalled episode not written as first-person [回忆][我]: %s", hub)
	}
	// The result is an agent-owned recollection (object 我), not a [结果] blob.
	for _, e := range k.hub.Recent(20) {
		if e.Function == FuncRecall && strings.Contains(e.Text, "我们说好周末去看海") && e.Actor != ActorAgent {
			t.Fatalf("recall result actor = %q, want agent (我)", e.Actor)
		}
	}
	if live := k.liveContext(k.agent, now); !strings.Contains(live, "[BAB][回忆][我]：2025年12月1日") {
		t.Fatalf("first-person recall not in active context: %s", live)
	}

	// 总目 must come back as a date index under the same [回忆][我] line.
	res2, err := k.DispatchWindow(RecallFunctionWindow(), WindowMessage{Text: "总目"}, now)
	if err != nil || res2.ResultID == "" {
		t.Fatalf("overview dispatch = %+v err=%v", res2, err)
	}
	hub = k.hub.PromptHistory(20)
	if !strings.Contains(hub, "[BAB][回忆][我]：我记得这些日子") || !strings.Contains(hub, "2025-12-01（1 条）") {
		t.Fatalf("catalog overview not in hub: %s", hub)
	}
}

func TestMemoryCatalogCaptureKeepsSource(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	timeline := newMemoryTimeline(k.agentDir, k.agent)
	timeline.Prime(k.info, k.agent)
	if err := k.info.SetLocalRule(FuncChat, true, 1); err != nil {
		t.Fatal(err)
	}
	at := time.Now()
	k.recordRef(HubEvent{At: at.Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorUser, Text: "记一下这件事", Memory: MemoryWrite})
	k.recordRef(HubEvent{At: at.Add(time.Minute).Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorUser, Text: "第二件事", Memory: MemoryWrite})
	if n := timeline.Capture(k.info, k.agent, at); n != 1 {
		t.Fatalf("captured = %d", n)
	}
	it := timeline.state.Layers[MemoryToday][0]
	if it.Module != "BAB" || it.Function != FuncChat || it.Actor != "阿辰" {
		t.Fatalf("captured item lost its source: %+v", it)
	}
	if !strings.Contains(it.Text, "[BAB][对话][阿辰]：记一下这件事") {
		t.Fatalf("captured line should use the agent's nickname, got %q", it.Text)
	}
	c := timeline.Catalog()
	if c.Total != 1 || c.Functions[0].Function != FuncChat {
		t.Fatalf("catalog after capture = %+v", c)
	}
}

func TestMemoryCatalogIncludesLegacyDayLogsAndMatchesTotals(t *testing.T) {
	dir := t.TempDir()
	m := newMemoryTimeline(dir, Agent{Name: "小兰"})
	m.fresh = false
	m.state.Layers[MemoryRecent] = []MemoryTimelineItem{
		memItem("r1", "2026-12-20 09:00", "[2026-12-20 09:00][BAB][对话][阿辰]：最近的事"),
	}
	m.saveLocked()
	writeMemoryTestFile(t, dir, "entity/memory/2026.12.21.txt",
		"2026.12.21\n\n[2026-12-21][09:00][BAB][对话][用户]：早\n[2026-12-21][09:01][BAB][对话][我]：早呀，去看海吗\n09:10 我：旧格式一行\n")
	c := m.Catalog()
	tot := MemoryTotalsFromDir(dir)
	if c.Total != tot.Entries || c.DayCount != tot.Days {
		t.Fatalf("catalog %d 条/%d 天 must equal MemoryTotals %d 条/%d 天", c.Total, c.DayCount, tot.Entries, tot.Days)
	}
	if c.Total != 4 || c.DayCount != 2 {
		t.Fatalf("catalog = %d 条 / %d 天, want 4 / 2", c.Total, c.DayCount)
	}
	overview := c.OverviewText(0)
	if !strings.Contains(overview, "旧日志") || !strings.Contains(overview, "- 2026-12-21（3 条）") {
		t.Fatalf("overview should show the old-log source: %s", overview)
	}
	text, handled := m.CatalogRecallText("2026年12月21日", catalogTestNow(), recallBudgetRunes)
	if !handled || !strings.Contains(text, "2026年12月21日，你对我说：早") ||
		!strings.Contains(text, "2026年12月21日，我早呀，去看海吗") ||
		!strings.Contains(text, "2026年12月21日，我旧格式一行") {
		t.Fatalf("legacy date recall = %q handled=%v", text, handled)
	}
	if hits := m.legacyByKeyword([]string{"看海"}, 2); len(hits) != 1 || hits[0].Layer != memoryLegacyLayer {
		t.Fatalf("legacy keyword hits = %+v", hits)
	}
	md := m.Markdown("小兰")
	if !strings.Contains(md, "## 旧日志") || !strings.Contains(md, "旧格式一行") {
		t.Fatalf("export should include old day logs: %s", md)
	}
}

func TestRecallRenameKeepsOldRowsAndRulesReadable(t *testing.T) {
	if func() string { return FuncRecall }() != "回忆" {
		t.Fatalf("FuncRecall = %q, want 回忆", FuncRecall)
	}
	if got := displayFunction("回想"); got != FuncRecall {
		t.Fatalf("old 回想 rows should display as 回忆, got %q", got)
	}
	old := HubEvent{Format: 2, At: "2025-10-01 10:00", Project: ProjectBAB, Function: "回想", Actor: ActorAgent, Text: "旧行", Visibility: VisibilityAgent}
	if line := old.LineWith(Agent{Name: "小兰"}); !strings.Contains(line, "[BAB][回忆][我]：旧行") {
		t.Fatalf("legacy 回想 row rendered as %q", line)
	}
	// Old saved context rules keyed by 回想 must still apply to the 回忆 window.
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "entity", "state", "info_context.json")
	if err := os.MkdirAll(filepath.Dir(cfgPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cfgPath, []byte(`{"rules":{"BAB|回想":{"include":true,"max":7}}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	s := NewInfoStore(dir, nil)
	found := false
	for _, set := range s.Settings() {
		if set.Function == FuncRecall {
			found = true
			if !set.Include || set.Max != 7 {
				t.Fatalf("old 回想 rule not applied to 回忆: %+v", set)
			}
		}
	}
	if !found {
		t.Fatal("回忆 not listed in settings")
	}
}
