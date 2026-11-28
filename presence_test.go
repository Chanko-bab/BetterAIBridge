package main

import (
	"strings"
	"testing"
	"time"
)

func TestPresenceDefaultsToOnline(t *testing.T) {
	p := loadPresence(t.TempDir())
	if p.State != PresenceOnline {
		t.Fatalf("没有 presence.json 时应视为在线，got %q", p.State)
	}
	if !strings.Contains(presenceBlock(p), "在线") {
		t.Fatalf("在线状态的提示不对: %q", presenceBlock(p))
	}
}

func TestPresenceRoundTrip(t *testing.T) {
	dir := t.TempDir()
	now := time.Unix(1_764_000_000, 0)
	if err := savePresence(dir, PresenceBusy, "panel", now); err != nil {
		t.Fatal(err)
	}
	p := loadPresence(dir)
	if p.State != PresenceBusy || p.Source != "panel" || p.At == "" {
		t.Fatalf("读回 %+v", p)
	}
	if !strings.Contains(presenceBlock(p), "正忙") {
		t.Fatalf("忙碌提示不对: %q", presenceBlock(p))
	}
}

func TestPresenceRejectsUnknownState(t *testing.T) {
	if err := savePresence(t.TempDir(), "sleeping", "panel", time.Now()); err == nil {
		t.Fatal("未知状态应该报错")
	}
}

func TestPresenceBlockPerState(t *testing.T) {
	cases := map[string]string{
		PresenceOnline: "可以正常聊",
		PresenceBusy:   "别主动开口",
		PresenceAway:   "只在被叫到时",
	}
	for state, want := range cases {
		got := presenceBlock(Presence{State: state})
		if !strings.Contains(got, want) {
			t.Errorf("%s 的提示应为 %q，got %q", state, want, got)
		}
	}
	if got := presenceBlock(Presence{State: "weird"}); got != "" {
		t.Errorf("未知状态应返回空块，got %q", got)
	}
}

func TestPresenceLabelCN(t *testing.T) {
	cases := map[string]string{PresenceOnline: "在线", PresenceBusy: "忙碌", PresenceAway: "离开", "weird": "在线"}
	for in, want := range cases {
		if got := presenceLabelCN(in); got != want {
			t.Fatalf("presenceLabelCN(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSetPresenceNotifiesTrayHook(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	var got string
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, onPresenceChanged: func(s string) { got = s }}
	if err := svc.SetPresence(PresenceBusy); err != nil {
		t.Fatal(err)
	}
	if got != PresenceBusy {
		t.Fatalf("hook = %q", got)
	}
	if loadPresence(st.AgentDir(a.Slug)).State != PresenceBusy {
		t.Fatal("状态没落盘")
	}
}
