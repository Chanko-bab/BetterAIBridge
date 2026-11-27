package main

import (
	"testing"
	"time"
)

func testSnapshot(id string, urgency float64) DriveSnapshot {
	return DriveSnapshot{
		Battery:     50,
		Values:      []DriveValue{{ID: id, Urgency: urgency}},
		CurrentID:   id,
		CurrentText: "有点想找你说说话。",
		Hint:        "有点想找你说说话。",
	}
}

func TestShouldProactiveRespectsGapAndGates(t *testing.T) {
	now := time.Date(2026, 11, 28, 14, 0, 0, 0, time.Local)
	online := Presence{State: PresenceOnline}
	snap := testSnapshot("reach", 0.9)
	lastSeen := now.Add(-20 * time.Minute)
	lastProactive := now.Add(-20 * time.Minute)

	if !shouldProactive(now, lastSeen, lastProactive, online, snap, true) {
		t.Fatal("间隔够、在线、欲望强，应该主动开口")
	}
	if shouldProactive(now, now.Add(-2*time.Minute), lastProactive, online, snap, true) {
		t.Fatal("刚说过话不该主动")
	}
	if shouldProactive(now, lastSeen, now.Add(-3*time.Minute), online, snap, true) {
		t.Fatal("八分钟内已经主动过一次，不该再来")
	}
	if shouldProactive(now, lastSeen, lastProactive, Presence{State: PresenceBusy}, snap, true) {
		t.Fatal("忙碌时不该主动")
	}
	if shouldProactive(now, lastSeen, lastProactive, online, testSnapshot("reach", 0.6), true) {
		t.Fatal("欲望不够强不该主动")
	}
	if shouldProactive(now, lastSeen, lastProactive, online, snap, false) {
		t.Fatal("没有 Key 不该主动")
	}
}

func TestAppendProactiveQueuesOnce(t *testing.T) {
	k := &Kernel{hub: nil, mem: nil}
	k.appendProactive("有点想你了。")
	got := k.TakeProactive()
	if len(got) != 1 || got[0].Content != "有点想你了。" {
		t.Fatalf("第一次应取到一条，got %+v", got)
	}
	if again := k.TakeProactive(); len(again) != 0 {
		t.Fatalf("取过之后应该为空，got %+v", again)
	}
}
