package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// The nanny bar is the chat page's small reminder column. It does not run a
// model and it cannot talk back: it only replays the system/brain events the
// hub already recorded (small-brain digests, first meeting, emotion peaks), so
// the user can see what happened behind the chat without opening the log page.

const (
	nannyNoticeLimit = 30
	nannyAtLayout    = "2006-01-02 15:04"
)

type nannyState struct {
	ClearedAt string `json:"clearedAt,omitempty"`
}

func nannyStatePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "nanny.json")
}

func loadNannyState(agentDir string) nannyState {
	var st nannyState
	b, err := os.ReadFile(nannyStatePath(agentDir))
	if err != nil {
		return st
	}
	_ = json.Unmarshal(b, &st)
	return st
}

func saveNannyState(agentDir string, st nannyState) error {
	path := nannyStatePath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// nannyKind gives the bar a short Chinese label per event source.
func nannyKind(e HubEvent) string {
	switch {
	case e.Source == "smallbrain":
		return "小脑"
	case e.Cooldown == "meet":
		return "相遇"
	case e.Source == "emotion":
		return "情绪"
	case e.Function == FuncSystem:
		return "系统"
	default:
		return "大脑"
	}
}

// nannyWorthy keeps debug plumbing out of the bar and leaves chat lines to the
// conversation itself.
func nannyWorthy(e HubEvent) bool {
	if e.Visibility == VisibilityDebug {
		return false
	}
	if strings.TrimSpace(e.Text) == "" {
		return false
	}
	return e.Function == FuncSystem || e.Function == FuncBrain
}

// NannyNotices returns the most recent system/brain events, newest first,
// without anything the user has already cleared.
func (s *AppService) NannyNotices(limit int) []map[string]any {
	if limit <= 0 || limit > nannyNoticeLimit {
		limit = nannyNoticeLimit
	}
	if s.kernel == nil {
		return nil
	}
	cleared := loadNannyState(s.kernel.agentDir).ClearedAt
	events := s.kernel.hub.Recent(limit * 6)
	out := make([]map[string]any, 0, limit)
	for i := len(events) - 1; i >= 0 && len(out) < limit; i-- {
		e := events[i]
		if !nannyWorthy(e) {
			continue
		}
		if cleared != "" && e.At <= cleared {
			continue
		}
		out = append(out, map[string]any{
			"at":     e.At,
			"kind":   nannyKind(e),
			"text":   e.Text,
			"seq":    e.Seq,
			"memory": e.Memory,
		})
	}
	return out
}

// ClearNannyNotices hides everything recorded so far. It never deletes the hub
// or the memory files themselves.
func (s *AppService) ClearNannyNotices() error {
	if s.kernel == nil {
		return nil
	}
	st := loadNannyState(s.kernel.agentDir)
	st.ClearedAt = nowMinute()
	return saveNannyState(s.kernel.agentDir, st)
}

func nowMinute() string {
	return time.Now().Format(nannyAtLayout)
}
