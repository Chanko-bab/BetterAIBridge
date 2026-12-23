package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestMemoryRecallOlderSearchesFromWithinMonth(t *testing.T) {
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{memItem("t", "2026-12-22 10:00", "今天去海边")}
	m.state.Layers[MemoryRecent] = []MemoryTimelineItem{memItem("r", "2026-12-20 10:00", "最近去海边")}
	m.state.Layers[MemoryWithinMonth] = []MemoryTimelineItem{memItem("e", "2026-12-10 10:00", "一月内去海边")}
	m.state.Layers[MemoryYearAgo] = []MemoryTimelineItem{memItem("y", "2025-12-10 10:00", "一年前去海边")}
	hits := m.RecallOlder("海边", 4)
	if len(hits) != 2 || hits[0].Layer != MemoryWithinMonth || hits[1].Layer != MemoryYearAgo {
		t.Fatalf("recall hits = %+v", hits)
	}
	if !strings.Contains(hits[0].Text, "一月内去海边") || !strings.Contains(hits[1].Text, "一年前去海边") {
		t.Fatalf("recall texts = %+v", hits)
	}
	for _, h := range hits {
		if h.Layer == MemoryToday || h.Layer == MemoryRecent {
			t.Fatalf("recall leaked a directly-readable layer: %+v", h)
		}
	}
}

func TestMemoryRecallOlderWithoutTermsAlsoStartsAtWithinMonth(t *testing.T) {
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{memItem("t", "2026-12-22 10:00", "今天的事")}
	m.state.Layers[MemoryRecent] = []MemoryTimelineItem{memItem("r", "2026-12-20 10:00", "最近的事")}
	m.state.Layers[MemoryWithinMonth] = []MemoryTimelineItem{memItem("e", "2026-12-10 10:00", "一月内的事")}
	m.state.Layers[MemoryMonthAgo] = []MemoryTimelineItem{memItem("m", "2026-11-10 10:00", "一月前的事")}
	hits := m.RecallOlder("", 0)
	if len(hits) != 2 || hits[0].Layer != MemoryWithinMonth || hits[1].Layer != MemoryMonthAgo {
		t.Fatalf("recall hits = %+v", hits)
	}
}

func TestMemoryRecallPromptTextDropsEarlierAndKeepsDirectLayers(t *testing.T) {
	text := systemPromptBlock()
	if strings.Contains(text, "前不久") {
		t.Fatalf("prompt still mentions the removed 前不久 layer")
	}
	for _, want := range []string{"更早的旧事", "在 [回忆] 里找", "[回忆][我]", "总目"} {
		if !strings.Contains(text, want) {
			t.Fatalf("recall prompt missing %q", want)
		}
	}
	if strings.Contains(text, "回想") {
		t.Fatalf("prompt still uses the retired name 回想")
	}
}

func TestMemoryRecallToolCallExecutesAndRecords(t *testing.T) {
	k, cap := newToolTestKernel(t, chatToolResponse(nil, chatToolCall("recall", `{"question":"看海"}`)))
	k.memTimeline.mu.Lock()
	k.memTimeline.state.Layers[MemoryYearAgo] = []MemoryTimelineItem{{
		ID: "old-sea", At: "2025-12-01 10:00",
		Text: "[2025-12-01 10:00][BAB][对话][阿辰]：我们说好周末去看海",
	}}
	k.memTimeline.mu.Unlock()
	now := time.Now()
	if _, err := (&Store{Root: k.dataRoot}).AppendDiary(k.slug, DiaryEntry{
		At: now.Format(time.RFC3339), Title: "海边", Text: "我们还约好一起看海", Importance: 4,
	}); err != nil {
		t.Fatal(err)
	}
	reply, err := k.Chat(context.Background(), "你还记得看海吗")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "tool/recall" || reply.Text != "" {
		t.Fatalf("reply = %+v", reply)
	}
	req := cap.request(0)
	raw, _ := req["tools"].([]any)
	found := false
	for _, tool := range raw {
		if m, ok := tool.(map[string]any); ok {
			if f, ok := m["function"].(map[string]any); ok && f["name"] == "recall" {
				found = true
			}
		}
	}
	if !found {
		t.Fatalf("recall tool not offered: %#v", req["tools"])
	}
	hub := k.hub.PromptHistory(20)
	if !strings.Contains(hub, "[BAB][回忆][我]：看海") ||
		!strings.Contains(hub, "[BAB][回忆][我]：2025年12月1日，阿辰对我说：我们说好周末去看海") {
		t.Fatalf("recall request/result missing: %s", hub)
	}
	if !strings.Contains(hub, "我们说好周末去看海") || !strings.Contains(hub, "我还记得记事本上写着：海边：我们还约好一起看海") {
		t.Fatalf("recall result missing old memory or notebook: %s", hub)
	}
	live := k.liveContext(k.agent, time.Now())
	if !strings.Contains(live, "[BAB][回忆][我]：2025年12月1日") || !strings.Contains(live, "看海") {
		t.Fatalf("recall result not in active context: %s", live)
	}
	// The old prose-triggered auto recall no longer injects a # 我想起来了 layer.
	if body, _ := json.Marshal(req); strings.Contains(string(body), "# 我想起来了") {
		t.Fatalf("old auto recall layer still in prompt: %s", body)
	}
}
