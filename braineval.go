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
	"strconv"
	"strings"
	"sync"
	"time"
)

// 小脑情绪裁判（BrainEval）：读完一段对话，判断它让「我」的情绪往哪走。
//
// 它只选方向和档位，数值换算、合计上限与生效由代码完成；默认接线写入情绪。
// shadow 仍可显式打开，只做预览与记录，不改 state。
const (
	braEvalSchema          = 2
	braEvalMaxMainBand     = 5
	braEvalMaxReasonBand   = 3 // 理智单轮最多三档
	braEvalMaxReasonPoints = 20
	braEvalTimeout         = 15 * time.Second
	braEvalRoundGap        = 30 * time.Minute
	braEvalPromptLine      = 600 // 人格只带前 600 字，控制 token
	braEvalHubLines        = 12  // 最近多少条信息统筹
)

// 主情绪档位到内部单位的换算。模型只选档；关系投射、理智曲线和上限
// 全部由代码计算。
var braEvalBandUnits = map[int]float64{1: 100, 2: 500, 3: 900, 4: 1800, 5: 2700}

// 理智档位换成「点」：±2/±4/±6/±8/±10，再乘人格的理智灵敏度。
var braEvalReasonPoints = map[int]float64{1: 2, 2: 4, 3: 6, 4: 8, 5: 10}

const braEvalSystem = `你是情绪判断器。只判断这一轮对话激起了哪个主情绪、理智往哪走；不扮演角色，不写对话，不计算数值，也不要列其他情绪的变化。

主情绪只能从这 12 个英文键里选一个（键名必须原样用英文）：
joy 快乐、love 爱意、pride 自豪、anger 愤怒、anxiety 焦虑、fear 恐惧、sadness 悲伤、shame 内疚、disgust 厌恶、envy 嫉妒、surprise 惊讶、confusion 困惑。
主情绪只表示本轮被激起、升高的主要情绪，不填下降的情绪。其他情绪会被系统按关系图自动推动或压制，这不是你要计算的事。
mainBand 是 1…5 的整数：1 轻微，2–3 常规，4–5 强烈。没有明显情绪被激起时 mainEmotion 填空字符串 ""、mainBand 填 0；不要编造一个主情绪。

输出必须严格是这个 JSON 结构（不要加 changes 或别的情绪键）：
{"mainEmotion":"anger","mainBand":3,"reason":-1,"why":"被直接否定","line":"对方又这样说，我不太想接话。","reflect":false}

- mainEmotion：只能填一个上面的英文键，或空字符串 ""。
- mainBand：1…5 的整数；mainEmotion 为空时填 0。
- reason：理智只填一个整数档，-3…+3，负数=更乱，正数=更稳；不动填 0。
- why：不超过 20 字的理由，只给开发者看。
- line：可选；有明显自我感受时写一句不超过 40 字的第一人称内心话。用「对方」，不要出现你/您/她/他/TA，不要数字。
- reflect：只有本轮最后一次是智能体说、且已经 2 分钟没人回时才写 true，否则 false。

只输出一个 JSON 对象，不要 Markdown 代码块、标题和解释。没有任何变化时也必须输出完整对象：mainEmotion 为空、mainBand 为 0、reason 为 0。`

type braEvalResult struct {
	MainEmotion string `json:"mainEmotion,omitempty"`
	MainBand    int    `json:"mainBand,omitempty"`
	Reason      int    `json:"reason"`
	Why         string `json:"why"`
	Line        string `json:"line"`
	Reflect     bool   `json:"reflect"`
}

type braEvalSummary struct {
	Total int     `json:"total"`
	Peak  float64 `json:"peak"`
	At    string  `json:"at,omitempty"`
}

type braEvalState struct {
	Schema         int              `json:"schema"`
	Shadow         bool             `json:"shadow"`
	LastSeq        int64            `json:"lastSeq"`
	AppliedSeq     int64            `json:"appliedSeq"`
	AppliedChanges map[string]int   `json:"appliedChanges,omitempty"`
	Calls          int              `json:"calls"`
	Failures       int              `json:"failures"`
	At             string           `json:"at,omitempty"`
	Last           map[string]any   `json:"last,omitempty"`
	Recent         []braEvalSummary `json:"recent,omitempty"`
}

