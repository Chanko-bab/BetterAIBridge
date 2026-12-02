package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNannyFactsOnlyWarnsAndDismisses(t *testing.T) {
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
	nannyFeed.shown = ""
	nannyFeed.mu.Unlock()

	facts := svc.NannyFacts()
	// 没有内核 = bad，没有 Key = warn；其余正常项都不该出现。
	if len(facts) != 2 {
		t.Fatalf("只该报两条 warn/bad，拿到 %d：%+v", len(facts), facts)
	}
	for _, f := range facts {
		if f.Level == "ok" {
			t.Fatalf("保姆栏不该出现正常项：%+v", f)
		}
		if strings.Contains(f.Note, ":") {
			t.Fatalf("文案里不该带端口这类数字：%+v", f)
		}
	}

	feed := filepath.Join(st.Root, "state", "nanny_feed.jsonl")
	raw, err := os.ReadFile(feed)
	if err != nil {
		t.Fatal(err)
	}
	if lines := strings.Count(string(raw), "\n"); lines != 2 {
		t.Fatalf("首次应写 2 行，实际 %d：%s", lines, raw)
	}

	// 状态没变就不该再写。
	svc.NannyFacts()
	raw, _ = os.ReadFile(feed)
	if lines := strings.Count(string(raw), "\n"); lines != 2 {
		t.Fatalf("状态没变却又写了：%d 行", lines)
	}

	// 清空要落盘，并且下次调用直接返回空。
	if got := svc.DismissNannyFacts(); len(got) != 0 {
		t.Fatalf("清空后应立即返回空，拿到 %d", len(got))
	}
	if again := svc.NannyFacts(); len(again) != 0 {
		t.Fatalf("清空过的事实不该再冒出来：%+v", again)
	}
	if _, err := os.Stat(filepath.Join(st.Root, "state", "nanny_dismissed.json")); err != nil {
		t.Fatalf("清空没有落盘：%v", err)
	}

	// 同一个 ID 换了级别（warn → bad）要重新冒出来。
	dismissed := readNannyDismissed(st.Root)
	dismissed["kernel"] = "warn|内核没起来"
	if err := writeNannyDismissed(st.Root, dismissed); err != nil {
		t.Fatal(err)
	}
	if again := svc.NannyFacts(); len(again) != 1 || again[0].ID != "kernel" {
		t.Fatalf("级别变了应重新出现：%+v", again)
	}
}

func TestNannyNotifyPushesOnlyOnChange(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	var pushes [][]NannyFact
	svc := &AppService{store: st, mode: "agent", slug: a.Slug}
	svc.emitNanny = func(f []NannyFact) { pushes = append(pushes, f) }

	nannyFeed.mu.Lock()
	nannyFeed.ok = true
	nannyFeed.at = time.Now()
	nannyFeed.info = UpdateInfo{Current: appVersion}
	nannyFeed.last = map[string]string{}
	nannyFeed.shown = ""
	nannyFeed.mu.Unlock()

	svc.NotifyNanny()
	svc.NotifyNanny()
	if len(pushes) != 1 {
		t.Fatalf("同样的状态只该推一次，实际 %d 次", len(pushes))
	}

	svc.DismissNannyFacts()
	if len(pushes) != 2 {
		t.Fatalf("清空后应再推一次空列表，实际 %d 次", len(pushes))
	}
	if len(pushes[1]) != 0 {
		t.Fatalf("清空推的应该是空列表：%+v", pushes[1])
	}
}
