package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

// [心情] 单一主体：进入阈值常驻、换阈值替换、跌出阈值清除；并同时产生
// 给自然行为分支用的阈值事件。
func TestEmotionPromptThresholdLifecycle(t *testing.T) {
	now := time.Date(2026, 12, 24, 16, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.state.Values["anger"] = 7200
	e.state.UpdatedAt = float64(now.Unix())

	if got := e.PromptBlock(); !strings.Contains(got, "我有点生气。") {
		t.Fatalf("band 1 line missing: %q", got)
	}
	n := e.TakeNotices()
	if len(n) != 1 || n[0].EmotionPrompt != "persistent" || n[0].Text != "我有点生气。" {
		t.Fatalf("band 1 persistent notice = %+v", n)
	}
	ev := e.TakeBehaviorEvents()
	if len(ev) != 1 || ev[0].Kind != "threshold_enter" || ev[0].ToBand != 1 || ev[0].MoodText != "我有点生气。" {
		t.Fatalf("threshold enter event = %+v", ev)
	}

	now = now.Add(10 * time.Second)
	e.state.Values["anger"] = 7600
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.PromptBlock()
	n = e.TakeNotices()
	if len(n) != 1 || n[0].EmotionPrompt != "persistent" || n[0].Text != "我非常生气。" {
		t.Fatalf("band 2 replacement notice = %+v", n)
	}
	ev = e.TakeBehaviorEvents()
	if len(ev) != 1 || ev[0].Kind != "threshold_change" || ev[0].FromBand != 1 || ev[0].ToBand != 2 {
		t.Fatalf("threshold change event = %+v", ev)
	}

	now = now.Add(10 * time.Second)
	e.state.Values["anger"] = 6900
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.PromptBlock()
	n = e.TakeNotices()
	if len(n) != 1 || n[0].EmotionPrompt != "clear" || n[0].Text != "我非常生气。" {
		t.Fatalf("threshold exit clear = %+v", n)
	}
	ev = e.TakeBehaviorEvents()
	if len(ev) != 1 || ev[0].Kind != "threshold_exit" || ev[0].FromBand != 2 || ev[0].ToBand != 0 {
		t.Fatalf("threshold exit event = %+v", ev)
	}
	if e.state.PromptBand != 0 || e.state.PromptKey != "anger" {
		t.Fatalf("prompt state after exit = %q/%d", e.state.PromptKey, e.state.PromptBand)
	}
	// No persistent prompt line is returned after falling below the threshold.
	if got := e.PromptBlock(); strings.Contains(got, "生气") {
		t.Fatalf("below-threshold should not keep band line: %q", got)
	}
	_ = e.TakeNotices()
	_ = e.TakeBehaviorEvents()
}

// [心情] 专用通道：瞬态 1 分钟自动灰；新提示替换旧提示；常驻不自动灰并
// 可被 clear 结束；默认不再属于可配置上下文表。
func TestInfoEmotionPromptDedicatedLifecycle(t *testing.T) {
	store := NewInfoStore(t.TempDir(), nil)
	now := time.Now()
	agent := Agent{Name: "BAB"}

	mk := func(id string, seq int64, text, mode string, autoAt int64) HubEvent {
		return HubEvent{
			ID: id, Seq: seq, At: now.Format("2006-01-02 15:04"), Format: InfoFormatV2,
			Project: ProjectBAB, Function: FuncEmotion, Actor: ActorAgent, Text: text,
			Visibility: VisibilityAgent, EmotionPrompt: mode, AutoGrayAt: autoAt,
		}
	}
	transient := mk("emotion-transient", 1, "我现在很生气。", "transient", now.Add(time.Minute).Unix())
	store.Admit(transient)
	if active := store.ActiveEntries(); len(active) != 1 || active[0].ID != transient.ID {
		t.Fatalf("transient prompt not active: %+v", active)
	}
	if text, n := store.ContextText(agent); n != 1 || !strings.Contains(text, "[心情]") || !strings.Contains(text, "很生气") {
		t.Fatalf("transient prompt missing from context: %q", text)
	}
	// Replacing with a persistent prompt must gray the transient immediately.
	persistent := mk("emotion-persistent", 2, "我有点生气。", "persistent", 0)
	store.Admit(persistent)
	if active := store.ActiveEntries(); len(active) != 1 || active[0].ID != persistent.ID {
		t.Fatalf("persistent prompt should replace transient: %+v", active)
	}
	// Persistent prompt does not expire after a minute.
	if got := store.Expire(now.Add(2 * time.Minute)); got != 0 {
		t.Fatalf("persistent prompt expired by time: %d", got)
	}
	if active := store.ActiveEntries(); len(active) != 1 || active[0].ID != persistent.ID {
		t.Fatalf("persistent prompt lost: %+v", active)
	}
	// Clear (threshold exit) grays it and leaves no active prompt.
	if got := store.ClearEmotionPrompt(GrayReasonEmotionExit); got != 1 {
		t.Fatalf("clear count = %d, want 1", got)
	}
	if active := store.ActiveEntries(); len(active) != 0 {
		t.Fatalf("cleared prompt still active: %+v", active)
	}
	gray := store.GrayEntries(agent)
	reasons := map[string]string{}
	for _, g := range gray {
		reasons[g.Event.ID] = g.GrayReason
	}
	if reasons["emotion-transient"] != GrayReasonEmotionSuperseded || reasons["emotion-persistent"] != GrayReasonEmotionExit {
		t.Fatalf("gray reasons = %+v", reasons)
	}

	// A later transient expires by time with auto_expire.
	store.Admit(mk("emotion-transient-2", 3, "我现在很开心。", "transient", now.Add(time.Minute).Unix()))
	if got := store.Expire(now.Add(61 * time.Second)); got != 1 {
		t.Fatalf("timed-out transient expire count = %d, want 1", got)
	}
	if active := store.ActiveEntries(); len(active) != 0 {
		t.Fatalf("timed-out transient still active: %+v", active)
	}
	var autoGray bool
	for _, g := range store.GrayEntries(agent) {
		if g.Event.ID == "emotion-transient-2" && g.GrayReason == GrayReasonAuto {
			autoGray = true
		}
	}
	if !autoGray {
		t.Fatal("missing auto_expire gray entry for transient prompt")
	}
}

func TestConsciousSpeechPointNaturalEventWiring(t *testing.T) {
	k, emitted := consciousTestKernel(t)
	d := k.conscious
	d.activity, d.inhibition = 1, 0
	d.roll = func() float64 { return 0 }
	d.chooseNatural = func(_ context.Context, req naturalRequest) (naturalChoice, bool) {
		if req.MoodText != "我现在很生气。" {
			t.Fatalf("natural branch mood = %q", req.MoodText)
		}
		return naturalChoice{Action: "轻点头"}, true
	}
	d.HandleEmotionEvents([]EmotionBehaviorEvent{{Kind: "threshold_exit", Key: "anger", FromBand: 2, ToBand: 0, MoodText: "我现在很生气。"}})
	if !d.WaitIdle(2 * time.Second) {
		t.Fatal("natural queue did not drain")
	}
	if len(*emitted) != 1 || (*emitted)[0].Source != "natural" || (*emitted)[0].Action != "shape_nod" {
		t.Fatalf("natural command = %+v", *emitted)
	}
}
