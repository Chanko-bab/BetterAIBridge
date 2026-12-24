package main

import (
	"strings"
	"testing"
	"time"
)

// 情绪突变：触发后进入 1 分钟全局冷却；冷却期间任何情绪都不再触发；
// 冷却结束后的新 10 分钟窗口从零开始，不拿冷却期间的变化来统计。
func TestEmotionSpikeOneMinuteGlobalCooldownAndFreshWindow(t *testing.T) {
	now := time.Date(2026, 12, 24, 15, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)

	e.state.Values["anger"] = 5500
	e.state.Values["joy"] = 5000
	e.state.Deltas = []emotionDelta{{At: now.Unix(), Key: "anger", Sum: 900}}
	e.state.UpdatedAt = float64(now.Unix())
	if got := e.PromptBlock(); !strings.Contains(got, "我现在很生气。") {
		t.Fatalf("spike line missing: %q", got)
	}
	notices := e.TakeNotices()
	if len(notices) != 1 {
		t.Fatalf("spike notices = %d: %+v", len(notices), notices)
	}
	if notices[0].Cool != time.Minute || notices[0].AutoGray != time.Minute {
		t.Fatalf("notice TTL/cooldown = %v/%v, want 1m/1m", notices[0].Cool, notices[0].AutoGray)
	}
	coolUntil := now.Add(time.Minute).Unix()
	if e.state.DeltaCooldownUntil != coolUntil || e.state.DeltaWindowStart != coolUntil {
		t.Fatalf("cooldown/window = %d/%d, want %d", e.state.DeltaCooldownUntil, e.state.DeltaWindowStart, coolUntil)
	}
	if len(e.state.Deltas) != 0 {
		t.Fatalf("trigger should reset delta accumulation: %+v", e.state.Deltas)
	}
	// The 4s temporary spirit switch cue is still emitted; no shape selection here.
	cues := e.TakeBodyCues()
	foundDelta := false
	for _, c := range cues {
		if c.Kind == "delta" && c.Key == "anger" {
			foundDelta = true
		}
	}
	if !foundDelta {
		t.Fatalf("spike should still emit delta body cue: %+v", cues)
	}

	// Another emotion changes during the protected minute: no trigger, no notice.
	e.state.Deltas = append(e.state.Deltas, emotionDelta{At: now.Add(30 * time.Second).Unix(), Key: "joy", Sum: 900})
	now = now.Add(30 * time.Second)
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.PromptBlock()
	if n := e.TakeNotices(); len(n) != 0 {
		t.Fatalf("no other emotion may trigger during cooldown: %+v", n)
	}
	for _, c := range e.TakeBodyCues() {
		if c.Kind == "delta" {
			t.Fatalf("no delta cue allowed during cooldown: %+v", c)
		}
	}

	// Exactly at cooldown end the window restarts; the change made during
	// cooldown is not counted in the new 10-minute window.
	now = now.Add(30 * time.Second)
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.PromptBlock()
	if n := e.TakeNotices(); len(n) != 0 {
		t.Fatalf("cooldown-end must not immediately re-trigger: %+v", n)
	}

	// A fresh spike after cooldown works again and starts another 1m cooldown.
	e.state.Values["joy"] = 5600 // joy becomes the current maximum subject
	now = now.Add(time.Second)
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.PromptBlock() // max-subject change clears old prompt/window
	_ = e.TakeNotices()
	e.state.Deltas = append(e.state.Deltas, emotionDelta{At: now.Unix(), Key: "joy", Sum: 900})
	now = now.Add(time.Second)
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.PromptBlock()
	notices = e.TakeNotices()
	if len(notices) != 1 || !strings.Contains(notices[0].Text, "开心") {
		t.Fatalf("new window spike missing: %+v", notices)
	}
	if e.state.DeltaCooldownUntil != now.Add(time.Minute).Unix() {
		t.Fatalf("second cooldown = %d, want %d", e.state.DeltaCooldownUntil, now.Add(time.Minute).Unix())
	}
}
