package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// P6 硬化：指标按天落盘。
//
// modules/<id>/metrics.json 存的是「历史累计」，每天第一次取快照时把本次会话
// 的增量折进去并写盘；本次会话在进程内继续累加。重启后读回历史，报告里用
// Scope 区分「含历史」与「仅本次会话」，不把历史当实时数据承诺。

const metricsFileVersion = 1

type metricsFile struct {
	Version  int          `json:"version"`
	Since    string       `json:"since"`    // 历史起点（第一次落盘的日期）
	LastRoll string       `json:"lastRoll"` // 最近一次折叠的日期
	Totals   metricTotals `json:"totals"`
}

func metricsFilePath(root, id string) string {
	return filepath.Join(modulePersistentDir(root, id), "metrics.json")
}

// W6-T2：每日文件 metrics-YYYY-MM-DD.json 存「那一轮折叠进来的增量」，
// 供 7 天表与排查用；只保留最近 14 天。
const metricsDayRetention = 14

type metricsDayFile struct {
	Version int          `json:"version"`
	Date    string       `json:"date"`
	Totals  metricTotals `json:"totals"`
}

func metricsDayPath(root, id, date string) string {
	return filepath.Join(modulePersistentDir(root, id), "metrics-"+date+".json")
}

func writeMetricsDay(root, id, date string, totals moduleMetric) error {
	path := metricsDayPath(root, id, date)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(metricsDayFile{
		Version: metricsFileVersion, Date: date, Totals: totals,
	}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(raw, '\n'), 0o644)
}

// pruneMetricsDays 删掉早于保留期的日文件；解析不了的文件名不碰。
func pruneMetricsDays(root, id string, now time.Time) {
	dir := modulePersistentDir(root, id)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	cutoff := now.AddDate(0, 0, -metricsDayRetention)
	for _, e := range entries {
		name := e.Name()
		if !strings.HasPrefix(name, "metrics-") || !strings.HasSuffix(name, ".json") {
			continue
		}
		date := strings.TrimSuffix(strings.TrimPrefix(name, "metrics-"), ".json")
		if date == "day" || len(date) != len("2006-01-02") {
			continue
		}
		d, err := time.ParseInLocation("2006-01-02", date, time.Local)
		if err != nil {
			continue
		}
		if d.Before(cutoff) {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
}

func readMetricsFile(path string) (metricsFile, bool) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return metricsFile{}, false
	}
	var f metricsFile
	if err := json.Unmarshal(trimBOM(raw), &f); err != nil {
		return metricsFile{}, false
	}
	if f.Version != metricsFileVersion {
		return metricsFile{}, false
	}
	return f, true
}

func writeMetricsFile(path string, f metricsFile) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(raw, '\n'), 0o644)
}

// rollLocked 把会话计数折进历史，并每天最多写盘一次；由调用方持锁。
// 读盘只做一次（loaded）。历史计数只在「跨过统计日」或「重启读回」时才标进
// Scope，避免新装当天第一次打开页面就说「含历史」。
func (m *metricSet) rollLocked(id string, now time.Time) {
	if id == "" || m.root == "" {
		return
	}
	day := now.Format("2006-01-02")
	if !m.loaded[id] {
		m.loaded[id] = true
		if f, ok := readMetricsFile(metricsFilePath(m.root, id)); ok {
			totals := f.Totals
			m.history[id] = &totals
			m.since[id] = f.Since
			m.rolled[id] = f.LastRoll
			if hasCounts(&totals) {
				m.scopeHistory[id] = true
			}
		}
	}

	prevRolled := m.rolled[id]
	session := m.by[id]
	folded := false
	var delta moduleMetric
	if session != nil && hasCounts(session) {
		delta = *session
		hist := m.history[id]
		if hist == nil {
			hist = &moduleMetric{}
			m.history[id] = hist
		}
		addInto(hist, session)
		*session = moduleMetric{} // 本次会话从今天重新累计
		folded = true
	}
	if m.since[id] == "" {
		m.since[id] = day
	}
	// 跨过统计日的折叠才算「历史」；同一天内的折叠只是落盘。
	if folded && prevRolled != "" && prevRolled != day {
		m.scopeHistory[id] = true
	}

	if m.rolled[id] == day || !hasCounts(m.history[id]) {
		return
	}
	m.rolled[id] = day
	// 当天的增量落一份日文件（取的是折叠前的会话计数）。
	if folded && hasCounts(&delta) {
		_ = writeMetricsDay(m.root, id, day, delta)
	}
	pruneMetricsDays(m.root, id, now)
	_ = writeMetricsFile(metricsFilePath(m.root, id), metricsFile{
		Version:  metricsFileVersion,
		Since:    m.since[id],
		LastRoll: day,
		Totals:   *m.history[id],
	})
}

// mergeMetric 合并历史与本次会话（不修改入参，返回副本）。
func mergeMetric(hist, session *moduleMetric) moduleMetric {
	var out moduleMetric
	if hist != nil {
		addInto(&out, hist)
	}
	if session != nil {
		addInto(&out, session)
	}
	return out
}

func addInto(dst, src *moduleMetric) {
	dst.Events += src.Events
	dst.Rejected += src.Rejected
	dst.Eligible += src.Eligible
	dst.Batches += src.Batches
	dst.Replies += src.Replies
	dst.ReplyFails += src.ReplyFails
	dst.Refs += src.Refs
	dst.RefComplete += src.RefComplete
	dst.ReplyLatencyMs += src.ReplyLatencyMs
	dst.RPCCalls += src.RPCCalls
	dst.RPCFails += src.RPCFails
	dst.RPCLatencyMs += src.RPCLatencyMs
	dst.MemWrites += src.MemWrites
	dst.MemSkips += src.MemSkips
	dst.EmotionBumps += src.EmotionBumps
	dst.EmotionSkips += src.EmotionSkips
	dst.ActionCalls += src.ActionCalls
	dst.ActionFails += src.ActionFails
	mergeReasons(&dst.RejectReasons, src.RejectReasons)
	mergeReasons(&dst.MemSkipReasons, src.MemSkipReasons)
	mergeReasons(&dst.EmotionSkips2, src.EmotionSkips2)
	mergeReasons(&dst.ActionReasons, src.ActionReasons)
	if src.LastEventAt != "" {
		dst.LastEventAt = src.LastEventAt
	}
	if src.LastReplyAt != "" {
		dst.LastReplyAt = src.LastReplyAt
	}
	if src.LastError != "" {
		dst.LastError = src.LastError
	}
}

func mergeReasons(dst *map[string]int64, src map[string]int64) {
	if len(src) == 0 {
		return
	}
	if *dst == nil {
		*dst = map[string]int64{}
	}
	for k, v := range src {
		(*dst)[k] += v
	}
}

func copyReasons(src map[string]int64) map[string]int64 {
	if len(src) == 0 {
		return nil
	}
	out := make(map[string]int64, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

func hasCounts(mm *moduleMetric) bool {
	if mm == nil {
		return false
	}
	return mm.Events != 0 || mm.Rejected != 0 || mm.Eligible != 0 || mm.Batches != 0 ||
		mm.Replies != 0 || mm.ReplyFails != 0 || mm.Refs != 0 || mm.RefComplete != 0 ||
		mm.RPCCalls != 0 || mm.RPCFails != 0 || mm.MemWrites != 0 || mm.MemSkips != 0 ||
		mm.EmotionBumps != 0 || mm.EmotionSkips != 0
}
