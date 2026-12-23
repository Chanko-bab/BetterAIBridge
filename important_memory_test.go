package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func localAt(year int, month time.Month, day, hour, minute int) string {
	return time.Date(year, month, day, hour, minute, 0, 0, time.Local).Format(time.RFC3339)
}

func importantMonthPath(t *testing.T, st *Store, slug, month string) string {
	t.Helper()
	return filepath.Join(st.AgentDir(slug), "entity", "memory", "important", "important-"+month+".jsonl")
}

func readImportantLines(t *testing.T, path string) []ImportantMemory {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var out []ImportantMemory
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		if strings.TrimSpace(strings.TrimSpace(line)) == "" {
			continue
		}
		var m ImportantMemory
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("bad line in %s: %v", path, err)
		}
		out = append(out, m)
	}
	return out
}

func TestImportantMemoryAppendReadAndOrder(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	slug := "agent-important-order"

	appendOne := func(in ImportantMemory) ImportantMemory {
		t.Helper()
		got, err := st.AppendImportantMemory(slug, in)
		if err != nil {
			t.Fatalf("append %s: %v", in.ID, err)
		}
		return got
	}
	appendOne(ImportantMemory{
		ID: "im-early", At: localAt(2026, 12, 23, 9, 0), Title: "早上的咖啡",
		Text: "早上的咖啡很香。", Importance: 3, Objects: []string{"user:owner"}, Refs: []string{"evt-1"},
	})
	appendOne(ImportantMemory{
		ID: "im-late", At: localAt(2026, 12, 23, 21, 30), Title: "雨夜里的约定",
		Text: "今晚她说明天要去看海，我答应了早点起来。", Importance: 4,
		Objects: []string{"user:owner", "user:owner"}, Refs: []string{"evt-2"},
	})
	appendOne(ImportantMemory{
		ID: "im-old", At: localAt(2026, 12, 22, 18, 40), Title: "旧事",
		Text: "昨天一起散步。", Importance: 5,
	})

	items, err := st.ImportantMemories(slug)
	if err != nil {
		t.Fatalf("ImportantMemories: %v", err)
	}
	if len(items) != 3 {
		t.Fatalf("want 3 items, got %d: %#v", len(items), items)
	}
	wantOrder := []string{"im-late", "im-early", "im-old"}
	for i, want := range wantOrder {
		if items[i].ID != want {
			t.Fatalf("order[%d] = %s, want %s (%#v)", i, items[i].ID, want, items)
		}
	}
	if items[0].Importance != 4 || items[0].Title != "雨夜里的约定" || items[0].Text != "今晚她说明天要去看海，我答应了早点起来。" {
		t.Fatalf("fields lost: %#v", items[0])
	}
	if items[0].Schema != importantMemorySchema || items[0].Origin != importantMemoryOriginBrain || items[0].Source != importantMemorySourceBrain {
		t.Fatalf("defaults not filled: %#v", items[0])
	}
	// objects 去重；refs 原样保留。
	if got := items[0].Objects; len(got) != 1 || got[0] != "user:owner" {
		t.Fatalf("objects not deduped: %#v", got)
	}
	if got := items[0].Refs; len(got) != 1 || got[0] != "evt-2" {
		t.Fatalf("refs lost: %#v", got)
	}

	path := importantMonthPath(t, st, slug, "2026-12")
	lines := readImportantLines(t, path)
	if len(lines) != 3 {
		t.Fatalf("want 3 jsonl lines, got %d", len(lines))
	}
	// 新存储只落 entity/memory/important；不碰旧 diary / 时间线 / 关系网。
	if _, err := os.Stat(filepath.Join(st.AgentDir(slug), "entity", "notes")); !os.IsNotExist(err) {
		t.Fatalf("important store should not create entity/notes: %v", err)
	}
	if _, err := os.Stat(filepath.Join(st.AgentDir(slug), "entity", "memory", "timeline.json")); !os.IsNotExist(err) {
		t.Fatalf("important store should not write timeline: %v", err)
	}

	// 同 id 再写：幂等返回旧记录，不追加第二行、不覆盖。
	again, err := st.AppendImportantMemory(slug, ImportantMemory{
		ID: "im-early", At: localAt(2026, 12, 24, 9, 0), Text: "不应该覆盖旧记录。", Importance: 5,
	})
	if err != nil {
		t.Fatalf("idempotent append: %v", err)
	}
	if again.ID != "im-early" || again.Text != "早上的咖啡很香。" {
		t.Fatalf("same-id append must return existing, got %#v", again)
	}
	lines = readImportantLines(t, path)
	if len(lines) != 3 {
		t.Fatalf("same-id append must not add a line, got %d", len(lines))
	}
}

