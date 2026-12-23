package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeDayFile(t *testing.T, root, id, date string, totals moduleMetric) {
	t.Helper()
	p := metricsDayPath(root, id, date)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(metricsDayFile{Version: metricsFileVersion, Date: date, Totals: totals})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

// W6-T2：跨天 roll 生成日文件；超过 14 天的日文件被清理。
func TestMetricsDailyRollAndPrune(t *testing.T) {
	root := t.TempDir()
	book := newMetricSet(root)
	day1 := time.Date(2026, 12, 12, 10, 0, 0, 0, time.Local)
	day2 := day1.Add(24 * time.Hour)

	book.event("alpha")
	book.repliesForTest("alpha")
	book.rollLocked("alpha", day1)
	p1 := metricsDayPath(root, "alpha", "2026-12-12")
	if _, err := os.Stat(p1); err != nil {
		t.Fatalf("跨天首次 roll 应写日文件：%v", err)
	}

	book.event("alpha")
	book.repliesForTest("alpha")
	book.rollLocked("alpha", day2)
	p2 := metricsDayPath(root, "alpha", "2026-12-13")
	if _, err := os.Stat(p2); err != nil {
		t.Fatalf("第二天 roll 应写新日文件：%v", err)
	}
	var got metricsDayFile
	raw, _ := os.ReadFile(p2)
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got.Date != "2026-12-13" || got.Totals.Events != 1 || got.Totals.Replies != 1 {
		t.Fatalf("日文件内容不符：%+v", got)
	}

	// 清理阈值以这次 roll 的统计日为准，不能用真实当前时间：否则测试会随日期漂移。
	pruneAt := day2.Add(24 * time.Hour)
	old := pruneAt.AddDate(0, 0, -(metricsDayRetention + 1)).Format("2006-01-02")
	writeDayFile(t, root, "alpha", old, moduleMetric{Events: 1})
	book.rollLocked("alpha", pruneAt)
	if _, err := os.Stat(metricsDayPath(root, "alpha", old)); !os.IsNotExist(err) {
		t.Fatalf("20 天前的日文件应被清理：%v", err)
	}
}

// MetricsHistory 只列存在的日文件，按日期倒序，缺日跳过。
func TestMetricsHistoryOrderAndGaps(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	writeDayFile(t, root, "alpha", "2026-12-10", moduleMetric{Events: 3, Eligible: 2, Replies: 2, Refs: 2})
	writeDayFile(t, root, "alpha", "2026-12-12", moduleMetric{Events: 5, Eligible: 4, Replies: 4, Refs: 4})
	writeDayFile(t, root, "alpha", "2026-12-11", moduleMetric{Events: 4, Eligible: 1, Replies: 1, Refs: 0})

	days, err := st.MetricsHistory("alpha", 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(days) != 3 {
		t.Fatalf("应有 3 天，得到 %d：%+v", len(days), days)
	}
	want := []string{"2026-12-12", "2026-12-11", "2026-12-10"}
	for i, d := range want {
		if days[i].Date != d {
			t.Fatalf("第 %d 天应为 %s，得到 %s", i, d, days[i].Date)
		}
	}
	if days[0].Events != 5 || days[0].HitRate < 0.99 {
		t.Fatalf("最新一天指标不符：%+v", days[0])
	}

	one, err := st.MetricsHistory("alpha", 1)
	if err != nil || len(one) != 1 || one[0].Date != "2026-12-12" {
		t.Fatalf("days=1 应只返回最新一天：%+v err=%v", one, err)
	}
	none, err := st.MetricsHistory("nobody", 7)
	if err != nil {
		t.Fatal(err)
	}
	if len(none) != 0 {
		t.Fatalf("不存在模组应返回空：%+v", none)
	}
	if _, err := st.MetricsHistory("alpha", 0); err == nil {
		t.Fatal("days 超范围应报错")
	}
}

// repliesForTest 造一个「回复成功」的计数（不依赖其它测试辅助）。
func (m *metricSet) repliesForTest(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	mm := m.get(id)
	mm.Batches++
	mm.Replies++
	mm.Refs++
	mm.RefComplete++
	mm.ReplyLatencyMs += 10
}

var _ = fmt.Sprintf
