package main

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParseBraEvalNewContract(t *testing.T) {
	raw := "```json\n" + `{"mainEmotion":"anger","mainBand":9,"reason":7,"why":"被直接否定语气很硬很不客气","line":"你凭什么这样说我"}` + "\n```"
	res, err := ParseBraEval(raw)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if res.MainEmotion != "anger" || res.MainBand != 5 {
		t.Fatalf("main should clamp to anger/5, got %q/%d", res.MainEmotion, res.MainBand)
	}
	if res.Reason != 3 {
		t.Fatalf("reason should clamp to 3, got %d", res.Reason)
	}
	if len([]rune(res.Why)) > 20 {
		t.Fatalf("why too long: %q", res.Why)
	}
	if res.Line != "" {
		t.Fatalf("line with 你 must be dropped, got %q", res.Line)
	}
}

func TestParseBraEvalEmptyMainAndRejectsOldMultiChanges(t *testing.T) {
	res, err := ParseBraEval(`{"mainEmotion":"","mainBand":0,"reason":2,"why":"只是心安"}`)
	if err != nil {
		t.Fatalf("reason-only result should be valid: %v", err)
	}
	if res.MainEmotion != "" || res.MainBand != 0 || res.Reason != 2 {
		t.Fatalf("unexpected reason-only result: %+v", res)
	}
	res, err = ParseBraEval(`{"mainEmotion":"悲伤","mainBand":2,"reason":0}`)
	if err != nil || res.MainEmotion != "sadness" {
		t.Fatalf("Chinese emotion name should normalize: %+v err=%v", res, err)
	}
	if _, err := ParseBraEval(`{"changes":{"joy":2},"reason":1}`); err == nil {
		t.Fatal("old multi-change map must not be accepted as a new judgement")
	}
	if _, err := ParseBraEval(`{"mainEmotion":"nope","mainBand":2}`); err == nil {
		t.Fatal("unknown main emotion must fail")
	}
	if _, err := ParseBraEval(`{"mainEmotion":"anger","mainBand":0}`); err == nil {
		t.Fatal("positive main with zero band must fail")
	}
	if _, err := ParseBraEval(`{"mainEmotion":"anger"}`); err == nil {
		t.Fatal("positive main without band must fail")
	}
	if _, err := ParseBraEval("不是 JSON"); err == nil {
		t.Fatal("garbage should be an error")
	}
}

func TestBraEvalPromptUsesOneMainAndReason(t *testing.T) {
	for _, want := range []string{
		`"mainEmotion":"anger"`, `"mainBand":3`, "只判断这一轮对话激起了哪个主情绪", "只填一个", "不要加 changes", "mainBand 是 1…5 的整数", "系统按关系图自动推动或压制",
	} {
		if !strings.Contains(braEvalSystem, want) {
			t.Fatalf("brain-eval prompt missing %q", want)
		}
	}
	for _, banned := range []string{`"changes":{"anger"`, "下降项给 4–5 档", "绝对值之和", "灵敏度", "额度"} {
		if strings.Contains(braEvalSystem, banned) {
			t.Fatalf("brain-eval prompt still teaches old multi-change calculation: %q", banned)
		}
	}
}

func newProjectionTestEngine(t *testing.T) (*EmotionEngine, *time.Time) {
	t.Helper()
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	base := time.Unix(1700000000, 0)
	e.clock = func() time.Time { return base }
	e.mu.Lock()
	e.profile = styleProfile{}
	for _, k := range emotionKeys {
		e.state.Values[k] = 5000
		e.state.Load[k] = 0
		e.state.Activation[k] = 0
	}
	e.state.Reason = 0
	e.state.UpdatedAt = float64(base.Unix())
	e.mu.Unlock()
	return e, &base
}

func finishProjectionTransition(e *EmotionEngine, base time.Time) {
	e.clock = func() time.Time { return base.Add(2 * time.Second) }
	_ = e.StateView()
}

