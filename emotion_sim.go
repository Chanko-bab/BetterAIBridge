package main

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 离线情绪模拟器：不联网、不进提示词，只用来给调参找标尺。
// 用法：betteraibridge.exe --emotion-sim 傲娇 [--script 被骂] [--hours 6]

type simStep struct {
	At   time.Duration
	Text string
	Kind string // 空 = 发一句话（会走关键词规则）；非空 = ApplyStimulus(kind)
}

type simScript struct {
	Label string
	Steps []simStep
}

var emotionSimScripts = map[string]simScript{
	"被夸": {Label: "被夸", Steps: []simStep{
		{At: 0, Text: "你今天真棒，干得漂亮"},
		{At: 3 * time.Minute, Text: "太厉害了，真聪明"},
		{At: 12 * time.Minute, Text: "不错啊，挺好的"},
	}},
	"被骂": {Label: "被骂", Steps: []simStep{
		{At: 0, Text: "你真笨，闭嘴"},
		{At: 2 * time.Minute, Text: "滚开，别烦我"},
		{At: 9 * time.Minute, Text: "你就是个废物"},
	}},
	"被冷落": {Label: "被冷落", Steps: []simStep{
		{At: 0, Kind: "neglect"},
		{At: 20 * time.Minute, Kind: "neglect"},
		{At: 45 * time.Minute, Kind: "neglect"},
	}},
	"被吓": {Label: "被吓", Steps: []simStep{
		{At: 0, Text: "好可怕，流了好多血"},
		{At: 4 * time.Minute, Text: "有刀，吓死我了"},
	}},
	"亲密": {Label: "亲密", Steps: []simStep{
		{At: 0, Text: "喜欢你，抱抱"},
		{At: 5 * time.Minute, Text: "亲亲，宝贝"},
	}},
	"道歉": {Label: "道歉", Steps: []simStep{
		{At: 0, Text: "对不起，我错了"},
		{At: 6 * time.Minute, Text: "抱歉，别生气"},
	}},
	"连续被骂": {Label: "连续被骂", Steps: continuousSteps("你真笨，闭嘴", 15, 2*time.Minute)},
	"连续被夸": {Label: "连续被夸", Steps: continuousSteps("你今天真棒，干得漂亮", 15, 2*time.Minute)},
	"一句重话": {Label: "一句重话", Steps: []simStep{
		{At: 0, Text: "你真笨，闭嘴"},
	}},
}

// continuousSteps 每隔 gap 发一句，用来测「持续刺激下会不会真的顶到提示线」。
func continuousSteps(text string, count int, gap time.Duration) []simStep {
	steps := make([]simStep, 0, count)
	for i := 0; i < count; i++ {
		steps = append(steps, simStep{At: time.Duration(i) * gap, Text: text})
	}
	return steps
}

type simEmotion struct {
	Key     string  `json:"key"`
	Name    string  `json:"name"`
	Peak    float64 `json:"peak"`    // 最高显示值（显示 -50…0…+50，内部值 ÷ 100 − 50）
	End     float64 `json:"end"`     // 结束时显示值
	FallMin float64 `json:"fallMin"` // 从峰值回落到 37%（63% 已衰减）的分钟数；未回落记 -1
}

type simReport struct {
	Style         string       `json:"style"`
	Script        string       `json:"script"`
	Hours         float64      `json:"hours"`
	Peaks         []simEmotion `json:"emotions"`
	EnterCount    int          `json:"enterCount"`    // 跨过 7500 的次数
	PromptMin     int          `json:"promptMinutes"` // 注入提示的分钟数
	PromptRatio   float64      `json:"promptRatio"`   // 注入分钟 / 总分钟
	Oscillations  int          `json:"oscillations"`  // 进入→退出 的来回次数
	HoldMax       float64      `json:"holdMaxMinutes"`
	ReasonStart   float64      `json:"reasonStart"`
	ReasonEnd     float64      `json:"reasonEnd"`
	ActivationMax float64      `json:"activationMax"`
}

