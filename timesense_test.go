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

// 40 分钟是面板重新打开后「值得说一句」的门槛：短了像刷新，长了才算离开。
func TestPanelOpenGapThreshold(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()

	touchSeen(dir, now.Add(-39*time.Minute))
	if _, ok := panelOpenGap(dir, now); ok {
		t.Fatal("39 分钟不该触发时间感")
	}

	touchSeen(dir, now.Add(-40*time.Minute))
	gap, ok := panelOpenGap(dir, now)
	if !ok || gap < 40*time.Minute {
		t.Fatalf("40 分钟应触发时间感，got %v ok=%v", gap, ok)
	}
}

// 同一次沉默只报一次：反复打开面板、最小化再还原都不该刷屏。
func TestPanelOpenGapNoticedOncePerSilence(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	touchSeen(dir, now.Add(-3*time.Hour))

	if _, ok := panelOpenGap(dir, now); !ok {
		t.Fatal("3 小时没说话应先触发")
	}
	markPanelOpenNoticed(dir, now)
	if _, ok := panelOpenGap(dir, now.Add(time.Minute)); ok {
		t.Fatal("同一次沉默不该重复触发")
	}
}

// 用户再说话以后，下一次长沉默重新算一次。
func TestPanelOpenGapResetsAfterNewMessage(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	touchSeen(dir, now.Add(-3*time.Hour))
	markPanelOpenNoticed(dir, now)

	touchSeen(dir, now)
	if _, ok := panelOpenGap(dir, now.Add(10*time.Minute)); ok {
		t.Fatal("刚说过话，不该触发")
	}
	if _, ok := panelOpenGap(dir, now.Add(2*time.Hour)); !ok {
		t.Fatal("说完话两小时后又该触发")
	}
}

func TestNotePanelOpenWritesHubLine(t *testing.T) {
	now := time.Now()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: "阿辰"}, "你是小兰。", "sk-test", "http://127.0.0.1:1/v1", "test")
	if err != nil {
		t.Fatal(err)
	}
	dir := st.AgentDir(a.Slug)
	touchSeen(dir, now.Add(-3*time.Hour))

	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatalf("NewKernel: %v", err)
	}
	if !k.NotePanelOpen(now) {
		t.Fatal("3 小时沉默应写一条事件")
	}
	if k.NotePanelOpen(now.Add(time.Minute)) {
		t.Fatal("同一次沉默不该写第二条")
	}

	events := k.hub.RecentSince(20, now.Add(-24*time.Hour))
	var found bool
	for _, e := range events {
		if e.Source == "time" {
			found = true
			if e.Function != FuncBrain {
				t.Errorf("function = %q, want %q", e.Function, FuncBrain)
			}
			if e.Memory != MemorySkip {
				t.Errorf("memory = %q, want skip", e.Memory)
			}
			if !strings.Contains(e.Text, "上一次和对方说话") || !strings.Contains(e.Text, "3 小时") {
				t.Errorf("text = %q", e.Text)
			}
			if strings.ContainsAny(e.Text, "你我") {
				t.Errorf("时间感事件不该出现人称代词：%q", e.Text)
			}
		}
	}
	if !found {
		t.Fatalf("没找到时间感事件：%+v", events)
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
