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

func TestParseBraEvalClampsAndDropsUnknown(t *testing.T) {
	raw := "```json\n" + `{"changes":{"anger":9,"joy":-2,"nope":3},"reason":7,"why":"被直接否定语气很硬很不客气","line":"你凭什么这样说我"}` + "\n```"
	res, err := ParseBraEval(raw)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if res.Changes["anger"] != 5 {
		t.Fatalf("anger should clamp to 5, got %d", res.Changes["anger"])
	}
	if res.Changes["joy"] != -4 {
		t.Fatalf("conflicting fall should be lifted to -4, got %d", res.Changes["joy"])
	}
	if _, ok := res.Changes["nope"]; ok {
		t.Fatal("unknown key must be dropped")
	}
	if res.Reason != 3 {
		t.Fatalf("reason should clamp to 3, got %d", res.Reason)
	}
	if len([]rune(res.Why)) > 20 {
		t.Fatalf("why too long: %q", res.Why)
	}
	// line 里有第二人称，整句丢弃。
	if res.Line != "" {
		t.Fatalf("line with 你 must be dropped, got %q", res.Line)
	}
}

// 同一轮既有上升又有下降时，下降项（冲突中被压的一方）至少 4 档；4/5 保留；
// 全是下降或全是上升时不触发冲突提升。
func TestParseBraEvalConflictDecreaseFloor(t *testing.T) {
	res, err := ParseBraEval(`{"changes":{"anxiety":-1,"joy":1,"love":1},"reason":0}`)
	if err != nil {
		t.Fatal(err)
	}
	if res.Changes["anxiety"] != -4 || res.Changes["joy"] != 1 || res.Changes["love"] != 1 {
		t.Fatalf("conflict changes = %v", res.Changes)
	}
	res, err = ParseBraEval(`{"changes":{"anxiety":-5,"joy":1}}`)
	if err != nil {
		t.Fatal(err)
	}
	if res.Changes["anxiety"] != -5 {
		t.Fatalf("strong fall must stay -5: %v", res.Changes)
	}
	res, err = ParseBraEval(`{"changes":{"anxiety":-1,"sadness":-2}}`)
	if err != nil {
		t.Fatal(err)
	}
	if res.Changes["anxiety"] != -1 || res.Changes["sadness"] != -2 {
		t.Fatalf("all-fall round must not trigger conflict floor: %v", res.Changes)
	}
	if !strings.Contains(braEvalSystem, "下降项给 4–5 档") {
		t.Fatal("brain-eval prompt lost conflict rule")
	}
}

func TestParseBraEvalCapsTotalBands(t *testing.T) {
	// 12 个情绪全给 5 档，总量只能留下 8。
	raw := `{"changes":{"joy":5,"love":5,"pride":5,"anger":5,"anxiety":5,"fear":5,"sadness":5,"shame":5,"disgust":5,"envy":5,"surprise":5,"confusion":5}}`
	res, err := ParseBraEval(raw)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	total := 0
	for _, v := range res.Changes {
		total += absInt(v)
	}
	if total > braEvalMaxBandTotal {
		t.Fatalf("total bands %d over cap %d", total, braEvalMaxBandTotal)
	}
	if len(res.Changes) == 0 {
		t.Fatal("expected some changes to survive")
	}
}

func TestParseBraEvalRejectsNoChange(t *testing.T) {
	if _, err := ParseBraEval(`{"changes":{},"reason":0}`); err == nil {
		t.Fatal("empty judgement should be an error")
	}
	if _, err := ParseBraEval("不是 JSON"); err == nil {
		t.Fatal("garbage should be an error")
	}
}

// 12-23 回归：提示词必须重新明确 changes/JSON 结构。之前简化把格式示例删了，
// deepseek-flash 自拟成 {"角色":…,"情绪倾向":{"joy":"上升"}}，changes 永远解析为空。
func TestBraEvalPromptRestoresOutputSchema(t *testing.T) {
	for _, want := range []string{
		`"changes"`, `{"changes":{"anger":2,"joy":-1}`, `"changes":{}`,
		"不要把情绪键放到顶层", "不要用中文键", "why 里说某个情绪",
		"下降项给 4–5 档", "没有情绪波动也必须输出完整对象",
	} {
		if !strings.Contains(braEvalSystem, want) {
			t.Fatalf("brain-eval prompt lost required schema text %q", want)
		}
	}
}

// 真实探针里模型自拟过 {"情绪倾向":{"joy":"上升"...},"理由":...}；没有 changes 时
// 要保守归一化，不能静默丢成空变化（但不能把“上升”当强档）。
func TestParseBraEvalFallbackInventedSchema(t *testing.T) {
	raw := `{"角色":"库容","判断":"符合人设","一致性":true,"情绪倾向":{"joy":"上升","love":"上升","pride":"上升","shame":"轻微上升"},"理由":"被夸后开心","内心话":"对方这一夸，我尾巴都翘起来了。"}`
	res, err := ParseBraEval(raw)
	if err != nil {
		t.Fatalf("fallback parse: %v", err)
	}
	if res.Changes["joy"] != 2 || res.Changes["love"] != 2 || res.Changes["pride"] != 2 || res.Changes["shame"] != 1 {
		t.Fatalf("qualitative fallback bands = %v", res.Changes)
	}
	if res.Why == "" || res.Line == "" {
		t.Fatalf("fallback why/line = %q / %q", res.Why, res.Line)
	}
	// 顶层英文键 + 升降冲突仍走原来的下限/上限规则。
	res, err = ParseBraEval(`{"joy":2,"anxiety":-1,"reason":1,"why":"被夸又发紧"}`)
	if err != nil {
		t.Fatalf("top-level fallback: %v", err)
	}
	if res.Changes["joy"] != 2 || res.Changes["anxiety"] != -4 || res.Reason != 1 {
		t.Fatalf("top-level fallback = %v reason=%d", res.Changes, res.Reason)
	}
	// changes 里写中文键也能对上内部英文键。
	res, err = ParseBraEval(`{"changes":{"快乐":2,"内疚":-1},"reason":0}`)
	if err != nil {
		t.Fatalf("chinese-key fallback: %v", err)
	}
	if res.Changes["joy"] != 2 || res.Changes["shame"] != -4 {
		t.Fatalf("chinese-key changes = %v", res.Changes)
	}
	// 方向词：轻微 1 档、明显 3 档。
	res, err = ParseBraEval(`{"changes":{"joy":"轻微上升"},"reason":0}`)
	if err != nil || res.Changes["joy"] != 1 {
		t.Fatalf("light up = %v err=%v", res.Changes, err)
	}
	res, err = ParseBraEval(`{"changes":{"anxiety":"明显下降"},"reason":0}`)
	if err != nil || res.Changes["anxiety"] != -3 {
		t.Fatalf("strong down = %v err=%v", res.Changes, err)
	}
}