// braEvalEffect 是「如果真接线会发生什么」的预览，阴影模式下只记录。
type braEvalEffect struct {
	Key    string  `json:"key"`
	Band   int     `json:"band"`
	Kind   string  `json:"kind,omitempty"` // main | push | suppress
	Before float64 `json:"beforeDisplay"`
	After  float64 `json:"afterDisplay"`
}

// BraEval 是情绪裁判的账本：状态落在 entity/state/braineval.json，
// 每次判断追加一行到 entity/state/braineval.jsonl。
type BraEval struct {
	dir      string
	mu       sync.Mutex
	state    braEvalState
	enabled  bool
	settings mindConfig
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
	return b.enabled || b.settings.Enabled
}

// Shadow 为 true 时评估只算不写；现在默认 false（接线）。
func (b *BraEval) Shadow() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.settings.Shadow
}

// Writing 表示这一轮的评估结果会真的写进情绪：
// 智能体进程由 EnableBrainEval(true) 打开（或配置 enabled=true），且 shadow=false。
func (b *BraEval) Writing() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return (b.enabled || b.settings.Enabled) && !b.settings.Shadow
}

// DebugView is a read-only snapshot for the emotion debug card.
func (b *BraEval) DebugView() map[string]any {
	b.mu.Lock()
	defer b.mu.Unlock()
	last := b.state.Last
	if last != nil {
		cp := make(map[string]any, len(last))
		for k, v := range last {
			cp[k] = v
		}
		last = cp
	}
	return map[string]any{
		"enabled":        b.enabled || b.settings.Enabled,
		"shadow":         b.settings.Shadow,
		"writing":        (b.enabled || b.settings.Enabled) && !b.settings.Shadow,
		"processEnabled": b.enabled,
		"calls":          b.state.Calls,
		"failures":       b.state.Failures,
		"at":             b.state.At,
		"last":           last,
	}
}

// SetSettings 供测试与将来的设置页调用；改完立刻落盘。
func (b *BraEval) SetSettings(cfg mindConfig) {
	b.mu.Lock()
	b.settings = cfg
	b.mu.Unlock()
	_ = saveMindConfig(b.dir, cfg)
}

func NewBraEval(agentDir string) *BraEval {
	b := &BraEval{dir: agentDir, state: braEvalState{Schema: braEvalSchema, Shadow: true}}
	b.settings = loadMindConfig(agentDir)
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

func (b *BraEval) Calls() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.state.Calls
}

// canonicalEmotionKey 接受英文键或提示词里的中文名，统一成内部英文键。
func canonicalEmotionKey(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	lower := strings.ToLower(s)
	for _, k := range emotionKeys {
		if lower == k || s == emotionNames[k] {
			return k
		}
	}
	return ""
}

// parseIntRaw 读单纯数字/数字字符串（reason 用；不接受“上升/下降”这类词）。
func parseIntRaw(raw json.RawMessage) (int, bool) {
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return 0, false
	}
	switch t := v.(type) {
	case float64:
		return int(math.Round(t)), true
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(t))
		if err != nil {
			return 0, false
		}
		return n, true
	default:
		return 0, false
	}
}

func rawStringField(root map[string]json.RawMessage, names ...string) string {
	for _, name := range names {
		raw, ok := root[name]
		if !ok {
			continue
		}
		var s string
		if json.Unmarshal(raw, &s) == nil {
			return s
		}
	}
	return ""
}

func rawBoolField(root map[string]json.RawMessage, names ...string) bool {
	for _, name := range names {
		raw, ok := root[name]
		if !ok {
			continue
		}
		var b bool
		if json.Unmarshal(raw, &b) == nil {
			return b
		}
	}
	return false
}

