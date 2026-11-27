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
	// timeSenseIdle is the gap after which "距离上一次说话" is worth saying.
	timeSenseIdle = 4*time.Hour + 30*time.Minute
	// timeSenseBootQuiet is the minimum shutdown gap before the first line of a
	// new session mentions it. Shorter gaps feel like a page refresh.
	timeSenseBootQuiet = 40 * time.Minute
)

// TimeSense is persisted as entity/state/time_sense.json. Times are unix
// seconds: they survive timezone changes and never fail to parse.
type TimeSense struct {
	LastSeenAt     int64 `json:"last_seen_at,omitempty"`
	LastShutdownAt int64 `json:"last_shutdown_at,omitempty"`
	HeartbeatAt    int64 `json:"heartbeat_at,omitempty"`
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

// bootNotice is the once-per-session line. It returns "" when the previous
// session was closed recently or when this is the first launch ever.
func bootNotice(agentDir string, now time.Time) string {
	ts := loadTimeSense(agentDir)
	if ts.LastShutdownAt <= 0 {
		return ""
	}
	gap := now.Sub(time.Unix(ts.LastShutdownAt, 0))
	if gap < timeSenseBootQuiet {
		return ""
	}
	return fmt.Sprintf("距离上一次关闭启动器已经 %s，这是重新打开后的第一句话。", formatGapCN(gap))
}

// timeExtraLines returns the resident "gap" lines for the # 现在 layer.
func timeExtraLines(agentDir string, now time.Time) []string {
	ts := loadTimeSense(agentDir)
	var lines []string
	if ts.LastSeenAt > 0 {
		gap := now.Sub(time.Unix(ts.LastSeenAt, 0))
		if gap >= timeSenseIdle {
			lines = append(lines, fmt.Sprintf("距离上一次说话已经 %s。", formatGapCN(gap)))
		}
	}
	return lines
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