// 预览只看不写；相同的性格/状态/档位每次得到同一组确定性派生。
func TestPreviewMainBandsNoWrite(t *testing.T) {
	e, _ := newProjectionTestEngine(t)
	before := e.state.Values["joy"]
	effects, _ := e.PreviewMainBands("joy", 3, 0)
	if len(effects) != 4 { // main joy + push love/pride + suppress sadness
		t.Fatalf("want main+2 push+1 suppress, got %d effects: %+v", len(effects), effects)
	}
	if effects[0].Key != "joy" || effects[0].Kind != "main" || effects[0].Band != 3 {
		t.Fatalf("primary effect wrong: %+v", effects[0])
	}
	if e.state.Values["joy"] != before {
		t.Fatal("preview must not write state")
	}
	again, _ := e.PreviewMainBands("joy", 3, 0)
	if len(again) != len(effects) || again[1].After != effects[1].After {
		t.Fatal("projection preview must be deterministic")
	}
}

func TestApplyMainBandsDerivesRelationsAndDoesNotCascade(t *testing.T) {
	e, base := newProjectionTestEngine(t)
	effects, _ := e.ApplyMainBands("joy", 3, 0)
	if len(effects) != 4 {
		t.Fatalf("want 4 effects, got %d", len(effects))
	}
	finishProjectionTransition(e, *base)
	e.mu.Lock()
	got := map[string]float64{}
	for _, k := range emotionKeys {
		got[k] = e.state.Values[k]
	}
	e.mu.Unlock()
	// 主 joy 5000→5900 (D=900)。love raw=.45*900*(900/2700)=135；
	// pride raw=.40*900*(1/3)=120；sadness 压制 raw=.60*900*(1/3)=180。
	want := map[string]float64{"joy": 5900, "love": 5135, "pride": 5120, "sadness": 4820}
	for k, v := range want {
		if math.Abs(got[k]-v) > 0.01 {
			t.Fatalf("%s = %v, want %v", k, got[k], v)
		}
	}
	// 一层投射，不连锁：joy 已推高 love/pride；love 自己还会压 anger/fear，
	// pride 还会推 joy。这些二层影响都不能发生。
	for _, k := range []string{"anger", "fear", "anxiety", "shame", "disgust", "envy", "surprise", "confusion"} {
		if math.Abs(got[k]-5000) > 0.01 {
			t.Fatalf("unlisted/second-hop target %s changed: %v", k, got[k])
		}
	}
}

