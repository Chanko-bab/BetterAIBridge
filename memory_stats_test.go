package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeMemoryTestFile(t *testing.T, root, rel, body string) {
	t.Helper()
	p := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// seedUnifiedMemoryStats lays down every memory source at once:
// timeline 3 items (2 days), legacy day-txt 3 event lines (1 day),
// 1 visible legacy mine entry, 1 daily md, 1 _summary md.
func seedUnifiedMemoryStats(t *testing.T, root string) {
	t.Helper()
	timeline := `{"schema":1,"layers":{
		"今天":[{"id":"t1","at":"2026-12-22 10:00","text":"今天一"},{"id":"t2","at":"2026-12-22 10:01","text":"今天二"}],
		"一月前":[{"id":"m1","at":"2026-11-01 09:00","text":"一月前的事"}]}}`
	writeMemoryTestFile(t, root, "entity/memory/timeline.json", timeline)
	writeMemoryTestFile(t, root, "entity/memory/2026.12.21.txt",
		"2026.12.21\n\n凌晨\n[2026-12-21][09:00][BAB][对话][用户]：早\n[2026-12-21][09:01][BAB][对话][我]：早呀\n09:10 我：旧格式一行\n这不是事件行\n")
	block, _ := json.Marshal(MineEntry{Schema: 1, ID: "old-1", At: "2026-12-20T00:00:00+08:00", Date: "2026年12月20日", Importance: 2, Text: "旧块"})
	derived, _ := json.Marshal(MineEntry{Schema: 1, ID: "old-1#0", At: "2026-12-20T09:00:00+08:00", Date: "2026年12月20日", Importance: 2, Text: "拆出来的一条", Parent: "old-1", Splitter: "rule-v1"})
	tomb, _ := json.Marshal(MineEntry{Schema: 1, ID: "old-1#tomb", At: "2026-12-21T00:00:00+08:00", Superseded: true, SupersededBy: []string{"old-1#0"}, Text: "（这块已拆成单条）"})
	writeMemoryTestFile(t, root, "entity/memory/mine.jsonl", string(block)+"\n"+string(derived)+"\n"+string(tomb)+"\n")
	writeMemoryTestFile(t, root, "entity/memory/daily/2026.12.21.md", "- 09:00 聊了几句\n")
	writeMemoryTestFile(t, root, "entity/memory/_summary/2026.12.01.md", "# 旧摘要\n")
}

func TestMemoryTotalsFromDirCountsTimelineAndLegacyOnce(t *testing.T) {
	root := t.TempDir()
	seedUnifiedMemoryStats(t, root)
	tot := MemoryTotalsFromDir(root)
	if tot.TimelineEntries != 3 || tot.LegacyLines != 3 {
		t.Fatalf("breakdown = timeline %d / legacy %d, want 3 / 3", tot.TimelineEntries, tot.LegacyLines)
	}
	if tot.Entries != 6 {
		t.Fatalf("Entries = %d, want timeline 3 + legacy 3 = 6", tot.Entries)
	}
	if tot.Days != 3 {
		t.Fatalf("Days = %d, want 3 (11-01, 12-21, 12-22)", tot.Days)
	}
	if tot.OldestDay != "2026-11-01" || tot.NewestDay != "2026-12-22" {
		t.Fatalf("range = %s..%s", tot.OldestDay, tot.NewestDay)
	}
	if tot.Digests != 1 || tot.LegacyDaily != 1 {
		t.Fatalf("digests=%d daily=%d, want 1 / 1", tot.Digests, tot.LegacyDaily)
	}
	// mine.jsonl is a derived legacy roll-up: visible entries are reported but
	// never added to Entries again.
	if tot.LegacyMine != 1 {
		t.Fatalf("LegacyMine = %d, want 1 visible split entry", tot.LegacyMine)
	}
	if tot.Bytes == 0 {
		t.Fatal("Bytes should count the source files that carry entries")
	}
}

func TestMemoryTotalsFromFilesMatchesDir(t *testing.T) {
	root := t.TempDir()
	seedUnifiedMemoryStats(t, root)
	var files []MemorySourceFile
	for _, rel := range []string{
		"entity/memory/timeline.json", "entity/memory/2026.12.21.txt",
		"entity/memory/mine.jsonl", "entity/memory/daily/2026.12.21.md",
		"entity/memory/_summary/2026.12.01.md",
	} {
		raw, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel)))
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, MemorySourceFile{Name: rel, Raw: raw})
	}
	// Files outside entity/memory or legacy nested/internal files are ignored.
	files = append(files, MemorySourceFile{Name: "entity/persona/persona.md", Raw: []byte("我是小兰")})
	files = append(files, MemorySourceFile{Name: "entity/memory/internal/door/2026.12.20.txt", Raw: []byte("09:00 我：嵌套旧档")})
	fromFiles := MemoryTotalsFromFiles(files)
	fromDir := MemoryTotalsFromDir(root)
	if fromFiles != fromDir {
		t.Fatalf("zip-style files = %+v, dir = %+v", fromFiles, fromDir)
	}
	// archive mapper keeps one vocabulary: Lines=Entries, Days, Digests.
	st := memoryTotalsArchiveStat(fromFiles)
	if st.Lines != 6 || st.Days != 3 || st.Digests != 1 {
		t.Fatalf("archive stat = %+v", st)
	}
}

