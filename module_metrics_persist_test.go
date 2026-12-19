package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// P6 硬化 H1：指标按天落盘。这里先把「读回历史」和「跨天折叠」锁死。

func writeMetricsFixture(t *testing.T, root, id string, f metricsFile) {
	t.Helper()
	dir := filepath.Join(root, "modules", id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(f)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "metrics.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

func readMetricsFixture(t *testing.T, root, id string) metricsFile {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(root, "modules", id, "metrics.json"))
	if err != nil {
		t.Fatalf("metrics.json 没写出来：%v", err)
	}
	var f metricsFile
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatalf("metrics.json 坏了：%v", err)
	}
	return f
}

func TestMetricsLoadHistory(t *testing.T) {
	root := t.TempDir()
	today := time.Now().Format("2006-01-02")
	writeMetricsFixture(t, root, "m1", metricsFile{
		Version:  1,
		Since:    "2026-12-01",
		LastRoll: today,
		Totals: metricTotals{
			Events:        10,
			Rejected:      2,
			RejectReasons: map[string]int64{"权限未开": 2},
		},
	})
	st := &Store{Root: root}
	v := st.metricsSnapshot("m1", "m1")
	if v.Events != 10 || v.Rejected != 2 {
		t.Fatalf("历史没读回：%+v", v)
	}
	if v.RejectByReason["权限未开"] != 2 {
		t.Fatalf("拒绝原因没读回：%+v", v.RejectByReason)
	}
	if !strings.Contains(v.Scope, "历史") || !strings.Contains(v.Scope, "2026-12-01") {
		t.Fatalf("scope 应标明含历史与起点：%q", v.Scope)
	}
	if v.RejectRate != 0.2 {
		t.Fatalf("拒绝率应按历史+本次算：%v", v.RejectRate)
	}
}

func TestMetricsRollFoldsSession(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	book := st.metricBook()
	for i := 0; i < 3; i++ {
		book.event("m1")
	}
	book.reject("m1", "权限未开")

	// 假装上次 roll 是很久以前，强制折叠本次会话。
	book.rolled["m1"] = "2000-01-01"
	v := st.metricsSnapshot("m1", "m1")
	if v.Events != 3 || v.Rejected != 1 {
		t.Fatalf("折叠后不应丢计数：%+v", v)
	}
	if !strings.Contains(v.Scope, "历史") {
		t.Fatalf("折叠后 scope 应标历史：%q", v.Scope)
	}
	f := readMetricsFixture(t, root, "m1")
	if f.Totals.Events != 3 || f.Totals.RejectReasons["权限未开"] != 1 {
		t.Fatalf("落盘内容不对：%+v", f)
	}
	if f.LastRoll != time.Now().Format("2006-01-02") {
		t.Fatalf("lastRoll 不是今天：%q", f.LastRoll)
	}

	// 折叠后新事件仍累计，且再次 snapshot 不会重复折叠。
	book.event("m1")
	if v2 := st.metricsSnapshot("m1", "m1"); v2.Events != 4 {
		t.Fatalf("折叠后的新事件应继续累计：%+v", v2)
	}
}

func TestMetricsPersistenceDisabledWithoutRoot(t *testing.T) {
	st := &Store{}
	st.metricBook().event("m1")
	v := st.metricsSnapshot("m1", "m1")
	if v.Events != 1 || v.Scope != "本次会话" {
		t.Fatalf("没有数据根时只应算本次会话：%+v", v)
	}
}