func TestImportantMemoryAppendValidationAndGeneratedID(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	slug := "agent-important-validate"
	at := localAt(2026, 12, 23, 10, 0)
	longText := strings.Repeat("字", importantMemoryTextLimit+1)
	longTitle := strings.Repeat("题", importantMemoryTitleLimit+1)

	cases := []struct {
		name string
		in   ImportantMemory
	}{
		{"empty text", ImportantMemory{At: at, Text: "  ", Importance: 3}},
		{"text too long", ImportantMemory{At: at, Text: longText, Importance: 3}},
		{"title too long", ImportantMemory{At: at, Title: longTitle, Text: "x", Importance: 3}},
		{"importance low", ImportantMemory{At: at, Text: "x", Importance: 2}},
		{"importance high", ImportantMemory{At: at, Text: "x", Importance: 6}},
		{"bad at", ImportantMemory{At: "not-a-time", Text: "x", Importance: 3}},
		{"too many objects", ImportantMemory{At: at, Text: "x", Importance: 3, Objects: strings.Split("a,b,c,d,e,f,g,h,i", ",")}},
		{"too many refs", ImportantMemory{At: at, Text: "x", Importance: 3, Refs: strings.Split("a,b,c,d,e,f,g,h,i", ",")}},
	}
	for _, tc := range cases {
		if _, err := st.AppendImportantMemory(slug, tc.in); err == nil {
			t.Fatalf("%s: expected error", tc.name)
		}
	}
	if _, err := os.Stat(importantMonthPath(t, st, slug, "2026-12")); !os.IsNotExist(err) {
		t.Fatalf("invalid appends must not create a file: %v", err)
	}

	// 边界值可写；空 id 自动生成唯一 im- 前缀。
	a, err := st.AppendImportantMemory(slug, ImportantMemory{At: at, Title: strings.Repeat("题", importantMemoryTitleLimit), Text: strings.Repeat("字", importantMemoryTextLimit), Importance: 3})
	if err != nil {
		t.Fatalf("boundary append: %v", err)
	}
	b, err := st.AppendImportantMemory(slug, ImportantMemory{At: at, Text: "另一条", Importance: 5})
	if err != nil {
		t.Fatalf("generated id append: %v", err)
	}
	if !strings.HasPrefix(a.ID, "im-") || !strings.HasPrefix(b.ID, "im-") || a.ID == b.ID {
		t.Fatalf("generated ids must be unique im-*: %q %q", a.ID, b.ID)
	}
	items, err := st.ImportantMemories(slug)
	if err != nil || len(items) != 2 {
		t.Fatalf("read after appends: %#v %v", items, err)
	}
}

