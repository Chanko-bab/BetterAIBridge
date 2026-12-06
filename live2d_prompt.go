package main

import (
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
)

// actionsRootForAgent 由 <root>/agents/<slug> 反推 <root>/live2d/<slug>。
func actionsRootForAgent(agentDir, slug string) string {
	root := filepath.Dir(filepath.Dir(agentDir))
	return filepath.Join(root, "live2d", slug)
}

func (k *Kernel) actionsRoot() string {
	if k == nil || k.agentDir == "" {
		return ""
	}
	return actionsRootForAgent(k.agentDir, k.agent.Slug)
}

// loadActionSpecs 读 actions.json；不存在或坏了都返回 nil，绝不现场生成。
// 生成只发生在导入模型时，这样提示词侧没有写盘副作用。
func loadActionSpecs(root string) []ActionSpec {
	if strings.TrimSpace(root) == "" {
		return nil
	}
	b, err := os.ReadFile(filepath.Join(root, live2DActionsFile))
	if err != nil {
		return nil
	}
	specs, err := parseActionFile(b)
	if err != nil {
		return nil
	}
	return specs
}

// resolveActions 按 id 取动作，并丢掉模型编出来但表里没有的 id。
func resolveActions(specs []ActionSpec, ids []string) []ActionSpec {
	if len(specs) == 0 || len(ids) == 0 {
		return nil
	}
	byID := make(map[string]ActionSpec, len(specs))
	for _, s := range specs {
		byID[s.ID] = s
	}
	out := make([]ActionSpec, 0, len(ids))
	for _, id := range ids {
		if spec, ok := byID[id]; ok {
			out = append(out, spec)
		}
	}
	return out
}

// buildActionsPrompt 拼「身体」段的正文；没有动作表、或立绘已删，都返回空串。
func (k *Kernel) buildActionsPrompt() string {
	root := k.actionsRoot()
	specs := loadActionSpecs(root)
	if len(specs) == 0 {
		return ""
	}
	if _, err := os.Stat(filepath.Join(root, "meta.json")); err != nil {
		return ""
	}

	execs := make([]string, 0, 8)
	states := make([]string, 0, 8)
	poses := make([]string, 0, 17)
	current := ""
	for _, s := range specs {
		item := fmt.Sprintf("%s(%s)", s.ID, s.Label)
		if s.Kind == "pose" {
			if len(poses) < 17 {
				poses = append(poses, item)
			}
			continue
		}
		switch s.Class {
		case "exec":
			if len(execs) < 12 {
				execs = append(execs, item)
			}
		case "state":
			if len(states) < 8 {
				states = append(states, item)
			}
			if current == "" {
				current = s.Label
			}
		}
	}

	var b strings.Builder
	b.WriteString("你有身体，可以用动作和表情表达，但只在合适的时候用。\n")
	if len(execs) > 0 {
		b.WriteString("动作：" + strings.Join(execs, " ") + "\n")
	}
	if len(states) > 0 {
		b.WriteString("表情：" + strings.Join(states, " ") + "\n")
	} else {
		b.WriteString("表情：这个模型没有表情。\n")
	}
	if len(poses) > 0 {
		b.WriteString("姿势：" + strings.Join(poses, " ") + "\n")
		b.WriteString("姿势是保持型状态：想换姿势就写 <<act:pose_xx_xx>>，回正写 <<act:pose_none>>；合适才用，不要频繁换。\n")
	}
	if current != "" {
		b.WriteString("当前表情：" + current + "\n")
	}
	if actionBusyFor(k.agent.Slug) {
		b.WriteString("这个动作正在做：这一轮不要再选动作。\n")
	}
	// actions.txt 是用户可手写的动作语义与概率表；存在就把语义和节奏告诉模型。
	cfg := readActionCfg(filepath.Dir(root), k.agent.Slug, specs)
	semantics := make([]string, 0, 12)
	for _, it := range cfg.Items {
		if it.Desc == "" || it.Prob <= 0 || len(semantics) >= 12 {
			continue
		}
		semantics = append(semantics, it.ID+"="+it.Desc)
	}
	if len(semantics) > 0 {
		b.WriteString("动作语义：" + strings.Join(semantics, "；") + "\n")
	}
	b.WriteString(fmt.Sprintf("动作频率：普通动作 %d%% 概率执行；空闲时每 %.0f~%.0f 秒可能自己做一个动作（各动作概率见 actions.txt）。\n", cfg.NormalProb, cfg.GapMin, cfg.GapMax))
	b.WriteString("\n想做一个动作，就在回复的最后单独一行写 <<act:id>>，不要解释这一行。\n")
	b.WriteString("一轮最多一个动作；表情不主动换。对话里不要写任何括注、旁白、动作描写（〖〗、【】、（）都不行）。")
	return b.String()
}

// pickActionPool 把「可执行动作」按次数平分成两类：模型自带的 motion 与程序化动作。
// 保持型姿态（kind=pose）永远保留，不参与抽签。
func pickActionPool(specs []ActionSpec) []ActionSpec {
	var motions, procs, poses []ActionSpec
	for _, spec := range specs {
		switch spec.Kind {
		case "motion":
			motions = append(motions, spec)
		case "procedural":
			procs = append(procs, spec)
		case "pose":
			poses = append(poses, spec)
		}
	}
	if len(motions) == 0 || len(procs) == 0 {
		return specs
	}
	if rand.Intn(2) == 0 {
		return append(motions, poses...)
	}
	return append(procs, poses...)
}
