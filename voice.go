package main

// 语音偏好与引擎选择。
//
// 一个智能体一份 <agent>/entity/config/voice.json：
//   - tts.engine：system（Windows 自带）/ edge（在线，免费）/ openai（兼容 /audio/speech）/ local（离线包）
//   - asr.engine：system（Windows 自带）/ openai（兼容 /audio/transcriptions）/ local（离线包，未做）
//
// 这里只做「配置 + 判定」，真正的合成/转写在 tts.go、stt.go。

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	ttsEngineSystem = "system"
	ttsEngineEdge   = "edge"
	ttsEngineOpenAI = "openai"
	ttsEngineLocal  = "local"

	asrEngineSystem = "system"
	asrEngineOpenAI = "openai"
	asrEngineLocal  = "local"
)

type OpenAIVoice struct {
	Base  string `json:"base,omitempty"`  // 例如 https://api.openai.com/v1（不带 /audio/...）
	Key   string `json:"key,omitempty"`   // 只在本机
	Model string `json:"model,omitempty"` // tts：gpt-4o-mini-tts / tts-1；asr：whisper-1
	Voice string `json:"voice,omitempty"` // alloy / nova …
}

type LocalVoice struct {
	Pack string `json:"pack,omitempty"` // 离线包 id；下载器做好之前为空
	Port int    `json:"port,omitempty"`
}

type TTSSettings struct {
	Engine string      `json:"engine,omitempty"`
	Voice  string      `json:"voice,omitempty"`
	Rate   string      `json:"rate,omitempty"`
	Volume string      `json:"volume,omitempty"`
	OpenAI OpenAIVoice `json:"openai,omitempty"`
	Local  LocalVoice  `json:"local,omitempty"`
}

type ASRSettings struct {
	Enabled  bool        `json:"enabled"`
	Engine   string      `json:"engine,omitempty"`
	Language string      `json:"language,omitempty"`
	OpenAI   OpenAIVoice `json:"openai,omitempty"`
	Local    LocalVoice  `json:"local,omitempty"`
}

type LevelSettings struct {
	Enabled bool `json:"enabled"`
}

// VoiceConfig 存在 <agent>/entity/config/voice.json。
type VoiceConfig struct {
	Enabled   bool          `json:"enabled"`
	ReadAloud bool          `json:"read_aloud"`
	TTS       TTSSettings   `json:"tts"`
	ASR       ASRSettings   `json:"asr"`
	Level     LevelSettings `json:"level"`
	UpdatedAt string        `json:"updatedAt,omitempty"`
}

func voiceConfigPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", "voice.json")
}

func normalizeVoiceConfig(cfg *VoiceConfig) {
	cfg.TTS.Engine = strings.ToLower(strings.TrimSpace(cfg.TTS.Engine))
	switch cfg.TTS.Engine {
	case ttsEngineSystem, ttsEngineEdge, ttsEngineOpenAI, ttsEngineLocal:
	default:
		cfg.TTS.Engine = ttsEngineEdge
	}
	if cfg.TTS.Rate == "" {
		cfg.TTS.Rate = "+0%"
	}
	if cfg.TTS.Volume == "" {
		cfg.TTS.Volume = "+0%"
	}
	cfg.ASR.Engine = strings.ToLower(strings.TrimSpace(cfg.ASR.Engine))
	switch cfg.ASR.Engine {
	case asrEngineSystem, asrEngineOpenAI, asrEngineLocal:
	default:
		cfg.ASR.Engine = asrEngineSystem
	}
	if cfg.ASR.Language == "" {
		cfg.ASR.Language = "zh"
	}
	cfg.TTS.OpenAI.Base = strings.TrimRight(strings.TrimSpace(cfg.TTS.OpenAI.Base), "/")
	cfg.ASR.OpenAI.Base = strings.TrimRight(strings.TrimSpace(cfg.ASR.OpenAI.Base), "/")
}

// defaultVoiceConfig 是新智能体/没有配置时的默认：启用语音、Edge 朗读引擎、
// 不默认朗读。用户保存过设置后以 voice.json 为准。
func defaultVoiceConfig() VoiceConfig {
	return VoiceConfig{
		Enabled:   true,
		ReadAloud: false,
		TTS:       TTSSettings{Engine: ttsEngineEdge, Rate: "+0%", Volume: "+0%"},
		ASR:       ASRSettings{Engine: asrEngineSystem, Language: "zh"},
	}
}

// loadVoiceConfig 容忍坏文件：读不出来就用默认（启用、Edge 引擎、不朗读）。
func loadVoiceConfig(agentDir string) VoiceConfig {
	cfg := defaultVoiceConfig()
	b, err := os.ReadFile(voiceConfigPath(agentDir))
	if err == nil {
		var saved VoiceConfig
		if json.Unmarshal(b, &saved) == nil {
			cfg = saved
		}
	}
	normalizeVoiceConfig(&cfg)
	return cfg
}

func saveVoiceConfig(agentDir string, cfg VoiceConfig) error {
	normalizeVoiceConfig(&cfg)
	cfg.UpdatedAt = time.Now().Format(time.RFC3339)
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(voiceConfigPath(agentDir), append(b, '\n'), 0o600)
}