func TestImportantMemoryLegacyMigrationIdempotentAndNoLoss(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	slug := "agent-important-legacy"
	day1 := time.Date(2026, 12, 20, 9, 0, 0, 0, time.Local)
	day2 := time.Date(2026, 12, 22, 10, 0, 0, 0, time.Local)
	if _, err := st.AppendDiary(slug, DiaryEntry{
		ID: "d-old-1", At: day1.Format(time.RFC3339), Title: "旧事一", Text: "旧日记里的第一件事。",
		Importance: 4, Objects: []string{"user:owner"}, Refs: []string{"evt-old-1"},
		Source: "observer", Model: "small-old",
	}); err != nil {
		t.Fatalf("seed old diary 1: %v", err)
	}
	if _, err := st.AppendDiary(slug, DiaryEntry{
		ID: "d-old-2", At: day2.Format(time.RFC3339), Title: "旧事二", Text: "旧日记里的第二件事。",
		Importance: 3,
	}); err != nil {
		t.Fatalf("seed old diary 2: %v", err)
	}
	oldPath1 := st.diaryPath(slug, day1)
	oldPath2 := st.diaryPath(slug, day2)
	before1, err := os.ReadFile(oldPath1)
	if err != nil {
		t.Fatalf("read old diary 1: %v", err)
	}
	before2, err := os.ReadFile(oldPath2)
	if err != nil {
		t.Fatalf("read old diary 2: %v", err)
	}

	if n, err := st.SyncLegacyImportantMemories(slug); err != nil || n != 2 {
		t.Fatalf("first sync = %d, %v; want 2", n, err)
	}
	if n, err := st.SyncLegacyImportantMemories(slug); err != nil || n != 0 {
		t.Fatalf("second sync = %d, %v; want 0 (idempotent)", n, err)
	}
	if n, err := st.SyncLegacyImportantMemories(slug); err != nil || n != 0 {
		t.Fatalf("third sync = %d, %v; want 0", n, err)
	}

	items, err := st.ImportantMemories(slug)
	if err != nil {
		t.Fatalf("ImportantMemories: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("want 2 migrated items, got %d: %#v", len(items), items)
	}
	// 按 at 倒序：12-22 在前，12-20 在后。
	if items[0].ID != "d-old-2" || items[1].ID != "d-old-1" {
		t.Fatalf("migrated order wrong: %#v", items)
	}
	m := items[1]
	if m.Origin != importantMemoryOriginLegacy || m.Source != "observer" || m.Model != "small-old" ||
		m.Title != "旧事一" || m.Text != "旧日记里的第一件事。" || m.Importance != 4 ||
		len(m.Objects) != 1 || m.Objects[0] != "user:owner" || len(m.Refs) != 1 || m.Refs[0] != "evt-old-1" {
		t.Fatalf("legacy fields not preserved: %#v", m)
	}
	if m.Schema != importantMemorySchema || m.At != day1.Format(time.RFC3339) {
		t.Fatalf("legacy schema/at wrong: %#v", m)
	}

	// 旧文件保持原样（不删、不改、不双写）。
	after1, err := os.ReadFile(oldPath1)
	if err != nil || string(after1) != string(before1) {
		t.Fatalf("old diary 1 changed after migration: %v", err)
	}
	after2, err := os.ReadFile(oldPath2)
	if err != nil || string(after2) != string(before2) {
		t.Fatalf("old diary 2 changed after migration: %v", err)
	}
	monthPath := importantMonthPath(t, st, slug, "2026-12")
	if got := len(readImportantLines(t, monthPath)); got != 2 {
		t.Fatalf("want 2 migrated lines, got %d", got)
	}

	// 过渡期：旧观察器继续写旧 diary；下一次读取应自动补迁、不重复。
	day3 := time.Date(2026, 12, 23, 8, 0, 0, 0, time.Local)
	if _, err := st.AppendDiary(slug, DiaryEntry{
		ID: "d-old-3", At: day3.Format(time.RFC3339), Text: "过渡期新写的旧日记。", Importance: 4,
	}); err != nil {
		t.Fatalf("seed old diary 3: %v", err)
	}
	items, err = st.ImportantMemories(slug)
	if err != nil || len(items) != 3 {
		t.Fatalf("after live old diary write: %#v %v; want 3", items, err)
	}
	if items[0].ID != "d-old-3" || items[0].Origin != importantMemoryOriginLegacy {
		t.Fatalf("live old diary entry not merged/head: %#v", items[0])
	}
	if got := len(readImportantLines(t, monthPath)); got != 3 {
		t.Fatalf("live old diary entry should be migrated to important folder; lines=%d", got)
	}
	items, err = st.ImportantMemories(slug)
	if err != nil || len(items) != 3 {
		t.Fatalf("repeat read must not duplicate: %#v %v", items, err)
	}
	if _, err := st.SyncLegacyImportantMemories(slug); err != nil {
		t.Fatalf("sync after live write: %v", err)
	}
	// 第三次旧 diary 已在读取时迁入，显式同步应为 0。
	if n, err := st.SyncLegacyImportantMemories(slug); err != nil || n != 0 {
		t.Fatalf("sync after auto-migrate = %d, %v; want 0", n, err)
	}
}

func TestImportantMemoryLegacyFallbackWhenFolderUnavailable(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	slug := "agent-important-fallback"
	day := time.Date(2026, 12, 20, 9, 0, 0, 0, time.Local)
	if _, err := st.AppendDiary(slug, DiaryEntry{
		ID: "d-fallback", At: day.Format(time.RFC3339), Text: "文件夹写不进去时也不能丢。", Importance: 4,
	}); err != nil {
		t.Fatalf("seed old diary: %v", err)
	}
	memDir := filepath.Join(st.AgentDir(slug), "entity", "memory")
	if err := os.MkdirAll(memDir, 0o755); err != nil {
		t.Fatalf("mkdir memory: %v", err)
	}
	// 让 important 目录无法创建，模拟迁移写盘失败。
	if err := os.WriteFile(filepath.Join(memDir, "important"), []byte("not a directory"), 0o644); err != nil {
		t.Fatalf("block important dir: %v", err)
	}

	items, err := st.ImportantMemories(slug)
	if err != nil {
		t.Fatalf("read should not fail when legacy fallback works: %v", err)
	}
	if len(items) != 1 || items[0].ID != "d-fallback" || items[0].Text != "文件夹写不进去时也不能丢。" {
		t.Fatalf("legacy fallback lost data: %#v", items)
	}
	if items[0].Origin != importantMemoryOriginLegacy {
		t.Fatalf("fallback origin: %#v", items[0])
	}
}

func TestImportantMemoryReadSkipsBadLinesAndDuplicates(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	slug := "agent-important-raw"
	// 空目录：没有重要记忆时返回空，不报错。
	if items, err := st.ImportantMemories(slug); err != nil || len(items) != 0 {
		t.Fatalf("empty store: %#v %v", items, err)
	}
	dir := st.importantMemoryDir(slug)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir important: %v", err)
	}
	line := func(m ImportantMemory) string {
		raw, _ := json.Marshal(m)
		return string(raw)
	}
	raw := strings.Join([]string{
		line(ImportantMemory{Schema: 1, ID: "im-a", At: localAt(2026, 12, 23, 9, 0), Text: "第一条", Importance: 3, Origin: "brain"}),
		"{bad json",
		line(ImportantMemory{Schema: 1, ID: "im-a", At: localAt(2026, 12, 23, 22, 0), Text: "重复 id 应跳过", Importance: 5, Origin: "brain"}),
		line(ImportantMemory{Schema: 1, ID: "im-b", At: localAt(2026, 12, 23, 21, 0), Text: "第二条", Importance: 4, Origin: "brain"}),
		line(ImportantMemory{Schema: 1, ID: "", At: localAt(2026, 12, 23, 23, 0), Text: "无 id 应跳过", Importance: 3}),
		"",
	}, "\n")
	if err := os.WriteFile(filepath.Join(dir, "important-2026-12.jsonl"), []byte(raw+"\n"), 0o644); err != nil {
		t.Fatalf("write raw: %v", err)
	}

	items, err := st.ImportantMemories(slug)
	if err != nil {
		t.Fatalf("ImportantMemories: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("want 2 valid deduped items, got %d: %#v", len(items), items)
	}
	if items[0].ID != "im-b" || items[1].ID != "im-a" || items[1].Text != "第一条" {
		t.Fatalf("bad-line/duplicate handling wrong: %#v", items)
	}
}

func TestAppServiceImportantMemoriesReadOnlySnapshot(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatalf("create agent: %v", err)
	}
	if _, err := st.UpsertRelationCard(a.Slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user", Relation: "主人",
		LastSeenAt: localAt(2026, 12, 23, 20, 0),
	}); err != nil {
		t.Fatalf("relation card: %v", err)
	}
	if _, err := st.AppendImportantMemory(a.Slug, ImportantMemory{
		ID: "im-brain-1", At: localAt(2026, 12, 23, 21, 14), Title: "雨夜里的约定",
		Text: "今晚她说明天要去看海，我答应了早点起来。", Importance: 4,
		Objects: []string{"user:owner", "third:missing"}, Refs: []string{"evt-1"}, Origin: "brain",
	}); err != nil {
		t.Fatalf("append important: %v", err)
	}
	// 旧 diary 条目也应出现在同一快照里（读取时迁入，按 id 去重）。
	if _, err := st.AppendDiary(a.Slug, DiaryEntry{
		ID: "d-snap-1", At: localAt(2026, 12, 22, 8, 0), Title: "旧日记",
		Text: "旧日记里的一条。", Importance: 3, Source: "observer", Model: "small",
	}); err != nil {
		t.Fatalf("append old diary: %v", err)
	}

	svc := &AppService{store: st, slug: a.Slug}
	snap, err := svc.ImportantMemories()
	if err != nil {
		t.Fatalf("ImportantMemories: %v", err)
	}
	if snap.Total != 2 || len(snap.Items) != 2 {
		t.Fatalf("snapshot total/items: %#v", snap)
	}
	if !regexp.MustCompile(`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$`).MatchString(snap.ReadAt) {
		t.Fatalf("ReadAt format: %q", snap.ReadAt)
	}
	if snap.Items[0].ID != "im-brain-1" || snap.Items[1].ID != "d-snap-1" {
		t.Fatalf("snapshot order: %#v", snap.Items)
	}
	top := snap.Items[0]
	if top.Title != "雨夜里的约定" || top.Text != "今晚她说明天要去看海，我答应了早点起来。" ||
		top.Importance != 4 || top.Origin != "brain" {
		t.Fatalf("top view fields: %#v", top)
	}
	if len(top.Objects) != 2 || top.Objects[0] != "user:owner" || top.Objects[1] != "third:missing" {
		t.Fatalf("objects: %#v", top.Objects)
	}
	if len(top.ObjectNames) != 2 || top.ObjectNames[0] != "库容" || top.ObjectNames[1] != "" {
		t.Fatalf("objectNames must align and stay empty for missing card: %#v", top.ObjectNames)
	}
	legacyView := snap.Items[1]
	if legacyView.Origin != "legacy-diary" || legacyView.Importance != 3 {
		t.Fatalf("legacy view: %#v", legacyView)
	}

	// 只读快照：重复读取不新增/不重复（幂等），不产生任何写方法入口。
	snap2, err := svc.ImportantMemories()
	if err != nil || snap2.Total != 2 || snap2.Items[1].ID != "d-snap-1" {
		t.Fatalf("repeat snapshot: %#v %v", snap2, err)
	}
	if n, err := st.SyncLegacyImportantMemories(a.Slug); err != nil || n != 0 {
		t.Fatalf("snapshot read must have migrated legacy; sync=%d %v", n, err)
	}

	// 空 AppService/空 store：返回空快照而非报错。
	var nilSvc *AppService
	if empty, err := nilSvc.ImportantMemories(); err != nil || empty.Total != 0 || empty.Items == nil {
		t.Fatalf("nil AppService snapshot: %#v %v", empty, err)
	}
	if empty, err := (&AppService{}).ImportantMemories(); err != nil || empty.Total != 0 || empty.Items == nil {
		t.Fatalf("empty AppService snapshot: %#v %v", empty, err)
	}
}

