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
	braEvalSchema          = 1
	braEvalMaxBandTotal    = 8 // 一轮里所有情绪档位绝对值之和的上限
	braEvalMaxReasonBand   = 3 // 理智单轮最多三档
	braEvalMaxRoundPoints  = 80
	braEvalMaxReasonPoints = 20
	braEvalTimeout         = 15 * time.Second
	braEvalRoundGap        = 30 * time.Minute
	braEvalPromptLine      = 600 // 人格只带前 600 字，控制 token
	braEvalHubLines        = 12  // 最近多少条信息统筹
)

// 档位到内部单位的换算：显示轴是 -50…0…+50（内部值 ÷ 100 − 50）。
// 情绪档位仍按既有内部增量 100/500/900/1800/2700，档 5 约等于一句很重的话。
var braEvalBandUnits = map[int]float64{1: 100, 2: 500, 3: 900, 4: 1800, 5: 2700}

// 理智档位换成「点」：±2/±4/±6/±8/±10，再乘人格的理智灵敏度。
var braEvalReasonPoints = map[int]float64{1: 2, 2: 4, 3: 6, 4: 8, 5: 10}

const braEvalSystem = `你是情绪判断器。只判断这一轮对话让角色的情绪和理智往哪走；不扮演角色，不写对话，不计算数值。

情绪只能从这 12 个英文键里选（放在 changes 里面，键名必须原样用英文）：
joy 快乐、love 爱意、pride 自豪、anger 愤怒、anxiety 焦虑、fear 恐惧、sadness 悲伤、shame 内疚、disgust 厌恶、envy 嫉妒、surprise 惊讶、confusion 困惑。
每个键只填一个整数档：正数=升高，负数=降低；1 轻微，2–3 常规，4–5 强烈。按整轮一起判断，不逐句叠加；没有波动就写 "changes":{}。
同一轮有升有降时，下降项给 4–5 档。
why 里说某个情绪上升/下降时，changes 里必须写出对应的键和档位；不要 why 说情绪变了、changes 却是空的。

输出必须严格是这个 JSON 结构（不要加别的字段，不要用中文键，不要把情绪键放到顶层）：
{"changes":{"anger":2,"joy":-1},"reason":-1,"why":"被直接否定","line":"对方又这样说，我不太想接话。","reflect":false}

- changes：唯一放情绪档位的地方；键只能是上面 12 个英文键，值为 -5…5 的整数；没波动就是 {}。
- reason：理智只填一个整数档，−3…+3，负数=更乱，正数=更稳。
- why：不超过 20 字的理由，只给开发者看。
- line：可选；有明显自我感受时写一句不超过 40 字的第一人称内心话。用「对方」，不要出现你/您/她/他/TA，不要数字。
- reflect：只有本轮最后一次是智能体说、且已经 2 分钟没人回时才写 true，否则 false。

只输出一个 JSON 对象，不要 Markdown 代码块、标题和解释。没有情绪波动也必须输出完整对象，changes 写 {}。换算与合计上限由系统处理。`

