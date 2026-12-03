package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// 小脑情绪裁判（BrainEval）：读完一段对话，判断它让「我」的情绪往哪走。
//
// 它不写情绪状态，只给建议；第一阶段跑阴影模式——算出来、记下来、写一条
// 调试事件，但不改 state。这样能先看「模型判的和正则判的差多少」，再决定
// 要不要真的接线。
const (
	braEvalSchema        = 1
	braEvalMaxBandTotal  = 8 // 一轮里所有情绪档位绝对值之和的上限
	braEvalMaxReasonBand = 3 // 理智单轮最多三档
	braEvalTimeout       = 15 * time.Second
	braEvalPromptLine    = 600 // 人格只带前 600 字，控制 token
	braEvalHubLines      = 12  // 最近多少条信息统筹
)

// 档位到内部单位的换算（1 显示点 = 1000 内部单位）。
// 情绪：±150/±400/±800/±1500/±2500，档 5 约等于一句很重的话。
var braEvalBandUnits = map[int]float64{1: 150, 2: 400, 3: 800, 4: 1500, 5: 2500}

// 理智档位换成「点」：±0.5/±1/±2/±3/±5，再除以 100 变成 ApplyReason 的
// 输入单位（规则里的 0.44 就是这个单位）。
var braEvalReasonPoints = map[int]float64{1: 0.5, 2: 1, 3: 2, 4: 3, 5: 5}

const braEvalSystem = `你是一个情绪判断器，只为同一个角色服务。你不扮演角色，不写对话。
你收到的是：这个角色的人格节选、她现在的情绪读数、最近发生的事、以及一条要判断的话。
请判断：这句话（或这几句）让她哪些情绪往哪走、走多少，以及理智往哪走。

规则：
- 只判断「被影响」的方向和强度，不重设绝对值；没波动就输出空的 changes。
- 情绪只能用这 12 个键：快乐 joy、爱意 love、自豪 pride、愤怒 anger、焦虑 anxiety、恐惧 fear、悲伤 sadness、内疚 shame、厌恶 disgust、嫉妒 envy、惊讶 surprise、困惑 confusion。
- 每个键给整数档 1–5（正数=升高，负数=降低）：1 轻微、2 明显、3 较强、4 强烈、5 剧烈。
- 一轮里所有情绪档位的绝对值加起来不超过 8；只有真正在意的事才给 4–5 档。
- 理智 reason 给整数 −3…+3（负数=更乱、更正数=更稳）。
- why 写一句不超过 20 字的理由，只给开发者看。
- line 可选：只有她会有明显的自我感受时才写一句不超过 40 字的第一人称内心话；称呼对方用「对方」，不要出现「你/您/她/他/TA」，不要出现数字。
- 只输出一个 JSON 对象，不要标题、不要解释、不要代码块之外的字。

输出格式：
{"changes":{"anger":2},"reason":-1,"why":"被直接否定","line":"他又这样说，我不太想接话。"}`

type braEvalResult struct {
	Changes map[string]int `json:"changes"`
	Reason  int            `json:"reason"`
	Why     string         `json:"why"`
	Line    string         `json:"line"`
}

type braEvalState struct {
	Schema   int            `json:"schema"`
	Shadow   bool           `json:"shadow"`
	LastSeq  int64          `json:"lastSeq"`
	Calls    int            `json:"calls"`
	Failures int            `json:"failures"`
	At       string         `json:"at,omitempty"`
	Last     map[string]any `json:"last,omitempty"`
}

// braEvalEffect 是「如果真接线会发生什么」的预览，阴影模式下只记录。
type braEvalEffect struct {
	Key    string  `json:"key"`
	Band   int     `json:"band"`
	Before float64 `json:"beforeDisplay"`
	After  float64 `json:"afterDisplay"`
}

// BraEval 是情绪裁判的账本：状态落在 entity/state/braineval.json，
// 每次判断追加一行到 entity/state/braineval.jsonl。
type BraEval struct {
	dir     string
	mu      sync.Mutex
	state   braEvalState
	enabled bool
}

// EnableBrainEval 只由真正的智能体进程打开；测试与 CLI 预览默认关闭，
// 免得后台判断污染测试里那些计数的假模型。
func (k *Kernel) EnableBrainEval(on bool) {
	if k.brainEval == nil {
		return
	}
	k.brainEval.mu.Lock()
	k.brainEval.enabled = on
	k.brainEval.mu.Unlock()
}

