package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAskLineRendersObjectAndFunction(t *testing.T) {
	agent := Agent{Slug: "a1", Name: "库容"}
	obj := HubEvent{At: "2026-12-13 17:30", Project: ProjectBAB, Function: FuncTool, Actor: ActorAgent,
		AskKind: "object", AskScope: "关系网", AskTarget: "库容"}
	if got := obj.LineWith(agent); !strings.Contains(got, "[BAB][查询][我]：对象·库容") {
		t.Fatalf("对象查询行不对：%s", got)
	}
	fn := HubEvent{At: "2026-12-13 17:31", Project: ProjectBAB, Function: FuncTool, Actor: ActorAgent,
		AskKind: "function", AskScope: "BAB"}
	if got := fn.LineWith(agent); !strings.Contains(got, "[BAB][查询][我]：功能·BAB") {
		t.Fatalf("功能查询行不对：%s", got)
	}
	mod := HubEvent{At: "2026-12-13 17:32", Project: ProjectBAB, Function: FuncTool, Actor: ActorAgent,
		AskKind: "function", AskScope: "模组:QQ", AskTarget: "天气"}
	if got := mod.LineWith(agent); !strings.Contains(got, "功能·模组:QQ·天气") {
		t.Fatalf("模组功能查询行不对：%s", got)
	}
}

func TestLegacyFunctionRendersNewName(t *testing.T) {
	dir := t.TempDir()
	_ = NewHub(dir)
	old := `{"at":"2026-11-20 10:00","project":"BAB","function":"聊天","actor":"用户","text":"旧行"}`
	path := filepath.Join(dir, "entity", "state", "message_hub.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(old+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	h2 := NewHub(dir)
	events := h2.Recent(1)
	if len(events) != 1 {
		t.Fatalf("旧行没读进来：%d", len(events))
	}
	if got := events[0].Line(); !strings.Contains(got, "[对话]") {
		t.Fatalf("旧行应按新名渲染：%s", got)
	}
}

func TestStatsMergesLegacyFunctionNames(t *testing.T) {
	dir := t.TempDir()
	h := NewHub(dir)
	path := filepath.Join(dir, "entity", "state", "message_hub.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	old := `{"at":"2026-12-13 10:00","project":"BAB","function":"聊天","actor":"用户","text":"旧"}` + "\n"
	fresh := `{"at":"2026-12-13 10:01","project":"BAB","function":"对话","actor":"用户","text":"新"}` + "\n"
	if err := os.WriteFile(path, []byte(old+fresh), 0o644); err != nil {
		t.Fatal(err)
	}
	stats := h.Stats(time.Date(2026, 12, 13, 0, 0, 0, 0, time.Local))
	if len(stats) != 1 || stats[0].Function != FuncChat || stats[0].Count != 2 {
		t.Fatalf("旧/新名没合并：%+v", stats)
	}
}