func rawField(root map[string]json.RawMessage, names ...string) (json.RawMessage, bool) {
	for _, name := range names {
		if raw, ok := root[name]; ok {
			return raw, true
		}
	}
	return nil, false
}

// ParseBraEval 读新契约：一个主情绪 + 一个档位 + 一个理智档。
// 允许 ```json 围栏和前后杂字；不把旧 changes 多情绪映射偷偷当新结果。
func ParseBraEval(raw string) (braEvalResult, error) {
	out := braEvalResult{}
	s := strings.TrimSpace(raw)
	if i := strings.Index(s, "{"); i >= 0 {
		if j := strings.LastIndex(s, "}"); j > i {
			s = s[i : j+1]
		}
	}
	var root map[string]json.RawMessage
	if err := json.Unmarshal([]byte(s), &root); err != nil {
		return out, fmt.Errorf("判断结果不是 JSON: %w", err)
	}
	if _, legacy := root["changes"]; legacy {
		return out, errors.New("旧 changes 多情绪映射已停用，请只填一个 mainEmotion")
	}
	mainRaw := strings.TrimSpace(rawStringField(root, "mainEmotion", "main_emotion", "主情绪"))
	lowerMain := strings.ToLower(mainRaw)
	noMain := mainRaw == "" || lowerMain == "none" || lowerMain == "null" || mainRaw == "无" || mainRaw == "没有" || mainRaw == "无变化"
	if !noMain {
		key := canonicalEmotionKey(mainRaw)
		if key == "" {
			return out, fmt.Errorf("主情绪不是有效的 12 情绪键: %q", mainRaw)
		}
		out.MainEmotion = key
		bandRaw, ok := rawField(root, "mainBand", "main_band", "主情绪档位", "band")
		if !ok {
			return out, errors.New("有主情绪但缺少 mainBand")
		}
		band, ok := parseIntRaw(bandRaw)
		if !ok || band <= 0 {
			return out, errors.New("mainBand 必须是 1…5 的正整数")
		}
		out.MainBand = clampInt(band, 1, braEvalMaxMainBand)
	}
	if n, ok := parseIntRaw(root["reason"]); ok {
		out.Reason = clampInt(n, -braEvalMaxReasonBand, braEvalMaxReasonBand)
	}
	out.Why = trimRunes(strings.TrimSpace(rawStringField(root, "why", "理由")), 20)
	line := sanitizeReflection(rawStringField(root, "line", "内心话"))
	out.Line = trimRunes(line, 40)
	out.Reflect = rawBoolField(root, "reflect", "反思")
	if out.MainEmotion == "" && out.Reason == 0 && out.Line == "" && !out.Reflect {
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

func (b *BraEval) buildInput(persona string, emo map[string]float64, reason float64, hub []string, round []string, lastLine string) string {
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
	sb.WriteString("\n【这一轮要判断的对话（旧→新）】\n")
	for _, line := range round {
		sb.WriteString(strings.TrimSpace(line))
		sb.WriteString("\n")
	}
	sb.WriteString("\n只输出 JSON。\n")
	return sb.String()
}

// Evaluate 调一次模型并解析。失败时返回错误，调用方决定要不要记账。
func (b *BraEval) Evaluate(ctx context.Context, cfg KernelConfig, persona string, emo map[string]float64, reason float64, hub []string, round []string, lastLine string) (braEvalResult, error) {
	model := strings.TrimSpace(cfg.SmallModel)
	if model == "" {
		model = cfg.Model
	}
	raw, _, err := callSmallModel(ctx, cfg, model, braEvalSystem, b.buildInput(persona, emo, reason, hub, round, lastLine))
	if err != nil {
		return braEvalResult{}, err
	}
	return ParseBraEval(raw)
}

// Record 记一次判断（阴影模式只写账本与 jsonl，不动情绪）。
func (b *BraEval) Record(seq int64, kind, speaker, text string, res braEvalResult, effects []braEvalEffect, reasonAfter float64) {
	now := time.Now()
	b.mu.Lock()
	b.state.Shadow = b.settings.Shadow
	b.state.Calls++
	b.state.LastSeq = seq
	b.state.At = now.Format(time.RFC3339)
	total := res.MainBand
	peak := 0.0
	for _, ef := range effects {
		if ef.After > peak {
			peak = ef.After
		}
	}
	primary := primaryChanges(res)
	b.state.Recent = append(b.state.Recent, braEvalSummary{Total: total, Peak: peak, At: now.Format(time.RFC3339)})
	if len(b.state.Recent) > 6 {
		b.state.Recent = b.state.Recent[len(b.state.Recent)-6:]
	}
	b.state.Last = map[string]any{
		"kind": kind, "speaker": speaker, "text": trimRunes(text, 80),
		"mainEmotion": res.MainEmotion, "mainBand": res.MainBand,
		"changes": primary, "reason": res.Reason, "why": res.Why,
		"line": res.Line, "reasonAfter": reasonAfter, "effects": effects,
		"shadow": b.settings.Shadow,
	}
	// 与实际写入路径 Writing() 保持同一条件：真实智能体进程由 EnableBrainEval(true)
	// 打开，settings.Enabled 可能仍是 false；以前这里只认配置，导致 appliedSeq 永远 0。
	if (b.enabled || b.settings.Enabled) && !b.settings.Shadow {
		b.state.AppliedSeq = seq
		b.state.AppliedChanges = primary
	}
	_ = b.saveLocked()
	b.mu.Unlock()

	rec := map[string]any{
		"at": now.Format(time.RFC3339), "seq": seq, "kind": kind, "speaker": speaker,
		"text":        trimRunes(text, 120),
		"mainEmotion": res.MainEmotion, "mainBand": res.MainBand,
		"changes": primary, "reason": res.Reason,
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

// AppliedState returns the most recent brain-evaluated changes that were
// actually written to emotions, plus a monotonically increasing sequence.
// Shadow/preview rounds never update it.
func (b *BraEval) AppliedState() (int64, map[string]int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	cp := make(map[string]int, len(b.state.AppliedChanges))
	for k, v := range b.state.AppliedChanges {
		cp[k] = v
	}
	return b.state.AppliedSeq, cp
}

// recentSummaries 返回最近几轮的强度摘要（锁内拷贝）。
func (b *BraEval) recentSummaries() []braEvalSummary {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]braEvalSummary, len(b.state.Recent))
	copy(out, b.state.Recent)
	return out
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

type braEvalPlanItem struct {
	key    string
	kind   string
	band   int
	before float64
	after  float64
	sp     emotionSplit
}

func (e *EmotionEngine) reasonBandPointsLocked(reasonBand int) float64 {
	if reasonBand == 0 {
		return 0
	}
	band := absInt(reasonBand)
	if band > 5 {
		band = 5
	}
	points := braEvalReasonPoints[band] * e.sensitivity("reason")
	if points > braEvalMaxReasonPoints {
		points = braEvalMaxReasonPoints
	}
	if reasonBand < 0 {
		points = -points
	}
	return points
}

func (e *EmotionEngine) reasonBandAppliedLocked(reasonBand int) float64 {
	return clamp(e.state.Reason+attenuateReasonOutward(e.state.Reason, e.reasonBandPointsLocked(reasonBand)), reasonMin, reasonMax)
}

// planMainBandsLocked 是预览与真实写入共用的唯一算账处：先算主情绪直接
// 变化 D，再按关系图一次性派生其他情绪，不递归传播。
func (e *EmotionEngine) planMainBandsLocked(main string, band int, reasonBand int) ([]braEvalPlanItem, float64) {
	plan := make([]braEvalPlanItem, 0, len(emotionKeys))
	if band > braEvalMaxMainBand {
		band = braEvalMaxMainBand
	}
	before, ok := e.state.Values[main]
	if main == "" || !ok || band <= 0 {
		return plan, e.reasonBandAppliedLocked(reasonBand)
	}
	unit := braEvalBandUnits[band]
	if unit <= 0 {
		return plan, e.reasonBandAppliedLocked(reasonBand)
	}
	// 主情绪保留原有直接换算：档位值 × 理智因子 × 性格/既有增益，封顶 2.5。
	gain := math.Min(2.5, e.sensitivity(main)*e.reasonGainFactor())
	sp := e.splitEmotionLocked(main, unit*gain)
	afterMain := clamp(before+sp.visible+sp.release, emotionUnitMin, emotionUnitMax)
	deltaMain := afterMain - before
	plan = append(plan, braEvalPlanItem{
		key: main, kind: "main", band: band, before: before, after: afterMain, sp: sp,
	})
	rule, hasRule := emotionProjectionRules[main]
	if !hasRule || deltaMain <= 0 {
		return plan, e.reasonBandAppliedLocked(reasonBand)
	}

	addDerived := func(links []emotionProjectionLink, push bool) {
		for _, link := range links {
			if link.Target == main {
				continue
			}
			v, ok := e.state.Values[link.Target]
			if !ok {
				continue
			}
			// 只用目标已有人格的 delta 一次；六基质/习惯/二次理智不参与投射量。
			raw := emotionProjectionAmount(link.Weight, e.profileStrength(link.Target), deltaMain)
			if raw <= 0 {
				continue
			}
			if push {
				room := math.Max(0, afterMain-v)
				grant := math.Min(raw, math.Min(deltaMain, room))
				if grant <= 1e-9 {
					continue
				}
				after := clamp(v+grant, emotionUnitMin, emotionUnitMax)
				plan = append(plan, braEvalPlanItem{
					key: link.Target, kind: "push", before: v, after: after,
					sp: emotionSplit{raw: grant, visible: grant, loadAfter: e.state.Load[link.Target], activation: e.state.Activation[link.Target]},
				})
				continue
			}
			loss := math.Min(raw, v)
			if loss <= 1e-9 {
				continue
			}
			after := clamp(v-loss, emotionUnitMin, emotionUnitMax)
			plan = append(plan, braEvalPlanItem{
				key: link.Target, kind: "suppress", before: v, after: after,
				sp: emotionSplit{raw: -loss, visible: -loss, loadAfter: e.state.Load[link.Target], activation: e.state.Activation[link.Target]},
			})
		}
	}
	addDerived(rule.Push, true)
	addDerived(rule.Suppress, false)
	return plan, e.reasonBandAppliedLocked(reasonBand)
}

func braEvalEffectsFromPlan(plan []braEvalPlanItem) []braEvalEffect {
	effects := make([]braEvalEffect, 0, len(plan))
	for _, it := range plan {
		effects = append(effects, braEvalEffect{
			Key: it.key, Band: it.band, Kind: it.kind,
			Before: math.Round(fromEmotionUnit(it.key, it.before)*10) / 10,
			After:  math.Round(fromEmotionUnit(it.key, it.after)*10) / 10,
		})
	}
	return effects
}

// PreviewMainBands 返回「若真接线会变成多少」，不改状态、不产生提示。
func (e *EmotionEngine) PreviewMainBands(main string, band, reasonBand int) ([]braEvalEffect, float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(e.now())
	plan, reasonAfter := e.planMainBandsLocked(main, band, reasonBand)
	return braEvalEffectsFromPlan(plan), math.Round(reasonAfter*10) / 10
}

// ApplyMainBands 把脑模型选中的唯一主情绪档位与理智档真正写进状态。
// 先写主情绪，再把同一份派生计划一次性写入；派生目标不二次投射。
func (e *EmotionEngine) ApplyMainBands(main string, band, reasonBand int) ([]braEvalEffect, float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	now := e.now()
	e.decayLocked(now)
	plan, _ := e.planMainBandsLocked(main, band, reasonBand)
	reasonBefore := e.state.Reason
	items := make([]emotionChangeItem, 0, len(plan))
	overrides := make(map[string]float64, len(plan))
	for _, it := range plan {
		items = append(items, newEmotionChangeItem(it.key, it.kind, it.before, it.after))
		overrides[it.key] = it.after
		if e.transitions == nil {
			e.transitions = map[string]emotionTransition{}
		}
		e.transitions[it.key] = emotionTransition{
			from: it.before, to: it.after, start: now, duration: braEvalEmotionTransitionDuration,
		}
		if it.kind == "main" {
			e.state.Load[it.key] = it.sp.loadAfter
			if it.sp.activation > e.state.Activation[it.key] {
				e.state.Activation[it.key] = it.sp.activation
			}
			_ = e.appendEventLocked(it.key, (it.after-it.before)/emotionUnit, "小脑判断", "braineval", now, it.sp)
			continue
		}
		_ = e.appendEventLocked(it.key, (it.after-it.before)/emotionUnit, "情绪投射", "projection:"+main, now, it.sp)
	}
	if reasonBand != 0 {
		e.applyReasonProposedLocked(e.reasonBandPointsLocked(reasonBand))
	}
	if len(items) > 0 || math.Abs(e.state.Reason-reasonBefore) > 1e-9 {
		e.recordChangeGroupLocked(now, "braineval", "小脑判断", main, reasonBefore, e.state.Reason, items)
		e.sampleChangeLocked(now, overrides)
	}
	if err := e.saveLocked(); err != nil {
		fmt.Printf("mind: save emotion: %v\n", err)
	}
	return braEvalEffectsFromPlan(plan), math.Round(e.state.Reason*10) / 10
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

// noteBrainRound 把「收到的那句话」攒起来。一轮是两次「收到→回复」，
// 所以这里只记进来的一半，等 finishBrainRound 配对；半轮超过 30 分钟丢弃。
func (k *Kernel) noteBrainRound(text string) {
	if k.brainEval == nil || !k.brainEval.Enabled() || strings.TrimSpace(text) == "" {
		return
	}
	line := "[" + slotLabel(k.agent, ActorUser) + "]：" + strings.TrimSpace(text)
	k.roundMu.Lock()
	k.round = append(k.round, line)
	k.armRoundTimerLocked()
	k.roundMu.Unlock()
}

// finishBrainRound 追加智能体刚说的话，凑满两次交换才判。
func (k *Kernel) finishBrainRound(text string) {
	if k.brainEval == nil || !k.brainEval.Enabled() || strings.TrimSpace(text) == "" {
		return
	}
	line := "[" + slotLabel(k.agent, ActorAgent) + "]：" + strings.TrimSpace(text)
	k.roundMu.Lock()
	k.round = append(k.round, line)
	k.roundExchanges++
	complete := k.roundExchanges >= 2
	k.armRoundTimerLocked()
	k.roundMu.Unlock()
	if complete {
		k.flushBrainRound("round")
	}
}

// armRoundTimerLocked 让半轮在 30 分钟内等第二次交换，等不到就整段丢掉。
func (k *Kernel) armRoundTimerLocked() {
	if k.roundTimer != nil {
		k.roundTimer.Stop()
	}
	k.roundTimer = time.AfterFunc(braEvalRoundGap, func() { k.dropHalfRound() })
}

func (k *Kernel) dropHalfRound() {
	k.roundMu.Lock()
	k.round = nil
	k.roundExchanges = 0
	if k.roundTimer != nil {
		k.roundTimer.Stop()
		k.roundTimer = nil
	}
	k.roundMu.Unlock()
}

func (k *Kernel) flushBrainRound(kind string) {
	k.roundMu.Lock()
	if k.roundTimer != nil {
		k.roundTimer.Stop()
		k.roundTimer = nil
	}
	round := k.round
	k.round = nil
	k.roundExchanges = 0
	k.roundMu.Unlock()
	if len(round) == 0 {
		return
	}
	k.evaluateRound(kind, round)
}

// evaluateRound 在后台跑一次判断；失败不影响聊天，也不会阻塞回合。
func (k *Kernel) evaluateRound(kind string, round []string) {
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
	text := trimRunes(strings.Join(round, " / "), 120)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), braEvalTimeout)
		defer cancel()
		res, err := k.brainEval.Evaluate(ctx, cfg, persona, emo, reason, hub, round, last)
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
		var effects []braEvalEffect
		var reasonAfter float64
		if k.brainEval.Writing() {
			effects, reasonAfter = k.emotion.ApplyMainBands(res.MainEmotion, res.MainBand, res.Reason)
		} else {
			effects, reasonAfter = k.emotion.PreviewMainBands(res.MainEmotion, res.MainBand, res.Reason)
		}
		k.brainEval.Record(seq, kind, "", text, res, effects, reasonAfter)
		now := time.Now()
		// P2：先按最近几轮判断要不要暂停自激，再决定这一轮是否自激。
		mindSt := loadMind(k.agentDir)
		if pausedNow, resumedNow := updateMindAfterRound(&mindSt, k.brainEval.recentSummaries()); pausedNow || resumedNow {
			saveMind(k.agentDir, mindSt)
			k.notePauseChange(pausedNow, resumedNow, now)
		}
		// 一条事件同时承载「人看的档位」与「智能体看的内心话」：
		// Text 只有括号里的话，档位放在 Summary 里，避免同一句写两遍。
		thought := braEvalThought(res.Line)
		if thought == "" {
			thought = braEvalThought(res.Why)
		}
		summary := braEvalSummaryLine(res)
		if thought != "" || summary != "" {
			// 一条事件同时承载档位与内心话：正文只放内心话，档位只留在 Summary。
			// 不要再把同一句 line 另写成 [直觉]；那是同一条判断的重复。
			text := thought
			k.record(HubEvent{
				At: now.Format("2006-01-02 15:04"), Function: FuncBrain, Actor: ActorAgent,
				Text: text, Summary: summary, Knowledge: KnowledgeInteroception, Importance: 1,
				Visibility: VisibilityAgent, Memory: MemorySkip, Source: "braineval",
			})
		}
		if res.Reflect {
			go k.reflectOnEval(now)
		}
		k.maybeSelfExcite(res, now)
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

// braEvalThought 把判断的 why 变成一句括号里的第一人称念头。
// 日志只放人话：数字留在 debug 行与 braineval.jsonl 里。
func braEvalThought(why string) string {
	s := strings.TrimSpace(why)
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.Trim(s, "（）() \t")
	s = strings.TrimPrefix(s, "小脑判断：")
	s = strings.TrimPrefix(s, "判断：")
	if s == "" {
		return ""
	}
	r := []rune(s)
	if len(r) > 40 {
		s = string(r[:40]) + "…"
	}
	return s
}

func primaryChanges(res braEvalResult) map[string]int {
	out := map[string]int{}
	if res.MainEmotion != "" && res.MainBand > 0 {
		out[res.MainEmotion] = res.MainBand
	}
	return out
}

// braEvalSummaryLine 只出主情绪档位与理智档，人看的那一段；智能体看不到它。
func braEvalSummaryLine(res braEvalResult) string {
	parts := make([]string, 0, 2)
	if res.MainEmotion != "" && res.MainBand > 0 {
		parts = append(parts, fmt.Sprintf("%s %+d", emotionNames[res.MainEmotion], res.MainBand))
	}
	if res.Reason != 0 {
		parts = append(parts, fmt.Sprintf("理智 %+d", res.Reason))
	}
	return strings.Join(parts, "、")
}

// braEvalBandLine 把判断压成一行档位日志。
// 例：小脑：愤怒 +2、理智 -1（被直接否定）
func braEvalBandLine(res braEvalResult, thought string) string {
	parts := make([]string, 0, 2)
	if res.MainEmotion != "" && res.MainBand > 0 {
		parts = append(parts, fmt.Sprintf("%s %+d", emotionNames[res.MainEmotion], res.MainBand))
	}
	if res.Reason != 0 {
		parts = append(parts, fmt.Sprintf("理智 %+d", res.Reason))
	}
	if len(parts) == 0 {
		return ""
	}
	line := "小脑：" + strings.Join(parts, "、")
	if thought != "" {
		line += "（" + thought + "）"
	}
	return line
}
