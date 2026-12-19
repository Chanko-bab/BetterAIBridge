package main

import (
	"encoding/csv"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// W6-T1：导出 CSV/JSON。CSV 首行是口径注释，表头固定，一行一模块。
func TestExportMetricsCSVAndJSON(t *testing.T) {
	dir := t.TempDir()
	st, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	book := st.metricBook()
	book.event("alpha")
	book.eligible("alpha")
	book.reply("alpha", 1, 1, 120*time.Millisecond, nil)
	book.reject("alpha", "权限未开")
	book.event("beta")

	path, err := st.ExportMetrics("", "csv")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(path, filepath.Join(dir, "exports")) {
		t.Fatalf("默认导出目录应在 <root>/exports 下，得到 %s", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
	if len(lines) != 4 { // 口径 + 表头 + 2 行
		t.Fatalf("应有 4 行（口径/表头/2 模块），得到 %d 行：%q", len(lines), string(data))
	}
	if !strings.HasPrefix(lines[0], "#") || !strings.Contains(lines[0], "口径") {
		t.Fatalf("首行应为口径注释，得到 %q", lines[0])
	}
	if lines[1] != strings.Join(metricsCSVHeader, ",") {
		t.Fatalf("表头不符：%q", lines[1])
	}
	rows, err := csv.NewReader(strings.NewReader(strings.Join(lines[1:], "\n"))).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 {
		t.Fatalf("表头+数据应为 3 行，得到 %d", len(rows))
	}
	idx := map[string]int{}
	for i, h := range metricsCSVHeader {
		idx[h] = i
	}
	byID := map[string][]string{}
	for _, r := range rows[1:] {
		byID[r[idx["module_id"]]] = r
	}
	alpha := byID["alpha"]
	if alpha == nil {
		t.Fatalf("缺少 alpha 行：%v", rows)
	}
	if alpha[idx["events"]] != "1" || alpha[idx["rejected"]] != "1" || alpha[idx["replies"]] != "1" {
		t.Fatalf("alpha 计数不符：%v", alpha)
	}
	if alpha[idx["reject_rate"]] != "1.0000" {
		t.Fatalf("alpha 拒绝率应为 1.0000，得到 %q", alpha[idx["reject_rate"]])
	}

	// JSON 往返：同一份数据，字段值一致。
	jpath, err := st.ExportMetrics("", "json")
	if err != nil {
		t.Fatal(err)
	}
	jdata, err := os.ReadFile(jpath)
	if err != nil {
		t.Fatal(err)
	}
	var payload struct {
		ExportedAt string              `json:"exportedAt"`
		Rows       []ModuleMetricsView `json:"rows"`
	}
	if err := json.Unmarshal(jdata, &payload); err != nil {
		t.Fatalf("JSON 解析失败：%v\n%s", err, jdata)
	}
	if payload.ExportedAt == "" || len(payload.Rows) != 2 {
		t.Fatalf("JSON 应含 exportedAt 与 2 行：%+v", payload)
	}
	var got *ModuleMetricsView
	for i := range payload.Rows {
		if payload.Rows[i].ModuleID == "alpha" {
			got = &payload.Rows[i]
		}
	}
	if got == nil {
		t.Fatalf("JSON 缺少 alpha：%+v", payload.Rows)
	}
	if got.Events != 1 || got.Rejected != 1 || got.Replies != 1 || got.HitRate < 0.99 {
		t.Fatalf("alpha 指标不符：%+v", *got)
	}
}

func TestExportMetricsRejectsBadFormatAndCreatesDir(t *testing.T) {
	dir := t.TempDir()
	st, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.ExportMetrics(filepath.Join(dir, "out"), "xml"); err == nil {
		t.Fatal("未知格式应报错")
	}
	path, err := st.ExportMetrics(filepath.Join(dir, "out"), "csv")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("目录不存在时应自动创建：%v", err)
	}
}
