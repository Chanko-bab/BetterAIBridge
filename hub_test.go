package main

import (
	"strings"
	"testing"
)

func TestHubAppendFormatAndRecent(t *testing.T) {
	h := NewHub(t.TempDir())
	e1 := HubEvent{At: "2026-11-18 20:10", Project: ProjectBAB, Function: FuncChat, Actor: ActorUser, Text: "你好！", Source: "chat"}
	if err := h.Append(e1); err != nil {
		t.Fatal(err)
	}
	if got := FormatEvent(e1); got != "[2026-11-18][20:10][BAB][对话][用户]：你好！" {
		t.Fatalf("format = %q", got)
	}
	e2 := HubEvent{At: "2026-11-18 20:10", Project: ProjectBAB, Function: FuncChat, Actor: ActorAgent, Text: "你好，很高兴认识您！", Source: "chat"}
	if err := h.Append(e2); err != nil {
		t.Fatal(err)
	}
	recent := h.Recent(1)
	if len(recent) != 1 || recent[0].Actor != ActorAgent || !strings.Contains(recent[0].Text, "很高兴") {
		t.Fatalf("recent = %#v", recent)
	}
	history := h.PromptHistory(2)
	if !strings.Contains(history, "[用户]：你好！") || !strings.Contains(history, "[智能体]：") {
		t.Fatalf("history missing normalized actors: %q", history)
	}
}

func TestHubDefaultsUseVocabulary(t *testing.T) {
	e := HubEvent{Text: "空字段"}
	line := FormatEvent(e)
	for _, needle := range []string{"][" + ProjectBAB + "][", "][" + FuncChat + "][", "][" + ActorAgent + "]："} {
		if !strings.Contains(line, needle) {
			t.Fatalf("defaults missing %q: %q", needle, line)
		}
	}
}
