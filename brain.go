package main

// 6 种生物基质（Brain）：ach / glu / gaba / da / 5ht / oa。
//
// 它们是藏在体内的慢变量，只调情绪与理智的「幅度、半衰期、基线」，
// 不改任何阈值，也永远不进提示词。设计口径见
// docs/emotion-substrate-design.md，落地口径见 docs/brain-substrate-plan.md。
//
// 静息 0.30，范围 0–1，一阶回归：
//     s += (0.30 - s) * (1 - exp(-dt/tau))

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	substrateRest = 0.30
	substrateMin  = 0.0
	substrateMax  = 1.0
	substrateStep = 0.15 // 单条事件对单个基质的最大改变

	brainSchema = 1
)

// 下标顺序固定，所有表都按这个顺序写。
const (
	subAch = iota
	subGlu
	subGaba
	subDa
	subHt5
	subOa
)

var substrateOrder = []string{"ach", "glu", "gaba", "da", "5ht", "oa"}

// substrateLabels are the only Chinese names the UI shows; the prompt never
// names a substrate at all.
var substrateLabels = map[string]string{
	"ach": "乙酰胆碱", "glu": "谷氨酸", "gaba": "GABA",
	"da": "多巴胺", "5ht": "血清素", "oa": "去甲肾上腺素",
}

var substrateTau = []float64{120, 60, 180, 90, 3600, 45} // 秒

// 事件名沿用设计文档的字面值，便于日志与回放。
const (
	subEvOwnerMsg = "owner_msg"
	subEvPraise   = "praise"
	subEvConflict = "conflict"
	subEvThreat   = "threat"
	subEvNeglect  = "neglect"
	subEvComfort  = "comfort"
	subEvRepeat   = "repeat"
	subEvNight    = "night"
	// subEvCutOff 是「说到一半被打断」：只抬一点去甲肾上腺素，不当作冲突。
	subEvCutOff = "cut_off"
)

// substrateDelta 是 v1 定稿（emotion-substrate-design.md §3.1）。
var substrateDelta = map[string][6]float64{
	subEvOwnerMsg: {0.08, 0.03, -0.02, 0.05, 0, 0},
	subEvPraise:   {0.02, 0.02, 0, 0.10, 0.04, 0},
	subEvConflict: {0.02, 0.08, -0.05, -0.04, -0.05, 0.12},
	subEvThreat:   {0.03, 0.06, -0.04, -0.02, -0.03, 0.15},
	subEvNeglect:  {-0.03, -0.02, 0.06, -0.03, -0.02, -0.05},
	subEvComfort:  {0, -0.03, 0.05, 0.03, 0.08, -0.04},
	subEvRepeat:   {0, 0, 0, -0.05, 0, -0.02},
	subEvNight:    {-0.02, -0.03, 0.04, -0.02, 0, -0.03},
	subEvCutOff:   {0, 0, 0, 0, 0, 0.05},
}

// 增益矩阵 G（正 = 该基质上调时这种情绪更容易起来）。
var substrateGain = map[string][6]float64{
	"joy":       {0.05, 0.15, -0.10, 0.25, 0, -0.10},
	"sadness":   {0, -0.10, 0.05, -0.10, -0.15, 0.05},
	"anger":     {0, 0.25, -0.30, 0, -0.15, 0.10},
	"fear":      {0.05, 0.15, -0.20, 0, -0.05, 0.30},
	"disgust":   {0, 0.05, -0.10, 0, 0, 0.05},
	"surprise":  {0.25, 0.10, 0, 0, 0, 0.15},
	"love":      {0, 0.05, -0.05, 0.10, 0.05, -0.05},
	"pride":     {0, 0.10, -0.05, 0.20, 0, 0},
	"anxiety":   {0.10, 0.05, -0.20, 0, -0.25, 0.25},
	"shame":     {0.05, 0, -0.05, 0, -0.10, 0.10},
	"envy":      {0, 0, 0, 0.10, -0.05, 0},
	"confusion": {0.20, 0, 0, 0, 0, 0.05},
}