func (b *BraEval) Enabled() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.enabled
}

func NewBraEval(agentDir string) *BraEval {
	b := &BraEval{dir: agentDir, state: braEvalState{Schema: braEvalSchema, Shadow: true}}
	b.load()
	return b
}

func (b *BraEval) statePath() string {
	return filepath.Join(b.dir, "entity", "state", "braineval.json")
}

func (b *BraEval) logPath() string {
	return filepath.Join(b.dir, "entity", "state", "braineval.jsonl")
}

func (b *BraEval) load() {
	raw, err := os.ReadFile(b.statePath())
	if err != nil {
		return
	}
	var st braEvalState
	if json.Unmarshal(raw, &st) != nil {
		return
	}
	if st.Schema == 0 {
		st.Schema = braEvalSchema
	}
	b.state = st
}

func (b *BraEval) saveLocked() error {
	if err := os.MkdirAll(filepath.Dir(b.statePath()), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(b.state, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(b.statePath(), append(raw, '\n'), 0o644)
}

func (b *BraEval) Shadow() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.state.Shadow
}

func (b *BraEval) Calls() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.state.Calls
}

// ParseBraEval 容错地读模型输出：允许 ```json 围栏、前后杂字，只取第一个
// { 到最后一个 }。未知情绪键、越界档位、超总量的档位都会被裁掉。
func ParseBraEval(raw string) (braEvalResult, error) {
	out := braEvalResult{Changes: map[string]int{}}
	s := strings.TrimSpace(raw)
	if i := strings.Index(s, "{"); i >= 0 {
		if j := strings.LastIndex(s, "}"); j > i {
			s = s[i : j+1]
		}
	}
	var parsed struct {
		Changes map[string]int `json:"changes"`
		Reason  int            `json:"reason"`
		Why     string         `json:"why"`
		Line    string         `json:"line"`
	}
	if err := json.Unmarshal([]byte(s), &parsed); err != nil {
		return out, fmt.Errorf("判断结果不是 JSON: %w", err)
	}
	total := 0
	for _, key := range emotionKeys {
		band, ok := parsed.Changes[key]
		if !ok {
			continue
		}
		if band > 5 {
			band = 5
		}
		if band < -5 {
			band = -5
		}
		if band == 0 {
			continue
		}
		if total+absInt(band) > braEvalMaxBandTotal {
			// 超出总量时只保留前面能放下的部分，不按比例缩放，
			// 免得把「很强」改写成「中等」。
			continue
		}
		total += absInt(band)
		out.Changes[key] = band
	}
	out.Reason = clampInt(parsed.Reason, -braEvalMaxReasonBand, braEvalMaxReasonBand)
	out.Why = trimRunes(strings.TrimSpace(parsed.Why), 20)
	line := sanitizeReflection(parsed.Line)
	out.Line = trimRunes(line, 40)
	if len(out.Changes) == 0 && out.Reason == 0 && out.Line == "" {
		return out, errors.New("判断结果没有任何变化")
	}
	return out, nil
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func (b *BraEval) buildInput(persona string, emo map[string]float64, reason float64, hub []string, speaker, text, lastLine string) string {
	var sb strings.Builder
	sb.WriteString("【她是谁（节选）】\n")
	sb.WriteString(trimRunes(strings.TrimSpace(persona), braEvalPromptLine))
	sb.WriteString("\n\n【她现在的情绪（显示点）】\n")
	keys := append([]string(nil), emotionKeys...)
	sort.Strings(keys)
	for _, k := range keys {
		sb.WriteString(fmt.Sprintf("%s %s %.1f\n", k, emotionNames[k], emo[k]))
	}
	sb.WriteString(fmt.Sprintf("reason 理智 %.1f\n", reason))
	if len(hub) > 0 {
		sb.WriteString("\n【最近发生（信息统筹，旧→新）】\n")
		for _, line := range hub {
			sb.WriteString(line)
			sb.WriteString("\n")
		}
	}
	if strings.TrimSpace(lastLine) != "" {
		sb.WriteString("\n【她上一句内心话（只作参考，别顺着它继续放大）】\n")
		sb.WriteString(trimRunes(lastLine, 60))
		sb.WriteString("\n")
	}
	sb.WriteString("\n【要判断的这一句】\n")
	sb.WriteString("说话人：" + speaker + "\n")
	sb.WriteString("原文：" + strings.TrimSpace(text) + "\n")
	sb.WriteString("\n只输出 JSON。\n")
	return sb.String()
}

// Evaluate 调一次模型并解析。失败时返回错误，调用方决定要不要记账。
func (b *BraEval) Evaluate(ctx context.Context, cfg KernelConfig, persona string, emo map[string]float64, reason float64, hub []string, speaker, text, lastLine string) (braEvalResult, error) {
	model := strings.TrimSpace(cfg.SmallModel)
	if model == "" {
		model = cfg.Model
	}
	raw, _, err := callSmallModel(ctx, cfg, model, braEvalSystem, b.buildInput(persona, emo, reason, hub, speaker, text, lastLine))
	if err != nil {
		return braEvalResult{}, err
	}
	return ParseBraEval(raw)
}

// Record 记一次判断（阴影模式只写账本与 jsonl，不动情绪）。
func (b *BraEval) Record(seq int64, kind, speaker, text string, res braEvalResult, effects []braEvalEffect, reasonAfter float64) {
	now := time.Now()
	b.mu.Lock()
	b.state.Calls++
	b.state.LastSeq = seq
	b.state.At = now.Format(time.RFC3339)
	b.state.Last = map[string]any{
		"kind": kind, "speaker": speaker, "text": trimRunes(text, 80),
		"changes": res.Changes, "reason": res.Reason, "why": res.Why,
		"line": res.Line, "reasonAfter": reasonAfter, "effects": effects,
		"shadow": b.state.Shadow,
	}
	_ = b.saveLocked()
	b.mu.Unlock()

	rec := map[string]any{
		"at": now.Format(time.RFC3339), "seq": seq, "kind": kind, "speaker": speaker,
		"text": trimRunes(text, 120), "changes": res.Changes, "reason": res.Reason,
		"why": res.Why, "line": res.Line, "effects": effects,
		"reasonAfter": reasonAfter, "shadow": b.Shadow(),
	}
	raw, _ := json.Marshal(rec)
	if err := os.MkdirAll(filepath.Dir(b.logPath()), 0o755); err != nil {
		return
	}
	f, err := os.OpenFile(b.logPath(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	_, _ = f.Write(append(raw, '\n'))
	_ = f.Close()
}

// Fail 记一次失败，避免同一原因反复刷屏；失败不会影响聊天。
func (b *BraEval) Fail(err error) {
	b.mu.Lock()
	b.state.Failures++
	b.state.At = time.Now().Format(time.RFC3339)
	_ = b.saveLocked()
	b.mu.Unlock()
	_ = err
}

// ---- 情绪引擎侧：只预览，不写入 ----

// DisplaySnapshot 返回当前 12 情绪的显示点与理智，供裁判阅读。
func (e *EmotionEngine) DisplaySnapshot() (map[string]float64, float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(e.now())
	out := make(map[string]float64, len(emotionKeys))
	for _, k := range emotionKeys {
		out[k] = math.Round(fromEmotionUnit(k, e.state.Values[k])*10) / 10
	}
	return out, math.Round(e.state.Reason*10) / 10
}

// PreviewBands 把档位换成「如果接线会变成多少」，返回每个情绪的前后读数。
// 乘灵敏度与理智增益（人格差异），不乘习惯衰减（否则模型判 5 档会被 0.2 吃掉）。
func (e *EmotionEngine) PreviewBands(changes map[string]int, reasonBand int) ([]braEvalEffect, float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(e.now())
	effects := make([]braEvalEffect, 0, len(changes))
	keys := make([]string, 0, len(changes))
	for k := range changes {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, key := range keys {
		band := changes[key]
		if band == 0 {
			continue
		}
		sign := 1
		if band < 0 {
			sign = -1
			band = -band
		}
		if band > 5 {
			band = 5
		}
		unit := braEvalBandUnits[band]
		if unit == 0 {
			continue
		}
		before := e.state.Values[key]
		if before == 0 && key != "" {
			if _, ok := e.state.Values[key]; !ok {
				continue
			}
		}
		eff := float64(sign) * unit * e.sensitivity(key) * e.reasonGainFactor()
		after := clamp(before+eff, emotionUnitMin, emotionUnitMax)
		effects = append(effects, braEvalEffect{
			Key:    key,
			Band:   sign * band,
			Before: math.Round(fromEmotionUnit(key, before)*10) / 10,
			After:  math.Round(fromEmotionUnit(key, after)*10) / 10,
		})
	}
	reasonAfter := e.state.Reason
	if reasonBand != 0 {
		points := braEvalReasonPoints[absInt(reasonBand)]
		if reasonBand < 0 {
			points = -points
		}
		reasonAfter = clamp(e.state.Reason+points, reasonMin, reasonMax)
	}
	return effects, math.Round(reasonAfter*10) / 10
}

// ---- Kernel 侧：投递、去旧、记账 ----

// hubLinesForEval 取最近若干条 agent 可见的信息统筹行，渲染成带标签的原文。
func (k *Kernel) hubLinesForEval(n int) []string {
	if k.hub == nil {
		return nil
	}
	events := k.hub.RecentSince(n*2, time.Now().Add(-6*time.Hour))
	out := make([]string, 0, n)
	for _, e := range events {
		if e.Visibility == VisibilityDebug {
			continue
		}
		out = append(out, e.LineWith(k.agent))
	}
	if len(out) > n {
		out = out[len(out)-n:]
	}
	return out
}

// queueBrainEval 在后台跑一次判断；失败不影响聊天，也不会阻塞回合。
func (k *Kernel) queueBrainEval(kind, speaker, text string) {
	if k.brainEval == nil || !k.brainEval.Enabled() || strings.TrimSpace(text) == "" {
		return
	}
	cfg := k.config
	if strings.TrimSpace(cfg.APIKey) == "" {
		return
	}
	seq := k.hub.LastSeq()
	if seq <= 0 {
		return
	}
	persona := k.system
	emo, reason := k.emotion.DisplaySnapshot()
	hub := k.hubLinesForEval(braEvalHubLines)
	last := k.lastBrainEvalLine()
	k.mu.Lock()
	k.beLatest = seq
	k.mu.Unlock()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), braEvalTimeout)
		defer cancel()
		res, err := k.brainEval.Evaluate(ctx, cfg, persona, emo, reason, hub, speaker, text, last)
		if err != nil {
			k.brainEval.Fail(err)
			return
		}
		k.mu.Lock()
		stale := k.beLatest != seq
		k.mu.Unlock()
		if stale {
			return
		}
		effects, reasonAfter := k.emotion.PreviewBands(res.Changes, res.Reason)
		k.brainEval.Record(seq, kind, speaker, text, res, effects, reasonAfter)
		if line := braEvalDebugLine(res, effects, reasonAfter); line != "" {
			k.record(HubEvent{
				At: time.Now().Format("2006-01-02 15:04"), Function: FuncDebug, Actor: ActorAgent,
				Text: line, Knowledge: KnowledgeInteroception, Importance: 1,
				Visibility: VisibilityDebug, Memory: MemorySkip, Source: "braineval",
			})
		}
	}()
}

// lastBrainEvalLine 取上一次判断写的内心话（只用于防自激，读不到就空）。
func (k *Kernel) lastBrainEvalLine() string {
	if k.brainEval == nil {
		return ""
	}
	k.brainEval.mu.Lock()
	defer k.brainEval.mu.Unlock()
	if k.brainEval.state.Last == nil {
		return ""
	}
	s, _ := k.brainEval.state.Last["line"].(string)
	return s
}

// braEvalDebugLine 把判断压成一行调试事件：只列实际会变的项。
func braEvalDebugLine(res braEvalResult, effects []braEvalEffect, reasonAfter float64) string {
	parts := make([]string, 0, len(effects)+1)
	for _, ef := range effects {
		parts = append(parts, fmt.Sprintf("%s %.1f→%.1f", emotionNames[ef.Key], ef.Before, ef.After))
	}
	if res.Reason != 0 {
		parts = append(parts, fmt.Sprintf("理智→%.1f", reasonAfter))
	}
	if len(parts) == 0 {
		return ""
	}
	line := "小脑判断：" + strings.Join(parts, "、")
	if res.Why != "" {
		line += "（" + res.Why + "）"
	}
	return line
}
