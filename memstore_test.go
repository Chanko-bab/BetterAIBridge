package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newTestMem(t *testing.T) (*MemStore, string) {
	t.Helper()
	dir := t.TempDir()
	return NewMemStore(dir), dir
}

func TestMemAppendLineFormat(t *testing.T) {
	m, dir := newTestMem(t)
	at := time.Date(2026, 11, 19, 18, 40, 0, 0, time.Local)
	if err := m.Append(at, ProjectBAB, FuncChat, ActorUser, "今天有点冷"); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "entity", "memory", "2026.11.19.txt")
	lines, err := readLines(path)
	if err != nil {
		t.Fatal(err)
	}
	want := "[2026-11-19][18:40][BAB][对话][用户]：今天有点冷"
	if len(lines) != 3 || lines[0] != "2026.11.19" || lines[2] != want {
		t.Fatalf("文件内容不对：%#v", lines)
	}
}

func TestMemAppendCollapsesWhitespace(t *testing.T) {
	m, _ := newTestMem(t)
	at := time.Date(2026, 11, 19, 9, 0, 0, 0, time.Local)
	if err := m.Append(at, ProjectBAB, FuncChat, ActorAgent, "第一句\n第二句\r\n  第三句  "); err != nil {
		t.Fatal(err)
	}
	got := m.Recent(1)
	if len(got) != 1 || got[0] != "[2026-11-19][09:00][BAB][对话][智能体]：第一句 第二句 第三句" {
		t.Fatalf("换行没有压成空格：%#v", got)
	}
}

func TestMemAppendBlankDoesNothing(t *testing.T) {
	m, dir := newTestMem(t)
	at := time.Date(2026, 11, 19, 9, 0, 0, 0, time.Local)
	if err := m.Append(at, ProjectBAB, FuncChat, ActorUser, " \n\t "); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "entity", "memory")); !os.IsNotExist(err) {
		t.Fatalf("空白不该建目录：%v", err)
	}
}

func TestMemAppendDedupesLastLine(t *testing.T) {
	m, _ := newTestMem(t)
	at := time.Date(2026, 11, 19, 9, 0, 0, 0, time.Local)
	for i := 0; i < 3; i++ {
		if err := m.Append(at, FuncChat, FuncChat, ActorUser, "同一条"); err != nil {
			t.Fatal(err)
		}
	}
	if got := m.Recent(1); len(got) != 1 {
		t.Fatalf("重试不该重复写：%#v", got)
	}
}

func TestMemAppendIsAppendOnly(t *testing.T) {
	m, dir := newTestMem(t)
	path := filepath.Join(dir, "entity", "memory", "2026.11.19.txt")
	at := time.Date(2026, 11, 19, 9, 0, 0, 0, time.Local)
	if err := m.Append(at, ProjectBAB, FuncChat, ActorUser, "第一条"); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Append(at.Add(time.Minute), ProjectBAB, FuncChat, ActorAgent, "第二条"); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(after), string(before)) {
		t.Fatalf("旧内容被改动：\n%q\n%q", before, after)
	}
}

func TestMemRecentKeepsOnlyEventLines(t *testing.T) {
	m, _ := newTestMem(t)
	base := time.Date(2026, 11, 17, 8, 0, 0, 0, time.Local)
	names := []string{"一", "二", "三"}
	for i := 0; i < 3; i++ {
		at := base.AddDate(0, 0, i)
		if err := m.Append(at, ProjectBAB, FuncChat, ActorUser, "第"+names[i]+"天"); err != nil {
			t.Fatal(err)
		}
	}
	got := m.Recent(2)
	if len(got) != 2 || !strings.Contains(got[0], "第二天") || !strings.Contains(got[1], "第三天") {
		t.Fatalf("Recent 取错天数：%#v", got)
	}
	if strings.HasPrefix(got[0], "2026") {
		t.Fatalf("日期头不该被当成事件行：%#v", got)
	}
}