// 半衰期矩阵 H（正 = 留得更久）。
var substrateHalf = map[string][6]float64{
	"joy":       {0, 0, -0.10, 0.20, 0, -0.10},
	"sadness":   {0, 0, 0, 0, -0.20, 0},
	"anger":     {0, 0.20, -0.30, 0, -0.20, 0.10},
	"fear":      {0, 0.10, -0.30, 0, 0, 0.25},
	"disgust":   {0, 0, -0.10, 0, 0, 0},
	"surprise":  {-0.20, 0, 0, 0, 0, -0.15},
	"love":      {0, 0, 0, 0.10, 0, 0},
	"pride":     {0, 0, 0, 0.15, 0, 0},
	"anxiety":   {0, 0, -0.20, 0, -0.15, 0.15},
	"shame":     {0, 0, -0.10, 0, 0, 0},
	"envy":      {0, 0, 0, 0, 0, 0},
	"confusion": {0.10, 0, 0, 0, 0, 0},
}

// 基线偏移 B：只给三条，其余为 0。
var substrateBase = map[string][6]float64{
	"anxiety": {0, 0, 0, 0, 0, 300},
	"sadness": {0, 0, 0, 0, -250, 0},
	"joy":     {0, 0, 0, 200, 0, 0},
}

type brainState struct {
	Schema      int                `json:"schema"`
	UpdatedAt   string             `json:"updated_at"`
	Substrates  map[string]float64 `json:"substrates"`
	LastEvent   string             `json:"last_event,omitempty"`
	RepeatCount int                `json:"repeat_count,omitempty"`
	RepeatAt    string             `json:"repeat_at,omitempty"`
}

// Brain 是一个智能体的体内状态。它不联网、不写提示词，只在本进程里
// 调制情绪引擎。文件坏了就回落到静息，聊天照常。
type Brain struct {
	mu          sync.Mutex
	path        string
	v           [6]float64
	updatedAt   time.Time
	lastEvent   string
	repeatCount int
	repeatAt    time.Time
}

func NewBrain(agentDir string) *Brain {
	b := &Brain{path: filepath.Join(agentDir, "entity", "brain", "brain_state.json")}
	b.load()
	return b
}

func brainRestValues() [6]float64 {
	return [6]float64{substrateRest, substrateRest, substrateRest, substrateRest, substrateRest, substrateRest}
}

func (b *Brain) load() {
	b.v = brainRestValues()
	b.updatedAt = time.Now()
	raw, err := os.ReadFile(b.path)
	if err != nil {
		return
	}
	raw = []byte(strings.TrimPrefix(string(raw), "\ufeff"))
	var st brainState
	if err := json.Unmarshal(raw, &st); err != nil {
		_ = os.Rename(b.path, b.path+".bak")
		return
	}
	if st.Schema != brainSchema {
		return
	}
	for i, key := range substrateOrder {
		if v, ok := st.Substrates[key]; ok && !math.IsNaN(v) {
			b.v[i] = clamp(v, substrateMin, substrateMax)
		}
	}
	if t, err := time.Parse(time.RFC3339, st.UpdatedAt); err == nil {
		b.updatedAt = t
	}
	b.lastEvent = st.LastEvent
	b.repeatCount = st.RepeatCount
	if t, err := time.Parse(time.RFC3339, st.RepeatAt); err == nil {
		b.repeatAt = t
	}
}

// Advance moves every substrate toward rest. It is lazy: callers advance
// before reading or applying, so no timer goroutine is needed.
func (b *Brain) Advance(now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.advanceLocked(now)
}

// ResetClock sets the lazy clock without moving any substrate. A locked leave
// resumes with this so offline hours do not decay the body.
func (b *Brain) ResetClock(now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.updatedAt = now
}

