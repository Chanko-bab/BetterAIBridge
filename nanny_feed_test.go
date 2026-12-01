package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNannyFactsReportsCoreAndDedupes(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug}

	// 更新检查会联网；测试里先塞一个「刚查过」的缓存。
	nannyFeed.mu.Lock()
	nannyFeed.ok = true
	nannyFeed.at = time.Now()
	nannyFeed.info = UpdateInfo{Current: appVersion}
	nannyFeed.last = map[string]string{}
	nannyFeed.mu.Unlock()

	facts := svc.NannyFacts()
	if len(facts) != 8 {
		t.Fatalf("想要 8 条事实，拿到 %d", len(facts))
	}
	if facts[0].ID != "kernel" || facts[0].Level != "bad" {
		t.Fatalf("没有内核时第一条应当是坏的：%+v", facts[0])
	}

	feed := filepath.Join(st.Root, "state", "nanny_feed.jsonl")
	raw, err := os.ReadFile(feed)
	if err != nil {
		t.Fatal(err)
	}
	if lines := strings.Count(string(raw), "\n"); lines != 8 {
		t.Fatalf("首次应写 8 行，实际 %d：%s", lines, raw)
	}

	// 状态没变就不该再写。
	svc.NannyFacts()
	raw, _ = os.ReadFile(feed)
	if lines := strings.Count(string(raw), "\n"); lines != 8 {
		t.Fatalf("状态没变却又写了：%d 行", lines)
	}

	// 变化的事实要单独再写一行。
	nannyFeed.mu.Lock()
	nannyFeed.last["modules"] = "stale"
	nannyFeed.mu.Unlock()
	svc.NannyFacts()
	raw, _ = os.ReadFile(feed)
	if lines := strings.Count(string(raw), "\n"); lines != 9 {
		t.Fatalf("状态变化后应追加 1 行，实际 %d", lines)
	}
	if !strings.Contains(string(raw), `"id":"modules"`) {
		t.Fatalf("日志里没有模组那条：%s", raw)
	}
}
