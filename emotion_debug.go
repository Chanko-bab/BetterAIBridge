package main

import (
	"math"
	"time"
)

// 情绪调试：只读快照。给详情页用，也方便以后做 CLI。
// 不进提示词、不写盘（历史只存在进程内存里，重启就没了）。

type emotionSample struct {
	At     int64              `json:"at"`
	Values map[string]float64 `json:"values"`
	Reason float64            `json:"reason"`
}

type emotionDebugParams struct {
	HalfLife                    map[string]float64 `json:"halfLife"`
	Bands                       []float64          `json:"bands"`
	PromptEnter                 float64            `json:"promptEnter"`
	PromptExit                  float64            `json:"promptExit"`
	PromptHold                  float64            `json:"promptHold"`
	PromptEvery                 int                `json:"promptEveryMinutes"`
	ReasonHigh                  float64            `json:"reasonHigh"`
	ReasonLow                   float64            `json:"reasonLow"`
	UpSlope                     float64            `json:"reasonUpSlope"`
	DownSlope                   float64            `json:"reasonDownSlope"`
	RuleCount                   int                `json:"ruleCount"`
	Stimuli                     int                `json:"stimuliCount"`
	LoadHalfLifeMinutes         float64            `json:"loadHalfLifeMinutes"`
	LoadMax                     float64            `json:"loadMax"`
	ActivationHalfLifeMinutes   float64            `json:"activationHalfLifeMinutes"`
	ActivationBase              float64            `json:"activationBase"`
	ActivationReleaseFraction   float64            `json:"activationReleaseFraction"`
	ActivationReleasePerVisible float64            `json:"activationReleasePerVisible"`
	ActivationReleasePerLoad    float64            `json:"activationReleasePerLoad"`
}

type emotionMeter struct {
	Key        string  `json:"key"`
	Name       string  `json:"name"`
	Base       float64 `json:"base"`
	Value      float64 `json:"value"`
	Display    float64 `json:"display"`
	Load       float64 `json:"load"`
	Activation float64 `json:"activation"`
}

type emotionChangeItem struct {
	Key           string  `json:"key"`
	Name          string  `json:"name"`
	Kind          string  `json:"kind"` // main | push | suppress | direct
	Before        float64 `json:"before"`
	After         float64 `json:"after"`
	Delta         float64 `json:"delta"`
	DisplayBefore float64 `json:"displayBefore"`
	DisplayAfter  float64 `json:"displayAfter"`
	DisplayDelta  float64 `json:"displayDelta"`
}

type emotionChangeGroup struct {
	At           int64               `json:"at"` // unix milliseconds
	Source       string              `json:"source"`
	Why          string              `json:"why"`
	MainEmotion  string              `json:"mainEmotion,omitempty"`
	MainName     string              `json:"mainName,omitempty"`
	ReasonBefore float64             `json:"reasonBefore"`
	ReasonAfter  float64             `json:"reasonAfter"`
	Changes      []emotionChangeItem `json:"changes"`
}

type emotionDebug struct {
	Params        emotionDebugParams   `json:"params"`
	Samples       []emotionSample      `json:"samples"`
	Style         string               `json:"style"`
	SeedNote      string               `json:"seedNote"`
	Updated       string               `json:"updatedAt"`
	Meters        []emotionMeter       `json:"meters"`
	LeaveLocked   bool                 `json:"leaveLocked,omitempty"`
	BrainEval     map[string]any       `json:"brainEval,omitempty"`
	RecentChanges []emotionChangeGroup `json:"recentChanges"`
}

func currentEmotionDebugParams() emotionDebugParams {
	half := map[string]float64{}
	for k, v := range emotionHalfLife {
		half[k] = v
	}
	return emotionDebugParams{
		HalfLife:                    half,
		Bands:                       append([]float64{}, emotionBands...),
		PromptEnter:                 promptEnter,
		PromptExit:                  promptExit,
		PromptHold:                  promptHold,
		PromptEvery:                 int(promptEvery / time.Minute),
		ReasonHigh:                  reasonHighLine,
		ReasonLow:                   reasonLowLine,
		UpSlope:                     reasonUpSlope,
		DownSlope:                   reasonDownSlope,
		RuleCount:                   len(emotionRules),
		Stimuli:                     len(stimuli),
		LoadHalfLifeMinutes:         loadHalfLifeMinutes,
		LoadMax:                     loadMax,
		ActivationHalfLifeMinutes:   activationHalfLifeMinutes,
		ActivationBase:              activationBase,
		ActivationReleaseFraction:   activationReleaseFraction,
		ActivationReleasePerVisible: activationReleasePerVisible,
		ActivationReleasePerLoad:    activationReleasePerLoad,
	}
}

// emotionHistoryWindow 是内存里保留的采样点数。写入时即时采一点，空闲时
// 仍由每分钟的兜底采样补上衰减轨迹。
const (
	emotionHistoryWindow = 600
	emotionChangeLogMax  = 80
	emotionChangeLogAge  = 4 * time.Hour
)

func rounded10(v float64) float64 { return math.Round(v*10) / 10 }

