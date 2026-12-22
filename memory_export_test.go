package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestExportMineMarkdownUsesCurrentAgentName(t *testing.T) {
	archiveDir := t.TempDir()
	t.Setenv("BAB_ARCHIVE_DIR", archiveDir)
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(
		Agent{Name: "小枫"},
		"# 小枫\n\n我安静，喜欢听人说话。\n",
		"sk-test", "https://api.deepseek.com/v1", "deepseek-flash",
	)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	k.memTimeline.mu.Lock()
	k.memTimeline.state.Layers[MemoryYearAgo] = []MemoryTimelineItem{{
		ID: "m1", At: now.AddDate(-1, 0, 0).Format("2006-01-02 15:04"), Text: "想养一只猫",
	}}
	k.memTimeline.mu.Unlock()
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	path, err := svc.ExportMineMarkdown()
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(path) != archiveDir {
		t.Fatalf("导出位置 = %q, want %q", filepath.Dir(path), archiveDir)
	}
	base := filepath.Base(path)
	if !strings.HasPrefix(base, "小枫的记忆-") || !strings.HasSuffix(base, ".md") {
		t.Fatalf("文件名应含当前智能体名：%q", base)
	}
	stamp := strings.TrimSuffix(strings.TrimPrefix(base, "小枫的记忆-"), ".md")
	if _, err := time.Parse("20060102-1504", stamp); err != nil {
		t.Fatalf("文件名时间戳不对：%q (%v)", base, err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	body := string(raw)
	if !strings.HasPrefix(body, "# 小枫的记忆\n") {
		t.Fatalf("正文首行应为 # 小枫的记忆：%q", body)
	}
	if !strings.Contains(body, "想养一只猫") {
		t.Fatalf("导出内容缺少记忆条目：%s", body)
	}
}

func TestMemoryExportNamingSanitizesAndFallsBack(t *testing.T) {
	now := time.Date(2026, 12, 21, 23, 45, 0, 0, time.Local)
	cases := []struct {
		name  string
		file  string
		title string
	}{
		{"枫", "枫的记忆-20261221-2345.md", "# 枫的记忆"},
		{`小/枫:<>"\|?*`, "小枫的记忆-20261221-2345.md", `# 小/枫:<>"\|?*的记忆`},
		{"", "我的记忆-20261221-2345.md", "# 我的记忆"},
		{"   ", "我的记忆-20261221-2345.md", "# 我的记忆"},
		{"///", "我的记忆-20261221-2345.md", "# ///的记忆"},
		{" 小 \n 枫 ", "小 枫的记忆-20261221-2345.md", "# 小 枫的记忆"},
	}
	for _, tc := range cases {
		if got := memoryExportFileName(tc.name, now); got != tc.file {
			t.Errorf("memoryExportFileName(%q) = %q, want %q", tc.name, got, tc.file)
		}
		if got := memoryExportTitle(tc.name); got != tc.title {
			t.Errorf("memoryExportTitle(%q) = %q, want %q", tc.name, got, tc.title)
		}
		for _, bad := range `\/:*?"<>|` {
			if strings.ContainsRune(tc.file, bad) {
				t.Errorf("文件名仍含非法字符 %q：%q", string(bad), tc.file)
			}
		}
	}
}

func TestMemoryExportFileNameCapsLongNames(t *testing.T) {
	now := time.Date(2026, 12, 21, 23, 45, 0, 0, time.Local)
	name := strings.Repeat("长", 80)
	got := memoryExportFileName(name, now)
	want := strings.Repeat("长", 40) + "的记忆-20261221-2345.md"
	if got != want {
		t.Fatalf("长名字应截到 40 字：got %q, want %q", got, want)
	}
}
