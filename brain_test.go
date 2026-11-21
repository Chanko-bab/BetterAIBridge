package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newTestBrain(t *testing.T) (*Brain, string) {
	t.Helper()
	dir := t.TempDir()
	b := NewBrain(dir)
	if b == nil {
		t.Fatal("NewBrain returned nil")
	}
	return b, dir
}

func setSubstrates(t *testing.T, b *Brain, v [6]float64) {
	t.Helper()
	b.mu.Lock()
	defer b.mu.Unlock()
	b.v = v
	b.updatedAt = time.Now()
}

func newTestEmotion(t *testing.T) *EmotionEngine {
	t.Helper()
	e, err := NewEmotionEngine(t.TempDir(), "温柔共情")
	if err != nil {
		t.Fatalf("NewEmotionEngine: %v", err)
	}
	return e
}

func contains(haystack, needle string) bool {
	return strings.Contains(haystack, needle)
}

func near(a, want, eps float64) bool {
	return math.Abs(a-want) <= eps
}

func TestBrainRestDecaysTowardRest(t *testing.T) {
	b, _ := newTestBrain(t)
	setSubstrates(t, b, [6]float64{1, 1, 1, 1, 1, 1})
	now := time.Now()
	b.mu.Lock()
	b.updatedAt = now.Add(-600 * time.Second)
	b.mu.Unlock()
	b.Advance(now)
	b.mu.Lock()
	defer b.mu.Unlock()
	if !near(b.v[subAch], 0.305, 0.02) {
		t.Fatalf("ach after 10min = %.3f, want ~0.305", b.v[subAch])
	}
	if b.v[subOa] >= 1 {
		t.Fatalf("oa should have decayed, got %.3f", b.v[subOa])
	}
}

func TestBrainEventMovesSubstrate(t *testing.T) {
	b, _ := newTestBrain(t)
	now := time.Now()
	b.Apply(subEvOwnerMsg, now)
	s := b.Snapshot()
	if !near(s["ach"], 0.38, 0.02) || !near(s["da"], 0.35, 0.02) {
		t.Fatalf("owner_msg snapshot = %v, want ach~0.38 da~0.35", s)
	}
	if s["gaba"] >= 0.30 {
		t.Fatalf("owner_msg should lower gaba, got %.3f", s["gaba"])
	}
}

func TestBrainSingleStepCap(t *testing.T) {
	b, _ := newTestBrain(t)
	setSubstrates(t, b, [6]float64{0.95, 0.95, 0.95, 0.95, 0.95, 0.95})
	b.Apply(subEvThreat, time.Now())
	s := b.Snapshot()
	if s["oa"] > 1.0 || s["oa"] < 0.95 {
		t.Fatalf("oa = %.3f, want clamped within [0.95, 1]", s["oa"])
	}
	if s["oa"] > 0.95+substrateStep+1e-9 {
		t.Fatalf("single event moved oa by %.3f, cap is %.2f", s["oa"]-0.95, substrateStep)
	}
}

func TestBrainRepeatMultiplies(t *testing.T) {
	b, _ := newTestBrain(t)
	now := time.Now()
	b.Apply(subEvRepeat, now)
	first := b.Snapshot()["da"]
	b.Apply(subEvRepeat, now.Add(time.Second))
	second := b.Snapshot()["da"]
	b.Apply(subEvRepeat, now.Add(2*time.Second))
	third := b.Snapshot()["da"]
	if !(first > second && second > third) {
		t.Fatalf("repeat should bite harder each time: %.4f %.4f %.4f", first, second, third)
	}
	if drop := 0.30 - third; !near(drop, 0.30, 0.01) {
		t.Fatalf("three repeats should drop the full 0.30, dropped %.4f", drop)
	}
}

func TestBrainRepeatResetsAfterGap(t *testing.T) {
	b, _ := newTestBrain(t)
	now := time.Now()
	b.Apply(subEvRepeat, now)
	b.Apply(subEvRepeat, now.Add(10*time.Minute))
	if b.repeatCount != 1 {
		t.Fatalf("repeatCount after long gap = %d, want 1", b.repeatCount)
	}
}

func TestBrainGainClampedAndNeutralAtRest(t *testing.T) {
	b, _ := newTestBrain(t)
	if g := b.Gain("fear"); !near(g, 1, 1e-9) {
		t.Fatalf("gain at rest = %.4f, want 1", g)
	}
	setSubstrates(t, b, [6]float64{1, 1, 1, 1, 1, 1})
	for _, emo := range emotionKeys {
		if g := b.Gain(emo); g < 0.5 || g > 2.0 {
			t.Fatalf("gain(%s) = %.3f out of [0.5,2]", emo, g)
		}
	}
}

func TestBrainHalfClamped(t *testing.T) {
	b, _ := newTestBrain(t)
	if h := b.Half("anger"); !near(h, 1, 1e-9) {
		t.Fatalf("half at rest = %.4f, want 1", h)
	}
	setSubstrates(t, b, [6]float64{1, 1, 1, 1, 1, 1})
	for _, emo := range emotionKeys {
		if h := b.Half(emo); h < 0.5 || h > 2.0 {
			t.Fatalf("half(%s) = %.3f out of [0.5,2]", emo, h)
		}
	}
}

