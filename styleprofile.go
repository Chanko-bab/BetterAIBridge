package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 自定义性格的情绪底子。
//
// 存在 agent 自己的 entity/emotion/profile.json 里，不进全局预设表；一份底子
// 只属于一个智能体，导入导出跟着 entity 走。
//
// 规矩（用户定）：
//   - 启动器不提供手动调节，也不修正用户改过的数值；
//   - 生成失败（没有 Key、模型没给出合法 JSON）时不写任何文件；
//   - 生成时数值被关在安全区里，避免生成出“怪物”。
const (
	customSeedMin     = 0.0
	customSeedMax     = 7000.0
	customSeedNeutral = 5000.0
	customReasonMin   = -100.0
	customReasonMax   = 100.0
	customDeltaMin    = 0.6
	customDeltaMax    = 1.4
	customHalfMin     = 0.8
	customHalfMax     = 1.25
	customSeedSum     = 6000.0
	customSeedCount   = 3
	customSeedFloor   = 400.0
)

type CustomStyleProfile struct {
	Version     int                `json:"version"`
	Source      string             `json:"source,omitempty"`
	GeneratedAt string             `json:"generatedAt,omitempty"`
	Model       string             `json:"model,omitempty"`
	Summary     string             `json:"summary,omitempty"`
	Logic       string             `json:"logic,omitempty"`
	Rationale   string             `json:"rationale,omitempty"`
	Seeds       map[string]float64 `json:"seeds"`
	ReasonHome  float64            `json:"reasonHome"`
	DeltaReason float64            `json:"deltaReason,omitempty"`
	Delta       map[string]float64 `json:"delta"`
	HalfLife    map[string]float64 `json:"half_life"`
}

func customProfilePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "emotion", "profile.json")
}

// loadCustomStyle reads a per-agent profile. A missing file is not an error.
// Values are taken as written: the launcher never rewrites a user's numbers.
func loadCustomStyle(agentDir string) (*CustomStyleProfile, bool) {
	b, err := os.ReadFile(customProfilePath(agentDir))
	if err != nil {
		return nil, false
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var p CustomStyleProfile
	if err := json.Unmarshal(b, &p); err != nil {
		return nil, false
	}
	if len(p.Seeds) == 0 && p.ReasonHome == 0 && len(p.Delta) == 0 {
		return nil, false
	}
	p.fillMissing()
	return &p, true
}

// fillMissing only fills gaps; it never clamps or rounds existing numbers.
func (p *CustomStyleProfile) fillMissing() {
	// v2 及更早的底子用旧显示刻度（0 附近为主），读入时等价换成 0–10000
	// 内部值；此后一律按内部值原样使用。
	if p.Version < 3 {
		for k, v := range p.Seeds {
			if k == "calm" {
				continue
			}
			p.Seeds[k] = clamp(customSeedNeutral+v*50, emotionUnitMin, emotionUnitMax)
		}
		delete(p.Seeds, "calm")
		p.Version = 3
	}
	base := styleOf(styleDefault)
	if p.Seeds == nil {
		p.Seeds = map[string]float64{}
	}
	if p.Delta == nil {
		p.Delta = map[string]float64{}
	}
	if p.HalfLife == nil {
		p.HalfLife = map[string]float64{}
	}
	for _, k := range emotionKeys {
		if _, ok := p.Seeds[k]; !ok {
			p.Seeds[k] = base.Seeds[k]
		}
		if _, ok := p.Delta[k]; !ok {
			p.Delta[k] = 1
		}
		if _, ok := p.HalfLife[k]; !ok {
			p.HalfLife[k] = 1
		}
	}
	if math.Abs(p.ReasonHome) > 100 {
		// 明显坏值当作没写；正常范围内一律原样保留。
		p.ReasonHome = 0
	}
	if p.DeltaReason <= 0 {
		p.DeltaReason = 1
	}
}

func (p *CustomStyleProfile) styleProfile() styleProfile {
	return styleProfile{
		Group:       "自定义",
		Seeds:       p.Seeds,
		ReasonHome:  p.ReasonHome,
		Delta:       p.Delta,
		DeltaReason: p.DeltaReason,
		HalfLife:    p.HalfLife,
	}
}

func writeCustomStyle(agentDir string, p *CustomStyleProfile) error {
	if p == nil {
		return errors.New("没有可写入的情绪底子")
	}
	p.Version = 3
	b, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return err
	}
	b = append(b, '\n')
	if err := os.MkdirAll(filepath.Dir(customProfilePath(agentDir)), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(customProfilePath(agentDir), b, 0o600)
}

// validateGenerated checks the numbers the model produced. It is only used at
// generation time; loading a hand-edited file does not run this.
func validateGenerated(p *CustomStyleProfile) error {
	if p == nil {
		return errors.New("保姆没有给出结果")
	}
	sum := 0.0
	strong := 0
	for _, k := range emotionKeys {
		v, ok := p.Seeds[k]
		if !ok || math.IsNaN(v) || math.IsInf(v, 0) {
			return fmt.Errorf("缺少「%s」的初始值", emotionNameOf(k))
		}
		if v < customSeedMin || v > customSeedMax {
			return fmt.Errorf("「%s」的初始值超出范围（%d–%d）", emotionNameOf(k), int(customSeedMin), int(customSeedMax))
		}
		if v > customSeedNeutral {
			sum += v - customSeedNeutral
		}
		if math.Abs(v-customSeedNeutral) >= customSeedFloor {
			strong++
		}
		d, ok := p.Delta[k]
		if !ok || d < customDeltaMin || d > customDeltaMax {
			return fmt.Errorf("「%s」的敏感度超出范围（%.1f–%.1f）", emotionNameOf(k), customDeltaMin, customDeltaMax)
		}
		h, ok := p.HalfLife[k]
		if !ok || h < customHalfMin || h > customHalfMax {
			return fmt.Errorf("「%s」的回落倍率超出范围（%.2f–%.2f）", emotionNameOf(k), customHalfMin, customHalfMax)
		}
	}
	if sum > customSeedSum {
		return fmt.Errorf("初始值总和太大（%.0f > %.0f），这会生成一个什么都高的性格", sum, customSeedSum)
	}
	if strong < customSeedCount {
		return errors.New("生成出来的性格太平，至少要 3 个维度有明显偏向")
	}
	if p.ReasonHome < customReasonMin || p.ReasonHome > customReasonMax {
		return fmt.Errorf("理智基线超出范围（%d–%d）", int(customReasonMin), int(customReasonMax))
	}
	if p.DeltaReason < customDeltaMin || p.DeltaReason > customDeltaMax {
		return fmt.Errorf("理智敏感度超出范围（%.1f–%.1f）", customDeltaMin, customDeltaMax)
	}
	if strings.TrimSpace(p.Summary) == "" {
		return errors.New("没有给出性格概括")
	}
	return nil
}

func emotionNameOf(key string) string {
	if n, ok := emotionNames[key]; ok {
		return n
	}
	return key
}

func nowStamp() string { return time.Now().Format("2006-01-02T15:04:05-07:00") }
