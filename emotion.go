package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// 12 emotions + a separate reason value. The old Python implementation kept
// "calm" in the emotion map; this file deliberately does not: reason is a
// hidden modulator, never a prompt line.
const (
	emotionUnitMin = 0.0
	emotionUnitMax = 10000.0
	emotionNeutral = 5000.0
	emotionUnit    = 1000.0 // one display point
	reasonMin      = -100.0
	reasonMax      = 100.0

	// reason lines only produce an event when crossed; the number itself is
	// never written into a prompt.
)

// 这些是默认值；运行时可被数据根下的 emotion_params.json 覆盖。
var (
	promptEnter = 7500.0
	promptExit  = 7000.0
	promptHold  = 9500.0
	promptEvery = 15 * time.Minute

	// 情绪激活（方案 B）：滞留 Load 过半衰期衰减；事件直接触达的情绪按
	// visible/Release 抬高 Activation，再过半衰期落回 0。二者都只读快照。
	loadHalfLifeMinutes         = 180.0
	loadMax                     = 4000.0
	activationHalfLifeMinutes   = 5.0
	activationBase              = 0.5
	activationReleaseFraction   = 0.35
	activationReleasePerVisible = 1000.0
	activationReleasePerLoad    = 2000.0

	reasonHighLine = 70.0
	reasonLowLine  = -70.0

	reasonUpSlope   = 0.0035
	reasonDownSlope = 0.0045
	reasonUpClamp   = [2]float64{0.55, 1.0}
	reasonDownClamp = [2]float64{1.0, 1.6}

	// substrateDeltaNotice is the smallest body shift worth logging.
	substrateDeltaNotice = 0.10
)

var emotionKeys = []string{
	"joy", "love", "pride", "anger", "anxiety", "fear",
	"sadness", "shame", "disgust", "envy", "surprise", "confusion",
}

var emotionNames = map[string]string{
	"joy": "快乐", "love": "爱意", "pride": "自豪", "anger": "愤怒",
	"anxiety": "焦虑", "fear": "恐惧", "sadness": "悲伤", "shame": "内疚",
	"disgust": "厌恶", "envy": "嫉妒", "surprise": "惊讶", "confusion": "困惑",
}

var emotionHalfLife = map[string]float64{
	"joy": 40, "love": 720, "pride": 120, "anger": 8,
	"anxiety": 25, "fear": 12, "sadness": 180, "shame": 40,
	"disgust": 30, "envy": 120, "surprise": 2, "confusion": 10,
}

var emotionBands = []float64{7000, 7500, 8500}
var emotionBandNames = []string{"有点", "非常", "极度"}

// Prompt lines are first-person. They are the only place emotions become
// text; reason has no corresponding table. Three bands: 有点 / 非常 / 极度.
// The 极度 line is where restraint belongs: it is the one that has to stop
// the emotion from speaking for the agent.
var bandLines = map[string][3]string{
	"joy":       {"我有点开心。", "我非常开心。", "我极度开心，得克制一点。"},
	"love":      {"我心里有点软。", "我非常想靠近对方。", "我极度想靠近，得克制一点。"},
	"pride":     {"我有点为自己骄傲。", "我非常自豪。", "我极度自豪，得克制一点。"},
	"anger":     {"我有点生气。", "我非常生气。", "我极度生气，得克制一点。"},
	"anxiety":   {"我有点担心。", "我非常焦虑。", "我极度焦虑，得克制一点。"},
	"fear":      {"我有点害怕。", "我非常害怕。", "我极度害怕，得克制一点。"},
	"sadness":   {"我有点难过。", "我非常难过。", "我极度难过，得克制一点。"},
	"shame":     {"我有点内疚。", "我非常内疚。", "我极度内疚，得克制一点。"},
	"disgust":   {"我有点反感。", "我非常反感。", "我极度反感，得克制一点。"},
	"envy":      {"我有点嫉妒。", "我非常嫉妒。", "我极度嫉妒，得克制一点。"},
	"surprise":  {"我有点惊讶。", "我非常惊讶。", "我极度惊讶，得克制一点。"},
	"confusion": {"我有点困惑。", "我非常困惑。", "我极度困惑，得克制一点。"},
}

// bandAdjectives feed the change lines: "我现在很生气。" They are adjectives,
// not nouns, so the sentence still reads like a person talking.
var bandAdjectives = map[string]string{
	"joy": "很开心", "love": "心里很软", "pride": "很骄傲", "anger": "很生气",
	"anxiety": "很焦虑", "fear": "很害怕", "sadness": "很难过", "shame": "很内疚",
	"disgust": "很反感", "envy": "很嫉妒", "surprise": "很惊讶", "confusion": "很困惑",
}

type inhibitRule struct {
	src, dst string
	weight   float64
}

var inhibitRules = []inhibitRule{
	{"anger", "anxiety", 0.35}, {"love", "anger", 0.20},
	{"anxiety", "fear", 0.00}, // keep table shape explicit; no-op omitted below
	{"love", "fear", 0.15}, {"joy", "sadness", 0.20},
	{"shame", "anger", 0.15}, {"disgust", "love", 0.15},
	{"pride", "shame", 0.10}, {"confusion", "pride", 0.05},
}

// The old source also had anger->anxiety, love->anger, calm->anxiety,
// calm->fear. Reason is applied through reasonGates, not as an emotion key.

type eventRule struct {
	re    *regexp.Regexp
	emo   string
	delta float64
	why   string
}

var emotionRules []eventRule

func init() {
	initEmotionRules()
	// 代码里的表只是兜底；真正生效的是嵌入的 emotion_params.json。
	// 旧实现漏了这一步，导致改 JSON 不生效（模拟器跑出来数字一点没变）。
	_ = applyEmotionParams(defaultEmotionParams())
}

func initEmotionRules() {
	rules := []struct {
		pat   string
		emo   string
		delta float64
		why   string
	}{
		{`你.{0,6}(笨|蠢|傻|废物|垃圾|没用)|脑子(坏|有病)|闭嘴|滚(开|蛋)?|别烦我|烦死`, "anger", 0.42, "被骂"},
		{`(真|太)?(棒|厉害|牛|强|聪明|可爱|好看|好听)了?|干得漂亮|不错啊|挺好的`, "joy", 0.26, "被夸"},
		{`喜欢你|爱你|想你|抱抱|亲亲|乖|宝贝|小家伙`, "love", 0.30, "被亲近"},
		{`谢谢|多谢|辛苦了|麻烦你了`, "love", 0.18, "被感谢"},
		{`对不起|抱歉|我错了|别生气`, "reason", 0.22, "被道歉"},
		{`哈哈|笑死|绷不住|太好笑|乐死`, "joy", 0.16, "被逗"},
		{`真的假的|居然|没想到|不会吧|卧槽|啊？`, "surprise", 0.28, "意外"},
		{`为什么|怎么办|咋办|不懂|没明白|什么意思|\?\?+`, "confusion", 0.20, "没听懂"},
		{`删了|封号|拉黑|举报|报警|完蛋|来不及了`, "anxiety", 0.30, "威胁"},
		{`失败|报错|崩了|挂了|没成功|又坏了`, "sadness", 0.22, "受挫"},
		{`成功了|搞定了|通了|过了|拿到了|赢了`, "pride", 0.26, "成了"},
		{`不理你|不想说|随便你|算了|无所谓`, "sadness", 0.20, "被晾"},
		{`你(好)?恶心|讨厌你|受不了你|烦人`, "disgust", 0.30, "被嫌"},
		{`别人(家|的)?的?(机器人|无名|助手)|你看人家`, "envy", 0.26, "被比较"},
		{`你(自己)?(说|觉得)呢|你猜|不知道`, "confusion", 0.10, "被反问"},
		{`有(血|刀|枪)|流(血|好多血)|死人|尸体|杀人|恐怖|吓死|吓人|太可怕|好可怕`, "fear", 0.40, "被吓到"},
		{`你敢|弄死你|打死你|揍你|报警抓你|删了你|封了你|别让我看见你`, "fear", 0.34, "被威胁"},
		// reason deltas: old calm negative values; applied separately by ApplyReason.
	}
	for _, r := range rules {
		emotionRules = append(emotionRules, eventRule{regexp.MustCompile(r.pat), r.emo, r.delta, r.why})
	}
}

