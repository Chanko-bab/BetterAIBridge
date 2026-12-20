package main

import (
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
