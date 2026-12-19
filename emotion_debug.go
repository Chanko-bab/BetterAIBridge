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

type emotionDebug struct {
	Params      emotionDebugParams `json:"params"`
	Samples     []emotionSample    `json:"samples"`
	Style       string             `json:"style"`
	SeedNote    string             `json:"seedNote"`
	Updated     string             `json:"updatedAt"`
	Meters      []emotionMeter     `json:"meters"`
	LeaveLocked bool               `json:"leaveLocked,omitempty"`
	BrainEval   map[string]any     `json:"brainEval,omitempty"`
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

// emotionHistoryWindow 是内存里保留的分钟数（一分钟一个点）。
const emotionHistoryWindow = 240

func (e *EmotionEngine) maybeSampleLocked(now time.Time) {
	if !e.lastSampleAt.IsZero() && now.Sub(e.lastSampleAt) < time.Minute {
		return
	}
	e.lastSampleAt = now
	values := map[string]float64{}
	for _, k := range emotionKeys {
		values[k] = e.state.Values[k]
	}
	e.history = append(e.history, emotionSample{
		At:     now.Unix(),
		Values: values,
		Reason: e.state.Reason,
	})
	if len(e.history) > emotionHistoryWindow {
		e.history = append([]emotionSample{}, e.history[len(e.history)-emotionHistoryWindow:]...)
	}
}

func (e *EmotionEngine) Debug() emotionDebug {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.advanceTransitionsLocked(e.now())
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
		meters = append(meters, emotionMeter{
			Key:        k,
			Name:       emotionNames[k],
			Base:       math.Round(e.baselineLocked(k)*10) / 10,
			Value:      math.Round(v*10) / 10,
			Display:    math.Round(fromEmotionUnit(k, v)*10) / 10,
			Load:       math.Round(e.state.Load[k]*10) / 10,
			Activation: math.Round(e.state.Activation[k]*1000) / 1000,
		})
	}
	return emotionDebug{
		Params:      currentEmotionDebugParams(),
		Samples:     samples,
		Style:       e.style,
		SeedNote:    "历史每 60 秒一个点，只保留最近 4 小时；重启清零。",
		Updated:     e.now().Format("2006-01-02 15:04:05"),
		Meters:      meters,
		LeaveLocked: e.state.LeaveLocked,
	}
}