func TestPreviewBandsIgnoresHabitAndKeepsState(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	before := e.state.Values["anger"]
	effects, _ := e.PreviewBands(map[string]int{"anger": 3}, 0)
	if len(effects) != 1 {
		t.Fatalf("want one effect, got %d", len(effects))
	}
	if effects[0].After <= effects[0].Before {
		t.Fatalf("anger should rise: %v -> %v", effects[0].Before, effects[0].After)
	}
	if e.state.Values["anger"] != before {
		t.Fatal("PreviewBands must not write state")
	}
	// 加一条很重的习惯记录，预览结果必须一模一样（不乘 habit）。
	e.state.Habit["anger:test"] = emotionHabit{Count: 10, Last: e.now().Unix()}
	again, _ := e.PreviewBands(map[string]int{"anger": 3}, 0)
	if again[0].After != effects[0].After || again[0].Before != effects[0].Before {
		t.Fatalf("habit leaked into preview: %+v vs %+v", effects[0], again[0])
	}
}

func TestApplyBandsNegativeDecreasesEmotion(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	before := e.state.Values["anxiety"]
	effects, _ := e.ApplyBands(map[string]int{"anxiety": -4}, 0)
	if len(effects) != 1 || effects[0].Band != -4 || effects[0].After >= effects[0].Before {
		t.Fatalf("negative band effect = %+v", effects)
	}
	// ApplyBands uses a 1.5s linear transition; wait past it and confirm the target.
	e.clock = func() time.Time { return time.Now().Add(2 * time.Second) }
	_ = e.StateView()
	if e.state.Values["anxiety"] >= before {
		t.Fatalf("negative band did not lower anxiety: %v -> %v", before, e.state.Values["anxiety"])
	}
}

// 真实循环里：进程打开评估、shadow 关闭时，模型的选档会真正写进情绪；
// 换算/过渡/上限都由代码完成，模型只给 changes。
func TestEvaluateRoundWritesEmotionWhenWired(t *testing.T) {
	k, _ := newToolTestKernel(t,
		chatTextResponse(`{"changes":{"joy":2},"reason":1,"why":"被夸奖"}`),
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
	k, _ := newToolTestKernel(t, chatTextResponse(`{"changes":{},"reason":1,"why":"主人主动搭话，问时间答清","line":"`+line+`"}`))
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
	// 真实智能体进程是 EnableBrainEval(true) 打开；配置 enabled 可能仍为 false。
	// appliedSeq/appliedChanges 必须与 Writing() 同口径，不能永远是 0。
	b.enabled = true
	res := braEvalResult{Changes: map[string]int{"anger": 2}, Reason: -1, Why: "被否定", Line: "他又这样说。"}
	b.Record(7, "user", "阿辰", "你真笨", res, []braEvalEffect{{Key: "anger", Band: 2, Before: 10, After: 11.5}}, 8.5)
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
	if seq, applied := b.AppliedState(); seq != 7 || applied["anger"] != 2 {
		t.Fatalf("applied state should follow process writing: seq=%d changes=%v", seq, applied)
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
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"changes\":{\"anger\":2},\"reason\":-1,\"why\":\"被否定\",\"line\":\"他又这样说。\"}"}}],"usage":{"total_tokens":10}}`))
	}))
	defer srv.Close()
	cfg := KernelConfig{APIKey: "k", BaseURL: srv.URL + "/v1", Model: "m"}
	b := NewBraEval(t.TempDir())
	emo := map[string]float64{"anger": 10}
	res, err := b.Evaluate(context.Background(), cfg, "人格", emo, 5, []string{"[2026-12-15][10:00][BAB][对话][阿辰]：你真笨"}, []string{"[阿辰]：你真笨", "[我]：本喵才不笨。"}, "")
	if err != nil {
		t.Fatalf("evaluate: %v", err)
	}
	if res.Changes["anger"] != 2 || res.Reason != -1 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if !strings.Contains(gotBody, "你真笨") || !strings.Contains(gotBody, "人格") {
		t.Fatalf("request body missing material: %q", gotBody)
	}
}

func TestPreviewBandsCapsRoundPoints(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	changes := map[string]int{}
	for _, k := range emotionKeys {
		changes[k] = 5
	}
	effects, _ := e.PreviewBands(changes, 5)
	if len(effects) == 0 {
		t.Fatal("expected effects")
	}
	var sum float64
	for _, ef := range effects {
		sum += math.Abs(ef.After - ef.Before)
	}
	if sum > 80.0001 {
		t.Fatalf("round points = %.1f, cap is 80", sum)
	}
}
