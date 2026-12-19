package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// bomBytes 是 PowerShell 5 的 Set-Content -Encoding UTF8 会写出的那种带 BOM 的 JSON。
func bomBytes(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return append([]byte{0xEF, 0xBB, 0xBF}, raw...)
}

// 定时任务配置曾被 PowerShell 写成带 BOM 的文件，导致每 30 秒报一次解析失败。
func TestActionScheduleToleratesBOM(t *testing.T) {
	dir := t.TempDir()
	path := actionSchedulePath(dir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	buf := bomBytes(t, actionScheduleFile{
		Tasks: []actionTask{{
			ID: "t1", Module: "pbab", Instance: "msg:demo", Action: "detail",
			Params: map[string]any{"n": 1}, Enabled: true,
		}},
	})
	if err := os.WriteFile(path, buf, 0o644); err != nil {
		t.Fatal(err)
	}
	f, err := loadActionSchedule(dir)
	if err != nil {
		t.Fatalf("带 BOM 的 action_schedule.json 应该能读：%v", err)
	}
	if len(f.Tasks) != 1 || f.Tasks[0].ID != "t1" {
		t.Fatalf("读出来的任务不对：%+v", f.Tasks)
	}
}

// 门采用者文件同样可能被手改出 BOM。
func TestGatesFileToleratesBOM(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	raw := bomBytes(t, map[string]any{
		"version": 1,
		"gates":   map[string]any{"tts": map[string]any{"adopters": []string{"a1"}}},
	})
	if err := os.WriteFile(st.gatesPath(), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	f := st.loadGates()
	if got := f.Gates["tts"].Adopters; len(got) != 1 || got[0] != "a1" {
		t.Fatalf("带 BOM 的 gates.json 应读出采用者，实际 %+v", f.Gates)
	}
}

// 指标落盘文件也不能被 BOM 卡住。
func TestMetricsFileToleratesBOM(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path := metricsFilePath(st.Root, "pbab")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	raw := bomBytes(t, metricsFile{
		Version: metricsFileVersion,
		Since:   "2026-12-12",
		Totals:  moduleMetric{Events: 3, Rejected: 1},
	})
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	f, ok := readMetricsFile(path)
	if !ok {
		t.Fatal("带 BOM 的 metrics.json 应该能读")
	}
	if f.Totals.Events != 3 || f.Totals.Rejected != 1 {
		t.Fatalf("读出的计数不对：%+v", f.Totals)
	}
}
