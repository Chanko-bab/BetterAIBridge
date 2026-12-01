package main

import (
	"strings"
	"testing"
	"time"
)

// 仪器读数（基质水平）必须挂「调试」，不能挂「大脑」——「大脑」只放想法。
func TestNoticeFunctionRoutesInstrumentReadingsToDebug(t *testing.T) {
	substrate := EngineNotice{
		Text:       "体内 ach -0.10 glu -0.11",
		Visibility: VisibilityDebug,
		Memory:     MemorySkip,
	}
	if got := noticeFunction(substrate); got != FuncDebug {
		t.Fatalf("基质通知应挂调试，实际 %s", got)
	}
	thought := EngineNotice{
		Text:       "我忽然觉得脑子里那根弦绷得很紧。",
		Visibility: VisibilityAgent,
		Memory:     MemoryDigest,
	}
	if got := noticeFunction(thought); got != FuncBrain {
		t.Fatalf("念头应挂大脑，实际 %s", got)
	}
}

// debug 行永远不进提示词：agent 读到的信息统筹里不能出现仪器读数。
func TestHubPromptSkipsDebugLines(t *testing.T) {
	dir := t.TempDir()
	h := NewHub(dir)
	if _, err := h.Emit(HubEvent{
		At: "2026-12-01 22:00", Project: ProjectBAB, Function: FuncChat,
		Actor: ActorUser, Text: "在吗", Visibility: VisibilityAgent, Memory: MemoryWrite,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Emit(HubEvent{
		At: "2026-12-01 22:01", Project: ProjectBAB, Function: FuncDebug,
		Actor: ActorAgent, Text: "体内 ach -0.10", Visibility: VisibilityDebug,
	}); err != nil {
		t.Fatal(err)
	}
	k := &Kernel{
		agent: Agent{Name: "小兰", UserNickname: "阿辰"},
		hub:   h,
	}
	got := k.hubPromptText(time.Date(2026, 12, 1, 22, 30, 0, 0, time.Local))
	if !strings.Contains(got, "在吗") {
		t.Fatalf("agent 事件应进提示词：%q", got)
	}
	if strings.Contains(got, "ach") || strings.Contains(got, "调试") {
		t.Fatalf("仪器读数不该进提示词：%q", got)
	}
}

// 被打断只记一分钟一条：连着打断三次，时间线上只留一行。
func TestInterruptEventCooldown(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ag, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: "阿辰"}, "你是小兰。", "sk-test", "http://127.0.0.1:1/v1", "demo")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, ag.Slug)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		k.noteInterrupted(false)
	}
	events := k.hub.Recent(20)
	n := 0
	for _, e := range events {
		if e.Source == "interrupt" {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("打断事件应被冷却成 1 条，实际 %d 条", n)
	}
}