type braEvalResult struct {
	Changes map[string]int `json:"changes"`
	Reason  int            `json:"reason"`
	Why     string         `json:"why"`
	Line    string         `json:"line"`
	Reflect bool           `json:"reflect"`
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

// parseBandRaw 读情绪档位：整数/数字字符串，或模型偶尔自拟的“上升/轻微下降”等方向词。
// 方向词只是兜底：普通“上升/下降”按 2 档，轻微 1 档，明显/大幅 3 档；正常路径仍要求整数。
func parseBandRaw(raw json.RawMessage) (int, bool) {
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return 0, false
	}
	switch t := v.(type) {
	case float64:
		return int(math.Round(t)), true
	case string:
		s := strings.TrimSpace(t)
		if s == "" {
			return 0, false
		}
		if n, err := strconv.Atoi(s); err == nil {
			return n, true
		}
		lower := strings.ToLower(s)
		neg := strings.Contains(lower, "下降") || strings.Contains(lower, "降低") ||
			strings.Contains(lower, "减弱") || strings.Contains(lower, "减少") ||
			strings.Contains(lower, "down") || strings.Contains(lower, "fall")
		pos := strings.Contains(lower, "上升") || strings.Contains(lower, "升高") ||
			strings.Contains(lower, "增强") || strings.Contains(lower, "增加") ||
			strings.Contains(lower, "up") || strings.Contains(lower, "rise")
		if !pos && !neg {
			if strings.Contains(lower, "不变") || strings.Contains(lower, "持平") ||
				strings.Contains(lower, "无变化") || strings.Contains(lower, "稳定") ||
				lower == "none" || lower == "flat" {
				return 0, true
			}
			// “无上升/不上升”之类否定句不猜方向
			return 0, false
		}
		if neg && pos {
			return 0, false
		}
		mag := 2
		if strings.Contains(lower, "轻微") || strings.Contains(lower, "略") ||
			strings.Contains(lower, "小幅") || strings.Contains(lower, "稍微") ||
			strings.Contains(lower, "slight") {
			mag = 1
		} else if strings.Contains(lower, "明显") || strings.Contains(lower, "大幅") ||
			strings.Contains(lower, "强烈") || strings.Contains(lower, "显著") ||
			strings.Contains(lower, "strong") || strings.Contains(lower, "large") {
			mag = 3
		}
		if neg {
			return -mag, true
		}
		return mag, true
	default:
		return 0, false
	}
}

func addEmotionBands(out map[string]int, raw map[string]json.RawMessage) {
	for rawKey, val := range raw {
		key := canonicalEmotionKey(rawKey)
		if key == "" {
			continue
		}
		if band, ok := parseBandRaw(val); ok && band != 0 {
			out[key] = band
		}
	}
}