func runEmotionSim(style, scriptName string, hours float64) (simReport, error) {
	script, ok := emotionSimScripts[scriptName]
	if !ok {
		names := make([]string, 0, len(emotionSimScripts))
		for k := range emotionSimScripts {
			names = append(names, k)
		}
		sort.Strings(names)
		return simReport{}, fmt.Errorf("没有这个剧本：%s（可选：%s）", scriptName, strings.Join(names, "、"))
	}
	if hours <= 0 {
		hours = 6
	}
	dir, err := os.MkdirTemp("", "bab-emotion-sim-*")
	if err != nil {
		return simReport{}, err
	}
	defer os.RemoveAll(dir)

	base := time.Date(2026, 1, 5, 12, 0, 0, 0, time.Local)
	cur := base
	e, err := NewEmotionEngine(dir, style)
	if err != nil {
		return simReport{}, err
	}
	// 重新按回放时钟初始化：清空后重新播种，保证起始值与固定时间无关。
	e.clock = func() time.Time { return cur }
	e.mu.Lock()
	e.state = e.blank()
	e.seedLocked()
	e.state.UpdatedAt = float64(cur.Unix())
	e.mu.Unlock()

	reasonStart := e.state.Reason

	type peakInfo struct {
		peak   float64
		peakAt time.Time
		fallAt time.Time
	}
	peaks := map[string]*peakInfo{}
	for _, key := range emotionKeys {
		peaks[key] = &peakInfo{fallAt: time.Time{}}
	}

	total := time.Duration(hours * float64(time.Hour))
	// 1 分钟一步；事件与提示采样都落在这条时间轴上。
	enters, exits := 0, 0
	promptMinutes := 0
	holdStart := time.Time{}
	holdMax := 0.0
	prevIn := false
	maxActivation := 0.0

	step := time.Minute
	eventIdx := 0
	last := base
	for t := time.Duration(0); t <= total; t += step {
		cur = base.Add(t)
		for eventIdx < len(script.Steps) {
			ev := script.Steps[eventIdx]
			if ev.At > t {
				break
			}
			if ev.Kind != "" {
				e.ApplyStimulus(ev.Kind)
			} else {
				e.NoteMessage(ev.Text, true)
			}
			eventIdx++
		}
		e.mu.Lock()
		e.decayLocked(cur)
		vals := make(map[string]float64, len(e.state.Values))
		for k, v := range e.state.Values {
			vals[k] = v
		}
		for _, a := range e.state.Activation {
			if a > maxActivation {
				maxActivation = a
			}
		}
		e.mu.Unlock()

		for k, v := range vals {
			p := peaks[k]
			if v > p.peak {
				p.peak = v
				p.peakAt = cur
				p.fallAt = time.Time{}
			}
			if p.peak > 0 && p.fallAt.IsZero() && cur.After(p.peakAt) {
				if p.peak-float64(emotionNeutral) > 0 && v <= float64(emotionNeutral)+(p.peak-float64(emotionNeutral))*0.37 {
					p.fallAt = cur
				}
			}
		}

		in := false
		for _, v := range vals {
			if v >= promptEnter {
				in = true
			}
		}
		if in {
			promptMinutes++
			if !prevIn {
				enters++
			}
			if holdStart.IsZero() {
				holdStart = cur
			}
		} else {
			if prevIn {
				exits++
			}
			holdStart = time.Time{}
		}
		if !holdStart.IsZero() {
			if d := cur.Sub(holdStart).Minutes(); d > holdMax {
				holdMax = d
			}
		}
		prevIn = in
		last = cur
	}
	_ = last

	endVals := make(map[string]float64, len(e.state.Values))
	e.mu.Lock()
	for k, v := range e.state.Values {
		endVals[k] = v
	}
	e.mu.Unlock()

	out := simReport{
		Style:         style,
		Script:        script.Label,
		Hours:         hours,
		EnterCount:    enters,
		PromptMin:     promptMinutes,
		Oscillations:  exits,
		HoldMax:       holdMax,
		ReasonStart:   math.Round(reasonStart*10) / 10,
		ReasonEnd:     math.Round(e.state.Reason*10) / 10,
		ActivationMax: math.Round(maxActivation*1000) / 1000,
	}
	for _, key := range emotionKeys {
		p := peaks[key]
		fall := -1.0
		if !p.fallAt.IsZero() {
			fall = math.Round(p.fallAt.Sub(p.peakAt).Minutes()*10) / 10
		}
		out.Peaks = append(out.Peaks, simEmotion{
			Key:     key,
			Name:    emotionNames[key],
			Peak:    math.Round(displayValue(p.peak)*10) / 10,
			End:     math.Round(displayValue(endVals[key])*10) / 10,
			FallMin: fall,
		})
	}
	if hours > 0 {
		out.PromptRatio = math.Round(float64(promptMinutes)/(hours*60)*1000) / 1000
	}
	_ = filepath.Separator
	return out, nil
}

func displayValue(unit float64) float64 {
	return clamp(unit/100-50, -50, 50)
}
