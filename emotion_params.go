package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"
)

// 情绪参数外置：默认值嵌在 emotion_params.json；
// 数据根下的同名文件可以覆盖（改完重启启动器生效）。
// 这里只做「读、校验、套用」，默认值与代码里的旧值逐项一致。

//go:embed emotion_params.json
var emotionParamsFS embed.FS

type inhibitParam struct {
	Src    string  `json:"src"`
	Dst    string  `json:"dst"`
	Weight float64 `json:"weight"`
}

type ruleParam struct {
	Pattern string  `json:"pattern"`
	Emotion string  `json:"emotion"`
	Delta   float64 `json:"delta"`
	Why     string  `json:"why"`
}

type emotionParamsFile struct {
	Version  int                `json:"version"`
	Note     string             `json:"note"`
	HalfLife map[string]float64 `json:"halfLife"`
	Bands    []float64          `json:"bands"`
	Prompt   struct {
		Enter        float64 `json:"enter"`
		Exit         float64 `json:"exit"`
		Hold         float64 `json:"hold"`
		EveryMinutes int     `json:"everyMinutes"`
	} `json:"prompt"`
	Reason struct {
		High      float64    `json:"high"`
		Low       float64    `json:"low"`
		UpSlope   float64    `json:"upSlope"`
		DownSlope float64    `json:"downSlope"`
		UpClamp   [2]float64 `json:"upClamp"`
		DownClamp [2]float64 `json:"downClamp"`
	} `json:"reason"`
	Load struct {
		HalfLifeMinutes float64 `json:"halfLifeMinutes"`
		Max             float64 `json:"max"`
	} `json:"load"`
	Activation struct {
		HalfLifeMinutes   float64 `json:"halfLifeMinutes"`
		Base              float64 `json:"base"`
		ReleaseFraction   float64 `json:"releaseFraction"`
		ReleasePerVisible float64 `json:"releasePerVisible"`
		ReleasePerLoad    float64 `json:"releasePerLoad"`
	} `json:"activation"`
	Inhibit []inhibitParam      `json:"inhibit"`
	Rules   []ruleParam         `json:"rules"`
	Stimuli map[string][][2]any `json:"stimuli"`
}

func defaultEmotionParams() emotionParamsFile {
	raw, err := emotionParamsFS.ReadFile("emotion_params.json")
	if err != nil {
		panic("embedded emotion_params.json missing: " + err.Error())
	}
	var p emotionParamsFile
	if err := json.Unmarshal(raw, &p); err != nil {
		panic("embedded emotion_params.json invalid: " + err.Error())
	}
	return p
}

// LoadEmotionParams 读取数据根下的覆盖文件。
// 文件不存在 = 用默认值（不是错误）；解析失败 = 返回 warning，继续用默认值。
func LoadEmotionParams(path string) (warnings []string, err error) {
	raw, readErr := os.ReadFile(path)
	if readErr != nil {
		if os.IsNotExist(readErr) {
			return nil, nil
		}
		return nil, readErr
	}
	text := strings.TrimPrefix(string(raw), "\ufeff")
	var p emotionParamsFile
	if e := json.Unmarshal([]byte(text), &p); e != nil {
		return []string{fmt.Sprintf("emotion_params: 解析失败（%v），继续用默认值", e)}, nil
	}
	return applyEmotionParams(p), nil
}