// 只读源断言：记事本接口文件只能有 ImportantMemories 这一个 AppService 方法，
// 不能出现任何写入口；写存储的方法不能在这里被调用。
func TestImportantAppServiceSourceIsReadOnly(t *testing.T) {
	raw, err := os.ReadFile("appservice_important.go")
	if err != nil {
		t.Fatalf("read source: %v", err)
	}
	src := string(raw)
	if !strings.Contains(src, "func (a *AppService) ImportantMemories()") {
		t.Fatalf("missing AppService.ImportantMemories signature")
	}
	methods := regexp.MustCompile(`func \(a \*AppService\) ([A-Za-z0-9_]+)`).FindAllStringSubmatch(src, -1)
	if len(methods) != 1 || methods[0][1] != "ImportantMemories" {
		t.Fatalf("appservice_important.go must expose only ImportantMemories, got %#v", methods)
	}
	if regexp.MustCompile(`func \(a \*AppService\) (Create|Update|Delete|Save|Append|Import|Export|Sync|Refresh)\b`).MatchString(src) {
		t.Fatalf("read-only AppService file must not expose a write method")
	}
	for _, p := range []string{"AppendImportantMemory(", "AppendDiary(", "UpsertRelationCard("} {
		if strings.Contains(src, p) {
			t.Fatalf("read-only AppService file must not call write helper %q", p)
		}
	}
	// 窗口/网关/模组没有入口：本文件不注册路由。
	for _, p := range []string{"gatewayMux", "HandleFunc", "/v1/"} {
		if strings.Contains(src, p) {
			t.Fatalf("important AppService file must not register module routes (%q)", p)
		}
	}
}
