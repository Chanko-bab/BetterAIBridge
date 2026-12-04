package main

import (
	"strings"
	"testing"
	"time"
)

// 仪器读数也挂「大脑」，只是 visibility=debug：日志里只有一个思考者，
// 数字靠可见性隔离，不靠第二个功能名。
func TestNoticeFunctionKeepsOneThinker(t *testing.T) {
	substrate := EngineNotice{
		Text:       "体内 ach -0.10 glu -0.11",
		Visibility: VisibilityDebug,
		Memory:     MemorySkip,
	}
	if got := noticeFunction(substrate); got != FuncBrain {
		t.Fatalf("基质通知也应挂大脑，实际 %s", got)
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

// 被追问自我本质那类念头，落进日志时是第一人称，不带数字、不再包全角括号。
func TestBrainEvalThoughtIsFirstPerson(t *testing.T) {
	got := braEvalThought("小脑判断：被追问自我本质，答不上来")
	if got != "被追问自我本质，答不上来" {
		t.Fatalf("念头格式不对：%q", got)
	}
	if strings.HasPrefix(got, "（") || strings.HasSuffix(got, "）") {
		t.Fatalf("念头不该再包括号：%q", got)
	}
	if strings.ContainsAny(got, "0123456789") {
		t.Fatalf("念头里不该有数字：%q", got)
	}
	long := strings.Repeat("我", 60)
	if r := []rune(braEvalThought(long)); len(r) > 43 {
		t.Fatalf("念头没有截断：%d 字", len(r))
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
