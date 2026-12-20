package main

import (
	"context"
	"sync"
	"testing"
	"time"
)

func directorTestKernel(t *testing.T) *Kernel {
	t.Helper()
	k := newTestKernel(t, "阿辰")
	report := sampleBodyReport()
	report.Vocabulary.Spirits = []BodyVocabEntry{
		{Kind: "spirit", ID: "calm", Label: "平静"},
		{Kind: "spirit", ID: "anger", Label: "愤怒"},
	}
	k.BodyReport(report)
	return k
}

func TestBodyDirectorDeltaReturnsToDominant(t *testing.T) {
	k := directorTestKernel(t)
	d := NewBodyDirector(k)
	d.holdDelay = 20 * time.Millisecond
	d.dominant = func() string { return "calm" }
	var mu sync.Mutex
	var got []BodyCommand
	k.SetBodyEmitter(func(c BodyCommand) {
		mu.Lock()
		got = append(got, c)
		mu.Unlock()
	})
	d.HandleEmotionCue(EmotionBodyCue{Kind: "delta", Key: "anger"})
	mu.Lock()
	first := append([]BodyCommand(nil), got...)
	mu.Unlock()
	if len(first) != 1 || first[0].Kind != "spirit" || first[0].ID != "anger" || first[0].Priority != 2 || first[0].Source != "body-emotion" {
		t.Fatalf("delta command: %+v", first)
	}
	time.Sleep(60 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 2 || got[1].Kind != "spirit" || got[1].ID != "calm" || got[1].Priority != 2 {
		t.Fatalf("return command: %+v", got)
	}
}

func TestBodyDirectorActivePreemptsAutoToken(t *testing.T) {
	k := directorTestKernel(t)
	d := NewBodyDirector(k)
	d.holdDelay = 20 * time.Millisecond
	d.dominant = func() string { return "calm" }
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		if req.Mode != "active" {
			t.Errorf("active mode expected: %+v", req)
		}
		return BodyActionChoice{ShapeID: "small_nod", Behavior: "点头"}, true
	}
	var mu sync.Mutex
	var got []BodyCommand
	k.SetBodyEmitter(func(c BodyCommand) {
		mu.Lock()
		got = append(got, c)
		mu.Unlock()
	})
	d.HandleEmotionCue(EmotionBodyCue{Kind: "delta", Key: "anger"})
	d.HandleUserText("请点个头")
	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 2 || got[1].Kind != "action" || got[1].ID != "small_nod" || got[1].Priority != 0 || got[1].Source != "active" {
		t.Fatalf("expected stale spirit return to be cancelled, got: %+v", got)
	}
}

func TestBodyDirectorSkipsBodyHubEvents(t *testing.T) {
	k := directorTestKernel(t)
	d := NewBodyDirector(k)
	called := false
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		called = true
		return BodyActionChoice{ShapeID: "small_nod", Behavior: "点头"}, true
	}
	for _, e := range []HubEvent{
		{Function: FuncBody, Visibility: VisibilityAgent, Text: "轻点头"},
		{Function: FuncPresence, Visibility: VisibilityAgent, Text: "上线了"},
		{Function: FuncDebug, Visibility: VisibilityAgent, Text: "调试"},
		{Function: FuncChat, Actor: ActorUser, Visibility: VisibilityAgent, Text: "请点个头"},
		{Function: FuncBrain, Visibility: VisibilityDebug, Text: "隐藏"},
	} {
		d.HandleHubEvent(e)
	}
	if called {
		t.Fatal("skipped hub event invoked the action model")
	}
}

func TestBodyDirectorAutoEventAndUserGate(t *testing.T) {
	k := directorTestKernel(t)
	d := NewBodyDirector(k)
	called := 0
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		called++
		if req.Mode != "auto" {
			t.Errorf("auto mode expected: %+v", req)
		}
		return BodyActionChoice{ShapeID: "small_nod", Behavior: "点头"}, true
	}
	var mu sync.Mutex
	var got []BodyCommand
	k.SetBodyEmitter(func(c BodyCommand) {
		mu.Lock()
		got = append(got, c)
		mu.Unlock()
	})
	d.HandleHubEvent(HubEvent{Function: FuncBrain, Visibility: VisibilityAgent, Text: "看到对方回来"})
	if called != 1 {
		t.Fatalf("auto choose calls=%d", called)
	}
	mu.Lock()
	if len(got) != 1 || got[0].Kind != "action" || got[0].ID != "small_nod" || got[0].Priority != 2 || got[0].Source != "body-auto" {
		t.Fatalf("auto command: %+v", got)
	}
	mu.Unlock()
	d.HandleUserText("今天天气不错")
	if called != 1 {
		t.Fatal("ungated user text should not call the action model")
	}
}
