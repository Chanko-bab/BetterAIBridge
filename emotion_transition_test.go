package main

import (
	"math"
	"strings"
	"testing"
	"time"
)

func testValue(t *testing.T, e *EmotionEngine, key string) float64 {
	t.Helper()
	view := e.StateView()
	values, ok := view["values"].(map[string]float64)
	if !ok {
		t.Fatalf("StateView values type = %T", view["values"])
	}
	return values[key]
}

func TestApplyBandsRampsLinearlyOver1500ms(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	base := time.Unix(1700000000, 0)
	e.clock = func() time.Time { return base }
	e.mu.Lock()
	for _, k := range emotionKeys {
		e.state.Values[k] = 5000
		e.state.Load[k] = 0
		e.state.Activation[k] = 0
	}
	e.state.Reason = 0
	e.state.UpdatedAt = float64(base.Unix())
	e.mu.Unlock()

	effects, _ := e.ApplyMainBands("joy", 2, 0)
	if len(effects) < 1 || effects[0].Key != "joy" || effects[0].Kind != "main" {
		t.Fatalf("want primary joy effect, got %+v", effects)
	}
	if got := testValue(t, e, "joy"); math.Abs(got-5000) > 0.2 {
		t.Fatalf("ApplyBands should not jump immediately, got %v", got)
	}

	e.clock = func() time.Time { return base.Add(750 * time.Millisecond) }
	mid := testValue(t, e, "joy")
	midDisplay := fromEmotionUnit("joy", mid)
	if midDisplay <= 0 || midDisplay >= effects[0].After {
		t.Fatalf("mid ramp display = %v, want between 0 and %v", midDisplay, effects[0].After)
	}

	e.clock = func() time.Time { return base.Add(1500 * time.Millisecond) }
	finalDisplay := fromEmotionUnit("joy", testValue(t, e, "joy"))
	if math.Abs(finalDisplay-effects[0].After) > 0.2 {
		t.Fatalf("final display = %v, want %v", finalDisplay, effects[0].After)
	}
}

func TestApplyBandsRestartsFromCurrentWhenOverlapping(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	base := time.Unix(1700000000, 0)
	e.clock = func() time.Time { return base }
	e.mu.Lock()
	e.state.Values["joy"] = 5000
	e.state.Load["joy"] = 0
	e.state.Activation["joy"] = 0
	e.state.Reason = 0
	e.state.UpdatedAt = float64(base.Unix())
	e.mu.Unlock()

	_, _ = e.ApplyMainBands("joy", 2, 0)
	e.clock = func() time.Time { return base.Add(600 * time.Millisecond) }
	beforeSecond := testValue(t, e, "joy")
	effects, _ := e.ApplyMainBands("joy", 1, 0)
	afterSecond := testValue(t, e, "joy")
	if math.Abs(afterSecond-beforeSecond) > 0.2 {
		t.Fatalf("overlapping ApplyBands jumped: %v -> %v", beforeSecond, afterSecond)
	}

	e.clock = func() time.Time { return base.Add(2100 * time.Millisecond) }
	finalDisplay := fromEmotionUnit("joy", testValue(t, e, "joy"))
	if math.Abs(finalDisplay-effects[0].After) > 0.2 {
		t.Fatalf("overlapping final display = %v, want %v", finalDisplay, effects[0].After)
	}
}

func TestDirectEmotionEventCancelsRamp(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	base := time.Unix(1700000000, 0)
	e.clock = func() time.Time { return base }
	e.mu.Lock()
	e.state.Values["joy"] = 5000
	e.state.Load["joy"] = 0
	e.state.Activation["joy"] = 0
	e.state.Reason = 0
	e.state.UpdatedAt = float64(base.Unix())
	e.mu.Unlock()

	_, _ = e.ApplyMainBands("joy", 2, 0)
	e.clock = func() time.Time { return base.Add(500 * time.Millisecond) }
	before := testValue(t, e, "joy")
	e.ApplyEvent("joy", 0.1, "直接事件", "test", 1)
	after := testValue(t, e, "joy")
	if after <= before {
		t.Fatalf("direct event not applied immediately: %v -> %v", before, after)
	}
	e.clock = func() time.Time { return base.Add(1600 * time.Millisecond) }
	later := testValue(t, e, "joy")
	if later < after-0.5 {
		t.Fatalf("direct event was overwritten by old ramp: %v -> %v", after, later)
	}
}

func TestBraEvalPromptCalibratesBandDistribution(t *testing.T) {
	for _, want := range []string{"只表示本轮被激起、升高的主要情绪", "不填下降的情绪", "1 轻微，2–3 常规，4–5 强烈", "系统按关系图自动推动或压制"} {
		if !strings.Contains(braEvalSystem, want) {
			t.Fatalf("braEvalSystem missing calibration text %q", want)
		}
	}
	for _, banned := range []string{"绝对值和", "灵敏度", "额度", "不超过 8", "截掉"} {
		if strings.Contains(braEvalSystem, banned) {
			t.Fatalf("braEvalSystem should leave calculation to code; found %q", banned)
		}
	}
}
