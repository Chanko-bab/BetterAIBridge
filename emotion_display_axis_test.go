package main

import (
	"math"
	"testing"
)

func TestEmotionDisplayAxisCentered(t *testing.T) {
	displayCases := []struct {
		name    string
		key     string
		display float64
		want    float64
	}{
		{"neutral", "joy", 0, 5000},
		{"low", "joy", -10, 0},
		{"threshold", "joy", 40, 7000},
		{"high", "joy", 100, 10000},
		{"over", "joy", 120, 10000},
		{"under", "joy", -20, 0},
		{"reason", "reason", -35, -35},
	}
	for _, c := range displayCases {
		if got := toEmotionUnit(c.key, c.display); got != c.want {
			t.Errorf("%s: toEmotionUnit(%q, %.1f) = %.1f, want %.1f", c.name, c.key, c.display, got, c.want)
		}
	}

	unitCases := []struct {
		key  string
		unit float64
		want float64
	}{
		{"joy", 5000, 0},
		{"joy", 0, -10},
		{"joy", 7000, 40},
		{"joy", 10000, 100},
		{"joy", 12000, 100},
		{"joy", -500, -10},
		{"reason", 42, 42},
	}
	for _, c := range unitCases {
		if got := fromEmotionUnit(c.key, c.unit); got != c.want {
			t.Errorf("fromEmotionUnit(%q, %.1f) = %.1f, want %.1f", c.key, c.unit, got, c.want)
		}
	}
}

func TestStateViewUsesCenteredDisplay(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "温柔共情")
	if err != nil {
		t.Fatal(err)
	}
	view := e.StateView()
	values, _ := view["values"].(map[string]float64)
	display, _ := view["display"].(map[string]float64)
	if values == nil || display == nil {
		t.Fatalf("missing values/display in view: %#v", view)
	}
	raw := values["joy"]
	var want float64
	if raw <= 5000 {
		want = math.Round((raw/500-10)*10) / 10
	} else {
		want = math.Round(((raw-5000)/50)*10) / 10
	}
	if display["joy"] != want {
		t.Fatalf("joy display = %.1f, want %.1f", display["joy"], want)
	}
}
