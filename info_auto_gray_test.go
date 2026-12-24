package main

import (
	"strings"
	"testing"
	"time"
)

// 情绪突变的 [心情] 通知：默认规则下也能进上下文（pinned），1 分钟内不被
// config/overflow 覆盖灰；到点由时间自动灰，并留下 auto_expire 灰记录。
func TestInfoAutoGrayPinsEmotionNoticeForOneMinute(t *testing.T) {
	store := NewInfoStore(t.TempDir(), nil)
	now := time.Now()
	agent := Agent{Name: "BAB"}

	mk := func(id string, seq int64, text string, autoGrayAt int64) HubEvent {
		return HubEvent{
			ID: id, Seq: seq, At: now.Format("2006-01-02 15:04"), Format: InfoFormatV2,
			Project: ProjectBAB, Function: FuncEmotion, Actor: ActorAgent, Text: text,
			Visibility: VisibilityAgent, AutoGrayAt: autoGrayAt,
		}
	}
	spike := mk("emotion-spike", 1, "我现在很生气。", now.Add(time.Minute).Unix())
	store.Admit(spike)

	// FuncEmotion defaults to excluded in info_context; the pinned notice must
	// still be active and rendered in the prompt context for its minute.
	if active := store.ActiveEntries(); len(active) != 1 || active[0].ID != spike.ID {
		t.Fatalf("pinned notice should be active: %+v", active)
	}
	text, n := store.ContextText(agent)
	if n != 1 || !strings.Contains(text, "[心情]") || !strings.Contains(text, "我现在很生气。") {
		t.Fatalf("pinned [心情] missing from context text (%d): %q", n, text)
	}

	// A different emotion notice arriving in the same minute is normally
	// config-grayed and must not overwrite/expire the pinned row.
	other := mk("emotion-other", 2, "我现在很开心。", 0)
	store.Admit(other)
	if active := store.ActiveEntries(); len(active) != 1 || active[0].ID != spike.ID {
		t.Fatalf("pinned notice must survive other emotion rows: %+v", active)
	}
	if got := store.Expire(now.Add(59 * time.Second)); got != 0 {
		t.Fatalf("pinned notice expired too early: %d", got)
	}

	if got := store.Expire(now.Add(61 * time.Second)); got != 1 {
		t.Fatalf("expired count = %d, want 1", got)
	}
	if active := store.ActiveEntries(); len(active) != 0 {
		t.Fatalf("pinned notice should be gray after 1 minute: %+v", active)
	}
	if text, n := store.ContextText(agent); n != 0 || strings.Contains(text, "我现在很生气。") {
		t.Fatalf("expired notice still in prompt context: %q", text)
	}
	gray := store.GrayEntries(agent)
	found := false
	for _, g := range gray {
		if g.Event.ID == spike.ID && g.GrayReason == GrayReasonAuto {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing auto_expire gray entry: %+v", gray)
	}

	// Same text on a fresh event after its minute is allowed again; a later
	// pinned row is independent and will expire by its own deadline.
	store.Admit(mk("emotion-spike-2", 3, "我现在很生气。", now.Add(2*time.Minute).Unix()))
	if active := store.ActiveEntries(); len(active) != 1 || active[0].ID != "emotion-spike-2" {
		t.Fatalf("new pinned notice missing: %+v", active)
	}
}