var stimuli = map[string][][2]interface{}{
	"owner_msg":   {{"love", 0.03}, {"reason", 0.01}},
	"other_msg":   {{"reason", 0.005}},
	"group_msg":   {{"reason", 0.005}},
	"qzone_like":  {{"pride", 0.10}, {"joy", 0.08}},
	"qzone_reply": {{"joy", 0.10}, {"surprise", 0.04}},
	"sticker":     {{"joy", 0.03}},
	"idle":        {{"reason", 0.01}},
	"error":       {{"anxiety", 0.14}, {"confusion", 0.08}},
	"success":     {{"pride", 0.14}, {"joy", 0.10}},
	"neglect":     {{"sadness", 0.06}, {"reason", -0.02}},
	"cut_off":     {{"surprise", 0.05}, {"shame", 0.04}, {"sadness", 0.03}, {"love", 0.02}, {"reason", -0.01}},
	"threat":      {{"fear", 0.40}, {"anxiety", 0.15}, {"reason", -0.05}},
	"humiliation": {{"shame", 0.30}, {"anger", 0.20}, {"reason", -0.06}},
	"betrayal":    {{"sadness", 0.35}, {"anger", 0.25}, {"reason", -0.08}},
	"horror":      {{"fear", 0.30}},
}

//go:embed emotion_styles.json
var emotionStylesFS embed.FS

type styleProfile struct {
	Group       string             `json:"group"`
	Seeds       map[string]float64 `json:"seeds"`
	ReasonHome  float64            `json:"reason_home"`
	Delta       map[string]float64 `json:"delta"`
	DeltaReason float64            `json:"delta_reason,omitempty"`
	HalfLife    map[string]float64 `json:"half_life"`
}

var (
	styleOnce       sync.Once
	styleTable      map[string]styleProfile
	styleErr        error
	styleDefault    = "温柔共情"
	styleNameCustom = "自定义"
)

func loadStyleTable() error {
	styleOnce.Do(func() {
		b, err := emotionStylesFS.ReadFile("emotion_styles.json")
		if err != nil {
			styleErr = err
			return
		}
		styleErr = json.Unmarshal(b, &styleTable)
		if styleTable == nil {
			styleTable = map[string]styleProfile{}
		}
	})
	return styleErr
}

func styleOf(name string) styleProfile {
	_ = loadStyleTable()
	name = strings.TrimSpace(name)
	if p, ok := styleTable[name]; ok {
		return p
	}
	return styleTable[styleDefault]
}

func styleReason(name string) float64 {
	p := styleOf(name)
	return clamp(p.ReasonHome, reasonMin, reasonMax)
}

type emotionHabit struct {
	Count int   `json:"n"`
	Last  int64 `json:"last"`
}

type emotionPrompt struct {
	Emo    string `json:"emo,omitempty"`
	Tier   int    `json:"tier,omitempty"`
	At     int64  `json:"at,omitempty"`
	HoldAt int64  `json:"holdAt,omitempty"`
}

// emotionDelta is one applied change, kept for the change channel. Decay is
// never recorded: otherwise a quiet afternoon would look like a mood swing.
type emotionDelta struct {
	At  int64   `json:"at"`
	Key string  `json:"key"`
	Sum float64 `json:"sum"`
}

type emotionState struct {
	Version        int                     `json:"version"`
	Unit           string                  `json:"unit"`
	DisplayVersion int                     `json:"display_version,omitempty"`
	Values         map[string]float64      `json:"values"`
	Reason         float64                 `json:"reason"`
	ReasonHome     float64                 `json:"reason_home"`
	ReasonModel    string                  `json:"reason_model"`
	UpdatedAt      float64                 `json:"updated_at"`
	Habit          map[string]emotionHabit `json:"habit,omitempty"`
	Prompt         *emotionPrompt          `json:"prompt,omitempty"`
	Bands          map[string]int          `json:"bands,omitempty"`
	Deltas         []emotionDelta          `json:"deltas,omitempty"`
	DeltaAt        map[string]int64        `json:"delta_at,omitempty"`
	// 情绪突变后的全局冷却/新窗口起点：冷却 1 分钟内不再检测任何情绪；
	// 冷却结束后的 10 分钟重新作为下一次突变的统计窗口。
	DeltaCooldownUntil int64              `json:"delta_cooldown_until,omitempty"`
	DeltaWindowStart   int64              `json:"delta_window_start,omitempty"`
	PromptKey          string             `json:"prompt_key,omitempty"`
	PromptBand         int                `json:"prompt_band,omitempty"`
	PromptAt           int64              `json:"prompt_at,omitempty"`
	Day                string             `json:"day,omitempty"`
	EventsToday        int                `json:"events_today,omitempty"`
	Started            bool               `json:"started"`
	SeedStyle          string             `json:"seed_style,omitempty"`
	Load               map[string]float64 `json:"load,omitempty"`
	Activation         map[string]float64 `json:"activation,omitempty"`
	LeaveLocked        bool               `json:"leave_locked,omitempty"`
}

type EmotionEngine struct {
	mu             sync.Mutex
	dir            string
	style          string
	state          emotionState
	profile        styleProfile
	reasonHome     float64
	brain          *Brain
	notices        []EngineNotice
	clock          func() time.Time     // 模拟器用；nil = time.Now
	history        []emotionSample      // 详情页调试用，只在内存
	changeLog      []emotionChangeGroup // 详情页“最近变化”用，只在内存
	lastSampleAt   time.Time
	bandRises      []emotionBandRise // 本次 PromptBlock 里向上跨的档，主动说话的冲动源
	transitions    map[string]emotionTransition
	bodyCues       []EmotionBodyCue // PromptBlock 产生的身体导演事件，读完即清
	behaviorEvents []EmotionBehaviorEvent
}

// EmotionBodyCue is a small, transient signal for the body director. It never
// becomes part of the prompt text or the emotion history.
type EmotionBodyCue struct {
	Kind string
	Key  string
	Band int
	At   time.Time
}

// EmotionBehaviorEvent is a code-layer emotion event for the conscious
// machine's unconscious-natural-behavior trigger. It is generated only by a
// real PromptBlock (never by preview); the model branch reads MoodText and may
// select a form only.
type EmotionBehaviorEvent struct {
	Kind     string // spike | threshold_enter | threshold_exit | threshold_change
	Key      string
	FromBand int
	ToBand   int
	At       time.Time
	MoodText string
}

