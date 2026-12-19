package main

import (
	"strings"
	"testing"
	"time"
)

// newBandEngine returns an engine with every emotion parked at neutral and a
// clock we can move, so band and delta behaviour is deterministic.
func newBandEngine(t *testing.T, now *time.Time) *EmotionEngine {
	t.Helper()
	e, err := NewEmotionEngine(t.TempDir(), "温柔共情")
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range emotionKeys {
		e.state.Values[k] = emotionNeutral
	}
	e.state.Reason = 0
	e.state.Bands = map[string]int{}
	e.state.Deltas = nil
	e.state.DeltaAt = map[string]int64{}
	e.state.UpdatedAt = float64(now.Unix())
	e.clock = func() time.Time { return *now }
	return e
}

func TestBandWordingFollowsThreeLines(t *testing.T) {
	now := time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)

	cases := []struct {
		value float64
		want  string
	}{
		{6900, ""},
		{7000, "我有点生气。"},
		{7500, "我非常生气。"},
		{8500, "我极度生气，得克制一点。"},
	}
	for _, c := range cases {
		e.state.Values["anger"] = c.value
		e.state.Bands = map[string]int{}
		e.state.UpdatedAt = float64(now.Unix())
		got := e.PromptBlock()
		if c.want == "" {
			if strings.Contains(got, "生气") {
				t.Fatalf("value %.0f should not speak: %q", c.value, got)
			}
			continue
		}
		if !strings.Contains(got, c.want) {
			t.Fatalf("value %.0f -> %q, want %q", c.value, got, c.want)
		}
	}
}

func TestBandStaysForEveryTurn(t *testing.T) {
	now := time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.state.Values["anger"] = 7600
	e.state.Bands["anger"] = 2

	first := e.PromptBlock()
	now = now.Add(30 * time.Second)
	e.state.UpdatedAt = float64(now.Unix()) - 30
	second := e.PromptBlock()
	if !strings.Contains(first, "我非常生气。") || !strings.Contains(second, "我非常生气。") {
		t.Fatalf("band line should persist: %q / %q", first, second)
	}
}

func TestBandNoHysteresisAndNoExitLine(t *testing.T) {
	now := time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.state.Values["anger"] = 7600
	if got := e.PromptBlock(); !strings.Contains(got, "我非常生气。") {
		t.Fatalf("enter mid band: %q", got)
	}

	// 7400 is below 7500: the persistent line drops immediately, with no exit text.
	e.state.Values["anger"] = 7400
	e.state.UpdatedAt = float64(now.Unix())
	got := e.PromptBlock()
	if !strings.Contains(got, "我有点生气。") || strings.Contains(got, "我缓过来一点了") {
		t.Fatalf("thresholds should be strict without an exit line: %q", got)
	}

	e.state.Values["anger"] = 7200
	e.state.UpdatedAt = float64(now.Unix())
	got = e.PromptBlock()
	if !strings.Contains(got, "我有点生气。") || strings.Contains(got, "我缓过来一点了") {
		t.Fatalf("same band should persist without exit wording: %q", got)
	}

	e.state.Values["anger"] = 6900
	e.state.UpdatedAt = float64(now.Unix())
	got = e.PromptBlock()
	if strings.Contains(got, "生气") {
		t.Fatalf("below first band should have no prompt line: %q", got)
	}
}

func TestChangeLineOnlyBelowFirstBand(t *testing.T) {
	now := time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)

	// Neutral + one heavy rule (2.2 display points * 1000).
	e.ApplyEvent("anger", 2.2, "被骂", "rule", 1)
	got := e.PromptBlock()
	if !strings.Contains(got, "我现在很生气。") {
		t.Fatalf("change line missing: %q", got)
	}
	if strings.Contains(got, "我有点生气。") {
		t.Fatalf("change line should not add a band line: %q", got)
	}

	// Same window, second call: cooldown holds it back.
	now = now.Add(time.Minute)
	if again := e.PromptBlock(); strings.Contains(again, "我现在很生气。") {
		t.Fatalf("change line repeated inside cooldown: %q", again)
	}
}

func TestChangeLineSilentInsideBand(t *testing.T) {
	now := time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.state.Values["anger"] = 7100
	e.state.Bands = map[string]int{"anger": 1}
	e.state.Deltas = []emotionDelta{{At: now.Unix(), Key: "anger", Sum: 1000}}

	got := e.PromptBlock()
	if strings.Contains(got, "我现在很生气。") {
		t.Fatalf("change line must stay silent inside a band: %q", got)
	}
	if !strings.Contains(got, "我有点生气。") {
		t.Fatalf("band should have moved up: %q", got)
	}
}

func TestBandJumpEmitsChangeLineFirst(t *testing.T) {
	now := time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)

	// One jump from neutral into the top band.
	e.state.Values["anger"] = 9000
	got := e.PromptBlock()
	if !strings.Contains(got, "我现在很生气。") || !strings.Contains(got, "我极度生气，得克制一点。") {
		t.Fatalf("jump should keep its beginning: %q", got)
	}
	if strings.Index(got, "我现在很生气。") > strings.Index(got, "我极度生气") {
		t.Fatalf("change line should come first: %q", got)
	}
}

func TestDecayDoesNotTriggerChangeLine(t *testing.T) {
	now := time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.state.Values["anger"] = 6900
	// A quick dip so the stored value is not the bare neutral seed.
	e.state.Deltas = []emotionDelta{{At: now.Unix(), Key: "anger", Sum: 900}}

	now = now.Add(30 * time.Minute)
	got := e.PromptBlock()
	if strings.Contains(got, "我现在") {
		t.Fatalf("decay must not look like a mood change: %q", got)
	}
}
