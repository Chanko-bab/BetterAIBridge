package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func writeTestProfile(t *testing.T, dir string, p CustomStyleProfile) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "entity", "emotion"), 0o755); err != nil {
		t.Fatal(err)
	}
	b, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(customProfilePath(dir), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestLoadCustomStyleKeepsNumbersAsWritten(t *testing.T) {
	dir := t.TempDir()
	writeTestProfile(t, dir, CustomStyleProfile{
		Seeds:      map[string]float64{"anger": 40, "joy": -10, "fear": 120},
		ReasonHome: 55,
		Delta:      map[string]float64{"anger": 1.4},
		HalfLife:   map[string]float64{"anger": 0.8},
	})
	p, ok := loadCustomStyle(dir)
	if !ok {
		t.Fatal("profile should load")
	}
	if p.Seeds["anger"] != 40 || p.Seeds["fear"] != 120 {
		t.Fatalf("load must not clamp: %+v", p.Seeds)
	}
	if p.ReasonHome != 55 {
		t.Fatalf("reason home changed: %v", p.ReasonHome)
	}
	// Missing keys are filled so the engine never reads zero by accident.
	if p.Seeds["love"] != styleOf(styleDefault).Seeds["love"] {
		t.Fatalf("missing seed not filled: %v", p.Seeds["love"])
	}
	if p.Delta["joy"] != 1 || p.HalfLife["joy"] != 1 {
		t.Fatalf("missing delta/half should be 1: %v %v", p.Delta["joy"], p.HalfLife["joy"])
	}
}

func TestLoadCustomStyleRejectsGarbage(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "entity", "emotion"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(customProfilePath(dir), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, ok := loadCustomStyle(dir); ok {
		t.Fatal("broken json must not load")
	}
	if _, ok := loadCustomStyle(t.TempDir()); ok {
		t.Fatal("missing file must not load")
	}
}

func TestValidateGeneratedBounds(t *testing.T) {
	base := func() CustomStyleProfile {
		p := CustomStyleProfile{Summary: "安静", ReasonHome: 10,
			Seeds: map[string]float64{}, Delta: map[string]float64{}, HalfLife: map[string]float64{}}
		for _, k := range emotionKeys {
			p.Seeds[k] = 0
			p.Delta[k] = 1
			p.HalfLife[k] = 1
		}
		p.Seeds["anger"] = 20
		p.Seeds["joy"] = 15
		p.Seeds["sadness"] = -9
		return p
	}
	ok := base()
	if err := validateGenerated(&ok); err != nil {
		t.Fatalf("valid profile rejected: %v", err)
	}
	cases := map[string]func(p *CustomStyleProfile){
		"seed too high":    func(p *CustomStyleProfile) { p.Seeds["anger"] = 60 },
		"seed too low":     func(p *CustomStyleProfile) { p.Seeds["anger"] = -30 },
		"delta too low":    func(p *CustomStyleProfile) { p.Delta["anger"] = 0.3 },
		"half too high":    func(p *CustomStyleProfile) { p.HalfLife["anger"] = 2 },
		"reason too high":  func(p *CustomStyleProfile) { p.ReasonHome = 80 },
		"too flat":         func(p *CustomStyleProfile) { p.Seeds["anger"], p.Seeds["joy"], p.Seeds["sadness"] = 1, 1, -1 },
		"empty summary":    func(p *CustomStyleProfile) { p.Summary = " " },
		"sum too big":      func(p *CustomStyleProfile) { p.Seeds["fear"], p.Seeds["envy"], p.Seeds["pride"] = 40, 40, 40 },
		"missing one seed": func(p *CustomStyleProfile) { delete(p.Seeds, "surprise") },
	}
	for name, mutate := range cases {
		p := base()
		mutate(&p)
		if err := validateGenerated(&p); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
}

func TestAnalyzeCustomStyleWithoutKeyWritesNothing(t *testing.T) {
	s := &AppService{}
	dir := t.TempDir()
	s.store = &Store{Root: dir}
	_, err := s.AnalyzeCustomStyle(CreateDraft{
		Name: "Nova", UserNickname: "阿辰", Style: "自定义",
		CustomStyle: "她很安静，话少，但对认定的人很执着，容易在夜里想很多事，嘴上不说。",
	})
	if err == nil || err.Error() != "未加载模型，无法生成！" {
		t.Fatalf("unexpected error: %v", err)
	}
	entries, _ := os.ReadDir(filepath.Join(dir, "agents"))
	if len(entries) != 0 {
		t.Fatalf("must not write files, found %d", len(entries))
	}
}

func TestEngineUsesCustomProfile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "agents", "x")
	seeds := map[string]float64{}
	for _, k := range emotionKeys {
		seeds[k] = 0
	}
	seeds["anger"] = 30
	seeds["joy"] = -8
	writeTestProfile(t, dir, CustomStyleProfile{Seeds: seeds, ReasonHome: 40})
	e, err := NewEmotionEngine(dir, "自定义")
	if err != nil {
		t.Fatal(err)
	}
	view := e.StateView()
	vals, _ := view["values"].(map[string]float64)
	if vals == nil {
		t.Fatalf("no values in view: %#v", view)
	}
	if got := vals["anger"]; got != emotionNeutral+30*50 {
		t.Fatalf("anger seed not applied: %v", got)
	}
	if got := vals["joy"]; got != emotionNeutral-8*500 {
		t.Fatalf("negative seed not applied: %v", got)
	}
	if reason, _ := view["reason"].(float64); reason != 40 {
		t.Fatalf("reason home not applied: %v", reason)
	}
}

func TestEngineFallsBackWhenCustomProfileMissing(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "agents", "x")
	e, err := NewEmotionEngine(dir, "自定义")
	if err != nil {
		t.Fatal(err)
	}
	if e.profile.Seeds["anger"] != styleOf(styleDefault).Seeds["anger"] {
		t.Fatalf("should fall back to default preset")
	}
}
