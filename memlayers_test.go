package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func memTestAgent() Agent {
	return Agent{Slug: "a", Name: "小兰", UserNickname: "阿辰"}
}

func TestLiveWindowDropsStatusAndCapsRounds(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	var events []HubEvent
	for i := 0; i < 20; i++ {
		at := now.Add(time.Duration(i) * time.Minute).Format("2006-01-02 15:04")
		events = append(events,
			HubEvent{At: at, Function: FuncChat, Actor: ActorUser, Text: "user", Visibility: VisibilityAgent},
			HubEvent{At: at, Function: FuncChat, Actor: ActorAgent, Text: "agent", Visibility: VisibilityAgent},
			HubEvent{At: at, Function: "状态", Actor: ActorUser, Text: "上线了", Visibility: VisibilityAgent},
		)
	}
	got, n := NewMemLayers(t.TempDir()).LiveWindow(events, memTestAgent(), now)
	if n == 0 {
		t.Fatal("window is empty")
	}
	if strings.Contains(got, "上线了") {
		t.Fatalf("status line leaked into window:\n%s", got)
	}
	if strings.Count(got, "[chat]") != 0 && strings.Count(got, "用户") > 0 {
		t.Logf("labels: %s", got)
	}
	// 16 轮 = 16 条用户发言。
	if c := strings.Count(got, "小兰：agent"); c > 16 {
		t.Fatalf("expected at most 16 rounds, got %d", c)
	}
}

func TestLiveWindowKeepsNewestUnderCharBudget(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	var events []HubEvent
	long := strings.Repeat("很长的内容", 60)
	for i := 0; i < 12; i++ {
		at := now.Add(time.Duration(i) * time.Minute).Format("2006-01-02 15:04")
		events = append(events,
			HubEvent{At: at, Function: FuncChat, Actor: ActorUser, Text: long, Visibility: VisibilityAgent},
			HubEvent{At: at, Function: FuncChat, Actor: ActorAgent, Text: long, Visibility: VisibilityAgent},
		)
	}
	got, _ := NewMemLayers(t.TempDir()).LiveWindow(events, memTestAgent(), now)
	if runeLen(got) > memWindowRunes*2 {
		t.Fatalf("window too big: %d runes", runeLen(got))
	}
	// 尾巴一定是最后一条。
	if !strings.HasSuffix(got, "很长的内容") {
		t.Fatalf("window does not end at the newest line: %.80s", got)
	}
}

func TestLiveWindowCarriesDatesInLines(t *testing.T) {
	now := time.Date(2026, 12, 14, 22, 41, 0, 0, time.Local)
	events := []HubEvent{
		{At: "2026-12-13 18:17", Function: FuncChat, Actor: ActorAgent, Text: "傍晚六点过一刻，星期日", Visibility: VisibilityAgent},
		{At: "2026-12-14 22:41", Function: FuncChat, Actor: ActorUser, Text: "现在几点了", Visibility: VisibilityAgent},
		{At: "2026-12-14 22:41", Function: FuncChat, Actor: ActorAgent, Text: "周一夜里，十点过三刻", Visibility: VisibilityAgent},
	}
	got, n := NewMemLayers(t.TempDir()).LiveWindow(events, memTestAgent(), now)
	if n != 3 {
		t.Fatalf("expected 3 event lines, got %d", n)
	}
	if strings.Contains(got, "——") {
		t.Fatalf("lines already carry dates; no day divider expected:\n%s", got)
	}
	yesterday := "[2026-12-13][18:17][BAB][对话][我]：傍晚六点过一刻，星期日"
	today := "[2026-12-14][22:41][BAB][对话][阿辰]：现在几点了"
	if !strings.Contains(got, yesterday) || !strings.Contains(got, today) {
		t.Fatalf("missing dated event lines:\n%s", got)
	}
	if strings.Index(got, "[2026-12-13]") > strings.Index(got, "[2026-12-14]") {
		t.Fatalf("event lines out of order:\n%s", got)
	}
}

func TestSummaryBlockOrdersDays(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	m := NewMemLayers(t.TempDir())
	if err := m.WriteDaily(now, "- 今天的事"); err != nil {
		t.Fatal(err)
	}
	if err := m.WriteDaily(now.AddDate(0, 0, -1), "- 昨天的事"); err != nil {
		t.Fatal(err)
	}
	got := m.SummaryBlock(now)
	if !strings.Contains(got, "## 昨天") || !strings.Contains(got, "## 今天") {
		t.Fatalf("missing day headers: %s", got)
	}
	if strings.Index(got, "昨天的事") > strings.Index(got, "今天的事") {
		t.Fatalf("days out of order: %s", got)
	}
	if strings.Contains(got, "## 前天") {
		t.Fatalf("unexpected empty day header: %s", got)
	}
}