func TestMemoryTotalsEmptyAndCorruptTimeline(t *testing.T) {
	root := t.TempDir()
	writeMemoryTestFile(t, root, "entity/memory/timeline.json", "{not json")
	writeMemoryTestFile(t, root, "entity/memory/2026.12.20.txt", "[2026-12-20][08:00][BAB][对话][用户]：在吗\n")
	tot := MemoryTotalsFromDir(root)
	if tot.TimelineEntries != 0 || tot.LegacyLines != 1 || tot.Entries != 1 {
		t.Fatalf("corrupt timeline should not hide legacy lines: %+v", tot)
	}
	// No memory dir at all is a clean zero, not an error.
	if zero := MemoryTotalsFromDir(t.TempDir()); zero.Entries != 0 || zero.Days != 0 || zero.Bytes != 0 {
		t.Fatalf("empty totals = %+v", zero)
	}
}

func TestMemoryTimelineStatsUseUnifiedTotals(t *testing.T) {
	dir := t.TempDir()
	m := newMemoryTimeline(dir, Agent{Name: "小兰"})
	m.fresh = false
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{
		memItem("t1", "2026-12-22 10:00", "[2026-12-22 10:00][BAB][对话][阿辰]：在吗"),
	}
	m.state.Layers[MemoryWithinMonth] = []MemoryTimelineItem{
		memItem("e1", "2026-12-10 10:00", "[2026-12-10 10:00][BAB][思考][我]：想起一件事"),
	}
	m.saveLocked()
	writeMemoryTestFile(t, dir, "entity/memory/2026.12.21.txt", "[2026-12-21][08:00][BAB][对话][用户]：早\n[2026-12-21][08:01][BAB][对话][我]：早呀\n")

	st := m.MemStats()
	if st.Files != 2 {
		t.Fatalf("Files should stay the non-empty layer count: %+v", st)
	}
	if st.Lines != 4 || st.Entries != 4 {
		t.Fatalf("MemStats lines/entries = %d/%d, want 4 (timeline 2 + legacy 2)", st.Lines, st.Entries)
	}
	if st.TimelineEntries != 2 || st.LegacyLines != 2 || st.Days != 3 {
		t.Fatalf("MemStats breakdown = %+v", st)
	}
	if st.OldestDay != "2026-12-10" || st.NewestDay != "2026-12-22" {
		t.Fatalf("MemStats range = %s..%s", st.OldestDay, st.NewestDay)
	}
	stats := m.Stats()
	if stats["entries"] != 4 || stats["timelineEntries"] != 2 || stats["legacyLines"] != 2 || stats["days"] != 3 {
		t.Fatalf("Stats unified fields = %+v", stats)
	}
	if _, ok := stats["functions"]; !ok {
		t.Fatalf("Stats should expose the function catalog: %+v", stats)
	}
	catalog, _ := stats["catalog"].(string)
	for _, want := range []string{"按功能：", "按日期：", "- 2026-12-21（2 条）", "- 2026-12-10（1 条）"} {
		if !strings.Contains(catalog, want) {
			t.Fatalf("Stats catalog preview missing %q:\n%s", want, catalog)
		}
	}
	// The layer breakdown still reconciles with the timeline part of Entries.
	layers, _ := stats["layers"].(map[string]int)
	if layers[MemoryToday]+layers[MemoryWithinMonth] != stats["timelineEntries"] {
		t.Fatalf("layer counts %+v do not reconcile with timelineEntries %v", layers, stats["timelineEntries"])
	}
}

func TestMemoryTimelineMarkdownIncludesCatalogAndLayers(t *testing.T) {
	m := catalogTestTimeline(t)
	out := m.Markdown("小兰")
	for _, want := range []string{
		"# 小兰的记忆", "## 总目", "按功能：", "按日期：", "- 2026-12-22（1 条）：对话 1", "## 按层", "## 一月内",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("export missing %q:\n%s", want, out)
		}
	}
}