// TakeBodyCues returns and clears cues generated by the latest PromptBlock.
func (e *EmotionEngine) TakeBodyCues() []EmotionBodyCue {
	if e == nil {
		return nil
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.bodyCues) == 0 {
		return nil
	}
	out := e.bodyCues
	e.bodyCues = nil
	return out
}

// TakeBehaviorEvents returns and clears the code-layer emotion events for the
// natural-behavior branch.
func (e *EmotionEngine) TakeBehaviorEvents() []EmotionBehaviorEvent {
	if e == nil {
		return nil
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.behaviorEvents) == 0 {
		return nil
	}
	out := e.behaviorEvents
	e.behaviorEvents = nil
	return out
}

// DominantEmotionKey returns the key with the highest current value, or calm
// when no value rises above the neutral line.
func (e *EmotionEngine) DominantEmotionKey() string {
	if e == nil {
		return "calm"
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	best := ""
	max := 0.0
	for _, k := range emotionKeys {
		v := e.state.Values[k]
		if v > max {
			max = v
			best = k
		}
	}
	if best == "" || max <= emotionNeutral {
		return "calm"
	}
	return best
}

// braEvalEmotionTransitionDuration is the time the small model's banded
// emotion changes take to travel from the current value to the new target.
// Direct events and debug writes stay immediate; only brain-evaluated band
// changes use this ramp.
const braEvalEmotionTransitionDuration = 1500 * time.Millisecond

type emotionTransition struct {
	from     float64
	to       float64
	start    time.Time
	duration time.Duration
}

// emotionBandRise 记一次「情绪往上跨了一档」。只给主动判断用，不落盘。
type emotionBandRise struct {
	Key  string
	From int
	To   int
	At   time.Time
}

// TakeBandRises 取走自上次调用以来向上的跨档；主动判断用完即弃。
func (e *EmotionEngine) TakeBandRises() []emotionBandRise {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.bandRises) == 0 {
		return nil
	}
	out := e.bandRises
	e.bandRises = nil
	return out
}

// BandSnapshot 复制当前三档，主动判断用它看「有没有没解决的情绪」。
func (e *EmotionEngine) BandSnapshot() map[string]int {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make(map[string]int, len(e.state.Bands))
	for k, v := range e.state.Bands {
		out[k] = v
	}
	return out
}

// ValuesSnapshot returns a copy of the current 12 emotion values for the
// conscious director's drive estimate. Read-only.
func (e *EmotionEngine) ValuesSnapshot() map[string]float64 {
	if e == nil {
		return nil
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make(map[string]float64, len(emotionKeys))
	for _, k := range emotionKeys {
		out[k] = e.state.Values[k]
	}
	return out
}

// CurrentPromptText returns the line currently represented by the dedicated
// [心情] channel (empty when there is no meaningful subject).
func (e *EmotionEngine) CurrentPromptText() string {
	if e == nil {
		return ""
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.state.PromptKey == "" {
		return ""
	}
	if e.state.PromptBand >= 1 {
		if line := bandLine(e.state.PromptKey, e.state.PromptBand); line != "" {
			return line
		}
	}
	return deltaLine(e.state.PromptKey, true)
}

// now 是引擎里唯一的时钟入口，方便离线模拟时回放时间。
func (e *EmotionEngine) now() time.Time {
	if e.clock != nil {
		return e.clock()
	}
	return time.Now()
}

// EngineNotice is one thing the body did that the hub may want to know about.
// Emotion and reason notices are agent-visible; substrate notices are debug
// only and never leave the hub.
type EngineNotice struct {
	// Kind routes the notice: "emotion"/"drive" → 心情, "reason"/"insight" →
	// 思考, "substrate" → 仪表. Empty falls back to 思考.
	Kind       string
	Text       string
	Knowledge  string
	Importance int
	Visibility string
	Memory     string
	Cooldown   string
	// Cool overrides the hub cooldown window for this notice only.
	Cool time.Duration
	// AutoGray is the information-hub lifetime: after this long the notice is
	// grayed by time (not by config/overflow), so it stays visible while fresh.
	AutoGray time.Duration
	// EmotionPrompt marks the dedicated [心情] prompt lifecycle:
	// "transient" (1min auto-gray), "persistent" (threshold prompt), or
	// "clear" (threshold exit: gray current prompt, add nothing).
	EmotionPrompt string
}

func (e *EmotionEngine) pushNoticeLocked(n EngineNotice) {
	if strings.TrimSpace(n.Text) == "" && n.EmotionPrompt != "clear" {
		return
	}
	e.notices = append(e.notices, n)
}

// noteSubstrateLocked compares the body before/after one push and records a
// debug-only notice when the strongest shift crosses substrateDeltaNotice.
// Substrates are hidden by design: this never becomes prompt or memory text.
func (e *EmotionEngine) noteSubstrateLocked(before map[string]float64) {
	if e.brain == nil || before == nil {
		return
	}
	after := e.brain.Snapshot()
	dominant := ""
	maxShift := 0.0
	parts := make([]string, 0, 3)
	for _, k := range substrateOrder {
		d := after[k] - before[k]
		if math.Abs(d) > maxShift {
			maxShift, dominant = math.Abs(d), k
		}
		if math.Abs(d) >= 0.02 {
			parts = append(parts, fmt.Sprintf("%s %+.2f", k, d))
		}
	}
	if maxShift < substrateDeltaNotice || dominant == "" {
		return
	}
	e.pushNoticeLocked(EngineNotice{
		Kind: "substrate",
		Text: "体内 " + strings.Join(parts, " "), Knowledge: KnowledgeInteroception,
		Importance: 1, Visibility: VisibilityDebug, Memory: MemorySkip,
		Cooldown: "substrate:" + dominant,
	})
}

// TakeNotices drains the pending notices in order. The caller decides where
// they go (hub, memory, debug log).
func (e *EmotionEngine) TakeNotices() []EngineNotice {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.notices) == 0 {
		return nil
	}
	out := e.notices
	e.notices = nil
	return out
}

// NewEmotionEngine loads <agent>/entity/emotion/state.json. It migrates the
// old act1000 layout on load, but does not write until Save/Normalize.
func NewEmotionEngine(agentDir, style string) (*EmotionEngine, error) {
	if strings.TrimSpace(style) == "" {
		style = styleDefault
	}
	e := &EmotionEngine{
		dir:        filepath.Join(agentDir, "entity", "emotion"),
		style:      style,
		profile:    styleOf(style),
		reasonHome: styleReason(style),
		brain:      NewBrain(agentDir),
	}
	// 自定义性格：如果保姆写过 profile.json，就用它，而不是退回预设。
	if style == styleNameCustom {
		if p, ok := loadCustomStyle(agentDir); ok {
			e.profile = p.styleProfile()
			e.reasonHome = p.ReasonHome
		}
	}
	if err := e.Load(); err != nil {
		return nil, err
	}
	return e, nil
}

func (e *EmotionEngine) statePath() string  { return filepath.Join(e.dir, "state.json") }
func (e *EmotionEngine) eventsPath() string { return filepath.Join(e.dir, "events.jsonl") }

func (e *EmotionEngine) Load() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	b, err := os.ReadFile(e.statePath())
	if errors.Is(err, os.ErrNotExist) {
		e.state = e.blank()
		e.seedLocked()
		return nil
	}
	if err != nil {
		return err
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var st emotionState
	if err := json.Unmarshal(b, &st); err != nil {
		return fmt.Errorf("emotion state: %w", err)
	}
	e.state = normalizeEmotionState(st)
	locked := e.state.LeaveLocked
	if locked {
		now := e.now()
		e.state.LeaveLocked = false
		e.state.UpdatedAt = float64(now.Unix())
		if e.brain != nil {
			e.brain.ResetClock(now)
		}
	}
	if !e.state.Started {
		e.seedLocked()
		return nil
	}
	if locked {
		return e.saveLocked()
	}
	return nil
}

func (e *EmotionEngine) blank() emotionState {
	st := emotionState{
		Version: 3, Unit: "act10000",
		Values:      map[string]float64{},
		Load:        map[string]float64{},
		Activation:  map[string]float64{},
		Reason:      e.reasonHome,
		ReasonHome:  e.reasonHome,
		ReasonModel: "reason-v1",
		UpdatedAt:   float64(e.now().Unix()),
		Habit:       map[string]emotionHabit{},
		Day:         e.now().Format("2006-01-02"),
	}
	for _, k := range emotionKeys {
		st.Values[k] = emotionNeutral
	}
	return st
}

func (e *EmotionEngine) seedLocked() {
	if e.state.Values == nil {
		e.state.Values = map[string]float64{}
	}
	e.profile = styleOf(e.style)
	if e.style == styleNameCustom {
		if p, ok := loadCustomStyle(filepath.Dir(filepath.Dir(e.dir))); ok {
			e.profile = p.styleProfile()
			e.reasonHome = p.ReasonHome
		}
	}
	for _, k := range emotionKeys {
		p := e.profile.Seeds[k]
		e.state.Values[k] = clamp(p, emotionUnitMin, emotionUnitMax)
	}
	e.state.ReasonHome = clamp(e.reasonHome, reasonMin, reasonMax)
	e.state.Reason = e.state.ReasonHome
	if e.state.Load == nil {
		e.state.Load = map[string]float64{}
	}
	if e.state.Activation == nil {
		e.state.Activation = map[string]float64{}
	}
	for _, k := range emotionKeys {
		e.state.Load[k] = 0
		e.state.Activation[k] = 0
	}
	e.state.ReasonModel = "reason-v1"
	e.state.Started = true
	e.state.SeedStyle = e.style
	e.state.Unit = "act10000"
	e.state.Version = 3
	e.state.UpdatedAt = float64(e.now().Unix())
	e.saveLocked()
}

func (e *EmotionEngine) Save() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.saveLocked()
}

