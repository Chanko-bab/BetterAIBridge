package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// mindConfig 是大脑评估的保留配置：真实智能体进程由 EnableBrainEval(true) 打开评估，
// shadow=false 时结果直接写进情绪；shadow=true 只算不写。enabled 仅给测试/外部
// 显式启用用，默认 false，不拦智能体进程。
type mindConfig struct {
	Enabled bool `json:"enabled"`
	Shadow  bool `json:"shadow"`
}

// 旧版默认是 enabled=false + shadow=true（跑阴影期）。现在评估正式接线，
// 读到这份旧默认时顺手把 shadow 关掉；用户显式 enabled=true + shadow=true 保留。
func defaultMindConfig() mindConfig {
	return mindConfig{Enabled: false, Shadow: false}
}

func mindConfigPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", "mind.json")
}

// loadMindConfig 读配置；文件不存在就写一份默认值（阴影关闭），
// 读坏了也退回默认值，不让一个坏文件把整条链路卡死。
func loadMindConfig(agentDir string) mindConfig {
	cfg := defaultMindConfig()
	raw, err := os.ReadFile(mindConfigPath(agentDir))
	if err != nil {
		_ = saveMindConfig(agentDir, cfg)
		return cfg
	}
	// Windows 记事本/PowerShell 常带 UTF-8 BOM，json 解析会直接失败。
	raw = bytesTrimBOM(raw)
	var got mindConfig
	if json.Unmarshal(raw, &got) != nil {
		return cfg
	}
	if !got.Enabled && got.Shadow {
		// Legacy shadow-only default: the old file never had a real "off" switch.
		got.Shadow = false
		_ = saveMindConfig(agentDir, got)
	}
	return got
}

func bytesTrimBOM(raw []byte) []byte {
	return []byte(strings.TrimPrefix(string(raw), "\ufeff"))
}

func saveMindConfig(agentDir string, cfg mindConfig) error {
	path := mindConfigPath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(raw, '\n'), 0o644)
}
