package main

import (
	"strings"
	"testing"
	"time"
)

// 档位句只进提示词，绝不落事件：待办里“不再每轮刷事件”的回归锁。
func TestBandLineStaysPromptOnly(t *testing.T) {
	now := time.Date(2026, 12, 13, 18, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.state.Values["anger"] = 7200
	if got := e.PromptBlock(); !strings.Contains(got, "生气") {
		t.Fatalf("档位句没进提示词：%q", got)
	}
	if n := e.TakeNotices(); len(n) != 0 {
		t.Fatalf("档位句不该落事件：%+v", n)
	}
}

// 变化句既进提示词，也落一条「心情」通知。
func TestDeltaLineEmitsOneEmotionNotice(t *testing.T) {
	now := time.Date(2026, 12, 13, 18, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.applyLocked("anger", 800, "被晾着", "test", 1)
	got := e.PromptBlock()
	if !strings.Contains(got, "气") {
		t.Fatalf("变化句没进提示词：%q", got)
	}
	notices := e.TakeNotices()
	if len(notices) != 1 {
		t.Fatalf("变化句应落一条通知，实际 %d：%+v", len(notices), notices)
	}
	if notices[0].Kind != "emotion" {
		t.Fatalf("Kind 应为 emotion：%+v", notices[0])
	}
	if noticeFunction(notices[0]) != FuncEmotion {
		t.Fatalf("心情通知应路由到心情：%s", noticeFunction(notices[0]))
	}
}

func TestNoticeFunctionRoutesByKind(t *testing.T) {
	cases := map[string]string{
		"emotion":   FuncEmotion,
		"drive":     FuncEmotion,
		"reason":    FuncBrain,
		"insight":   FuncBrain,
		"substrate": FuncDebug,
		"":          FuncBrain,
	}
	for kind, want := range cases {
		if got := noticeFunction(EngineNotice{Kind: kind}); got != want {
			t.Fatalf("Kind=%q 路由到 %s，期望 %s", kind, got, want)
		}
	}
}
