package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// mindConfig 是「大脑评估」的总开关。默认关闭、默认阴影：
// 打开 enabled 之后，评估结果才会真正写进情绪；shadow 为 true 时只算不写。
type mindConfig struct {
	Enabled bool `json:"enabled"`
	Shadow  bool `json:"shadow"`
}

func mindConfigPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", "mind.json")
}

// loadMindConfig 读配置；文件不存在就写一份默认值（关闭 + 阴影），
// 读坏了也退回默认值，不让一个坏文件把整条链路卡死。
func loadMindConfig(agentDir string) mindConfig {
	cfg := mindConfig{Enabled: false, Shadow: true}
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
