package main

import (
	"math"
	"testing"
	"time"
)

// 调试视图板要能直接回答“谁变了、变了多少、为什么”：一次主情绪写入必须
// 把主情绪和全部派生目标作为同一组记录下来，并立刻留下趋势采样点。
func TestEmotionDebugRecordsGroupedMainAndProjection(t *testing.T) {
	e, base := newProjectionTestEngine(t)
	_, _ = e.ApplyMainBands("joy", 3, -1)
	finishProjectionTransition(e, *base)
	d := e.Debug()
	if len(d.RecentChanges) != 1 {
		t.Fatalf("recent groups = %d, want 1", len(d.RecentChanges))
	}
	g := d.RecentChanges[0]
	// MainName 取 emotionNames 的“快乐”，不是 UI 标签的“开心”。
	if g.Source != "braineval" || g.MainEmotion != "joy" || g.MainName != "快乐" {
		t.Fatalf("group header wrong: %+v", g)
	}
	if len(g.Changes) != 4 {
		t.Fatalf("projected group changes = %d, want main+2push+1suppress: %+v", len(g.Changes), g.Changes)
	}
	byKey := map[string]emotionChangeItem{}
	for _, it := range g.Changes {
		byKey[it.Key] = it
	}
	if byKey["joy"].Kind != "main" || byKey["love"].Kind != "push" || byKey["pride"].Kind != "push" || byKey["sadness"].Kind != "suppress" {
		t.Fatalf("kinds wrong: %+v", g.Changes)
	}
	if math.Abs(byKey["joy"].Delta-900) > 0.1 || math.Abs(byKey["love"].Delta-135) > 0.1 {
		t.Fatalf("deltas wrong: joy=%v love=%v", byKey["joy"].Delta, byKey["love"].Delta)
	}
	if math.Abs(byKey["joy"].DisplayBefore-0) > 0.05 || math.Abs(byKey["joy"].DisplayAfter-18) > 0.05 {
		t.Fatalf("display before/after wrong: %+v", byKey["joy"])
	}
	if math.Abs(g.ReasonBefore) > 0.01 || !(g.ReasonAfter < g.ReasonBefore) {
		t.Fatalf("reason change should be in same group: %v -> %v", g.ReasonBefore, g.ReasonAfter)
	}
	// 写入即时采点，不等待每分钟的衰减兜底；快照记录的是已算好的最终目标。
	if len(d.Samples) == 0 {
		t.Fatal("no immediate sample recorded")
	}
	last := d.Samples[len(d.Samples)-1]
	if math.Abs(last.Values["joy"]-5900) > 1 || math.Abs(last.Values["love"]-5135) > 1 || math.Abs(last.Values["sadness"]-4820) > 1 {
		t.Fatalf("event-time sample should hold final values, got joy=%v love=%v sadness=%v", last.Values["joy"], last.Values["love"], last.Values["sadness"])
	}
}

func TestEmotionDebugRecordsDirectAndReasonOnlyChangesNewestFirst(t *testing.T) {
	e, base := newProjectionTestEngine(t)
	e.clock = func() time.Time { return *base }
	e.ApplyEvent("joy", 0.5, "被夸", "rule", 1)
	e.mu.Lock()
	// 直接写入立即生效，再经过两秒让后续读取稳定。
	e.mu.Unlock()
	e.clock = func() time.Time { return base.Add(2 * time.Second) }
	_ = e.StateView()
	_, _ = e.ApplyMainBands("", 0, 2)
	d := e.Debug()
	if len(d.RecentChanges) != 2 {
		t.Fatalf("recent groups = %d, want 2", len(d.RecentChanges))
	}
	newest, older := d.RecentChanges[0], d.RecentChanges[1]
	if newest.Source != "braineval" || len(newest.Changes) != 0 || math.Abs(newest.ReasonAfter-newest.ReasonBefore) < 0.01 {
		t.Fatalf("reason-only newest group wrong: %+v", newest)
	}
	if older.Source != "rule" || older.Why != "被夸" || len(older.Changes) != 1 {
		t.Fatalf("older direct group wrong: %+v", older)
	}
	it := older.Changes[0]
	if it.Key != "joy" || it.Kind != "direct" || !(it.After > it.Before) || !(it.DisplayDelta > 0) {
		t.Fatalf("direct change details wrong: %+v", it)
	}
	if len(d.Samples) < 2 {
		t.Fatalf("expected samples for both change times, got %d", len(d.Samples))
	}
}