func TestBrainBaseClamped(t *testing.T) {
	b, _ := newTestBrain(t)
	if base := b.Base("joy"); !near(base, 5000, 1e-9) {
		t.Fatalf("base at rest = %.2f, want 5000", base)
	}
	setSubstrates(t, b, [6]float64{0, 0, 0, 1, 1, 1})
	if base := b.Base("anxiety"); !near(base, 5210, 1) {
		t.Fatalf("anxiety base with oa=1 = %.1f, want ~5210", base)
	}
	if base := b.Base("sadness"); !near(base, 4825, 1) {
		t.Fatalf("sadness base with 5ht=1 = %.1f, want ~4825", base)
	}
	for _, emo := range emotionKeys {
		if base := b.Base(emo); base < 4400 || base > 5600 {
			t.Fatalf("base(%s) = %.1f out of [4400,5600]", emo, base)
		}
	}
}

func TestBrainReasonFactors(t *testing.T) {
	b, _ := newTestBrain(t)
	if f := b.ReasonFactor(false); !near(f, 1, 1e-9) {
		t.Fatalf("negative factor at rest = %.4f, want 1", f)
	}
	setSubstrates(t, b, [6]float64{0, 1, 0, 0, 0, 1}) // glu=1 oa=1 → d=0.7 each
	if f := b.ReasonFactor(false); !near(f, 1.49, 1e-9) {
		t.Fatalf("negative factor = %.4f, want 1.49", f)
	}
	setSubstrates(t, b, [6]float64{0, 0, 0, 1, 1, 0}) // da=1 5ht=1 → d=0.7 each
	if f := b.ReasonFactor(true); !near(f, 1.49, 1e-9) {
		t.Fatalf("positive factor = %.4f, want 1.49", f)
	}
	if r := b.ReasonRecovery(); !near(r, 1.54, 1e-9) {
		t.Fatalf("recovery with 5ht=1 oa=0 = %.4f, want 1.54", r)
	}
}

func TestBrainSaveLoadRoundTrip(t *testing.T) {
	dir := t.TempDir()
	b := NewBrain(dir)
	b.Apply(subEvPraise, time.Now())
	want := b.Snapshot()
	if err := b.Save(); err != nil {
		t.Fatalf("save: %v", err)
	}
	again := NewBrain(dir)
	got := again.Snapshot()
	for k, v := range want {
		if !near(got[k], v, 1e-6) {
			t.Fatalf("reload %s = %.6f, want %.6f", k, got[k], v)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "entity", "brain", "brain_state.json")); err != nil {
		t.Fatalf("state file missing: %v", err)
	}
}

func TestBrainCorruptFileFallsBack(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "entity", "brain", "brain_state.json")
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	b := NewBrain(dir)
	for _, v := range b.Snapshot() {
		if !near(v, substrateRest, 1e-9) {
			t.Fatalf("fallback value = %.3f, want %.2f", v, substrateRest)
		}
	}
	if _, err := os.Stat(p + ".bak"); err != nil {
		t.Fatalf("corrupt file should be kept as .bak: %v", err)
	}
}

func TestMigrateBrainDryRunThenApply(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "old-entity")
	p := filepath.Join(src, "brain", "flybrain_state.json")
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	old := map[string]any{"modulators": map[string]any{"ach": 0.6, "glu": 0.4, "gaba": 0.2, "da": 0.5, "5ht": 0.7, "oa": 0.1}}
	data, _ := json.Marshal(old)
	if err := os.WriteFile(p, data, 0o644); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "entity", "brain", "brain_state.json")
	res, err := MigrateBrain(dir, src, false)
	if err != nil {
		t.Fatalf("dry run: %v", err)
	}
	if res.Applied || len(res.Found) != 6 {
		t.Fatalf("dry run result = %+v, want found 6 applied false", res)
	}
	if _, err := os.Stat(target); err == nil {
		t.Fatal("dry run must not write the target")
	}
	res, err = MigrateBrain(dir, src, true)
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if !res.Applied || len(res.Found) != 6 {
		t.Fatalf("apply result = %+v, want applied true", res)
	}
	b := NewBrain(dir)
	if s := b.Snapshot(); !near(s["ach"], 0.6, 1e-6) || !near(s["5ht"], 0.7, 1e-6) {
		t.Fatalf("migrated snapshot = %v, want ach 0.6 5ht 0.7", s)
	}
}

func TestEmotionUsesSubstrateGain(t *testing.T) {
	rest := newTestEmotion(t)
	high := newTestEmotion(t)
	setSubstrates(t, high.brain, [6]float64{1, 1, 1, 1, 1, 1})
	changed := false
	for _, emo := range emotionKeys {
		if !near(rest.sensitivity(emo), high.sensitivity(emo), 1e-9) {
			changed = true
			break
		}
	}
	if !changed {
		t.Fatal("substrate extremes changed no sensitivity")
	}
}

func TestBrainNotInPrompt(t *testing.T) {
	a := sampleAgent()
	p := BuildPrompt(a, "我是小兰。", "", "", time.Date(2026, 11, 20, 12, 0, 0, 0, time.Local))
	text := p.System
	for _, bad := range []string{"ach", "gaba", "5ht", "基质", "substrate", "多巴胺", "血清素"} {
		if contains(text, bad) {
			t.Fatalf("prompt leaked substrate word %q:\n%s", bad, text)
		}
	}
}
