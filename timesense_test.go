package main

import (
	"strings"
	"testing"
	"time"
)

func TestFormatGapCN(t *testing.T) {
	cases := []struct {
		d    time.Duration
		want string
	}{
		{10 * time.Second, "不到一分钟"},
		{37 * time.Minute, "37 分钟"},
		{2 * time.Hour, "2 小时"},
		{6*time.Hour + 20*time.Minute, "6 小时 20 分钟"},
		{48 * time.Hour, "2 天"},
		{51 * time.Hour, "2 天 3 小时"},
	}
	for _, c := range cases {
		if got := formatGapCN(c.d); got != c.want {
			t.Errorf("formatGapCN(%v) = %q, want %q", c.d, got, c.want)
		}
	}
}

func TestBootNoticeRespectsQuietWindow(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()

	// A short restart is a page refresh, not a reunion.
	writeShutdown(dir, now.Add(-30*time.Minute))
	if got := bootNotice(dir, now); got != "" {
		t.Fatalf("30 分钟前刚关过，不该有开场句，got %q", got)
	}

	// 两小时前关过：应该说一句，而且只说这一句。
	writeShutdown(dir, now.Add(-2*time.Hour))
	got := bootNotice(dir, now)
	if !strings.Contains(got, "2 小时") || !strings.Contains(got, "第一句话") {
		t.Fatalf("boot notice = %q, want 距离上一次关闭启动器…", got)
	}
}

func TestBootNoticeEmptyOnFirstRun(t *testing.T) {
	if got := bootNotice(t.TempDir(), time.Now()); got != "" {
		t.Fatalf("首次启动不该有开场句，got %q", got)
	}
}

func TestTimeExtraLines(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()

	touchSeen(dir, now.Add(-1*time.Hour))
	if lines := timeExtraLines(dir, now); len(lines) != 0 {
		t.Fatalf("1 小时没说话不该提示，got %v", lines)
	}

	touchSeen(dir, now.Add(-5*time.Hour))
	lines := timeExtraLines(dir, now)
	if len(lines) != 1 || !strings.Contains(lines[0], "5 小时") {
		t.Fatalf("5 小时没说话应有提示，got %v", lines)
	}
}

func TestTimeSenseRoundTrip(t *testing.T) {
	dir := t.TempDir()
	now := time.Unix(1_764_000_000, 0)

	touchSeen(dir, now)
	ts := loadTimeSense(dir)
	if ts.LastSeenAt != now.Unix() {
		t.Fatalf("last_seen_at = %d, want %d", ts.LastSeenAt, now.Unix())
	}

	writeShutdown(dir, now.Add(time.Hour))
	ts = loadTimeSense(dir)
	if ts.LastShutdownAt != now.Add(time.Hour).Unix() {
		t.Fatalf("last_shutdown_at = %d", ts.LastShutdownAt)
	}
	if ts.LastSeenAt != now.Unix() {
		t.Fatalf("写退出不该改 last_seen_at")
	}
}