func (b *Brain) advanceLocked(now time.Time) {
	if b.updatedAt.IsZero() {
		b.updatedAt = now
		return
	}
	dt := now.Sub(b.updatedAt).Seconds()
	if dt <= 0 {
		return
	}
	if dt > 24*3600 {
		dt = 24 * 3600 // 长时间没开机：一天足够回到静息
	}
	for i := range b.v {
		b.v[i] += (substrateRest - b.v[i]) * (1 - math.Exp(-dt/substrateTau[i]))
		b.v[i] = clamp(b.v[i], substrateMin, substrateMax)
	}
	b.updatedAt = now
}

// Apply records one event. 同一刺激在 5 分钟内连续出现时，第 2、3 次递减。
func (b *Brain) Apply(event string, now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.advanceLocked(now)
	delta, ok := substrateDelta[event]
	if !ok {
		return
	}
	if event == b.lastEvent && !b.repeatAt.IsZero() && now.Sub(b.repeatAt) < 5*time.Minute {
		b.repeatCount++
	} else {
		b.repeatCount = 1
	}
	b.lastEvent = event
	b.repeatAt = now

	repeat := 1
	if event == subEvRepeat {
		repeat = b.repeatCount
		if repeat > 3 {
			repeat = 3
		}
	}
	for i := range b.v {
		v := delta[i]
		if repeat > 1 {
			v *= float64(repeat)
		}
		v = clamp(v*b.habitScaleLocked(), -substrateStep, substrateStep)
		b.v[i] = clamp(b.v[i]+v, substrateMin, substrateMax)
	}
}

// habitScaleLocked: da 越高，同一个刺激越快变得没意思。
func (b *Brain) habitScaleLocked() float64 {
	return clamp(1-0.25*math.Max(0, b.v[subDa]-substrateRest), 0.5, 1)
}

func (b *Brain) deltasLocked() [6]float64 {
	var d [6]float64
	for i := range b.v {
		d[i] = clamp(b.v[i]-substrateRest, -1, 1)
	}
	return d
}

func product6(table map[string][6]float64, key string, d [6]float64, lo, hi float64) float64 {
	row, ok := table[key]
	if !ok {
		return 1
	}
	p := 1.0
	for i := range row {
		p *= 1 + row[i]*d[i]
	}
	return clamp(p, lo, hi)
}

// Gain 是情绪增益倍数；静息时恰好为 1。
func (b *Brain) Gain(emotion string) float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return product6(substrateGain, emotion, b.deltasLocked(), 0.5, 2.0)
}

// Half 是半衰期倍数；静息时恰好为 1。
func (b *Brain) Half(emotion string) float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return product6(substrateHalf, emotion, b.deltasLocked(), 0.5, 2.0)
}

// Base 是长期漂移基线；静息时恰好 5000。
func (b *Brain) Base(emotion string) float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	d := b.deltasLocked()
	row := substrateBase[emotion]
	base := float64(emotionNeutral)
	for i := range row {
		base += row[i] * d[i]
	}
	return clamp(base, 4400, 5600)
}

// HabitScale 放大重复刺激的脱敏速度；静息时恰好为 1。
func (b *Brain) HabitScale() float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return clamp(1+0.5*(b.v[subDa]-substrateRest), 0.5, 2.0)
}

// ReasonFactor 只改理智的变化幅度：负面看 oa/glu，正面看 da/5ht。
func (b *Brain) ReasonFactor(positive bool) float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	d := b.deltasLocked()
	if positive {
		return clamp(1+0.4*d[subDa]+0.3*d[subHt5], 0.5, 1.8)
	}
	return clamp(1+0.4*d[subOa]+0.3*d[subGlu], 0.5, 1.8)
}

// ReasonRecovery 只改理智回到 reason_home 的速度。
func (b *Brain) ReasonRecovery() float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	d := b.deltasLocked()
	return clamp(1+0.6*d[subHt5]-0.4*d[subOa], 0.4, 1.6)
}

