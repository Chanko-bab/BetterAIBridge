package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// Time sense is the agent's own clock memory: when did we last talk, and when
// was the panel closed last time. It is written by the agent process (and the
// launcher heartbeat), never by the model.
const (
	// timeSenseHeartbeat is how often the panel refreshes heartbeat_at.
	timeSenseHeartbeat = 60 * time.Second
	// timeSensePanelOpen is the gap after which opening the panel is worth a
	// note: shorter gaps feel like a page refresh, not like an absence.
	timeSensePanelOpen = 40 * time.Minute
)

// TimeSense is persisted as entity/state/time_sense.json. Times are unix
// seconds: they survive timezone changes and never fail to parse.
type TimeSense struct {
	LastSeenAt     int64 `json:"last_seen_at,omitempty"`
	LastShutdownAt int64 `json:"last_shutdown_at,omitempty"`
	HeartbeatAt    int64 `json:"heartbeat_at,omitempty"`
	// GapNoticedSeen remembers which LastSeenAt the current absence note was
	// written for, so reopening the panel five times does not repeat it.
	GapNoticedSeen int64 `json:"gap_noticed_seen,omitempty"`
}

func timeSensePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "time_sense.json")
}

// loadTimeSense never fails: a missing or broken file means "no memory of the
// clock", which is exactly what a first run looks like.
func loadTimeSense(agentDir string) TimeSense {
	var ts TimeSense
	data, err := os.ReadFile(timeSensePath(agentDir))
	if err != nil {
		return ts
	}
	if err := json.Unmarshal(data, &ts); err != nil {
		return TimeSense{}
	}
	return ts
}

func saveTimeSense(agentDir string, ts TimeSense) error {
	path := timeSensePath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(ts, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, append(data, '\n'), 0o644)
}

// touchSeen records the last real conversation turn. Hints, modals and module
// calls must not call this: only a message from the user counts as "talking".
func touchSeen(agentDir string, now time.Time) {
	ts := loadTimeSense(agentDir)
	ts.LastSeenAt = now.Unix()
	ts.HeartbeatAt = now.Unix()
	_ = saveTimeSense(agentDir, ts)
}

// touchHeartbeat says "the panel is still open" without claiming a turn.
func touchHeartbeat(agentDir string, now time.Time) {
	ts := loadTimeSense(agentDir)
	ts.HeartbeatAt = now.Unix()
	_ = saveTimeSense(agentDir, ts)
}

// writeShutdown records the moment the control panel quits. The next boot uses
// it for "距离上一次关闭启动器已经…".
func writeShutdown(agentDir string, now time.Time) {
	ts := loadTimeSense(agentDir)
	ts.LastShutdownAt = now.Unix()
	ts.HeartbeatAt = now.Unix()
	_ = saveTimeSense(agentDir, ts)
}

// lastSeenAt returns the last real conversation moment, or the zero time when
// this agent has never talked.
func lastSeenAt(agentDir string) time.Time {
	ts := loadTimeSense(agentDir)
	if ts.LastSeenAt <= 0 {
		return time.Time{}
	}
	return time.Unix(ts.LastSeenAt, 0)
}

// absenceBase is the last moment the agent could have seen the user: a real
// message, the panel heartbeat, or a clean quit. Using LastSeenAt alone made a
// 5-minute break after a 50-minute chat look like a 55-minute absence.
func absenceBase(ts TimeSense) int64 {
	base := ts.LastSeenAt
	if ts.LastShutdownAt > base {
		base = ts.LastShutdownAt
	}
	if ts.HeartbeatAt > base {
		base = ts.HeartbeatAt
	}
	return base
}

// panelOpenGap reports the silence since the panel was last alive, on the one
// condition that matters here: the panel has just been opened and this very
// absence has not been noted yet.
func panelOpenGap(agentDir string, now time.Time) (time.Duration, bool) {
	ts := loadTimeSense(agentDir)
	base := absenceBase(ts)
	if base <= 0 || ts.GapNoticedSeen == base {
		return 0, false
	}
	gap := now.Sub(time.Unix(base, 0))
	if gap < timeSensePanelOpen {
		return 0, false
	}
	return gap, true
}

// markPanelOpenNoticed ties the note to the absence it was about. A new
// heartbeat or shutdown moves the base, which makes the next absence eligible
// again, while reopening inside the same absence stays quiet.
func markPanelOpenNoticed(agentDir string, now time.Time) {
	ts := loadTimeSense(agentDir)
	if base := absenceBase(ts); base > 0 {
		ts.GapNoticedSeen = base
	}
	ts.HeartbeatAt = now.Unix()
	_ = saveTimeSense(agentDir, ts)
}

// formatGapCN keeps the wording human: "不到一分钟", "37 分钟", "6 小时 20 分钟",
// "2 天 3 小时". Never seconds, never a bare duration string.
func formatGapCN(d time.Duration) string {
	if d < 0 {
		d = 0
	}
	minutes := int(d / time.Minute)
	switch {
	case minutes < 1:
		return "不到一分钟"
	case minutes < 60:
		return fmt.Sprintf("%d 分钟", minutes)
	}
	hours := minutes / 60
	rest := minutes % 60
	if hours < 24 {
		if rest == 0 {
			return fmt.Sprintf("%d 小时", hours)
		}
		return fmt.Sprintf("%d 小时 %d 分钟", hours, rest)
	}
	days := hours / 24
	restHours := hours % 24
	if restHours == 0 {
		return fmt.Sprintf("%d 天", days)
	}
	return fmt.Sprintf("%d 天 %d 小时", days, restHours)
}
