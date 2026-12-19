package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// P6 硬化 H5：三个容易漏的边界——除零、跨分钟换桶、审计尾部按行分类。

func TestRatioZeroDenominator(t *testing.T) {
	cases := []struct {
		part, total int64
		want        float64
	}{
		{0, 0, 0},
		{5, 0, 0},
		{1, 2, 0.5},
		{3, 3, 1},
	}
	for _, tc := range cases {
		if got := ratio(tc.part, tc.total); got != tc.want {
			t.Fatalf("ratio(%d,%d)=%v want %v", tc.part, tc.total, got, tc.want)
		}
	}
}

func TestRateWindowCrossMinuteTable(t *testing.T) {
	base := time.Date(2026, 12, 12, 10, 30, 0, 0, time.Local)
	cases := []struct {
		name    string
		offsets []time.Duration
		want    []bool
	}{
		{"同分钟用尽", []time.Duration{0, time.Second, 2 * time.Second}, []bool{true, true, false}},
		{"跨分钟重置", []time.Duration{0, 59 * time.Second, 61 * time.Second, 62 * time.Second, 63 * time.Second}, []bool{true, true, true, true, false}},
		{"空一分钟再回来", []time.Duration{0, 120 * time.Second}, []bool{true, true}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var w rateWindow
			for i, off := range tc.offsets {
				if got := w.allowAt(base.Add(off), 2); got != tc.want[i] {
					t.Fatalf("第 %d 次 offset=%v 放行=%v want %v", i+1, off, got, tc.want[i])
				}
			}
		})
	}

	// countAt 只读本分钟：换分钟后归零，不把上一分钟算进来。
	var w rateWindow
	if !w.allowAt(base, 2) || !w.allowAt(base.Add(time.Second), 2) {
		t.Fatal("前两条应放行")
	}
	if got := w.countAt(base.Add(2 * time.Second)); got != 2 {
		t.Fatalf("本分钟计数=%d want 2", got)
	}
	if got := w.countAt(base.Add(61 * time.Second)); got != 0 {
		t.Fatalf("换分钟后应归零，实际 %d", got)
	}
}

func TestAuditTailClassificationTable(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	logPath := st.moduleRPCLogPath("evt")
	if err := os.MkdirAll(filepath.Dir(logPath), 0o755); err != nil {
		t.Fatal(err)
	}
	writeLines := func(lines []string) {
		t.Helper()
		if err := os.WriteFile(logPath, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	writeLines([]string{
		"2026-12-12 10:00:00 ok call health 1ms",
		"2026-12-12 10:00:01 REJECT 实例没开权限",
		"2026-12-12 10:00:02 失败 内核不可用",
		"2026-12-12 10:00:03 HTTP 500",
		"2026-12-12 10:00:04 event OK id=evt-1",
	})
	v, err := st.ModuleAudit("evt", 200)
	if err != nil {
		t.Fatal(err)
	}
	if v.OK != 2 || v.Reject != 1 || v.Fails != 2 || v.Truncated {
		t.Fatalf("分类计数不对：ok=%d reject=%d fails=%d truncated=%v", v.OK, v.Reject, v.Fails, v.Truncated)
	}
	if !v.Exists || v.Size == 0 || len(v.Lines) != 5 {
		t.Fatalf("视图不完整：%+v", v)
	}

	// 尾部截断：250 行里只返回最后 200 行，分类只算返回的行。
	var many []string
	for i := 0; i < 50; i++ {
		many = append(many, fmt.Sprintf("2026-12-12 11:00:%02d ok 旧行 %d", i%60, i))
	}
	for i := 0; i < 200; i++ {
		many = append(many, fmt.Sprintf("2026-12-12 12:00:%02d REJECT 新行 %d", i%60, i))
	}
	writeLines(many)
	v2, err := st.ModuleAudit("evt", 200)
	if err != nil {
		t.Fatal(err)
	}
	if !v2.Truncated || len(v2.Lines) != 200 {
		t.Fatalf("应截断到 200 行：truncated=%v lines=%d", v2.Truncated, len(v2.Lines))
	}
	if v2.OK != 0 || v2.Reject != 200 {
		t.Fatalf("只应统计返回行：ok=%d reject=%d", v2.OK, v2.Reject)
	}

	// 没有日志时返回空视图，不报错。
	os.Remove(logPath)
	v3, err := st.ModuleAudit("evt", 200)
	if err != nil || v3.Exists {
		t.Fatalf("缺日志应返回空视图：%+v err=%v", v3, err)
	}
}
