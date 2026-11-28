package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 语音偏好先落盘，引擎以后再接。
//
// 这一版没有 TTS/ASR：设置页的开关只记录「用户希望怎样」，聊天页的朗读按钮
// 仍然只会提示未接入。等语音落地时直接读这里，不需要再改一轮数据结构。

// VoiceConfig 存在 <agent>/entity/config/voice.json。
type VoiceConfig struct {
	Enabled   bool   `json:"enabled"`
	ReadAloud bool   `json:"read_aloud"`
	Engine    string `json:"engine,omitempty"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

// EngineReady 恒为 false：这是给界面和以后能力层看的唯一真相。
const voiceEngineReady = false

func voiceConfigPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", "voice.json")
}

// loadVoiceConfig 容忍坏文件：读不出来就当默认（全关）。
func loadVoiceConfig(agentDir string) VoiceConfig {
	var cfg VoiceConfig
	b, err := os.ReadFile(voiceConfigPath(agentDir))
	if err != nil {
		return cfg
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		return VoiceConfig{}
	}
	cfg.Engine = strings.TrimSpace(cfg.Engine)
	return cfg
}

func saveVoiceConfig(agentDir string, cfg VoiceConfig) error {
	cfg.Engine = strings.TrimSpace(cfg.Engine)
	cfg.UpdatedAt = time.Now().Format(time.RFC3339)
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(voiceConfigPath(agentDir), append(b, '\n'), 0o644)
}

// voiceView 是前端能看到的形状：多一个 engineReady 与一句说明。
func voiceView(cfg VoiceConfig) map[string]any {
	return map[string]any{
		"enabled":     cfg.Enabled,
		"readAloud":   cfg.ReadAloud,
		"engine":      cfg.Engine,
		"engineReady": voiceEngineReady,
		"note":        "语音引擎还没接入：这里的开关只会记住你的选择，等 TTS / ASR 落地后按它工作。",
	}
}

// VoiceConfig 读取当前智能体的语音偏好。
func (s *AppService) VoiceConfig() map[string]any {
	return voiceView(loadVoiceConfig(s.store.AgentDir(s.slug)))
}

// SaveVoiceConfig 只改两个意愿开关；引擎字段留给以后的能力层写。
func (s *AppService) SaveVoiceConfig(enabled, readAloud bool) (map[string]any, error) {
	dir := s.store.AgentDir(s.slug)
	cfg := loadVoiceConfig(dir)
	cfg.Enabled = enabled
	cfg.ReadAloud = readAloud
	if err := saveVoiceConfig(dir, cfg); err != nil {
		return nil, err
	}
	return voiceView(cfg), nil
}