// Snapshot 给测试与诊断用。永不进提示词、不进 /emotion。
func (b *Brain) Snapshot() map[string]float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make(map[string]float64, len(substrateOrder))
	for i, key := range substrateOrder {
		out[key] = b.v[i]
	}
	return out
}

func (b *Brain) Save() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.saveLocked()
}

func (b *Brain) saveLocked() error {
	if b.path == "" {
		return nil
	}
	st := brainState{
		Schema:      brainSchema,
		UpdatedAt:   b.updatedAt.Format(time.RFC3339),
		Substrates:  map[string]float64{},
		LastEvent:   b.lastEvent,
		RepeatCount: b.repeatCount,
	}
	if !b.repeatAt.IsZero() {
		st.RepeatAt = b.repeatAt.Format(time.RFC3339)
	}
	for i, key := range substrateOrder {
		st.Substrates[key] = b.v[i]
	}
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(b.path), 0o755); err != nil {
		return err
	}
	tmp := b.path + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, b.path)
}

// -------------------- 旧 flybrain 迁移 --------------------

type BrainMigrateResult struct {
	Source  string             `json:"source"`
	Target  string             `json:"target"`
	Found   map[string]float64 `json:"found"`
	Applied bool               `json:"applied"`
	Note    string             `json:"note,omitempty"`
}

// MigrateBrain reads only the six modulators from an old flybrain_state.json.
// The old seven-dimensional emotions are deliberately ignored.
func MigrateBrain(agentDir, srcEntity string, apply bool) (BrainMigrateResult, error) {
	src := filepath.Join(srcEntity, "brain", "flybrain_state.json")
	res := BrainMigrateResult{Source: src, Target: filepath.Join(agentDir, "entity", "brain", "brain_state.json")}
	raw, err := os.ReadFile(src)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return res, fmt.Errorf("找不到旧状态文件：%s", src)
		}
		return res, err
	}
	raw = []byte(strings.TrimPrefix(string(raw), "\ufeff"))
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return res, fmt.Errorf("旧状态不是 JSON：%w", err)
	}
	found := findModulators(doc)
	if len(found) == 0 {
		res.Note = "旧文件里没有 ach/glu/gaba/da/5ht/oa 六个键，未写任何东西"
		return res, nil
	}
	for k, v := range found {
		if v > 1 {
			v /= 100 // 有的旧版本存 0–100
		}
		found[k] = clamp(v, substrateMin, substrateMax)
	}
	res.Found = found
	if !apply {
		return res, nil
	}
	b := NewBrain(agentDir)
	b.mu.Lock()
	for i, key := range substrateOrder {
		if v, ok := found[key]; ok {
			b.v[i] = v
		}
	}
	b.updatedAt = time.Now()
	err = b.saveLocked()
	b.mu.Unlock()
	if err != nil {
		return res, err
	}
	res.Applied = true
	return res, nil
}

// findModulators walks the JSON tree and picks the first numeric value for
// each of the six names. Tolerant on purpose: old builds nested them
// differently.
func findModulators(v any) map[string]float64 {
	out := map[string]float64{}
	var walk func(any)
	walk = func(node any) {
		switch n := node.(type) {
		case map[string]any:
			for k, val := range n {
				lk := strings.ToLower(k)
				if isSubstrateName(lk) {
					if f, ok := toFloat(val); ok {
						if _, exists := out[lk]; !exists {
							out[lk] = f
						}
					}
				}
				walk(val)
			}
		case []any:
			for _, item := range n {
				walk(item)
			}
		}
	}
	walk(v)
	return out
}

func isSubstrateName(s string) bool {
	for _, key := range substrateOrder {
		if s == key {
			return true
		}
	}
	return false
}

func toFloat(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case int:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	case string:
		var f float64
		if _, err := fmt.Sscanf(n, "%g", &f); err == nil {
			return f, true
		}
	}
	return 0, false
}