func TestProjectedPushFinalValueCappedAtMain(t *testing.T) {
	e, base := newProjectionTestEngine(t)
	e.mu.Lock()
	// 主 anger 5000→5900；push disgust 原本 5850，只允许抬到 5900。
	e.state.Values["disgust"] = 5850
	e.mu.Unlock()
	effects, _ := e.ApplyMainBands("anger", 3, 0)
	finishProjectionTransition(e, *base)
	e.mu.Lock()
	defer e.mu.Unlock()
	mainAfter := e.state.Values["anger"]
	if math.Abs(e.state.Values["disgust"]-mainAfter) > 0.01 || mainAfter <= 5850 {
		t.Fatalf("disgust should be pushed only up to main %.3f, got %.3f", mainAfter, e.state.Values["disgust"])
	}
	found := false
	for _, ef := range effects {
		if ef.Key == "disgust" && ef.Kind == "push" {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected disgust push effect: %+v", effects)
	}
}

func TestProjectedSuppressCanExceedMainDelta(t *testing.T) {
	e, base := newProjectionTestEngine(t)
	e.mu.Lock()
	// 主 disgust 5 档后 D=2700。love 初始 7000，可吃下全部压制；
	// 初始权重 1.20 > 1，使压制量 3240 明确超过主情绪本轮增量。
	e.state.Values["love"] = 7000
	e.mu.Unlock()
	_, _ = e.ApplyMainBands("disgust", 5, 0)
	finishProjectionTransition(e, *base)
	e.mu.Lock()
	defer e.mu.Unlock()
	loss := 7000 - e.state.Values["love"]
	if math.Abs(loss-3240) > 0.05 || loss <= 2700 {
		t.Fatalf("suppress loss = %v, want 3240 (> main increment 2700)", loss)
	}
}

func TestProjectionStrengthIsConvexNotLinear(t *testing.T) {
	e, _ := newProjectionTestEngine(t)
	pushFor := func(band int) float64 {
		effects, _ := e.PreviewMainBands("joy", band, 0)
		for _, ef := range effects {
			if ef.Key == "love" && ef.Kind == "push" {
				// 内部 1 显示点 = 50（这里都在中性以上）。
				return (ef.After - ef.Before) * 50
			}
		}
		t.Fatalf("band %d had no love push", band)
		return 0
	}
	low, high := pushFor(2), pushFor(5) // D=500 vs 2700
	if !(low > 0 && high > low*20) {
		t.Fatalf("projection should steepen strongly: band2=%v band5=%v", low, high)
	}
	if high/low <= 2700.0/500.0 {
		t.Fatalf("projection is linear or weaker: ratio %.2f", high/low)
	}
}

func TestProjectionUsesOnlyPersonalityDeltaAndFloor(t *testing.T) {
	e, base := newProjectionTestEngine(t)
	e.mu.Lock()
	e.profile.Delta = map[string]float64{"love": 2.0}
	// 冷却/习惯记录再多也不影响投射（投射不吃 habit）。
	for i := 0; i < 10; i++ {
		e.state.Habit["joy:test"] = emotionHabit{Count: i + 1, Last: base.Unix()}
	}
	e.mu.Unlock()
	_, _ = e.ApplyMainBands("joy", 5, 0)
	finishProjectionTransition(e, *base)
	e.mu.Lock()
	// 主 joy D=2700；love raw=.45*2*2700*1=2430，且最终 7430 < main 7700。
	got := e.state.Values["love"]
	e.mu.Unlock()
	if math.Abs(got-(5000+2430)) > 0.05 {
		t.Fatalf("target Delta should apply once: love=%v want %v", got, 7430.0)
	}
}

func TestReasonEffectCurvesNoPlateauAndSteepen(t *testing.T) {
	if math.Abs(reasonEffectFactor(100)-0.05) > 1e-9 {
		t.Fatalf("K(+100)=%v", reasonEffectFactor(100))
	}
	if math.Abs(reasonEffectFactor(-100)-2.4) > 1e-9 {
		t.Fatalf("K(-100)=%v", reasonEffectFactor(-100))
	}
	if reasonEffectFactor(70) == reasonEffectFactor(80) || reasonEffectFactor(-70) == reasonEffectFactor(-90) {
		t.Fatal("reason curve must not have a plateau after 70")
	}
	prevHigh, prevLow := reasonEffectFactor(30), reasonEffectFactor(-30)
	prevHighSlope, prevLowSlope := 0.0, 0.0
	for r := 31.0; r <= 100; r++ {
		k := reasonEffectFactor(r)
		if k >= prevHigh {
			t.Fatalf("high side must strictly decrease at %v", r)
		}
		slope := math.Abs(k - prevHigh)
		if r > 40 && slope < prevHighSlope-1e-12 {
			t.Fatalf("high-side slope must keep steepening at %v", r)
		}
		prevHigh, prevHighSlope = k, slope
	}
	for r := -31.0; r >= -100; r-- {
		k := reasonEffectFactor(r)
		if k <= prevLow {
			t.Fatalf("low side must strictly increase at %v", r)
		}
		slope := k - prevLow
		if r < -40 && slope < prevLowSlope-1e-12 {
			t.Fatalf("low-side slope must keep steepening at %v", r)
		}
		prevLow, prevLowSlope = k, slope
	}
}

func TestReasonOutwardWallGetsHarderTowardExtremes(t *testing.T) {
	// 接近 ±100 时同样的“想走 10 点”只能换来更小的实际移动。
	if got := math.Abs(attenuateReasonOutward(-70, -10)); got >= 10 || got <= 0 {
		t.Fatalf("at -70 outward 10 should be attenuated but positive, got %v", got)
	}
	nearEdge := math.Abs(attenuateReasonOutward(-90, -10))
	nearStart := math.Abs(attenuateReasonOutward(-70, -10))
	if !(nearEdge > 0 && nearEdge < nearStart) {
		t.Fatalf("near boundary move %v should be smaller than at 70 %v", nearEdge, nearStart)
	}
	posStart := attenuateReasonOutward(70, 10)
	posEdge := attenuateReasonOutward(90, 10)
	if !(posEdge > 0 && posEdge < posStart) {
		t.Fatalf("positive wall should harden too: at70=%v at90=%v", posStart, posEdge)
	}
	// 大档不能从 65 一步跳到 100。
	big := attenuateReasonOutward(65, 100)
	if big >= 100 || big <= 0 {
		t.Fatalf("large step should be slowed but still move, got %v", big)
	}
	if got := attenuateReasonOutward(-90, 5); got != 5 {
		t.Fatalf("inward recovery must stay undiscounted, got %v", got)
	}
}

func TestApplyMainBandsReasonUsesOutwardWall(t *testing.T) {
	e, _ := newProjectionTestEngine(t)
	e.mu.Lock()
	e.state.Reason = 90
	e.mu.Unlock()
	_, after := e.ApplyMainBands("", 0, 3)
	if after >= 100 || after <= 90 {
		t.Fatalf("outward reason band should move but less than raw points: 90 -> %v", after)
	}
	e.mu.Lock()
	if math.Abs(e.state.Reason-after) > 0.051 {
		t.Fatalf("state reason %v != returned %v", e.state.Reason, after)
	}
	e.mu.Unlock()
}

// 真实循环里：进程打开评估、shadow 关闭时，模型的新档位契约会真正写进情绪；
// 关系图由代码投射，不由模型自己列键。
func TestEvaluateRoundWritesEmotionWhenWired(t *testing.T) {
	k, _ := newToolTestKernel(t,
		chatTextResponse(`{"mainEmotion":"joy","mainBand":2,"reason":1,"why":"被夸奖"}`),
	)
	k.EnableBrainEval(true)
	if k.brainEval.Shadow() || !k.brainEval.Writing() {
		t.Fatalf("brain eval should be wired by default: shadow=%v writing=%v", k.brainEval.Shadow(), k.brainEval.Writing())
	}
	before, _ := k.emotion.DisplaySnapshot()
	k.record(HubEvent{
		At: time.Now().Format("2006-01-02 15:04"), Function: FuncChat,
		Actor: ActorUser, Text: "你做得很好",
	})
	k.evaluateRound("round", []string{"[阿辰]：你做得很好。", "[我]：谢谢。"})
	deadline := time.Now().Add(3 * time.Second)
	for k.brainEval.Calls() == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if k.brainEval.Calls() == 0 {
		t.Fatal("brain eval was not called")
	}
	k.emotion.clock = func() time.Time { return time.Now().Add(2 * time.Second) }
	_ = k.emotion.StateView()
	after, _ := k.emotion.DisplaySnapshot()
	if after["joy"] <= before["joy"] {
		t.Fatalf("brain eval choice did not write emotion: joy %.1f -> %.1f", before["joy"], after["joy"])
	}
}

// One brain-eval judgement writes one inner-thought row (思考). The same line
// must not also be copied into [直觉] — that was the 21:22 duplicate BUG.
func TestEvaluateRoundWritesThoughtOnce(t *testing.T) {
	const line = "主人肯开口，我答得清楚，这样就够了。"
	k, _ := newToolTestKernel(t, chatTextResponse(`{"mainEmotion":"","mainBand":0,"reason":1,"why":"主人主动搭话，问时间答清","line":"`+line+`"}`))
	k.EnableBrainEval(true)
	k.record(HubEvent{
		At: time.Now().Format("2006-01-02 15:04"), Function: FuncChat,
		Actor: ActorUser, Text: "现在什么时候",
	})
	k.evaluateRound("round", []string{"[阿辰]：现在什么时候", "[我]：九点二十二分。"})
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		found := false
		for _, e := range k.hub.Recent(20) {
			if e.Function == FuncBrain && e.Text == line {
				found = true
			}
		}
		if found {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	brainRows, intuitionRows := 0, 0
	for _, e := range k.hub.Recent(20) {
		if e.Text != line {
			continue
		}
		switch e.Function {
		case FuncBrain:
			brainRows++
		case FuncSmallBrain:
			intuitionRows++
		}
	}
	if brainRows != 1 || intuitionRows != 0 {
		t.Fatalf("same inner line must appear once under 思考 and never under 直觉: brain=%d intuition=%d", brainRows, intuitionRows)
	}
}

func TestBraEvalRecordWritesLedger(t *testing.T) {
	dir := t.TempDir()
	b := NewBraEval(dir)
	if b.Shadow() {
		t.Fatal("braineval should be wired (shadow off) by default")
	}
	b.enabled = true
	res := braEvalResult{MainEmotion: "anger", MainBand: 2, Reason: -1, Why: "被否定", Line: "他又这样说。"}
	b.Record(7, "user", "阿辰", "你真笨", res, []braEvalEffect{{Key: "anger", Band: 2, Kind: "main", Before: 10, After: 11.5}}, 8.5)
	if b.Calls() != 1 {
		t.Fatalf("calls=%d", b.Calls())
	}
	raw, err := os.ReadFile(filepath.Join(dir, "entity", "state", "braineval.json"))
	if err != nil {
		t.Fatal(err)
	}
	var st braEvalState
	if err := json.Unmarshal(raw, &st); err != nil {
		t.Fatal(err)
	}
	if st.LastSeq != 7 || st.Shadow {
		t.Fatalf("state: %+v", st)
	}
	if seq, applied := b.AppliedState(); seq != 7 || applied["anger"] != 2 || len(applied) != 1 {
		t.Fatalf("applied state should contain only the primary emotion: seq=%d changes=%v", seq, applied)
	}
	logRaw, err := os.ReadFile(filepath.Join(dir, "entity", "state", "braineval.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(logRaw), "\n") != 1 {
		t.Fatalf("expected one log line, got %q", string(logRaw))
	}
}

func TestBraEvalEvaluateAgainstServer(t *testing.T) {
	var gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		if len(payload.Messages) > 1 {
			gotBody = payload.Messages[1].Content
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"mainEmotion\":\"anger\",\"mainBand\":2,\"reason\":-1,\"why\":\"被否定\",\"line\":\"他又这样说。\"}"}}],"usage":{"total_tokens":10}}`))
	}))
	defer srv.Close()
	cfg := KernelConfig{APIKey: "k", BaseURL: srv.URL + "/v1", Model: "m"}
	b := NewBraEval(t.TempDir())
	emo := map[string]float64{"anger": 10}
	res, err := b.Evaluate(context.Background(), cfg, "人格", emo, 5, []string{"[2026-12-15][10:00][BAB][对话][阿辰]：你真笨"}, []string{"[阿辰]：你真笨", "[我]：本喵才不笨。"}, "")
	if err != nil {
		t.Fatalf("evaluate: %v", err)
	}
	if res.MainEmotion != "anger" || res.MainBand != 2 || res.Reason != -1 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if !strings.Contains(gotBody, "你真笨") || !strings.Contains(gotBody, "人格") {
		t.Fatalf("request body missing material: %q", gotBody)
	}
}
