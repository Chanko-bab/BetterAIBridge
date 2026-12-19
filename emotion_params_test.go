package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// 外置参数不能悄悄改掉默认行为：嵌入的 JSON 必须与代码里的旧值逐项一致。
func TestEmbeddedEmotionParamsMatchCode(t *testing.T) {
	p := defaultEmotionParams()
	want := map[string]float64{
		"joy": 40, "love": 720, "pride": 120, "anger": 8,
		"anxiety": 25, "fear": 12, "sadness": 180, "shame": 40,
		"disgust": 30, "envy": 120, "surprise": 2, "confusion": 10,
	}
	for key, v := range want {
		if got := p.HalfLife[key]; got != v {
			t.Fatalf("halfLife[%s] = %v, want %v", key, got, v)
		}
	}
	if len(p.Bands) != 3 || p.Bands[0] != 7000 || p.Bands[1] != 7500 || p.Bands[2] != 8500 {
		t.Fatalf("bands = %v", p.Bands)
	}
	if p.Prompt.Enter != 7500 || p.Prompt.Exit != 7000 || p.Prompt.Hold != 9500 || p.Prompt.EveryMinutes != 15 {
		t.Fatalf("prompt = %+v", p.Prompt)
	}
	if p.Reason.High != 70 || p.Reason.Low != -70 {
		t.Fatalf("reason lines = %+v", p.Reason)
	}
	if p.Reason.UpSlope != 0.0035 || p.Reason.DownSlope != 0.0045 {
		t.Fatalf("reason slopes = %+v", p.Reason)
	}
	if len(p.Inhibit) != 9 {
		t.Fatalf("inhibit rules = %d, want 9", len(p.Inhibit))
	}
	if len(p.Rules) != 17 {
		t.Fatalf("keyword rules = %d, want 17", len(p.Rules))
	}
	if len(p.Stimuli) != 15 {
		t.Fatalf("stimuli = %d, want 15", len(p.Stimuli))
	}
	if got := len(p.Stimuli["cut_off"]); got != 5 {
		t.Fatalf("cut_off pairs = %d, want 5", got)
	}
}

func saveParamGlobals() (map[string]float64, []float64, float64, float64, float64, time.Duration, []inhibitRule, []eventRule, map[string][][2]interface{}) {
	half := map[string]float64{}
	for k, v := range emotionHalfLife {
		half[k] = v
	}
	return half, append([]float64{}, emotionBands...), promptEnter, promptExit, promptHold, promptEvery,
		append([]inhibitRule{}, inhibitRules...), append([]eventRule{}, emotionRules...), stimuli
}

func restoreParamGlobals(half map[string]float64, bands []float64, enter, exit, hold float64, every time.Duration, inh []inhibitRule, rules []eventRule, stim map[string][][2]interface{}) {
	emotionHalfLife = half
	emotionBands = bands
	promptEnter, promptExit, promptHold, promptEvery = enter, exit, hold, every
	inhibitRules = inh
	emotionRules = rules
	stimuli = stim
}

func TestLoadEmotionParamsOverride(t *testing.T) {
	half, bands, enter, exit, hold, every, inh, rules, stim := saveParamGlobals()
	defer restoreParamGlobals(half, bands, enter, exit, hold, every, inh, rules, stim)

	dir := t.TempDir()
	path := filepath.Join(dir, "emotion_params.json")
	raw := `{
		"halfLife": {"joy": 10},
		"prompt": {"enter": 7800, "exit": 6900, "hold": 9600, "everyMinutes": 30},
		"reason": {"high": 60, "low": -60, "upSlope": 0.002, "downSlope": 0.005}
	}`
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	warns, err := LoadEmotionParams(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(warns) != 0 {
		t.Fatalf("unexpected warnings: %v", warns)
	}
	if emotionHalfLife["joy"] != 10 {
		t.Fatalf("joy half-life = %v", emotionHalfLife["joy"])
	}
	if emotionHalfLife["anger"] != 8 {
		t.Fatalf("unspecified half-life should keep default, got %v", emotionHalfLife["anger"])
	}
	if promptEnter != 7800 || promptExit != 6900 || promptHold != 9600 {
		t.Fatalf("prompt thresholds = %v/%v/%v", promptEnter, promptExit, promptHold)
	}
	if promptEvery != 30*time.Minute {
		t.Fatalf("prompt every = %v", promptEvery)
	}
	if reasonHighLine != 60 || reasonLowLine != -60 || reasonUpSlope != 0.002 || reasonDownSlope != 0.005 {
		t.Fatalf("reason params not applied")
	}
}

func TestLoadEmotionParamsRejectsBadValues(t *testing.T) {
	half, bands, enter, exit, hold, every, inh, rules, stim := saveParamGlobals()
	defer restoreParamGlobals(half, bands, enter, exit, hold, every, inh, rules, stim)

	dir := t.TempDir()
	path := filepath.Join(dir, "emotion_params.json")
	raw := `{
		"halfLife": {"joy": -5, "nope": 3},
		"bands": [7000, 6000, 8000, 9000],
		"prompt": {"enter": 1000, "exit": 9000},
		"rules": [{"pattern": "(", "emotion": "joy", "delta": 1, "why": "坏"}]
	}`
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	warns, err := LoadEmotionParams(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(warns) < 3 {
		t.Fatalf("expected warnings for bad values, got %v", warns)
	}
	if emotionHalfLife["joy"] != 40 {
		t.Fatalf("bad half-life should be ignored, got %v", emotionHalfLife["joy"])
	}
	if promptEnter != enter || promptExit != exit {
		t.Fatalf("bad prompt thresholds should be ignored")
	}
	if len(emotionRules) != len(rules) {
		t.Fatalf("bad regex should be ignored, rules=%d", len(emotionRules))
	}
}

func TestLoadEmotionParamsMissingFileIsNotAnError(t *testing.T) {
	warns, err := LoadEmotionParams(filepath.Join(t.TempDir(), "none.json"))
	if err != nil || warns != nil {
		t.Fatalf("missing file should be quiet, got %v / %v", warns, err)
	}
}