func newEmotionChangeItem(key, kind string, before, after float64) emotionChangeItem {
	db := rounded10(fromEmotionUnit(key, before))
	da := rounded10(fromEmotionUnit(key, after))
	return emotionChangeItem{
		Key: key, Name: emotionNames[key], Kind: kind,
		Before: rounded10(before), After: rounded10(after), Delta: rounded10(after - before),
		DisplayBefore: db, DisplayAfter: da, DisplayDelta: rounded10(da - db),
	}
}

func (e *EmotionEngine) recordChangeGroupLocked(at time.Time, source, why, main string, reasonBefore, reasonAfter float64, changes []emotionChangeItem) {
	if len(changes) == 0 && reasonBefore == reasonAfter {
		return
	}
	cut := at.Add(-emotionChangeLogAge).UnixMilli()
	keep := e.changeLog[:0]
	for _, g := range e.changeLog {
		if g.At >= cut {
			keep = append(keep, g)
		}
	}
	e.changeLog = keep
	g := emotionChangeGroup{
		At: at.UnixMilli(), Source: source, Why: why, MainEmotion: main,
		ReasonBefore: rounded10(reasonBefore), ReasonAfter: rounded10(reasonAfter),
		Changes: append([]emotionChangeItem{}, changes...),
	}
	if main != "" {
		g.MainName = emotionNames[main]
	}
	e.changeLog = append(e.changeLog, g)
	if len(e.changeLog) > emotionChangeLogMax {
		e.changeLog = append([]emotionChangeGroup{}, e.changeLog[len(e.changeLog)-emotionChangeLogMax:]...)
	}
}

func (e *EmotionEngine) appendSampleValuesLocked(now time.Time, overrides map[string]float64) {
	values := map[string]float64{}
	for _, k := range emotionKeys {
		v := e.state.Values[k]
		if ov, ok := overrides[k]; ok {
			v = ov
		}
		values[k] = v
	}
	reason := e.state.Reason
	// 同一秒里的多次写入只保留最后一个快照，避免小图出现同一横坐标的重复点。
	if n := len(e.history); n > 0 && e.history[n-1].At == now.Unix() {
		e.history[n-1] = emotionSample{At: now.Unix(), Values: values, Reason: reason}
	} else {
		e.history = append(e.history, emotionSample{At: now.Unix(), Values: values, Reason: reason})
	}
	cut := now.Add(-emotionChangeLogAge).Unix()
	first := 0
	for first < len(e.history) && e.history[first].At < cut {
		first++
	}
	if first > 0 {
		e.history = append([]emotionSample{}, e.history[first:]...)
	}
	if len(e.history) > emotionHistoryWindow {
		e.history = append([]emotionSample{}, e.history[len(e.history)-emotionHistoryWindow:]...)
	}
}

func (e *EmotionEngine) maybeSampleLocked(now time.Time) {
	if !e.lastSampleAt.IsZero() && now.Sub(e.lastSampleAt) < time.Minute {
		return
	}
	e.lastSampleAt = now
	e.appendSampleValuesLocked(now, nil)
}

// sampleChangeLocked forces a sample after a real write. overrides lets the
// brain-eval path record its planned final targets before the 1.5s ramp ends.
func (e *EmotionEngine) sampleChangeLocked(now time.Time, overrides map[string]float64) {
	e.lastSampleAt = now
	e.appendSampleValuesLocked(now, overrides)
}

func (e *EmotionEngine) Debug() emotionDebug {
	e.mu.Lock()
	defer e.mu.Unlock()
	now := e.now()
	e.advanceTransitionsLocked(now)
	if len(e.history) == 0 {
		e.maybeSampleLocked(now)
	}
	samples := make([]emotionSample, 0, len(e.history))
	for _, s := range e.history {
		values := map[string]float64{}
		for k, v := range s.Values {
			values[k] = v
		}
		samples = append(samples, emotionSample{At: s.At, Values: values, Reason: s.Reason})
	}
	meters := make([]emotionMeter, 0, len(emotionKeys))
	for _, k := range emotionKeys {
		v := e.state.Values[k]
		db := rounded10(fromEmotionUnit(k, v))
		meters = append(meters, emotionMeter{
			Key:        k,
			Name:       emotionNames[k],
			Base:       rounded10(e.baselineLocked(k)),
			Value:      rounded10(v),
			Display:    db,
			Load:       rounded10(e.state.Load[k]),
			Activation: math.Round(e.state.Activation[k]*1000) / 1000,
		})
	}
	recent := make([]emotionChangeGroup, 0, len(e.changeLog))
	for i := len(e.changeLog) - 1; i >= 0; i-- {
		g := e.changeLog[i]
		g.Changes = append([]emotionChangeItem{}, g.Changes...)
		recent = append(recent, g)
	}
	return emotionDebug{
		Params:        currentEmotionDebugParams(),
		Samples:       samples,
		Style:         e.style,
		SeedNote:      "变化时即时采点，空闲时每分钟兜底；最多 600 点、最近 4 小时，重启清零。",
		Updated:       now.Format("2006-01-02 15:04:05"),
		Meters:        meters,
		LeaveLocked:   e.state.LeaveLocked,
		RecentChanges: recent,
	}
}