// LockOnLeave 在智能体进程关闭前调用：把情绪与体内状态冻结在当前值。
// 下次 Load 会把时钟拨回恢复时刻，离线时长不参与衰减。隐藏窗口/托盘不算离开。
func (e *EmotionEngine) LockOnLeave() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	now := e.now()
	if e.brain != nil {
		e.brain.Advance(now)
	}
	e.state.LeaveLocked = true
	return e.saveLocked()
}

func (e *EmotionEngine) saveLocked() error {
	e.state.UpdatedAt = float64(e.now().Unix())
	if err := os.MkdirAll(e.dir, 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(e.state, "", "  ")
	if err != nil {
		return err
	}
	if e.brain != nil {
		_ = e.brain.Save()
	}
	return os.WriteFile(e.statePath(), append(b, '\n'), 0o644)
}

func normalizeEmotionState(st emotionState) emotionState {
	if st.Values == nil {
		st.Values = map[string]float64{}
	}
	if st.Habit == nil {
		st.Habit = map[string]emotionHabit{}
	}
	if st.Load == nil {
		st.Load = map[string]float64{}
	}
	if st.Activation == nil {
		st.Activation = map[string]float64{}
	}
	// Old act1000: 13 values, calm included. New: 12 values + reason.
	if oldCalm, ok := st.Values["calm"]; ok {
		if st.ReasonHome == 0 && st.Reason == 0 {
			st.Reason = clamp((oldCalm-emotionNeutral)/5.0, reasonMin, reasonMax)
			st.ReasonHome = st.Reason
		}
		delete(st.Values, "calm")
	}
	if st.Unit != "act10000" {
		for _, k := range emotionKeys {
			v := st.Values[k]
			if st.Unit == "act1000" || v > emotionUnitMax {
				v *= 10
			}
			st.Values[k] = clamp(v, emotionUnitMin, emotionUnitMax)
		}
		st.Unit = "act10000"
	}
	for _, k := range emotionKeys {
		if _, ok := st.Values[k]; !ok {
			st.Values[k] = emotionNeutral
		}
		st.Values[k] = clamp(st.Values[k], emotionUnitMin, emotionUnitMax)
		st.Load[k] = clamp(st.Load[k], 0, loadMax)
		st.Activation[k] = clamp(st.Activation[k], 0, 1)
	}
	if st.ReasonModel == "" {
		st.ReasonModel = "reason-v1"
	}
	if st.ReasonHome == 0 && st.Reason != 0 {
		st.ReasonHome = st.Reason
	}
	st.Version = 3
	return st
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// 显示轴：情绪内部 0…5000…10000 → 显示 -10…0…+100。
// 0..5000 映射到 -10..0（每点 500 内部单位），5000..10000 映射到 0..100
// （每点 50 内部单位）；理智仍为 -100…+100。
func toEmotionUnit(key string, display float64) float64 {
	if key == "reason" {
		return clamp(display, reasonMin, reasonMax)
	}
	if display <= 0 {
		return clamp((display+10)*500, emotionUnitMin, emotionUnitMax)
	}
	return clamp(5000+display*50, emotionUnitMin, emotionUnitMax)
}

func fromEmotionUnit(key string, unit float64) float64 {
	if key == "reason" {
		return clamp(unit, reasonMin, reasonMax)
	}
	unit = clamp(unit, emotionUnitMin, emotionUnitMax)
	if unit <= emotionNeutral {
		return clamp(unit/500-10, -10, 0)
	}
	return clamp((unit-emotionNeutral)/50, 0, 100)
}

func (e *EmotionEngine) sensitivity(key string) float64 {
	v := e.profileStrength(key)
	if e.brain != nil {
		v *= e.brain.Gain(key)
	}
	return clamp(v, 0.1, 2)
}

// profileStrength 是底子给某一维的变化强度（不含基质/习惯等附加项）。
func (e *EmotionEngine) profileStrength(key string) float64 {
	if key == "reason" {
		if d := e.profile.DeltaReason; d > 0 {
			return clamp(d, customDeltaMin, customDeltaMax)
		}
	} else if e.profile.Delta != nil {
		if d, ok := e.profile.Delta[key]; ok && d > 0 {
			return clamp(d, 0.1, 2)
		}
	}
	return 1
}

// extraGain 把旧的附加项折成相对核心公式的系数；与旧 sensitivity 合并后
// 的乘积保持一致，因此不改变旧标定的默认行为。
func (e *EmotionEngine) extraGain(key string) float64 {
	strength := e.profileStrength(key)
	if strength <= 0 {
		return 1
	}
	return e.sensitivity(key) / strength
}

// reasonGainFactor keeps reason a hidden modulator: its effect rises or falls
// continuously and steepens toward both ends. There is deliberately no flat
// plateau after a knee. It never becomes prompt text.
func (e *EmotionEngine) reasonGainFactor() float64 {
	return reasonEffectFactor(e.state.Reason)
}

func (e *EmotionEngine) halfLife(key string) float64 {
	base := emotionHalfLife[key]
	if base == 0 {
		base = 60
	}
	if e.profile.HalfLife != nil {
		if v, ok := e.profile.HalfLife[key]; ok && v > 0 {
			base *= v
		}
	}
	if e.brain != nil {
		base *= e.brain.Half(key)
	}
	return math.Max(1, base)
}

func (e *EmotionEngine) decayLocked(now time.Time) {
	e.advanceTransitionsLocked(now)
	if e.state.UpdatedAt <= 0 {
		e.state.UpdatedAt = float64(now.Unix())
		return
	}
	dt := (float64(now.Unix()) - e.state.UpdatedAt) / 60
	if dt < 0.05 {
		return
	}
	if e.brain != nil {
		e.brain.Advance(now)
	}
	home := clamp(e.state.ReasonHome, reasonMin, reasonMax)
	reasonFactor := e.reasonGainFactor()
	loadF := 0.0
	if loadHalfLifeMinutes > 0 {
		loadF = math.Pow(0.5, dt/loadHalfLifeMinutes)
	}
	actF := 0.0
	if activationHalfLifeMinutes > 0 {
		actF = math.Pow(0.5, dt/activationHalfLifeMinutes)
	}
	for _, k := range emotionKeys {
		target := e.baselineLocked(k)
		half := math.Max(1, e.halfLife(k)*reasonFactor)
		f := math.Pow(0.5, dt/half)
		e.state.Values[k] = clamp(target+(e.state.Values[k]-target)*f, emotionUnitMin, emotionUnitMax)
		e.state.Load[k] = clamp(e.state.Load[k]*loadF, 0, loadMax)
		a := clamp(e.state.Activation[k]*actF, 0, 1)
		if a < 0.01 {
			a = 0
		}
		e.state.Activation[k] = a
	}
	// reason is a slow homeostatic variable; returns to its style home.
	// 5ht 高、oa 低时回得更快；反过来更容易卡在低处。
	rate := 1.0
	if e.brain != nil {
		rate = e.brain.ReasonRecovery()
	}
	f := math.Pow(0.5, dt*rate/(24*60))
	e.state.Reason = clamp(home+(e.state.Reason-home)*f, reasonMin, reasonMax)
	e.state.UpdatedAt = float64(now.Unix())
	e.maybeSampleLocked(now)
}

// advanceTransitionsLocked 把进行中的情绪线性过渡推进到 now。所有读入口
// 都应先经过它，保证页面、提示词和调试读到的都是同一时刻的插值。
func (e *EmotionEngine) advanceTransitionsLocked(now time.Time) {
	if len(e.transitions) == 0 {
		return
	}
	for key, tr := range e.transitions {
		if _, ok := e.state.Values[key]; !ok {
			delete(e.transitions, key)
			continue
		}
		if tr.duration <= 0 {
			e.state.Values[key] = clamp(tr.to, emotionUnitMin, emotionUnitMax)
			delete(e.transitions, key)
			continue
		}
		t := float64(now.Sub(tr.start)) / float64(tr.duration)
		if t < 0 {
			t = 0
		}
		if t >= 1 {
			e.state.Values[key] = clamp(tr.to, emotionUnitMin, emotionUnitMax)
			delete(e.transitions, key)
			continue
		}
		e.state.Values[key] = clamp(tr.from+(tr.to-tr.from)*t, emotionUnitMin, emotionUnitMax)
	}
}

// baselineLocked 是某个情绪当前的稳定目标：底子 seeds + 基质基线偏移。
func (e *EmotionEngine) baselineLocked(key string) float64 {
	target := float64(emotionNeutral)
	if e.brain != nil {
		target = e.brain.Base(key)
	}
	if seed, ok := e.profile.Seeds[key]; ok {
		target += seed - emotionNeutral
	}
	return clamp(target, emotionUnitMin, emotionUnitMax)
}

type emotionSplit struct {
	raw        float64
	visible    float64
	release    float64
	loadAfter  float64
	activation float64
}

// splitEmotionLocked 把一次情绪变化拆成即时的 visible 与滞留 Load；
// 滞留项再按理智放出 release。不修改状态，供预览与真正写入共用。
func (e *EmotionEngine) splitEmotionLocked(emo string, raw float64) emotionSplit {
	r := clamp(e.state.Reason, reasonMin, reasonMax)
	norm := r / reasonMax
	express := clamp(1-0.35*norm, 0.65, 1.35)
	visible := raw * express
	held := raw * (1 - express)
	load := clamp(e.state.Load[emo]+held, 0, loadMax)
	releaseReason := clamp(1-0.25*norm, 0.75, 1.25)
	release := load * activationReleaseFraction * releaseReason
	if release > load {
		release = load
	}
	if release < 0 {
		release = 0
	}
	act := clamp(activationBase+
		math.Abs(visible)/activationReleasePerVisible+
		release/activationReleasePerLoad, 0, 1)
	return emotionSplit{
		raw:        raw,
		visible:    visible,
		release:    release,
		loadAfter:  clamp(load-release, 0, loadMax),
		activation: act,
	}
}

func (e *EmotionEngine) applyEmotionRawLocked(emo string, raw float64) emotionSplit {
	// A direct event or debug write is an explicit override; any pending
	// brain-evaluated ramp for this key must not overwrite it later.
	delete(e.transitions, emo)
	sp := e.splitEmotionLocked(emo, raw)
	e.state.Values[emo] = clamp(e.state.Values[emo]+sp.visible+sp.release, emotionUnitMin, emotionUnitMax)
	e.state.Load[emo] = sp.loadAfter
	if sp.activation > e.state.Activation[emo] {
		e.state.Activation[emo] = sp.activation
	}
	return sp
}

func (e *EmotionEngine) inhibitLocked() {
	for _, r := range inhibitRules {
		if r.weight == 0 {
			continue
		}
		src := e.state.Values[r.src]
		if src <= 6000 {
			continue
		}
		cut := 1 - r.weight*math.Min(1, (src-5000)/5000)
		e.state.Values[r.dst] = clamp(e.state.Values[r.dst]*cut, emotionUnitMin, emotionUnitMax)
	}
}

func (e *EmotionEngine) habitFactor(key string, now time.Time) float64 {
	h, ok := e.state.Habit[key]
	if !ok || now.Unix()-h.Last > 6*3600 {
		return 1
	}
	scale := 1.0
	if e.brain != nil {
		scale = e.brain.HabitScale()
	}
	return math.Max(0.2, math.Pow(0.75, float64(h.Count)*scale))
}

func (e *EmotionEngine) applyLocked(emo string, delta float64, why, source string, scale float64) {
	if delta == 0 {
		return
	}
	if strings.TrimSpace(why) == "" || strings.TrimSpace(source) == "" {
		return
	}
	now := e.now()
	e.decayLocked(now)
	var applied emotionSplit
	reasonBefore := e.state.Reason
	valueBefore := 0.0
	if emo == "reason" {
		applied = e.applyReasonLocked(delta, why, source, scale)
	} else {
		var ok bool
		valueBefore, ok = e.state.Values[emo]
		if !ok {
			return
		}
		key := emo + ":" + why
		raw := delta * emotionUnit * scale * e.reasonGainFactor() * e.profileStrength(emo) *
			e.extraGain(emo) * e.habitFactor(key, now)
		applied = e.applyEmotionRawLocked(emo, raw)
		e.recordDeltaLocked(emo, applied.visible+applied.release, now)
		h := e.state.Habit[key]
		h.Count++
		h.Last = now.Unix()
		e.state.Habit[key] = h
	}
	e.state.EventsToday++
	e.state.Day = now.Format("2006-01-02")
	e.state.UpdatedAt = float64(now.Unix())
	_ = e.appendEventLocked(emo, delta, why, source, now, applied)
	var changes []emotionChangeItem
	if emo != "reason" && math.Abs(e.state.Values[emo]-valueBefore) > 1e-9 {
		changes = []emotionChangeItem{newEmotionChangeItem(emo, "direct", valueBefore, e.state.Values[emo])}
	}
	if len(changes) > 0 || math.Abs(e.state.Reason-reasonBefore) > 1e-9 {
		e.recordChangeGroupLocked(now, source, why, "", reasonBefore, e.state.Reason, changes)
		e.sampleChangeLocked(now, nil)
	}
}

func (e *EmotionEngine) applyReasonLocked(delta float64, why, source string, scale float64) emotionSplit {
	// One display point of reason is 5 internal points. The outward wall below
	// is shared with the brain-eval path, so a large model band cannot jump it.
	raw := delta * 5 * scale * e.profileStrength("reason") * e.extraGain("reason")
	if e.brain != nil {
		raw *= e.brain.ReasonFactor(raw > 0)
	}
	e.applyReasonProposedLocked(raw)
	h := e.state.Habit["reason:"+why]
	h.Count++
	h.Last = e.now().Unix()
	e.state.Habit["reason:"+why] = h
	return emotionSplit{raw: raw}
}

// applyReasonProposedLocked is the single write gate for reason. Both ordinary
// events and the brain-eval band go through the same outward slope.
func (e *EmotionEngine) applyReasonProposedLocked(proposed float64) float64 {
	if proposed == 0 {
		return 0
	}
	p := e.state.Reason
	applied := attenuateReasonOutward(p, proposed)
	e.state.Reason = clamp(p+applied, reasonMin, reasonMax)
	// Crossing the ±70 line is the only reason change worth an event: the
	// number itself never goes into the prompt.
	if p < reasonHighLine && e.state.Reason >= reasonHighLine {
		e.pushNoticeLocked(EngineNotice{
			Kind: "reason",
			Text: "我忽然觉得脑子里那根弦绷得很紧。", Knowledge: KnowledgeInteroception,
			Importance: 2, Visibility: VisibilityAgent, Memory: MemoryDigest, Cooldown: "reason:high",
		})
	} else if p > reasonLowLine && e.state.Reason <= reasonLowLine {
		e.pushNoticeLocked(EngineNotice{
			Kind: "reason",
			Text: "我整个人往下沉，什么都不太想管了。", Knowledge: KnowledgeInteroception,
			Importance: 2, Visibility: VisibilityAgent, Memory: MemoryDigest, Cooldown: "reason:low",
		})
	}
	return e.state.Reason - p
}

func (e *EmotionEngine) appendEventLocked(emo string, delta float64, why, source string, now time.Time, applied emotionSplit) error {
	if err := os.MkdirAll(e.dir, 0o755); err != nil {
		return err
	}
	rec := map[string]any{
		"at": now.Format(time.RFC3339), "emo": emo, "delta": delta,
		"why": why, "source": source,
		"raw_eff": applied.raw, "visible": applied.visible, "release": applied.release,
		"load": applied.loadAfter, "activation": applied.activation,
	}
	b, _ := json.Marshal(rec)
	f, err := os.OpenFile(e.eventsPath(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(b, '\n'))
	return err
}

// NoteMessage applies keyword rules and records a pending stimulus for the
// small brain/LLM layer. It never injects a prompt by itself.
// substrateEventFor maps one keyword rule to a substrate event. Unknown rules
// leave the body untouched.
func substrateEventFor(emo, why string) string {
	switch {
	case strings.Contains(why, "夸"), strings.Contains(why, "谢"), strings.Contains(why, "喜欢"):
		return subEvPraise
	case strings.Contains(why, "骂"), strings.Contains(why, "滚"), strings.Contains(why, "烦"),
		strings.Contains(why, "讨厌"), strings.Contains(why, "闭嘴"):
		return subEvConflict
	case strings.Contains(why, "吓"), strings.Contains(why, "怕"), strings.Contains(why, "恐怖"), emo == "fear":
		return subEvThreat
	case strings.Contains(why, "不理"), strings.Contains(why, "冷落"), strings.Contains(why, "忽略"):
		return subEvNeglect
	case strings.Contains(why, "对不起"), strings.Contains(why, "抱歉"),
		strings.Contains(why, "安慰"), strings.Contains(why, "陪"):
		return subEvComfort
	}
	return ""
}

func (e *EmotionEngine) NoteMessage(text string, isOwner bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	scale := 1.0
	if !isOwner {
		scale = 0.45
	}
	best := map[string]eventRule{}
	for _, r := range emotionRules {
		if !r.re.MatchString(text) {
			continue
		}
		if old, ok := best[r.emo]; !ok || math.Abs(r.delta) > math.Abs(old.delta) {
			best[r.emo] = r
		}
	}
	// 基质先动：这一轮的情绪变化读到的就是刚被消息推起来的体内状态。
	if e.brain != nil {
		before := e.brain.Snapshot()
		now := e.now()
		if isOwner {
			e.brain.Apply(subEvOwnerMsg, now)
		}
		seen := map[string]bool{}
		for _, r := range best {
			if ev := substrateEventFor(r.emo, r.why); ev != "" && !seen[ev] {
				seen[ev] = true
				e.brain.Apply(ev, now)
			}
		}
		e.noteSubstrateLocked(before)
	}
	for emo, r := range best {
		e.applyLocked(emo, r.delta, r.why, "rule", scale)
	}
	_ = e.saveLocked()
}

func (e *EmotionEngine) ApplyEvent(emo string, delta float64, why, source string, scale float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if scale == 0 {
		scale = 1
	}
	e.applyLocked(emo, delta, why, source, scale)
	_ = e.saveLocked()
}

func (e *EmotionEngine) ApplyStimulus(kind string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.brain != nil {
		before := e.brain.Snapshot()
		switch kind {
		case subEvThreat, subEvNeglect, subEvComfort, subEvPraise, subEvConflict, subEvCutOff:
			e.brain.Apply(kind, e.now())
		case "insult":
			e.brain.Apply(subEvConflict, e.now())
		}
		e.noteSubstrateLocked(before)
	}
	for _, pair := range stimuli[kind] {
		emo, _ := pair[0].(string)
		delta, _ := pair[1].(float64)
		e.applyLocked(emo, delta, kind, "stimulus", 1)
	}
	_ = e.saveLocked()
}

// Three persistent bands with strict thresholds (no hysteresis): 7000/7500/8500.
// The old 5-band table and exit thresholds are intentionally gone.
const (
	emotionBandLowEnter  = 7000.0
	emotionBandMidEnter  = 7500.0
	emotionBandHighEnter = 8500.0

	// A change line needs a real move, not the drift of decay: one heavy
	// rule is about 2200 unit points, so 600 is "something happened".
	emotionDeltaWindow   = 10 * time.Minute
	emotionDeltaRise     = 600.0
	emotionDeltaCooldown = time.Minute
	emotionDeltaKeep     = 64
)

// bandFor returns the band a value sits in. Thresholds are strict and do not
// depend on the previous band (no hysteresis).
func bandFor(v float64, _ int) int {
	switch {
	case v >= emotionBandHighEnter:
		return 3
	case v >= emotionBandMidEnter:
		return 2
	case v >= emotionBandLowEnter:
		return 1
	}
	return 0
}

func bandLine(key string, band int) string {
	lines, ok := bandLines[key]
	if !ok || band < 1 || band > 3 {
		return ""
	}
	return lines[band-1]
}

// bandFallLine is what the agent says to itself when a band drops. It is the
// "falling" half of the design: no number, just the sense of it easing.
func bandFallLine(key string, from int) string {
	name := emotionNames[key]
	switch from {
	case 3:
		return "那股" + name + "退下去一些了，但还在。"
	case 2:
		return "我缓过来一点了，" + name + "在退。"
	default:
		return "我松下来了，" + name + "在退。"
	}
}

// deltaLine is the "something just happened" line. It only fires while the
// emotion is below the first band, so it never doubles up with bandLine.
func deltaLine(key string, rising bool) string {
	adj, ok := bandAdjectives[key]
	if !ok {
		return ""
	}
	if rising {
		return "我现在" + adj + "。"
	}
	return "我现在没那么" + adj + "了。"
}

func (e *EmotionEngine) pruneDeltasLocked(now time.Time) {
	cut := now.Add(-emotionDeltaWindow).Unix()
	if e.state.DeltaWindowStart > cut {
		cut = e.state.DeltaWindowStart
	}
	keep := e.state.Deltas[:0]
	for _, d := range e.state.Deltas {
		if d.At >= cut {
			keep = append(keep, d)
		}
	}
	e.state.Deltas = keep
}

func (e *EmotionEngine) recordDeltaLocked(key string, sum float64, now time.Time) {
	if sum == 0 {
		return
	}
	e.state.Deltas = append(e.state.Deltas, emotionDelta{At: now.Unix(), Key: key, Sum: sum})
	if len(e.state.Deltas) > emotionDeltaKeep {
		e.state.Deltas = e.state.Deltas[len(e.state.Deltas)-emotionDeltaKeep:]
	}
}

func (e *EmotionEngine) deltaSumLocked(key string) float64 {
	sum := 0.0
	for _, d := range e.state.Deltas {
		if d.Key == key && d.At >= e.state.DeltaWindowStart {
			sum += d.Sum
		}
	}
	return sum
}

// PromptBlock returns the only text the emotion engine may inject into the
// model. It is first-person and never contains reason.
//
// Two channels, by design:
//   - band: while a value sits in 有点/非常/极度, one line is emitted every
//     turn, so the feeling stays present instead of flashing once;
//   - change: when the value is still below the first band, a real move
//     inside emotionDeltaWindow earns one line ("我现在很生气。"). Being in a
//     band silences the change channel for that emotion.
func (e *EmotionEngine) PromptBlock() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	now := e.now()
	e.decayLocked(now)
	if e.state.Bands == nil {
		e.state.Bands = map[string]int{}
	}
	e.pruneDeltasLocked(now)

	var lines []string
	push := func(line string) {
		if line != "" {
			lines = append(lines, line)
		}
	}

	// 12 emotions maintain their own persistent band state. Drops only remove or
	// replace the persistent line; no exit/fall line is ever emitted.
	for _, k := range emotionKeys {
		v := e.state.Values[k]
		prev := e.state.Bands[k]
		band := bandFor(v, prev)
		if band == 0 {
			e.state.Bands[k] = 0
			continue
		}
		if prev == 0 && band >= 2 {
			// 跨两档跳升：先补一条正向变化句。
			line := deltaLine(k, true)
			push(line)
		}
		push(bandLine(k, band))
		e.bodyCues = append(e.bodyCues, EmotionBodyCue{Kind: "band", Key: k, Band: band, At: now})
		if band > prev {
			e.bandRises = append(e.bandRises, emotionBandRise{Key: k, From: prev, To: band, At: now})
		}
		e.state.Bands[k] = band
	}

	// The [心情] prompt channel has a single subject: the current maximum
	// emotion. Threshold changes and reversions replace (gray) the old prompt;
	// below the first band only the 10-minute spike channel can show a 1-minute
	// transient prompt. The old returned lines are kept for preview/tests, but
	// are no longer inserted into the main prompt (# 此刻 is retired).
	maxKey := ""
	maxVal := -1.0
	for _, k := range emotionKeys {
		if v := e.state.Values[k]; v > maxVal {
			maxKey, maxVal = k, v
		}
	}
	if maxKey == "" {
		maxKey = emotionKeys[0]
	}
	maxBand := bandFor(e.state.Values[maxKey], e.state.Bands[maxKey])
	prevKey, prevBand := e.state.PromptKey, e.state.PromptBand
	if prevKey == "" {
		prevKey, prevBand = maxKey, 0
	}

	if maxBand >= 1 {
		if prevBand != maxBand || prevKey != maxKey {
			line := bandLine(maxKey, maxBand)
			kind := "threshold_enter"
			if prevBand != 0 {
				kind = "threshold_change"
			}
			e.pushNoticeLocked(EngineNotice{
				Kind: "emotion", Text: line, Knowledge: KnowledgeInteroception, Importance: 2,
				Visibility: VisibilityAgent, Memory: MemoryDigest,
				EmotionPrompt: "persistent",
			})
			e.behaviorEvents = append(e.behaviorEvents, EmotionBehaviorEvent{
				Kind: kind, Key: maxKey, FromBand: prevBand, ToBand: maxBand, At: now, MoodText: line,
			})
			e.state.PromptKey, e.state.PromptBand, e.state.PromptAt = maxKey, maxBand, now.Unix()
			e.state.Deltas = nil
			e.state.DeltaCooldownUntil = 0
			e.state.DeltaWindowStart = now.Unix()
		} else if e.state.PromptKey == "" {
			e.state.PromptKey, e.state.PromptBand, e.state.PromptAt = maxKey, maxBand, now.Unix()
		}
	} else {
		// Reverting below the first band: the old persistent prompt is grayed,
		// and the below-threshold window starts fresh with the current maximum.
		if prevBand >= 1 || prevKey != maxKey {
			oldLine := ""
			if prevBand >= 1 {
				oldLine = bandLine(prevKey, prevBand)
				if oldLine == "" {
					oldLine = deltaLine(prevKey, true)
				}
				e.behaviorEvents = append(e.behaviorEvents, EmotionBehaviorEvent{
					Kind: "threshold_exit", Key: maxKey, FromBand: prevBand, ToBand: 0, At: now, MoodText: oldLine,
				})
			}
			e.pushNoticeLocked(EngineNotice{
				Kind: "emotion", Text: oldLine, Knowledge: KnowledgeInteroception, Importance: 2,
				Visibility: VisibilityAgent, Memory: MemoryDigest, EmotionPrompt: "clear",
			})
			e.state.Deltas = nil
			e.state.DeltaCooldownUntil = 0
			e.state.DeltaWindowStart = now.Unix()
			e.state.PromptKey, e.state.PromptBand, e.state.PromptAt = maxKey, 0, now.Unix()
		}

		// Below threshold: only the current maximum emotion's 10-minute positive
		// accumulation can trigger a transient [心情] prompt. The trigger starts
		// a global 1-minute cooldown; the next 10-minute window starts at its end.
		if now.Unix() >= e.state.DeltaCooldownUntil {
			sum := e.deltaSumLocked(maxKey)
			if sum >= emotionDeltaRise {
				line := deltaLine(maxKey, true)
				push(line)
				e.bodyCues = append(e.bodyCues, EmotionBodyCue{Kind: "delta", Key: maxKey, At: now})
				e.pushNoticeLocked(EngineNotice{
					Kind: "emotion", Text: line, Knowledge: KnowledgeInteroception, Importance: 2,
					Visibility: VisibilityAgent, Memory: MemoryDigest,
					EmotionPrompt: "transient", Cool: emotionDeltaCooldown, AutoGray: emotionDeltaCooldown,
				})
				e.behaviorEvents = append(e.behaviorEvents, EmotionBehaviorEvent{
					Kind: "spike", Key: maxKey, FromBand: 0, ToBand: 0, At: now, MoodText: line,
				})
				until := now.Add(emotionDeltaCooldown).Unix()
				e.state.DeltaCooldownUntil = until
				e.state.DeltaWindowStart = until
				e.state.Deltas = nil
				if e.state.DeltaAt == nil {
					e.state.DeltaAt = map[string]int64{}
				}
				e.state.DeltaAt[maxKey] = now.Unix()
				e.state.PromptKey, e.state.PromptBand, e.state.PromptAt = maxKey, 0, now.Unix()
			}
		}
	}

	_ = e.saveLocked()
	return strings.Join(lines, "\n")
}

// PromptPreview returns the line the current state would inject, without
// touching prompt bookkeeping or saving state. Docs and /prompt use it so a
// preview never swallows a real "此刻" line.
func (e *EmotionEngine) PromptPreview() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.advanceTransitionsLocked(e.now())
	key := ""
	val := 0.0
	for _, k := range emotionKeys {
		if v := e.state.Values[k]; v >= emotionBandLowEnter && v > val {
			key, val = k, v
		}
	}
	if key == "" {
		return ""
	}
	band := bandFor(val, e.state.Bands[key])
	if band < 1 {
		band = 1
	}
	return bandLine(key, band)
}

func boolInt(v bool, n int64) int64 {
	if v {
		return n
	}
	return 0
}

func reasonBand(v float64) string {
	switch {
	case v <= -70:
		return "崩溃"
	case v < -30:
		return "明显失衡"
	case v <= 30:
		return "还稳"
	case v < 70:
		return "冷静"
	default:
		return "抽离"
	}
}

// BrainState is the diagnostics view of the six substrates. It advances the
// lazy decay first so the numbers are current, then returns a copy; nothing
// here is saved and none of it is ever rendered into a prompt.
func (e *EmotionEngine) BrainState() map[string]any {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.brain == nil {
		return map[string]any{}
	}
	e.brain.Advance(e.now())
	levels := e.brain.Snapshot()
	out := make(map[string]float64, len(levels))
	for k, v := range levels {
		out[k] = math.Round(v*1000) / 1000
	}
	return map[string]any{
		"levels": out,
		"order":  substrateOrder,
		"labels": substrateLabels,
		"habit":  math.Round(e.brain.HabitScale()*100) / 100,
	}
}

// StateView is safe for UI/debug; it never contains prompt text.
func (e *EmotionEngine) StateView() map[string]any {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(e.now())
	values := map[string]float64{}
	display := map[string]float64{}
	loads := map[string]float64{}
	activations := map[string]float64{}
	levels := map[string]int{}
	for _, k := range emotionKeys {
		values[k] = math.Round(e.state.Values[k]*10) / 10
		display[k] = math.Round(fromEmotionUnit(k, e.state.Values[k])*10) / 10
		loads[k] = math.Round(e.state.Load[k]*10) / 10
		activations[k] = math.Round(e.state.Activation[k]*1000) / 1000
		levels[k] = emotionLevel(e.state.Values[k])
	}
	return map[string]any{
		"unit": "act10000", "values": values, "display": display,
		"levels": levels, "bandNames": emotionBandNames, "names": emotionNames,
		"reason":     math.Round(e.state.Reason*10) / 10,
		"reasonHome": math.Round(e.state.ReasonHome*10) / 10,
		"reasonBand": reasonBand(e.state.Reason), "reasonModel": e.state.ReasonModel,
		"style": e.style, "started": e.state.Started,
		"leaveLocked": e.state.LeaveLocked,
		"load":        loads, "activation": activations,
	}
}

func emotionLevel(v float64) int {
	n := 0
	for _, th := range emotionBands {
		if v >= th {
			n++
		}
	}
	return n
}

// DriveInputs feeds the drives: the 12 emotions normalized to 0..1 and the six
// substrate levels. It decays first so the numbers are current, but never
// pushes notices or saves on its own — the drives layer is a read.
func (e *EmotionEngine) DriveInputs(now time.Time) (map[string]float64, map[string]float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(now)
	emo := make(map[string]float64, len(emotionKeys))
	for _, k := range emotionKeys {
		emo[k] = clampFloat(e.state.Values[k]/emotionUnitMax, 0, 1)
	}
	sub := map[string]float64{}
	if e.brain != nil {
		e.brain.Advance(now)
		sub = e.brain.Snapshot()
	}
	return emo, sub
}

func (e *EmotionEngine) Reason() float64 {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.state.Reason
}

func (e *EmotionEngine) Style() string { return e.style }

// MigrateEmotionStateFile converts an old act1000 state.json to act10000.
func MigrateEmotionStateFile(oldPath, newPath string) error {
	b, err := os.ReadFile(oldPath)
	if err != nil {
		return err
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var st emotionState
	if err := json.Unmarshal(b, &st); err != nil {
		return err
	}
	st = normalizeEmotionState(st)
	if st.ReasonHome == 0 && st.Reason != 0 {
		st.ReasonHome = st.Reason
	}
	if st.Values == nil {
		st.Values = map[string]float64{}
	}
	for _, k := range emotionKeys {
		if _, ok := st.Values[k]; !ok {
			st.Values[k] = emotionNeutral
		}
	}
	if err := os.MkdirAll(filepath.Dir(newPath), 0o755); err != nil {
		return err
	}
	out, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(newPath, append(out, '\n'), 0o644)
}

// EmotionEventNames is a stable list used by tests and docs.
func EmotionEventNames() []string {
	out := append([]string(nil), emotionKeys...)
	sort.Strings(out)
	return out
}