// applyEmotionParams 逐项套用；越界或缺项时保留默认值并给出提示。
func applyEmotionParams(p emotionParamsFile) (warnings []string) {
	def := defaultEmotionParams()

	half := map[string]float64{}
	for _, key := range emotionKeys {
		half[key] = def.HalfLife[key]
	}
	for key, v := range p.HalfLife {
		if _, ok := half[key]; !ok {
			warnings = append(warnings, "emotion_params: halfLife 里有未知情绪 "+key)
			continue
		}
		if v < 1 || v > 100000 {
			warnings = append(warnings, fmt.Sprintf("emotion_params: halfLife.%s=%v 越界（1–100000），忽略", key, v))
			continue
		}
		half[key] = v
	}
	emotionHalfLife = half

	if len(p.Bands) > 0 {
		ok := len(p.Bands) == 3 && p.Bands[0] == 7000 && p.Bands[1] == 7500 && p.Bands[2] == 8500
		if !ok {
			warnings = append(warnings, "emotion_params: bands 固定为 7000/7500/8500，忽略")
		}
	}

	if p.Prompt.Enter > 0 && p.Prompt.Exit > 0 && p.Prompt.Exit < p.Prompt.Enter &&
		p.Prompt.Hold >= p.Prompt.Enter && p.Prompt.Hold <= emotionUnitMax {
		promptEnter, promptExit, promptHold = p.Prompt.Enter, p.Prompt.Exit, p.Prompt.Hold
	} else if p.Prompt.Enter != 0 || p.Prompt.Exit != 0 || p.Prompt.Hold != 0 {
		warnings = append(warnings, "emotion_params: prompt 阈值不满足 exit < enter ≤ hold ≤ 10000，忽略")
	}
	if p.Prompt.EveryMinutes >= 5 && p.Prompt.EveryMinutes <= 240 {
		promptEvery = time.Duration(p.Prompt.EveryMinutes) * time.Minute
	} else if p.Prompt.EveryMinutes != 0 {
		warnings = append(warnings, "emotion_params: prompt.everyMinutes 需在 5–240 之间，忽略")
	}

	if p.Reason.High > 0 && p.Reason.High <= reasonMax {
		reasonHighLine = p.Reason.High
	}
	if p.Reason.Low < 0 && p.Reason.Low >= reasonMin {
		reasonLowLine = p.Reason.Low
	}
	if p.Reason.UpSlope >= 0 && p.Reason.UpSlope <= 0.02 {
		reasonUpSlope = p.Reason.UpSlope
	}
	if p.Reason.DownSlope >= 0 && p.Reason.DownSlope <= 0.02 {
		reasonDownSlope = p.Reason.DownSlope
	}
	if p.Reason.UpClamp[0] > 0 && p.Reason.UpClamp[0] <= p.Reason.UpClamp[1] && p.Reason.UpClamp[1] <= 2 {
		reasonUpClamp = p.Reason.UpClamp
	}
	if p.Reason.DownClamp[0] >= 1 && p.Reason.DownClamp[0] <= p.Reason.DownClamp[1] && p.Reason.DownClamp[1] <= 3 {
		reasonDownClamp = p.Reason.DownClamp
	}

	if p.Load.HalfLifeMinutes != 0 {
		if p.Load.HalfLifeMinutes >= 0.5 && p.Load.HalfLifeMinutes <= 100000 {
			loadHalfLifeMinutes = p.Load.HalfLifeMinutes
		} else {
			warnings = append(warnings, "emotion_params: load.halfLifeMinutes 需在 0.5–100000 之间，忽略")
		}
	}
	if p.Load.Max != 0 {
		if p.Load.Max > 0 && p.Load.Max <= emotionUnitMax {
			loadMax = p.Load.Max
		} else {
			warnings = append(warnings, "emotion_params: load.max 需在 0–10000 之间，忽略")
		}
	}
	if p.Activation.HalfLifeMinutes != 0 {
		if p.Activation.HalfLifeMinutes >= 0.1 && p.Activation.HalfLifeMinutes <= 720 {
			activationHalfLifeMinutes = p.Activation.HalfLifeMinutes
		} else {
			warnings = append(warnings, "emotion_params: activation.halfLifeMinutes 需在 0.1–720 之间，忽略")
		}
	}
	if p.Activation.Base != 0 {
		if p.Activation.Base >= 0 && p.Activation.Base <= 1 {
			activationBase = p.Activation.Base
		} else {
			warnings = append(warnings, "emotion_params: activation.base 需在 0–1 之间，忽略")
		}
	}
	if p.Activation.ReleaseFraction != 0 {
		if p.Activation.ReleaseFraction >= 0 && p.Activation.ReleaseFraction <= 1 {
			activationReleaseFraction = p.Activation.ReleaseFraction
		} else {
			warnings = append(warnings, "emotion_params: activation.releaseFraction 需在 0–1 之间，忽略")
		}
	}
	if p.Activation.ReleasePerVisible != 0 {
		if p.Activation.ReleasePerVisible >= 1 && p.Activation.ReleasePerVisible <= 100000 {
			activationReleasePerVisible = p.Activation.ReleasePerVisible
		} else {
			warnings = append(warnings, "emotion_params: activation.releasePerVisible 需在 1–100000 之间，忽略")
		}
	}
	if p.Activation.ReleasePerLoad != 0 {
		if p.Activation.ReleasePerLoad >= 1 && p.Activation.ReleasePerLoad <= 100000 {
			activationReleasePerLoad = p.Activation.ReleasePerLoad
		} else {
			warnings = append(warnings, "emotion_params: activation.releasePerLoad 需在 1–100000 之间，忽略")
		}
	}

	if len(p.Inhibit) > 0 {
		rules := make([]inhibitRule, 0, len(p.Inhibit))
		for _, r := range p.Inhibit {
			if _, ok := emotionHalfLife[r.Src]; !ok {
				warnings = append(warnings, "emotion_params: inhibit 的 src 未知 "+r.Src)
				continue
			}
			if _, ok := emotionHalfLife[r.Dst]; !ok {
				warnings = append(warnings, "emotion_params: inhibit 的 dst 未知 "+r.Dst)
				continue
			}
			if r.Weight < 0 || r.Weight > 1 {
				warnings = append(warnings, fmt.Sprintf("emotion_params: inhibit %s→%s 权重越界", r.Src, r.Dst))
				continue
			}
			rules = append(rules, inhibitRule{src: r.Src, dst: r.Dst, weight: r.Weight})
		}
		inhibitRules = rules
	}

	if len(p.Rules) > 0 {
		rules := make([]eventRule, 0, len(p.Rules))
		for _, r := range p.Rules {
			re, e := regexp.Compile(r.Pattern)
			if e != nil {
				warnings = append(warnings, "emotion_params: 正则无效 "+r.Pattern+"（"+e.Error()+"）")
				continue
			}
			known := r.Emotion == "reason"
			for _, key := range emotionKeys {
				if key == r.Emotion {
					known = true
				}
			}
			if !known {
				warnings = append(warnings, "emotion_params: 规则的 emotion 未知 "+r.Emotion)
				continue
			}
			rules = append(rules, eventRule{re: re, emo: r.Emotion, delta: r.Delta, why: r.Why})
		}
		if len(rules) > 0 {
			emotionRules = rules
		} else {
			warnings = append(warnings, "emotion_params: rules 全部无效，保留默认规则")
		}
	}

	if len(p.Stimuli) > 0 {
		table := map[string][][2]interface{}{}
		for kind, pairs := range p.Stimuli {
			clean := make([][2]interface{}, 0, len(pairs))
			for _, pair := range pairs {
				name, ok := pair[0].(string)
				if !ok {
					continue
				}
				if name != "reason" {
					if _, ok := emotionHalfLife[name]; !ok {
						warnings = append(warnings, "emotion_params: 刺激 "+kind+" 的情绪未知 "+name)
						continue
					}
				}
				delta, ok := pair[1].(float64)
				if !ok {
					continue
				}
				clean = append(clean, [2]interface{}{name, delta})
			}
			table[kind] = clean
		}
		stimuli = table
	}

	sort.Strings(warnings)
	return warnings
}
