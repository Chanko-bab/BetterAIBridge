// #意识机 · #调度
package main

import (
	"context"
	"math"
	"math/rand"
	"strings"
	"sync"
	"time"
)

// ConsciousDirector is the always-on third body branch. It is NOT a BodyMode:
// BodyModeAuto/BodyModeActive and both existing machines stay untouched. It is
// controlled by two branches of the small action model:
//
//   - conscious behavior: speech-window trigger + f; may pick god/form/god+form;
//   - unconscious natural behavior: emotion-event trigger + f; reads [心情]
//     and may pick a form only (the god stays with code).
//
// It has its own in-flight/timeout state and only dispatches queued body
// commands; it never enables preemption and never reuses autoInFlight/autoSeq.
type ConsciousDirector struct {
	k *Kernel

	mu sync.Mutex

	chooseConscious func(context.Context, consciousRequest) (consciousChoice, bool)
	chooseNatural   func(context.Context, naturalRequest) (naturalChoice, bool)

	profile    string
	activity   float64
	inhibition float64
	// Test seams: roll defaults to rand.Float64; now defaults to time.Now.
	roll func() float64
	now  func() time.Time

	actionTimes []int64
	quietUntil  time.Time

	speechInFlight bool
	naturalQueue   []EmotionBehaviorEvent
	naturalRunning bool
}

// ConsciousSpeechResult is returned to the frontend speech gate so it knows
// whether to wait for a form (and retry after it ends) or move to next segment.
type ConsciousSpeechResult struct {
	Triggered bool `json:"triggered"`
	HasForm   bool `json:"hasForm"`
}

const consciousSpeechMaxWait = 15 * time.Second
const consciousNaturalTimeout = 15 * time.Second
const consciousSpeechGodHoldMs = 2500

func NewConsciousDirector(k *Kernel) *ConsciousDirector {
	d := &ConsciousDirector{
		k:          k,
		profile:    "realistic",
		activity:   0.45,
		inhibition: 0.45,
		roll:       rand.Float64,
		now:        time.Now,
	}
	d.chooseConscious = d.defaultChooseConscious
	d.chooseNatural = d.defaultChooseNatural
	return d
}

func (d *ConsciousDirector) clock() time.Time {
	if d.now != nil {
		return d.now()
	}
	return time.Now()
}

func clamp01(v float64) float64 {
	if math.IsNaN(v) {
		return 0
	}
	return math.Max(0, math.Min(1, v))
}

// ConsciousF is the single shared dynamic f. activity = 爱动, inhibition = 抑制.
func ConsciousF(activity, inhibition float64) float64 {
	return math.Max(0.05, math.Min(0.90, 0.20+0.50*clamp01(activity)-0.50*clamp01(inhibition)))
}

func (d *ConsciousDirector) SetProfile(profile string) {
	if d == nil {
		return
	}
	profile = strings.TrimSpace(profile)
	if profile == "" {
		return
	}
	d.mu.Lock()
	d.profile = profile
	d.mu.Unlock()
}

// ObserveUserText supplies a light explicit-inhibition cue (e.g. 安静/别动).
func (d *ConsciousDirector) ObserveUserText(text string) {
	if d == nil {
		return
	}
	t := strings.TrimSpace(text)
	if t == "" {
		return
	}
	for _, cue := range []string{"别动", "安静", "先别动", "停一下", "别乱动", "不要动"} {
		if strings.Contains(t, cue) {
			d.mu.Lock()
			d.quietUntil = d.clock().Add(time.Minute)
			d.mu.Unlock()
			return
		}
	}
}

// NoteAction records a successful foreground action for 爱动's recent-activity
// term. Called from body command dispatch.
func (d *ConsciousDirector) NoteAction() {
	if d == nil {
		return
	}
	now := d.clock().Unix()
	d.mu.Lock()
	d.actionTimes = append(d.actionTimes, now)
	if len(d.actionTimes) > 32 {
		d.actionTimes = d.actionTimes[len(d.actionTimes)-32:]
	}
	d.mu.Unlock()
}

