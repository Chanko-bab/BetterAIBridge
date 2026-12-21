package main

import (
	"testing"
	"time"
)

func TestPresenceDefaultsToOnline(t *testing.T) {
	p := loadPresence(t.TempDir())
	if p.State != PresenceOnline {
		t.Fatalf("没有 presence.json 时应视为在线，got %q", p.State)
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
}

func TestPresenceRejectsUnknownState(t *testing.T) {
	if err := savePresence(t.TempDir(), "sleeping", "panel", time.Now()); err == nil {
		t.Fatal("未知状态应该报错")
	}
}

// 状态只做软提示：原先的 presenceBlock 行为规范已删除；会进信息统筹的只有
// 客观事实句，不含「别主动开口」「只在被叫到时」之类行为指令。
func TestPresenceFactTextIsObjective(t *testing.T) {
	cases := map[string]string{
		PresenceOnline: "将自己的状态改为了在线",
		PresenceBusy:   "将自己的状态改为了忙碌",
		PresenceAway:   "将自己的状态改为了离线",
	}
	for state, want := range cases {
		if got := presenceFactText(state); got != want {
			t.Errorf("presenceFactText(%q) = %q, want %q", state, got, want)
		}
	}
	if got := presenceFactText("weird"); got != "" {
		t.Errorf("未知状态应返回空句，got %q", got)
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

// 用户手动切换（panel）与现有生命周期/托盘路径（hide 等）都走同一个
// NotePresence；事件对象是用户，正文是客观事实句，不是旧的行为提示。
func TestSetPresenceWritesObjectiveFactEvent(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}

	// 用户从聊天页按钮切换。
	if err := svc.SetPresence(PresenceAway); err != nil {
		t.Fatal(err)
	}
	// 现有自动生命周期通路（隐藏到托盘）仍写事件；文案保持同一客观口径。
	if err := svc.setPresence(PresenceBusy, "hide"); err != nil {
		t.Fatal(err)
	}

	want := map[string]bool{
		"将自己的状态改为了离线": false,
		"将自己的状态改为了忙碌": false,
	}
	for _, e := range k.hub.Recent(50) {
		if e.Function != FuncPresence {
			continue
		}
		if _, ok := want[e.Text]; ok {
			want[e.Text] = true
		}
		if e.Actor != ActorUser {
			t.Errorf("状态事实句的对象应是用户，got %q", e.Actor)
		}
		if e.Source != "presence" {
			t.Errorf("状态事实句来源应是 presence，got %q", e.Source)
		}
		if e.Memory != MemorySkip {
			t.Errorf("状态事实句不应写记忆，got %q", e.Memory)
		}
	}
	for text, found := range want {
		if !found {
			t.Fatalf("信息统筹缺少客观事实句 %q", text)
		}
	}
}
