package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEmotionSeedAndFirstPersonPrompt(t *testing.T) {
	dir := t.TempDir()
	e, err := NewEmotionEngine(dir, "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	if !e.state.Started || e.state.Unit != "act10000" {
		t.Fatalf("not seeded: %+v", e.state)
	}
	if _, ok := e.state.Values["calm"]; ok {
		t.Fatal("calm must not be an emotion value")
	}
	// Push joy to prompt threshold. The 傲娇 seed is around 5500; +2.0
	// display points is +2000 unit points.
	e.ApplyEvent("joy", 8.0, "test", "unit", 1)
	block := e.PromptBlock()
	if !strings.Contains(block, "我") {
		t.Fatalf("prompt should be first person: %q", block)
	}
	if strings.Contains(block, "理智") {
		t.Fatalf("reason must not appear in prompt: %q", block)
	}
}

func TestEmotionReasonIsHidden(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "清冷理智")
	if err != nil {
		t.Fatal(err)
	}
	before := e.Reason()
	e.ApplyEvent("reason", -0.5, "test", "unit", 1)
	if e.Reason() >= before {
		t.Fatalf("reason did not drop: %v -> %v", before, e.Reason())
	}
	block := e.PromptBlock()
	if strings.Contains(block, "理智") || strings.Contains(block, "崩溃") {
		t.Fatalf("reason leaked into prompt: %q", block)
	}
}

func TestEmotionMigratesAct1000(t *testing.T) {
	old := filepath.Join(t.TempDir(), "old.json")
	newPath := filepath.Join(t.TempDir(), "state.json")
	raw := map[string]any{
		"unit": "act1000",
		"values": map[string]float64{
			"joy": 700, "calm": 500, "anger": 300,
		},
		"updated_at": 1,
		"started":    true,
	}
	b, _ := json.Marshal(raw)
	if err := os.WriteFile(old, b, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := MigrateEmotionStateFile(old, newPath); err != nil {
		t.Fatal(err)
	}
	var st emotionState
	b, _ = os.ReadFile(newPath)
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if st.Unit != "act10000" {
		t.Fatalf("unit = %q", st.Unit)
	}
	if _, ok := st.Values["calm"]; ok {
		t.Fatal("calm was not removed")
	}
	if st.Values["joy"] != 7000 || st.Values["anger"] != 3000 {
		t.Fatalf("values not scaled: %+v", st.Values)
	}
	if len(st.Values) != 12 {
		t.Fatalf("want 12 emotions, got %d", len(st.Values))
	}
}