// ttsAvailable / asrAvailable 是「这个引擎现在能不能用」的唯一判定，界面与内核共用。
func ttsAvailable(cfg VoiceConfig) (bool, string) {
	switch cfg.TTS.Engine {
	case ttsEngineSystem:
		if runtime.GOOS != "windows" {
			return false, "系统语音只在 Windows 上可用"
		}
		return true, ""
	case ttsEngineOpenAI:
		if cfg.TTS.OpenAI.Base == "" || cfg.TTS.OpenAI.Key == "" {
			return false, "OpenAI 兼容语音还没填地址或 Key"
		}
		return true, ""
	case ttsEngineEdge:
		return true, ""
	case ttsEngineLocal:
		if packInstalledGlobal("piper-zh") {
			return true, ""
		}
		return false, "离线包还没下载：到设置 → 下载器里下载一次（约 80 MB）"
	default:
		return false, "未知的语音引擎"
	}
}

func asrAvailable(cfg VoiceConfig) (bool, string) {
	switch cfg.ASR.Engine {
	case asrEngineSystem:
		if runtime.GOOS != "windows" {
			return false, "系统识别只在 Windows 上可用"
		}
		return true, ""
	case asrEngineOpenAI:
		if cfg.ASR.OpenAI.Base == "" || cfg.ASR.OpenAI.Key == "" {
			return false, "OpenAI 兼容识别还没填地址或 Key"
		}
		return true, ""
	case asrEngineLocal:
		return false, "离线识别包还没下载（下载器将在后续版本提供）"
	default:
		return false, "未知的识别引擎"
	}
}

// voiceView 是前端能看到的形状：原配置 + 两个引擎的可用性。
// 注意：绝不把 api key 回传前端，只回 keySet。
func voiceView(cfg VoiceConfig, agentVoice string) map[string]any {
	ttsOK, ttsWhy := ttsAvailable(cfg)
	asrOK, asrWhy := asrAvailable(cfg)
	if cfg.TTS.Voice == "" {
		cfg.TTS.Voice = agentVoice
	}
	ttsKeySet := cfg.TTS.OpenAI.Key != ""
	asrKeySet := cfg.ASR.OpenAI.Key != ""
	cfg.TTS.OpenAI.Key = ""
	cfg.ASR.OpenAI.Key = ""
	return map[string]any{
		"enabled":    cfg.Enabled,
		"readAloud":  cfg.ReadAloud,
		"tts":        cfg.TTS,
		"asr":        cfg.ASR,
		"level":      cfg.Level,
		"ttsReady":   ttsOK,
		"ttsNote":    ttsWhy,
		"asrReady":   asrOK,
		"asrNote":    asrWhy,
		"ttsKeySet":  ttsKeySet,
		"asrKeySet":  asrKeySet,
		"agentVoice": agentVoice,
		"note":       "system / local 完全离线；edge 走微软在线语音（免费、不用 Key，需要联网）。",
	}
}

func (s *AppService) agentVoice() string {
	if a, err := s.store.Get(s.slug); err == nil {
		return a.Voice
	}
	return ""
}

// VoiceConfig 读取当前智能体的语音偏好。
func (s *AppService) VoiceConfig() map[string]any {
	return voiceView(loadVoiceConfig(s.store.AgentDir(s.slug)), s.agentVoice())
}

// SaveVoiceConfig 写入整份语音配置；只做归一化与落盘，不启动任何引擎。
func (s *AppService) SaveVoiceConfig(payload map[string]any) (map[string]any, error) {
	dir := s.store.AgentDir(s.slug)
	cfg := loadVoiceConfig(dir)
	if v, ok := payload["enabled"].(bool); ok {
		cfg.Enabled = v
	}
	if v, ok := payload["readAloud"].(bool); ok {
		cfg.ReadAloud = v
	}
	if m, ok := payload["tts"].(map[string]any); ok {
		if v, ok := m["engine"].(string); ok {
			cfg.TTS.Engine = v
		}
		if v, ok := m["voice"].(string); ok {
			cfg.TTS.Voice = v
		}
		if v, ok := m["rate"].(string); ok {
			cfg.TTS.Rate = v
		}
		if v, ok := m["volume"].(string); ok {
			cfg.TTS.Volume = v
		}
		if o, ok := m["openai"].(map[string]any); ok {
			if v, ok := o["base"].(string); ok {
				cfg.TTS.OpenAI.Base = v
			}
			if v, ok := o["key"].(string); ok && strings.TrimSpace(v) != "" {
				cfg.TTS.OpenAI.Key = v
			}
			if v, ok := o["model"].(string); ok {
				cfg.TTS.OpenAI.Model = v
			}
			if v, ok := o["voice"].(string); ok {
				cfg.TTS.OpenAI.Voice = v
			}
		}
	}
	if m, ok := payload["asr"].(map[string]any); ok {
		if v, ok := m["enabled"].(bool); ok {
			cfg.ASR.Enabled = v
		}
		if v, ok := m["engine"].(string); ok {
			cfg.ASR.Engine = v
		}
		if v, ok := m["language"].(string); ok {
			cfg.ASR.Language = v
		}
		if o, ok := m["openai"].(map[string]any); ok {
			if v, ok := o["base"].(string); ok {
				cfg.ASR.OpenAI.Base = v
			}
			if v, ok := o["key"].(string); ok && strings.TrimSpace(v) != "" {
				cfg.ASR.OpenAI.Key = v
			}
			if v, ok := o["model"].(string); ok {
				cfg.ASR.OpenAI.Model = v
			}
		}
	}
	if m, ok := payload["level"].(map[string]any); ok {
		if v, ok := m["enabled"].(bool); ok {
			cfg.Level.Enabled = v
		}
	}
	if err := saveVoiceConfig(dir, cfg); err != nil {
		return nil, fmt.Errorf("保存语音设置失败：%w", err)
	}
	s.NotifyNanny()
	return voiceView(cfg, s.agentVoice()), nil
}
