package main

import (
	"testing"
	"time"
)

func TestEmotionBodyCueFromBand(t *testing.T) {
	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.state.Values["anger"] = 7100
	e.state.Bands = map[string]int{}
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.PromptBlock()
	cues := e.TakeBodyCues()
	found := false
	for _, c := range cues {
		if c.Kind == "band" && c.Key == "anger" && c.Band > 0 {
			found = true
		}
	}
	if !found {
		t.Fatalf("band cue missing: %+v", cues)
	}
	if again := e.TakeBodyCues(); len(again) != 0 {
		t.Fatalf("cue should be consumed once: %+v", again)
	}
}

func TestEmotionBodyCueFromDelta(t *testing.T) {
	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	e.state.Values["anger"] = 5500
	e.state.Bands = map[string]int{}
	e.state.Deltas = []emotionDelta{{At: now.Unix(), Key: "anger", Sum: 900}}
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.PromptBlock()
	cues := e.TakeBodyCues()
	found := false
	for _, c := range cues {
		if c.Kind == "delta" && c.Key == "anger" {
			found = true
		}
	}
	if !found {
		t.Fatalf("delta cue missing: %+v", cues)
	}
}

func TestDominantEmotionKey(t *testing.T) {
	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	e := newBandEngine(t, &now)
	if got := e.DominantEmotionKey(); got != "calm" {
		t.Fatalf("neutral should be calm: %q", got)
	}
	e.state.Values["joy"] = 6500
	e.state.Values["anger"] = 8000
	if got := e.DominantEmotionKey(); got != "anger" {
		t.Fatalf("dominant should be anger: %q", got)
	}
}