// refreshDriveLocked estimates 爱动/抑制 from existing state. The formula is
// deliberately small and tunable; it never touches the model prompts.
func (d *ConsciousDirector) refreshDriveLocked(now time.Time) {
	base := 0.45
	switch d.profile {
	case "realistic":
		base = 0.35
	case "anime":
		base = 0.50
	case "streamer":
		base = 0.65
	}
	keep := make([]int64, 0, len(d.actionTimes))
	for _, at := range d.actionTimes {
		if now.Unix()-at <= 60 {
			keep = append(keep, at)
		}
	}
	d.actionTimes = keep
	recent := clamp01(float64(len(keep)) / 3.0)

	high := 0.0
	low := 0.0
	if d.k != nil && d.k.emotion != nil {
		values := d.k.emotion.ValuesSnapshot()
		highKeys := []string{"joy", "surprise", "anger", "pride", "love"}
		lowKeys := []string{"sadness", "anxiety", "fear", "shame"}
		for _, key := range highKeys {
			high += clamp01((values[key] - 5000) / 5000)
		}
		high /= float64(len(highKeys))
		for _, key := range lowKeys {
			low += clamp01((5000 - values[key]) / 5000)
		}
		low /= float64(len(lowKeys))
	}
	calm := 0.0
	if d.k != nil && d.k.emotion != nil && d.k.emotion.DominantEmotionKey() == "calm" {
		calm = 1
	}
	quiet := 0.0
	if !d.quietUntil.IsZero() && d.quietUntil.After(now) {
		quiet = 1
	}
	d.activity = clamp01(0.45*base + 0.30*recent + 0.25*high)
	d.inhibition = clamp01(0.50*low + 0.25*calm + 0.25*quiet)
}

func (d *ConsciousDirector) rollLocked() (bool, float64) {
	f := ConsciousF(d.activity, d.inhibition)
	r := 0.5
	if d.roll != nil {
		r = d.roll()
	} else {
		r = rand.Float64()
	}
	return r < f, f
}

// semanticTables builds the conscious-only god table and the semantic action

func (d *ConsciousDirector) SpeechPoint(windowMs int, profile string) ConsciousSpeechResult {
	if d == nil || windowMs <= 0 {
		return ConsciousSpeechResult{}
	}
	d.mu.Lock()
	if d.speechInFlight {
		d.mu.Unlock()
		return ConsciousSpeechResult{}
	}
	d.speechInFlight = true
	if strings.TrimSpace(profile) != "" {
		d.profile = profile
	}
	now := d.clock()
	d.refreshDriveLocked(now)
	hit, _ := d.rollLocked()
	d.mu.Unlock()
	defer func() {
		d.mu.Lock()
		d.speechInFlight = false
		d.mu.Unlock()
	}()
	if !hit {
		return ConsciousSpeechResult{}
	}

	mood := ""
	emotionKey := ""
	band := 0
	if d.k != nil && d.k.emotion != nil {
		mood = d.k.emotion.CurrentPromptText()
		emotionKey = d.k.emotion.DominantEmotionKey()
		band = d.k.emotion.BandSnapshot()[emotionKey]
	}
	gods, actions, actionIDs := d.semanticTables(emotionKey, d.profile)
	req := consciousRequest{MoodText: mood, Gods: gods, Actions: actions}
	if d.k != nil {
		if d.k.emotion != nil {
			req.Emotion = emotionKey
			req.Band = band
		}
		if d.k.bodyDirector != nil {
			req.Window = d.k.bodyDirector.sessionWindow(HubEvent{})
		}
	}
	wait := time.Duration(windowMs) * time.Millisecond
	if wait > consciousSpeechMaxWait {
		wait = consciousSpeechMaxWait
	}
	deadline := time.Now().Add(wait)
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	defer cancel()
	choice, ok := d.chooseConscious(ctx, req)
	if !ok || ctx.Err() != nil || !time.Now().Before(deadline) {
		return ConsciousSpeechResult{}
	}
	actionID := ""
	if choice.Action != "" {
		actionID = actionIDs[choice.Action]
	}
	spiritID, spiritKind := "", ""
	if choice.Spirit != "" {
		for _, g := range gods {
			if strings.EqualFold(g.Name, choice.Spirit) {
				spiritID, spiritKind = g.ID, g.Kind
				break
			}
		}
	}
	if actionID == "" && spiritID == "" {
		return ConsciousSpeechResult{}
	}
	hold := 0
	if spiritID != "" && actionID == "" {
		hold = consciousSpeechGodHoldMs
	}
	ok, _ = d.k.DispatchBodyCommand(BodyCommand{
		Kind: "conscious", ID: "conscious", Priority: 2, Source: "conscious",
		SpiritKind: spiritKind, Spirit: spiritID, Action: actionID, HoldMs: hold,
	})
	if !ok {
		return ConsciousSpeechResult{}
	}
	return ConsciousSpeechResult{Triggered: true, HasForm: actionID != ""}
}

