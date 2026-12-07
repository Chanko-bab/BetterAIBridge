package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// actions.txt：动作语义 + 概率 + 自动间隔。放在 <数据根>/live2d/<slug>/actions.txt，
// 纯文本、中文键名，用户可以直接改；文件不存在时由这里按当前动作表生成一份。
const live2DActionCfgFile = "actions.txt"

type Live2DActionProb struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Desc string `json:"desc"`
	Prob int    `json:"prob"`
}

type Live2DActionConfig struct {
	GapMin     float64 `json:"gapMin"`
	GapMax     float64 `json:"gapMax"`
	NormalProb int     `json:"normalProb"`
	// AutoPlay 是「自动动作」总开关：关掉后模型选的动作与空闲随机动作都不播，
	// 只保留用户手动点动作/姿态。默认关（自动点头/摇头是调试功能，不是常驻行为），
	// 需要时在立绘页勾选或写 自动播放=开。
	AutoPlay bool               `json:"autoPlay"`
	Items    []Live2DActionProb `json:"items"`
}

var live2DActionSemantics = map[string]string{
	"nod":        "表示同意、确认、认真听",
	"shake":      "表示否定、不同意",
	"look_left":  "朝左看，像在思考或回避",
	"look_right": "朝右看，像在思考或回避",
	"sway":       "放松、撒娇",
	"pose_none":  "恢复正前方",
}

func defaultActionCfg() Live2DActionConfig {
	return Live2DActionConfig{GapMin: 6, GapMax: 18, NormalProb: 80, AutoPlay: false}
}

// parseBool 解析 actions.txt 里的布尔值；解析不了就用默认值。
func parseBool(s string, def bool) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "1", "true", "yes", "on", "是", "开":
		return true
	case "0", "false", "no", "off", "否", "关":
		return false
	default:
		return def
	}
}

func actionCfgPath(root, slug string) string {
	return filepath.Join(root, "live2d", slug, live2DActionCfgFile)
}

// defaultsFor 给动作表里缺配置的动作一个默认概率：程序化动作 60%，姿态/表情 0%。
func defaultsFor(spec ActionSpec) Live2DActionProb {
	prob := 0
	if s, ok := live2DActionSemantics[spec.ID]; ok && s != "" {
		prob = 60
	}
	if spec.Kind == "pose" || spec.Kind == "expression" {
		prob = 0
	}
	return Live2DActionProb{ID: spec.ID, Name: spec.Label, Desc: live2DActionSemantics[spec.ID], Prob: prob}
}

// readActionCfg 读 actions.txt（坏行忽略），再按动作表补齐缺项。
func readActionCfg(root, slug string, specs []ActionSpec) Live2DActionConfig {
	cfg := defaultActionCfg()
	path := actionCfgPath(root, slug)
	if raw, err := os.ReadFile(path); err == nil {
		section := ""
		item := Live2DActionProb{Prob: 60}
		flush := func() {
			if section != "" && section != "auto" {
				item.ID = section
				cfg.Items = append(cfg.Items, item)
			}
			item = Live2DActionProb{Prob: 60}
		}
		for _, line := range strings.Split(string(raw), "\n") {
			line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
			if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "//") {
				continue
			}
			if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
				flush()
				section = strings.ToLower(strings.TrimSpace(line[1 : len(line)-1]))
				continue
			}
			key, value, ok := strings.Cut(line, "=")
			if !ok {
				continue
			}
			key = strings.TrimSpace(key)
			value = strings.TrimSpace(value)
			switch section {
			case "auto":
				switch key {
				case "间隔最小", "gap_min":
					if n, err := strconv.ParseFloat(value, 64); err == nil {
						cfg.GapMin = n
					}
				case "间隔最大", "gap_max":
					if n, err := strconv.ParseFloat(value, 64); err == nil {
						cfg.GapMax = n
					}
				case "普通动作概率", "normal_prob":
					if n, err := strconv.Atoi(value); err == nil {
						cfg.NormalProb = n
					}
				case "自动播放", "auto_play", "autoPlay":
					cfg.AutoPlay = parseBool(value, false)
				}
			default:
				switch key {
				case "名称", "name":
					item.Name = value
				case "语义", "desc":
					item.Desc = value
				case "概率", "prob":
					if n, err := strconv.Atoi(value); err == nil {
						item.Prob = n
					}
				}
			}
		}
		flush()
	}

	// 动作表里已不存在的旧配置（如已下线的 tilt）直接丢弃，避免概率块出现幽灵项。
	valid := make(map[string]bool, len(specs))
	for _, spec := range specs {
		valid[spec.ID] = true
	}
	kept := cfg.Items[:0]
	for _, it := range cfg.Items {
		if !valid[it.ID] {
			continue
		}
		kept = append(kept, it)
	}
	cfg.Items = kept

	// 补齐动作表里没有配置的动作（例如换模型后新出现的动作）。
	seen := map[string]bool{}
	for _, it := range cfg.Items {
		seen[it.ID] = true
	}
	for _, spec := range specs {
		if seen[spec.ID] {
			continue
		}
		cfg.Items = append(cfg.Items, defaultsFor(spec))
	}
	return clampActionCfg(cfg)
}

