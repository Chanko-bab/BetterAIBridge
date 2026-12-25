package main

import (
	"strings"
	"testing"
)

// 位置名对齐实际窗口 [minichat][MiniChat]，结识日期取 Hub 最早历史；
// 绝不能把聊天原文/逐条消息写进关系网（关系网只有简要摘要）。
func TestReconcileRelationAlignsWindowAndFirstSeenWithoutChatLogs(t *testing.T) {
	k := newTestKernel(t, "库容")
	st := k.store
	old := RelationSlice{
		Module: "minichat", Instance: "chat:fixed", Function: "共处聊天",
		LastSeenAt: "2026-12-26T00:25:00+08:00",
	}
	if _, err := st.UpsertRelationSlice(k.slug, "agent:other", "枫", "agent", old); err != nil {
		t.Fatal(err)
	}
	for _, e := range []HubEvent{
		{At: "2026-12-26 00:23", Project: "minichat", Function: "MiniChat", Actor: "枫", Text: "第一句聊天原文", Source: "pbab:minichat", Format: 2},
		{At: "2026-12-26 00:24", Project: "minichat", Function: "MiniChat", Actor: "枫", Text: "第二句聊天原文", Source: "pbab:minichat", Format: 2},
		{At: "2026-12-26 00:25", Project: "minichat", Function: "MiniChat", Actor: ActorAgent, Text: "我自己的话", Source: "pbab:minichat", Format: 2},
	} {
		if ok, err := k.hub.EmitRef(&e); err != nil || !ok {
			t.Fatalf("emit hub: ok=%v err=%v", ok, err)
		}
	}
	if err := st.reconcileRelationFromHub(k.slug); err != nil {
		t.Fatal(err)
	}
	card, ok, err := st.RelationCard(k.slug, "agent:other")
	if err != nil || !ok || len(card.Slices) != 1 {
		t.Fatalf("card: %+v ok=%v err=%v", card, ok, err)
	}
	sl := card.Slices[0]
	if sl.Function != "MiniChat" {
		t.Fatalf("relation position must use actual window [minichat][MiniChat], got Function=%q", sl.Function)
	}
	if !strings.HasPrefix(sl.FirstSeenAt, "2026-12-26T00:23") {
		t.Fatalf("first seen should use earliest hub history: %q", sl.FirstSeenAt)
	}
	if sl.ObjectDisplay != "枫" {
		t.Fatalf("origin local object display should be filled: %q", sl.ObjectDisplay)
	}
	content := relationObjectContent(card)
	for _, want := range []string{
		"对象：枫", "结识于 2026-12-26，来自 [minichat][MiniChat]",
		"与关系是：不认识或还不熟", "对其的感觉是：暂无", "有关的事件有：暂无",
	} {
		if !strings.Contains(content, want) {
			t.Fatalf("content missing %q:\n%s", want, content)
		}
	}
	for _, unwanted := range []string{"共处聊天", "第一句聊天原文", "第二句聊天原文", "我自己的话"} {
		if strings.Contains(content, unwanted) {
			t.Fatalf("relation network must not store/display chat transcripts %q:\n%s", unwanted, content)
		}
	}

	// 幂等：再调一次不产生额外位置/内容变化。
	if err := st.reconcileRelationFromHub(k.slug); err != nil {
		t.Fatal(err)
	}
	again, _, _ := st.RelationCard(k.slug, "agent:other")
	if len(again.Slices) != 1 || again.Slices[0].FirstSeenAt != sl.FirstSeenAt || again.Slices[0].Function != sl.Function {
		t.Fatalf("reconcile must be idempotent: %+v", again.Slices)
	}
}
