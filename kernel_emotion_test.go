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
	// Keep the integration test offline: without a model key the kernel still
	// persists the user line and emotion state, but must not fabricate a reply.
	k.mu.Lock()
	k.config.APIKey = ""
	k.mu.Unlock()
	reply, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Text != "" || reply.MessageID != "" || reply.Mode != "" {
		t.Fatalf("无 Key 的回合不该有回复：%+v", reply)
	}
	finishReplyForTest(t, k, reply)
	events := k.hub.Recent(10)
	userAt, agentAt := -1, -1
	for i, e := range events {
		if e.Function == FuncChat && e.Actor == ActorUser {
			userAt = i
		}
		if e.Function == FuncChat && e.Actor == ActorAgent {
			agentAt = i
		}
	}
	if userAt < 0 {
		t.Fatalf("用户聊天事件缺失：%#v", events)
	}
	if agentAt >= 0 {
		t.Fatalf("无 Key 时不应写智能体回复行：%#v", events)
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
