package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestHubDefaultsIntentPerFunction(t *testing.T) {
	dir := t.TempDir()
	h := NewHub(dir)
	cases := []struct {
		fn   string
		want string
	}{
		{FuncChat, IntentReply},
		{FuncRecall, IntentReply},
		{FuncBrain, IntentHint},
		{FuncSystem, IntentHint},
	}
	for _, c := range cases {
		ok, err := h.Emit(HubEvent{At: "2026-01-02 03:04", Function: c.fn, Actor: ActorAgent, Text: "x"})
		if err != nil || !ok {
			t.Fatalf("emit %s: ok=%v err=%v", c.fn, ok, err)
		}
	}
	events := h.Recent(10)
	if len(events) != len(cases) {
		t.Fatalf("got %d events, want %d", len(events), len(cases))
	}
	for i, c := range cases {
		if events[i].Intent != c.want {
			t.Fatalf("%s intent = %q, want %q", c.fn, events[i].Intent, c.want)
		}
	}
}

func TestHubReadsLegacyLinesWithoutIntent(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "entity", "state", "message_hub.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	line := `{"at":"2026-01-02 03:04","project":"BAB","function":"聊天","actor":"用户","text":"旧行","memory":"write"}` + "\n"
	if err := os.WriteFile(path, []byte(line), 0o644); err != nil {
		t.Fatal(err)
	}
	h := NewHub(dir)
	events := h.Recent(1)
	if len(events) != 1 {
		t.Fatalf("got %d events", len(events))
	}
	if events[0].Intent != IntentReply {
		t.Fatalf("legacy intent = %q, want %q", events[0].Intent, IntentReply)
	}
}

func TestNannyKindLabels(t *testing.T) {
	cases := []struct {
		e    HubEvent
		want string
	}{
		{HubEvent{Function: FuncSystem, Source: "smallbrain"}, "小脑"},
		{HubEvent{Function: FuncBrain, Cooldown: "meet"}, "相遇"},
		{HubEvent{Function: FuncBrain, Source: "emotion"}, "情绪"},
		{HubEvent{Function: FuncSystem}, "系统"},
		{HubEvent{Function: FuncBrain}, "大脑"},
	}
	for _, c := range cases {
		if got := nannyKind(c.e); got != c.want {
			t.Fatalf("nannyKind(%+v) = %q, want %q", c.e, got, c.want)
		}
	}
}

func TestNannyWorthyOnlySystemAndBrain(t *testing.T) {
	if nannyWorthy(HubEvent{Function: FuncChat, Text: "你好"}) {
		t.Fatal("chat should not appear in the nanny bar")
	}
	if nannyWorthy(HubEvent{Function: FuncSystem, Text: "x", Visibility: VisibilityDebug}) {
		t.Fatal("debug events should not appear in the nanny bar")
	}
	if nannyWorthy(HubEvent{Function: FuncSystem, Text: "   "}) {
		t.Fatal("blank text should not appear in the nanny bar")
	}
	if !nannyWorthy(HubEvent{Function: FuncBrain, Text: "我有点开心。"}) {
		t.Fatal("brain line should appear in the nanny bar")
	}
	if !nannyWorthy(HubEvent{Function: FuncSystem, Text: "把 450000 字节压成 1200 字摘要。"}) {
		t.Fatal("system line should appear in the nanny bar")
	}
}

func TestNannyStateRoundTrip(t *testing.T) {
	dir := t.TempDir()
	if got := loadNannyState(dir).ClearedAt; got != "" {
		t.Fatalf("fresh state = %q", got)
	}
	if err := saveNannyState(dir, nannyState{ClearedAt: "2026-01-02 03:04"}); err != nil {
		t.Fatal(err)
	}
	if got := loadNannyState(dir).ClearedAt; got != "2026-01-02 03:04" {
		t.Fatalf("clearedAt = %q", got)
	}
}
