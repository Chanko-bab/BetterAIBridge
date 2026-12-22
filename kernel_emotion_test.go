package main

import (
	"context"
	"strings"
	"testing"
)

func TestKernelWritesHubAndEmotionState(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "A", Style: "傲娇"}, "你是 A。", "sk-test", "http://127.0.0.1:1/v1", "test")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	// Keep the integration test offline: the kernel must still persist the
	// hub/emotion even when there is no model key.
	k.mu.Lock()
	k.config.APIKey = ""
	k.mu.Unlock()
	reply, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "local" {
		t.Fatalf("mode = %q", reply.Mode)
	}
	finishReplyForTest(t, k, reply)
	events := k.hub.Recent(10)
	if len(events) < 2 {
		t.Fatalf("events = %#v", events)
	}
	userAt, agentAt := -1, -1
	for i, e := range events {
		if e.Function == FuncChat && e.Actor == ActorUser {
			userAt = i
		}
		if e.Function == FuncChat && e.Actor == ActorAgent {
			agentAt = i
		}
	}
	if userAt < 0 || agentAt < 0 || agentAt < userAt {
		t.Fatalf("chat events missing: %#v", events)
	}
	state := k.EmotionState()
	if state["unit"] != "act10000" || state["style"] != "傲娇" {
		t.Fatalf("state = %#v", state)
	}
	if _, ok := state["values"].(map[string]float64); !ok {
		t.Fatalf("values missing: %#v", state)
	}
	if !strings.Contains(k.hub.PromptHistory(10), "][BAB][对话][用户]：你好") {
		t.Fatalf("hub line: %q", k.hub.PromptHistory(10))
	}
}
