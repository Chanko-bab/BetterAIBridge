package main

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 导出口径：始终只有累计计数与比率；Scope 列说明这份数据是「本次会话」还是「含历史」。
// 不承诺 SLA、不当作配额；本分钟额度只是当前窗口的瞬时值。
const metricsExportNote = "# 口径：scope 列说明「本次会话」或「含历史」；比率为累计值，不构成 SLA 或配额；events_this_minute/rpc_this_minute/action_this_minute 是导出瞬间的本分钟已用额度。"

var metricsCSVHeader = []string{
	"module_id", "module_name", "scope", "since",
	"events", "rejected", "hit_rate", "ref_complete_rate", "reject_rate",
	"batches", "replies", "reply_fails", "refs", "ref_complete",
	"rpc_calls", "rpc_fails", "avg_reply_ms", "avg_rpc_ms",
	"mem_writes", "mem_skips", "emotion_bumps", "emotion_skips",
	"action_calls", "action_fails",
	"events_this_minute", "event_limit", "rpc_this_minute", "rpc_limit",
	"action_this_minute", "action_limit",
	"last_event_at", "last_reply_at", "last_error",
}

// ExportMetrics 把当前所有模组的指标写成一份文件（dir 为空则落在 <root>/exports），
// 返回写出的绝对路径。format 只接受 csv / json。
func (s *Store) ExportMetrics(dir, format string) (string, error) {
	format = strings.ToLower(strings.TrimSpace(format))
	if format != "csv" && format != "json" {
		return "", fmt.Errorf("不支持的导出格式：%q（只支持 csv / json）", format)
	}
	if strings.TrimSpace(dir) == "" {
		dir = filepath.Join(s.Root, "exports")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}

	rows, err := s.metricsExportRows()
	if err != nil {
		return "", err
	}

	now := time.Now()
	name := "metrics-" + now.Format("20060102-150405") + "." + format
	path := filepath.Join(dir, name)
	if format == "json" {
		payload := struct {
			ExportedAt string              `json:"exportedAt"`
			Note       string              `json:"note"`
			Rows       []ModuleMetricsView `json:"rows"`
		}{
			ExportedAt: now.Format(time.RFC3339),
			Note:       strings.TrimPrefix(metricsExportNote, "# "),
			Rows:       rows,
		}
		data, err := json.MarshalIndent(payload, "", "  ")
		if err != nil {
			return "", err
		}
		if err := os.WriteFile(path, append(data, '\n'), 0o644); err != nil {
			return "", err
		}
		return path, nil
	}

	var b strings.Builder
	b.WriteString(metricsExportNote)
	b.WriteString("\n")
	w := csv.NewWriter(&b)
	if err := w.Write(metricsCSVHeader); err != nil {
		return "", err
	}
	for _, r := range rows {
		if err := w.Write(metricsCSVRow(r)); err != nil {
			return "", err
		}
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return "", err
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o644); err != nil {
		return "", err
	}
	return path, nil
}

func (s *Store) metricsExportRows() ([]ModuleMetricsView, error) {
	mods, err := s.ListModules()
	if err != nil {
		return nil, err
	}
	rows := make([]ModuleMetricsView, 0, len(mods))
	seen := map[string]bool{}
	for _, m := range mods {
		rows = append(rows, s.metricsSnapshot(m.ID, m.Name))
		seen[m.ID] = true
	}
	// 指标里可能有已卸载/未安装模组的历史计数，一并导出，避免「导出后对不上」。
	for _, id := range s.metricBook().ids() {
		if seen[id] {
			continue
		}
		rows = append(rows, s.metricsSnapshot(id, id))
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].ModuleID < rows[j].ModuleID })
	return rows, nil
}

func metricsCSVRow(r ModuleMetricsView) []string {
	cell := func(v any) string { return fmt.Sprint(v) }
	rate := func(v float64) string { return fmt.Sprintf("%.4f", v) }
	return []string{
		r.ModuleID, r.ModuleName, r.Scope, r.Since,
		cell(r.Events), cell(r.Rejected), rate(r.HitRate), rate(r.RefCompleteRate), rate(r.RejectRate),
		cell(r.Batches), cell(r.Replies), cell(r.ReplyFails), cell(r.Refs), cell(r.RefComplete),
		cell(r.RPCCalls), cell(r.RPCFails), cell(r.AvgReplyMs), cell(r.AvgRpcMs),
		cell(r.MemWrites), cell(r.MemSkips), cell(r.EmotionBumps), cell(r.EmotionSkips),
		cell(r.ActionCalls), cell(r.ActionFails),
		cell(r.EventsThisMinute), cell(r.EventLimit), cell(r.RPCThisMinute), cell(r.RPCLimit),
		cell(r.ActionThisMinute), cell(r.ActionLimit),
		r.LastEventAt, r.LastReplyAt, r.LastError,
	}
}