// HandleEmotionEvents queues code-layer emotion events for the natural branch.
// Each event independently draws f; only a hit calls the natural model branch.
func (d *ConsciousDirector) HandleEmotionEvents(events []EmotionBehaviorEvent) {
	if d == nil || len(events) == 0 {
		return
	}
	d.mu.Lock()
	d.naturalQueue = append(d.naturalQueue, events...)
	start := !d.naturalRunning
	d.naturalRunning = true
	d.mu.Unlock()
	if start {
		go d.drainNaturalEvents()
	}
}

func (d *ConsciousDirector) drainNaturalEvents() {
	for {
		d.mu.Lock()
		if len(d.naturalQueue) == 0 {
			d.naturalRunning = false
			d.mu.Unlock()
			return
		}
		ev := d.naturalQueue[0]
		d.naturalQueue = d.naturalQueue[1:]
		d.mu.Unlock()
		d.processNaturalEvent(ev)
	}
}

func (d *ConsciousDirector) processNaturalEvent(ev EmotionBehaviorEvent) {
	if d == nil || d.k == nil {
		return
	}
	d.mu.Lock()
	now := d.clock()
	d.refreshDriveLocked(now)
	hit, _ := d.rollLocked()
	d.mu.Unlock()
	if !hit {
		return
	}
	_, actions, actionIDs := d.semanticTables(ev.Key, d.profile)
	mood := strings.TrimSpace(ev.MoodText)
	if mood == "" && d.k.emotion != nil {
		mood = d.k.emotion.CurrentPromptText()
	}
	req := naturalRequest{MoodText: mood, Emotion: ev.Key, Band: ev.ToBand, Actions: actions}
	ctx, cancel := context.WithTimeout(context.Background(), consciousNaturalTimeout)
	defer cancel()
	deadline := time.Now().Add(consciousNaturalTimeout)
	choice, ok := d.chooseNatural(ctx, req)
	if !ok || ctx.Err() != nil || !time.Now().Before(deadline) || choice.Action == "" {
		return
	}
	actionID := actionIDs[choice.Action]
	if actionID == "" {
		return
	}
	_, _ = d.k.DispatchBodyCommand(BodyCommand{
		Kind: "conscious", ID: "conscious", Priority: 2, Source: "natural",
		Action: actionID,
	})
}

// WaitIdle is a test helper that waits until queued natural events are drained.
func (d *ConsciousDirector) WaitIdle(timeout time.Duration) bool {
	if d == nil {
		return true
	}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		d.mu.Lock()
		busy := d.naturalRunning || len(d.naturalQueue) > 0
		d.mu.Unlock()
		if !busy {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return false
}