// extractBraEvalBands 正常路径只读 changes；若模型没按契约输出（顶层情绪键、
// 中文键或“情绪倾向”这种自拟结构），做一次保守归一化，避免静默变成空 changes。
func extractBraEvalBands(root map[string]json.RawMessage) map[string]int {
	bands := map[string]int{}
	if raw, ok := root["changes"]; ok {
		var m map[string]json.RawMessage
		if json.Unmarshal(raw, &m) == nil {
			addEmotionBands(bands, m)
		}
		if len(bands) > 0 {
			return bands
		}
	}
	for _, name := range []string{"emotions", "emotion", "情绪倾向", "情绪变化", "情绪", "mood", "moods", "deltas"} {
		raw, ok := root[name]
		if !ok {
			continue
		}
		var m map[string]json.RawMessage
		if json.Unmarshal(raw, &m) == nil {
			addEmotionBands(bands, m)
		}
		if len(bands) > 0 {
			return bands
		}
	}
	// 顶层直接写 joy/love/… 或“快乐/爱意/…”（探针里模型曾这样自拟结构）。
	addEmotionBands(bands, root)
	return bands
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

// ParseBraEval 容错地读模型输出：允许 ```json 围栏、前后杂字，只取第一个
// { 到最后一个 }。未知情绪键、越界档位、超总量的档位都会被裁掉。
// 正常契约是 {"changes":{...},"reason":..,"why":..,"line":..,"reflect":..}；
// 旧记录/模型偶尔自拟顶层或中文情绪键时，做保守归一化后仍按同一套上限处理。
func ParseBraEval(raw string) (braEvalResult, error) {
	out := braEvalResult{Changes: map[string]int{}}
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
	rawBands := extractBraEvalBands(root)
	total := 0
	hasRise, hasFall := false, false
	for _, key := range emotionKeys {
		band, ok := rawBands[key]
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
		if band > 0 {
			hasRise = true
		} else {
			hasFall = true
		}
		if total+absInt(band) > braEvalMaxBandTotal {
			// 超出总量时只保留前面能放下的部分，不按比例缩放，
			// 免得把「很强」改写成「中等」。
			continue
		}
		total += absInt(band)
		out.Changes[key] = band
	}
	// Conflicting feelings: when something rises while another feeling is
	// pushed down in the same round, a light negative band is often dropped by
	// the sensitivity/threshold in ApplyBands. Make the falling side explicit:
	// 4 is the floor, 5 stays 5. This may exceed the normal band-total cap so
	// the conflict decrease is not silently discarded.
	if hasRise && hasFall {
		for _, key := range emotionKeys {
			band, ok := rawBands[key]
			if !ok || band >= 0 {
				continue
			}
			if band < -5 {
				band = -5
			}
			mag := -band
			if mag < 4 {
				mag = 4
			}
			if mag > 5 {
				mag = 5
			}
			out.Changes[key] = -mag
		}
	}
	if n, ok := parseIntRaw(root["reason"]); ok {
		out.Reason = clampInt(n, -braEvalMaxReasonBand, braEvalMaxReasonBand)
	}
	out.Why = trimRunes(strings.TrimSpace(rawStringField(root, "why", "理由")), 20)
	line := sanitizeReflection(rawStringField(root, "line", "内心话"))
	out.Line = trimRunes(line, 40)
	out.Reflect = rawBoolField(root, "reflect", "反思")
	if len(out.Changes) == 0 && out.Reason == 0 && out.Line == "" && !out.Reflect {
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
	total := 0
	peak := 0.0
	for _, ef := range effects {
		if ef.Band < 0 {
			total += -ef.Band
		} else {
			total += ef.Band
		}
		if ef.After > peak {
			peak = ef.After
		}
	}
	b.state.Recent = append(b.state.Recent, braEvalSummary{Total: total, Peak: peak, At: now.Format(time.RFC3339)})
	if len(b.state.Recent) > 6 {
		b.state.Recent = b.state.Recent[len(b.state.Recent)-6:]
	}
	b.state.Last = map[string]any{
		"kind": kind, "speaker": speaker, "text": trimRunes(text, 80),
		"changes": res.Changes, "reason": res.Reason, "why": res.Why,
		"line": res.Line, "reasonAfter": reasonAfter, "effects": effects,
		"shadow": b.settings.Shadow,
	}
	// 与实际写入路径 Writing() 保持同一条件：真实智能体进程由 EnableBrainEval(true)
	// 打开，settings.Enabled 可能仍是 false；以前这里只认配置，导致 appliedSeq 永远 0。
	if (b.enabled || b.settings.Enabled) && !b.settings.Shadow {
		b.state.AppliedSeq = seq
		cp := make(map[string]int, len(res.Changes))
		for k, v := range res.Changes {
			cp[k] = v
		}
		b.state.AppliedChanges = cp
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

// PreviewBands 把档位换成「如果接线会变成多少」，返回每个情绪的前后读数。
// 乘灵敏度与理智增益（人格差异），但不乘习惯衰减；每轮还有三个硬上限：
// 系数封顶 2.5、同一情绪只取一档、全部情绪合计不超过 80 点。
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
	used := 0.0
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
		before, ok := e.state.Values[key]
		if !ok {
			continue
		}
		// 核心口径：档位值 × 理智因子 × 底子强度；基质增益与 2.5 封顶作为
		// 预留附加项保持现有行为。
		gain := math.Min(2.5, e.sensitivity(key)*e.reasonGainFactor())
		points := unit / 50 * gain // 显示点（内部单位 ÷50）
		if left := braEvalMaxRoundPoints - used; points > left {
			points = math.Max(0, left)
		}
		if points < 0.5 {
			continue
		}
		used += points
		eff := float64(sign) * points * 50
		sp := e.splitEmotionLocked(key, eff)
		after := clamp(before+sp.visible+sp.release, emotionUnitMin, emotionUnitMax)
		effects = append(effects, braEvalEffect{
			Key:    key,
			Band:   sign * band,
			Before: math.Round(fromEmotionUnit(key, before)*10) / 10,
			After:  math.Round(fromEmotionUnit(key, after)*10) / 10,
		})
	}
	reasonAfter := e.state.Reason
	if reasonBand != 0 {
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
		reasonAfter = clamp(e.state.Reason+points, reasonMin, reasonMax)
	}
	return effects, math.Round(reasonAfter*10) / 10
}

// ApplyBands 与 PreviewBands 用同一套换算与上限，但会把结果真的写进状态：
// 情绪按内部单位加减，理智按显示点加减，写前写后都做一次衰减。
func (e *EmotionEngine) ApplyBands(changes map[string]int, reasonBand int) ([]braEvalEffect, float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	now := e.now()
	e.decayLocked(now)
	effects := make([]braEvalEffect, 0, len(changes))
	keys := make([]string, 0, len(changes))
	for k := range changes {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	used := 0.0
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
		before, ok := e.state.Values[key]
		if !ok {
			continue
		}
		gain := math.Min(2.5, e.sensitivity(key)*e.reasonGainFactor())
		points := unit / 50 * gain
		if left := braEvalMaxRoundPoints - used; points > left {
			points = math.Max(0, left)
		}
		if points < 0.5 {
			continue
		}
		used += points
		sp := e.splitEmotionLocked(key, float64(sign)*points*50)
		after := clamp(before+sp.visible+sp.release, emotionUnitMin, emotionUnitMax)
		e.state.Load[key] = sp.loadAfter
		if sp.activation > e.state.Activation[key] {
			e.state.Activation[key] = sp.activation
		}
		if e.transitions == nil {
			e.transitions = map[string]emotionTransition{}
		}
		e.transitions[key] = emotionTransition{
			from: before, to: after, start: now, duration: braEvalEmotionTransitionDuration,
		}
		_ = e.appendEventLocked(key, float64(sign)*points/1000, "小脑判断", "braineval", now, sp)
		effects = append(effects, braEvalEffect{
			Key:    key,
			Band:   sign * band,
			Before: math.Round(fromEmotionUnit(key, before)*10) / 10,
			After:  math.Round(fromEmotionUnit(key, after)*10) / 10,
		})
	}
	if reasonBand != 0 {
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
		e.state.Reason = clamp(e.state.Reason+points, reasonMin, reasonMax)
	}
	if err := e.saveLocked(); err != nil {
		fmt.Printf("mind: save emotion: %v\n", err)
	}
	return effects, math.Round(e.state.Reason*10) / 10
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
			effects, reasonAfter = k.emotion.ApplyBands(res.Changes, res.Reason)
		} else {
			effects, reasonAfter = k.emotion.PreviewBands(res.Changes, res.Reason)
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

// braEvalSummaryLine 只出档位，人看的那一段；智能体永远看不到它。
func braEvalSummaryLine(res braEvalResult) string {
	parts := make([]string, 0, len(res.Changes)+1)
	for _, key := range emotionKeys {
		band, ok := res.Changes[key]
		if !ok || band == 0 {
			continue
		}
		parts = append(parts, fmt.Sprintf("%s %+d", emotionNames[key], band))
	}
	if res.Reason != 0 {
		parts = append(parts, fmt.Sprintf("理智 %+d", res.Reason))
	}
	return strings.Join(parts, "、")
}

// braEvalBandLine 把判断压成一行档位日志：只列真正动了的方向。
// 例：小脑：愤怒 +2、理智 -1（被直接否定）
func braEvalBandLine(res braEvalResult, thought string) string {
	parts := make([]string, 0, len(res.Changes)+1)
	for _, key := range emotionKeys {
		band, ok := res.Changes[key]
		if !ok || band == 0 {
			continue
		}
		parts = append(parts, fmt.Sprintf("%s %+d", emotionNames[key], band))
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