func TestMemLatestDigestPicksNewest(t *testing.T) {
	m, dir := newTestMem(t)
	sum := filepath.Join(dir, "entity", "memory", "_summary")
	if err := os.MkdirAll(sum, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sum, "2026.11.18.0900.md"), []byte("旧摘要"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sum, "2026.11.19.0900.md"), []byte("新摘要内容"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := m.LatestDigest(100); got != "新摘要内容" {
		t.Fatalf("没有取最新摘要：%q", got)
	}
	if got := m.LatestDigest(4); got != "摘要内容" {
		t.Fatalf("没有截尾：%q", got)
	}
}

func TestMemStatsAndTotalBytes(t *testing.T) {
	m, _ := newTestMem(t)
	at := time.Date(2026, 11, 18, 9, 0, 0, 0, time.Local)
	if err := m.Append(at, ProjectBAB, FuncChat, ActorUser, "a"); err != nil {
		t.Fatal(err)
	}
	if err := m.Append(at.AddDate(0, 0, 1), ProjectBAB, FuncChat, ActorUser, "bb"); err != nil {
		t.Fatal(err)
	}
	st := m.Stats()
	if st.Files != 2 || st.Lines != 2 || st.Bytes == 0 {
		t.Fatalf("统计不对：%+v", st)
	}
	if st.OldestDay != "2026.11.18" || st.NewestDay != "2026.11.19" {
		t.Fatalf("日期范围不对：%+v", st)
	}
	if m.TotalBytes() != st.Bytes {
		t.Fatalf("TotalBytes 与 Stats 不一致")
	}
}

func TestMemMigrateDryRunThenApply(t *testing.T) {
	m, dir := newTestMem(t)
	src := filepath.Join(t.TempDir(), "old", "memory")
	owner := filepath.Join(src, "internal", "owner")
	group := filepath.Join(src, "internal", "qq_group_1130026800")
	for _, p := range []string{owner, group} {
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(owner, "2026.10.28.txt"),
		[]byte("2026.10.28\n\n凌晨(00:00-06:00)\n00:12 我睡不着\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(group, "2026.10.28.txt"),
		[]byte("2026.10.28\n\n夜晚(21:00-23:59)\n22:03 -群里有人说笑了\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := m.Migrate(src, false)
	if err != nil {
		t.Fatal(err)
	}
	if !res.DryRun || res.Files != 2 || res.Lines != 2 || res.Written != 2 {
		t.Fatalf("dry-run 结果不对：%+v", res)
	}
	if st := m.Stats(); st.Files != 0 {
		t.Fatalf("dry-run 不该写文件：%+v", st)
	}

	res, err = m.Migrate(src, true)
	if err != nil {
		t.Fatal(err)
	}
	if res.DryRun || res.Written != 2 {
		t.Fatalf("apply 结果不对：%+v", res)
	}
	lines := m.Recent(10)
	if len(lines) != 2 {
		t.Fatalf("迁移行数不对：%#v", lines)
	}
	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, "[2026-10-28][00:12][BAB][对话][用户]：我睡不着") {
		t.Fatalf("owner 门映射不对：%s", joined)
	}
	if !strings.Contains(joined, "[2026-10-28][22:03][QQ][群聊][第三方]：群里有人说笑了") {
		t.Fatalf("群聊门映射不对：%s", joined)
	}

	again, err := m.Migrate(src, true)
	if err != nil {
		t.Fatal(err)
	}
	if again.Written != 0 || again.Skipped != 2 {
		t.Fatalf("迁移不幂等：%+v", again)
	}
	if st := m.Stats(); st.Lines != 2 {
		t.Fatalf("重复迁移写了重复行：%+v", st)
	}
	_ = dir
}

func TestMemMigrateRejectsMissingSource(t *testing.T) {
	m, _ := newTestMem(t)
	if _, err := m.Migrate(filepath.Join(t.TempDir(), "nope"), true); err == nil {
		t.Fatal("不存在的目录应报错")
	}
}

func TestMemLineJoinsWithHubFormat(t *testing.T) {
	at := time.Date(2026, 11, 20, 11, 20, 0, 0, time.Local)
	hub := FormatEvent(HubEvent{At: at.Format("2006-01-02 15:04"), Project: ProjectBAB, Function: FuncBrain, Actor: ActorAgent, Text: "今天，我开始认识「阿辰」。"})
	mem := "[2026-11-20][11:20][BAB][思考][智能体]：今天，我开始认识「阿辰」。"
	if !strings.HasSuffix(hub, mem[strings.Index(mem, "][BAB]"):]) {
		t.Fatalf("记忆行与 hub 行格式不一致：\n%s\n%s", hub, mem)
	}
}

func TestMemReadsLegacyClockLines(t *testing.T) {
	m, dir := newTestMem(t)
	path := filepath.Join(dir, "entity", "memory", "2026.11.19.txt")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("2026.11.19\n\n[09:05][BAB][对话][用户]：旧行\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	want := "[2026-11-19][09:05][BAB][对话][用户]：旧行"
	if got := m.Recent(1); len(got) != 1 || got[0] != want {
		t.Fatalf("Recent = %#v, want %q", got, want)
	}
	from := time.Date(2026, 11, 19, 9, 0, 0, 0, time.Local)
	to := time.Date(2026, 11, 19, 10, 0, 0, 0, time.Local)
	if got := m.Range(from, to, 5, 500); len(got) != 1 || got[0] != want {
		t.Fatalf("Range = %#v, want %q", got, want)
	}
}