func clampActionCfg(cfg Live2DActionConfig) Live2DActionConfig {
	if cfg.GapMin < 1 {
		cfg.GapMin = 1
	}
	if cfg.GapMax < cfg.GapMin {
		cfg.GapMax = cfg.GapMin
	}
	if cfg.GapMax > 3600 {
		cfg.GapMax = 3600
	}
	if cfg.NormalProb < 0 {
		cfg.NormalProb = 0
	}
	if cfg.NormalProb > 100 {
		cfg.NormalProb = 100
	}
	for i := range cfg.Items {
		if cfg.Items[i].Prob < 0 {
			cfg.Items[i].Prob = 0
		}
		if cfg.Items[i].Prob > 100 {
			cfg.Items[i].Prob = 100
		}
	}
	return cfg
}

func formatActionCfg(slug string, cfg Live2DActionConfig) string {
	var b strings.Builder
	b.WriteString("# BetterAIBridge 立绘动作表\n")
	b.WriteString("# 直接改这里：概率 0~100，间隔单位秒。保存后重开立绘页生效。\n\n")
	b.WriteString("[auto]\n")
	fmt.Fprintf(&b, "间隔最小=%.1f\n", cfg.GapMin)
	fmt.Fprintf(&b, "间隔最大=%.1f\n", cfg.GapMax)
	fmt.Fprintf(&b, "普通动作概率=%d\n", cfg.NormalProb)
	if cfg.AutoPlay {
		b.WriteString("自动播放=开\n")
	} else {
		b.WriteString("自动播放=关\n")
	}
	for _, it := range cfg.Items {
		if it.ID == "" || it.ID == "auto" {
			continue
		}
		fmt.Fprintf(&b, "\n[%s]\n", it.ID)
		if it.Name != "" {
			fmt.Fprintf(&b, "名称=%s\n", it.Name)
		}
		if it.Desc != "" {
			fmt.Fprintf(&b, "语义=%s\n", it.Desc)
		}
		fmt.Fprintf(&b, "概率=%d\n", it.Prob)
	}
	return b.String()
}

func writeActionCfg(root, slug string, cfg Live2DActionConfig) error {
	path := actionCfgPath(root, slug)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, []byte(formatActionCfg(slug, clampActionCfg(cfg))), 0o644)
}

// Live2DActionConfig 返回当前智能体的动作配置（文件缺省时按动作表生成一份）。
func (s *AppService) Live2DActionConfig(slug string) Live2DActionConfig {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return defaultActionCfg()
	}
	specs := s.Live2DActions(target)
	cfg := readActionCfg(s.store.Root, target, specs)
	// 第一次自动落盘：让用户马上有一个可以打开编辑的 txt。
	if _, statErr := os.Stat(actionCfgPath(s.store.Root, target)); statErr != nil {
		_ = writeActionCfg(s.store.Root, target, cfg)
	}
	return cfg
}

// SaveLive2DActionConfig 写回 actions.txt；越界值夹回允许区间。
func (s *AppService) SaveLive2DActionConfig(slug string, cfg Live2DActionConfig) error {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return err
	}
	return writeActionCfg(s.store.Root, target, cfg)
}
