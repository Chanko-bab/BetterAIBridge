package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// MetricsDay 是日文件在界面上的形态：只保留 7 天表用得上的数，比率现算。
type MetricsDay struct {
	Date         string  `json:"date"`
	Events       int64   `json:"events"`
	Rejected     int64   `json:"rejected"`
	Eligible     int64   `json:"eligible"`
	Refs         int64   `json:"refs"`
	Replies      int64   `json:"replies"`
	HitRate      float64 `json:"hitRate"`
	RejectRate   float64 `json:"rejectRate"`
	MemWrites    int64   `json:"memWrites"`
	MemSkips     int64   `json:"memSkips"`
	EmotionBumps int64   `json:"emotionBumps"`
	EmotionSkips int64   `json:"emotionSkips"`
	ActionCalls  int64   `json:"actionCalls"`
	ActionFails  int64   `json:"actionFails"`
}

func dayView(f metricsDayFile) MetricsDay {
	t := f.Totals
	return MetricsDay{
		Date:         f.Date,
		Events:       t.Events,
		Rejected:     t.Rejected,
		Eligible:     t.Eligible,
		Refs:         t.Refs,
		Replies:      t.Replies,
		HitRate:      ratio(t.Refs, t.Eligible),
		RejectRate:   ratio(t.Rejected, t.Events),
		MemWrites:    t.MemWrites,
		MemSkips:     t.MemSkips,
		EmotionBumps: t.EmotionBumps,
		EmotionSkips: t.EmotionSkips,
		ActionCalls:  t.ActionCalls,
		ActionFails:  t.ActionFails,
	}
}

// MetricsHistory 返回最近 days 天的日文件，按日期倒序；没有的日期直接跳过。
// days 允许 1..30，0 视为非法（调用方应显式给数）。
func (s *Store) MetricsHistory(id string, days int) ([]MetricsDay, error) {
	if strings.TrimSpace(id) == "" {
		return nil, fmt.Errorf("模组 id 为空")
	}
	if days < 1 || days > 30 {
		return nil, fmt.Errorf("days 需在 1..30 之间，得到 %d", days)
	}
	dir := filepath.Join(s.Root, "modules", id)
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return []MetricsDay{}, nil
		}
		return nil, err
	}
	daysOut := make([]MetricsDay, 0, days)
	for _, e := range entries {
		name := e.Name()
		if !strings.HasPrefix(name, "metrics-") || !strings.HasSuffix(name, ".json") {
			continue
		}
		date := strings.TrimSuffix(strings.TrimPrefix(name, "metrics-"), ".json")
		if len(date) != len("2006-01-02") {
			continue
		}
		if _, err := time.ParseInLocation("2006-01-02", date, time.Local); err != nil {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		var f metricsDayFile
		if err := json.Unmarshal(trimBOM(raw), &f); err != nil || f.Version != metricsFileVersion {
			continue
		}
		if f.Date == "" {
			f.Date = date
		}
		daysOut = append(daysOut, dayView(f))
	}
	sort.Slice(daysOut, func(i, j int) bool { return daysOut[i].Date > daysOut[j].Date })
	if len(daysOut) > days {
		daysOut = daysOut[:days]
	}
	return daysOut, nil
}

// MetricsHistory 给前端 7 天表用。
func (s *AppService) MetricsHistory(id string, days int) ([]MetricsDay, error) {
	return s.store.MetricsHistory(id, days)
}
