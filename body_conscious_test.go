package main

import (
	"context"
	"math"
	"strings"
	"testing"
	"time"
)

func consciousTestKernel(t *testing.T) (*Kernel, *[]BodyCommand) {
	t.Helper()
	k := newTestKernel(t, "阿辰")
	k.bodyMu.Lock()
	k.bodyVocab = BodyVocabulary{
		Spirits:      []BodyVocabEntry{{Kind: "spirit", ID: "happy", Label: "开心", Emotion: "calm"}},
		LowerSpirits: []BodyVocabEntry{{Kind: "lower", ID: "shy", Label: "害羞", Emotion: "calm"}},
		Actions:      []BodyVocabEntry{{Kind: "action", ID: "shape_nod", Label: "轻点头（应和）"}},
	}
	k.bodyLoaded = true
	k.bodyMu.Unlock()
	emitted := make([]BodyCommand, 0)
	k.SetBodyEmitter(func(cmd BodyCommand) { emitted = append(emitted, cmd) })
	return k, &emitted
}

func TestConsciousFSharedFormula(t *testing.T) {
	near := func(got, want float64) bool { return math.Abs(got-want) < 1e-9 }
	if got := ConsciousF(0, 0); !near(got, 0.20) {
		t.Fatalf("ConsciousF(0,0) = %v, want 0.20", got)
	}
	if got := ConsciousF(1, 0); !near(got, 0.70) {
		t.Fatalf("ConsciousF(1,0) = %v, want 0.70", got)
	}
	if got := ConsciousF(0, 1); !near(got, 0.05) {
		t.Fatalf("ConsciousF(0,1) = %v, want 0.05", got)
	}
	if got := ConsciousF(1, 1); !near(got, 0.20) {
		t.Fatalf("ConsciousF(1,1) = %v, want 0.20", got)
	}
}

func TestConsciousSpeechPointSelectsGodAndForm(t *testing.T) {
	k, emitted := consciousTestKernel(t)
	d := k.conscious
	d.activity, d.inhibition = 1, 0
	d.roll = func() float64 { return 0 }
	var gotReq consciousRequest
	d.chooseConscious = func(_ context.Context, req consciousRequest) (consciousChoice, bool) {
		gotReq = req
		return consciousChoice{Spirit: "开心", Action: "轻点头"}, true
	}
	res := d.SpeechPoint(5000, "streamer")
	if !res.Triggered || !res.HasForm {
		t.Fatalf("result = %+v, want triggered+form", res)
	}
	if len(*emitted) != 1 {
		t.Fatalf("emitted = %+v, want 1 conscious command", *emitted)
	}
	cmd := (*emitted)[0]
	if cmd.Kind != "conscious" || cmd.Source != "conscious" || cmd.SpiritKind != "spirit" ||
		cmd.Spirit != "happy" || cmd.Action != "shape_nod" || cmd.HoldMs != 0 {
		t.Fatalf("conscious command = %+v", cmd)
	}
	if len(gotReq.Gods) != 2 || len(gotReq.Actions) != 1 || gotReq.Gods[0].Name != "开心" {
		t.Fatalf("request tables = %+v / %+v", gotReq.Gods, gotReq.Actions)
	}
}

func TestConsciousSpeechPointGodOnlyHoldAndNoRollNoBranch(t *testing.T) {
	k, emitted := consciousTestKernel(t)
	d := k.conscious
	d.activity, d.inhibition = 1, 0
	d.roll = func() float64 { return 0 }
	d.chooseConscious = func(context.Context, consciousRequest) (consciousChoice, bool) {
		return consciousChoice{Spirit: "害羞"}, true
	}
	res := d.SpeechPoint(3000, "streamer")
	if !res.Triggered || res.HasForm {
		t.Fatalf("god-only result = %+v", res)
	}
	if len(*emitted) != 1 || (*emitted)[0].HoldMs != 2500 || (*emitted)[0].SpiritKind != "lower" {
		t.Fatalf("god-only command = %+v", *emitted)
	}

	k2, emitted2 := consciousTestKernel(t)
	d2 := k2.conscious
	d2.activity, d2.inhibition = 1, 0
	d2.roll = func() float64 { return 0.99 }
	called := false
	d2.chooseConscious = func(context.Context, consciousRequest) (consciousChoice, bool) {
		called = true
		return consciousChoice{}, true
	}
	if res := d2.SpeechPoint(3000, "streamer"); res.Triggered || called || len(*emitted2) != 0 {
		t.Fatalf("no-roll must not call branch: res=%+v called=%v emitted=%+v", res, called, *emitted2)
	}
}

func TestConsciousSpeechPointDeadlineDropsLateResult(t *testing.T) {
	k, emitted := consciousTestKernel(t)
	d := k.conscious
	d.activity, d.inhibition = 1, 0
	d.roll = func() float64 { return 0 }
	d.chooseConscious = func(ctx context.Context, _ consciousRequest) (consciousChoice, bool) {
		time.Sleep(80 * time.Millisecond)
		return consciousChoice{Action: "轻点头"}, true
	}
	res := d.SpeechPoint(25, "streamer")
	if res.Triggered || len(*emitted) != 0 {
		t.Fatalf("late result must be dropped: res=%+v emitted=%+v", res, *emitted)
	}
}

func TestNaturalBehaviorReadsMoodAndSelectsFormOnly(t *testing.T) {
	k, emitted := consciousTestKernel(t)
	d := k.conscious
	d.activity, d.inhibition = 1, 0
	d.roll = func() float64 { return 0 }
	var got naturalRequest
	d.chooseNatural = func(_ context.Context, req naturalRequest) (naturalChoice, bool) {
		got = req
		return naturalChoice{Action: "轻点头"}, true
	}
	d.HandleEmotionEvents([]EmotionBehaviorEvent{{
		Kind: "spike", Key: "anger", ToBand: 0, At: time.Now(), MoodText: "我现在很生气。",
	}})
	if !d.WaitIdle(2 * time.Second) {
		t.Fatal("natural queue did not drain")
	}
	if len(*emitted) != 1 {
		t.Fatalf("emitted = %+v, want 1 natural command", *emitted)
	}
	cmd := (*emitted)[0]
	if cmd.Kind != "conscious" || cmd.Source != "natural" || cmd.Action != "shape_nod" ||
		cmd.Spirit != "" || cmd.SpiritKind != "" {
		t.Fatalf("natural command = %+v", cmd)
	}
	if got.MoodText != "我现在很生气。" || got.Emotion != "anger" || len(got.Actions) != 1 {
		t.Fatalf("natural request = %+v", got)
	}
}

func TestNaturalPromptReadsMoodAndForbidsGod(t *testing.T) {
	_, user := buildNaturalPrompt(naturalRequest{
		MoodText: "我现在很生气。", Emotion: "anger", Band: 0,
		Actions: []BodyActionInfo{{Action: "轻点头", Description: "应和"}},
	})
	if !strings.Contains(user, "我现在很生气。") || !strings.Contains(user, "不能选神") ||
		!strings.Contains(user, "轻点头") {
		t.Fatalf("natural prompt missing required parts:\n%s", user)
	}
	if _, ok := parseNaturalChoice(`{"action":"轻点头"}`, naturalRequest{
		Actions: []BodyActionInfo{{Action: "轻点头"}},
	}); !ok {
		t.Fatal("natural form choice should parse")
	}
	if _, ok := parseNaturalChoice(`{"action":"轻点头","spirit":"开心"}`, naturalRequest{
		Actions: []BodyActionInfo{{Action: "轻点头"}},
	}); ok {
		t.Fatal("natural branch must reject a spirit field")
	}
}