func TestMineSearchTakesTopByImportance(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	m := NewMemLayers(t.TempDir())
	entries := []MineEntry{
		{Date: "2026年11月29日", Importance: 2, Text: "对方说过喜欢吃面"},
		{Date: "2026年11月30日", Importance: 5, Text: "对方答应周末一起去看海"},
		{Fuzzy: "一月内", Importance: 3, Text: "对方提到工作很累"},
		{Date: "2026年10月01日", Importance: 4, Text: "对方骂了我，我记住了"},
	}
	if err := m.MineAppend(entries, now); err != nil {
		t.Fatal(err)
	}
	got, hits := m.MineSearch("你还记得看海那件事吗", now)
	if !strings.Contains(got, "看海") {
		t.Fatalf("expected the important entry, got: %s", got)
	}
	if len(hits) == 0 {
		t.Fatal("expected hits so the recall can be logged")
	}
	if strings.Count(got, "- ") > memMineLimit {
		t.Fatalf("too many entries: %s", got)
	}
	if block, _ := m.MineSearch("今天天气怎么样", now); block != "" {
		t.Fatal("unrelated query should find nothing")
	}
	// 反问里的“记得吗”不该算关键词：一条都不该命中。
	if _, hits := m.MineSearch("你还记得吗", now); len(hits) != 0 {
		t.Fatalf("stop words should not match anything, got %d", len(hits))
	}
}

func TestMineQueryForOnlyCues(t *testing.T) {
	m := NewMemLayers(t.TempDir())
	if m.MineQueryFor("今天吃什么") != "" {
		t.Fatal("ordinary sentence should not open the mine")
	}
	if m.MineQueryFor("你还记得那次看海吗") == "" {
		t.Fatal("cue should open the mine")
	}
}

func TestMigrateOldRulesIsIdempotent(t *testing.T) {
	dir := t.TempDir()
	agentDir := dir
	m := NewMemLayers(agentDir)
	if err := writeFileForTest(m.dir+"/2026.11.20.txt", "2026.11.20\n\n[10:00][BAB][对话][用户]：今天很累\n[10:01][BAB][状态][用户]：上线了\n[10:02][BAB][对话][小兰]：那我陪你坐一会儿\n"); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	if err := m.MigrateOldRules(agentDir, memTestAgent(), now); err != nil {
		t.Fatal(err)
	}
	all, err := m.MineAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 {
		t.Fatalf("expected one migrated entry, got %d", len(all))
	}
	if strings.Contains(all[0].Text, "上线了") {
		t.Fatalf("status line leaked into memory: %s", all[0].Text)
	}
	if all[0].Date != "2026年11月20日" {
		t.Fatalf("bad date: %s", all[0].Date)
	}
	if err := m.MigrateOldRules(agentDir, memTestAgent(), now); err != nil {
		t.Fatal(err)
	}
	all2, _ := m.MineAll()
	if len(all2) != len(all) {
		t.Fatalf("migration is not idempotent: %d -> %d", len(all), len(all2))
	}
}

func TestPromptCarriesMemoryLayers(t *testing.T) {
	a := memTestAgent()
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	p := BuildPromptWithMemoryLayers(a, "我是小兰。", "", "", "", "", "", nil, "[2026-12-04][12:00][BAB][对话][阿辰]：在吗", "## 今天\n- 聊了几句", "- 2026年11月29日（非常重要）：看海", time.Time{}, nil, now)
	for _, want := range []string{"# 信息统筹", "# 信息统筹日志摘要", "# 我的记忆", "## 今天"} {
		if !strings.Contains(p.System, want) {
			t.Fatalf("prompt missing %q:\n%s", want, p.System)
		}
	}
	if strings.Contains(p.System, "# 我记得的最近") {
		t.Fatal("legacy digest layer should be gone when memory is empty")
	}
}

func writeFileForTest(path, body string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(body), 0o644)
}

func TestMineUsageAndMarkdown(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	m := NewMemLayers(t.TempDir())
	entries := []MineEntry{
		{ID: "a", Date: "2026年12月03日", Importance: 4, Text: "对方说想过年一起回家"},
		{ID: "b", Fuzzy: "一月内", Importance: 2, Text: "对方提过想养一只猫"},
	}
	if err := m.MineAppend(entries, now); err != nil {
		t.Fatal(err)
	}
	_, hits := m.MineSearch("过年回家", now)
	if len(hits) == 0 {
		t.Fatal("expected a hit")
	}
	m.MineAttempt(true)
	m.MineAttempt(false)
	ids := make([]string, 0, len(hits))
	for _, h := range hits {
		ids = append(ids, h.ID)
	}
	m.MarkMineUsed(ids, now)
	attempts, gotHits := m.MineUsageStats()
	if attempts != 2 || gotHits != 1 {
		t.Fatalf("usage not recorded: attempts=%d hits=%d", attempts, gotHits)
	}
	note := MineRecallNote(hits)
	if !strings.Contains(note, "我想起了") || !strings.Contains(note, "过年") {
		t.Fatalf("unexpected recall note: %s", note)
	}
	md := m.MineMarkdown(now, "枫")
	if !strings.Contains(md, "# 枫的记忆") || !strings.Contains(md, "共 2 条") || !strings.Contains(md, "想养一只猫") {
		t.Fatalf("unexpected markdown: %s", md)
	}
	// 取用过的条目会被扣分，再搜同一句时仍能命中但排在后面；这里只验证不崩。
	if block, _ := m.MineSearch("过年回家", now); block == "" {
		t.Fatal("used entry should still be searchable")
	}
}

func TestMineRecallNoteStripsSpeakerPrefixes(t *testing.T) {
	note := MineRecallNote([]MineEntry{{Date: "2026年11月29日", Text: "18:49 阿辰：在吗；18:50 我：看海回来路上想到你说的那句话"}})
	if strings.Contains(note, "18:49") || strings.Contains(note, "阿辰：") {
		t.Fatalf("prefix not stripped: %s", note)
	}
	if !strings.Contains(note, "看海") {
		t.Fatalf("expected readable text: %s", note)
	}
}
