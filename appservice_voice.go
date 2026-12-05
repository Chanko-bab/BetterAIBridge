package main

// 语音的对外接口（前端通过 Wails 绑定直接调，不走内核 HTTP）。
//
// 为什么用 base64 而不是文件路径：前端要的是「拿到就能播」的字节，
// 版本之间也不用同步临时目录约定；单条语音通常 30–200 KB，base64 多 33% 可接受。

import (
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const voiceRPCSeconds = 120

// Speak 合成一段朗读，返回 {audio(base64), mime, engine, cached, ms}。
func (s *AppService) Speak(text string, voice string) (map[string]any, error) {
	// 动作标记永远不该被念出来；前端漏剥时这里兜底。
	text = strings.TrimSpace(stripActionTokens(text))
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, fmt.Errorf("没有要读的文字")
	}
	ctx, cancel := context.WithTimeout(context.Background(), voiceRPCSeconds*time.Second)
	defer cancel()
	started := time.Now()
	res, err := s.synthesize(ctx, text, voice)
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(res.Path)
	if err != nil {
		return nil, fmt.Errorf("读不到合成的音频：%w", err)
	}
	return map[string]any{
		"audio":  base64.StdEncoding.EncodeToString(b),
		"mime":   res.ContentType,
		"engine": res.Engine,
		"cached": res.Cached,
		"bytes":  len(b),
		"ms":     time.Since(started).Milliseconds(),
	}, nil
}

// Transcribe 接收前端录好的 WAV（base64），返回 {text, engine, ms}。
func (s *AppService) Transcribe(audioBase64 string, language string) (map[string]any, error) {
	audioBase64 = strings.TrimSpace(audioBase64)
	if audioBase64 == "" {
		return nil, fmt.Errorf("没有录音")
	}
	if i := strings.Index(audioBase64, ","); i >= 0 && strings.HasPrefix(audioBase64, "data:") {
		audioBase64 = audioBase64[i+1:]
	}
	raw, err := base64.StdEncoding.DecodeString(audioBase64)
	if err != nil {
		return nil, fmt.Errorf("录音数据坏了：%w", err)
	}
	if len(raw) == 0 {
		return nil, fmt.Errorf("录音是空的")
	}
	if len(raw) > sttMaxBytes {
		return nil, fmt.Errorf("录音太大（%d 字节），超过 25 MB", len(raw))
	}
	tmpDir, err := os.MkdirTemp("", "bab-stt-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)
	wavPath := filepath.Join(tmpDir, "speech.wav")
	if err := os.WriteFile(wavPath, raw, 0o600); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), voiceRPCSeconds*time.Second)
	defer cancel()
	started := time.Now()
	text, engine, err := s.transcribeFile(ctx, wavPath, language)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"text":   text,
		"engine": engine,
		"bytes":  len(raw),
		"ms":     time.Since(started).Milliseconds(),
	}, nil
}

// VoicePacks 给设置页的离线包槽位：现在一律「没有下载器」。
func (s *AppService) VoicePacks() map[string]any {
	return map[string]any{
		"dir":      filepath.Join(s.store.Root, "packs"),
		"ready":    false,
		"note":     "离线语音/识别包还没做下载器；做好后所有下载都会走同一条通道。",
		"tts":      []map[string]any{},
		"asr":      []map[string]any{},
		"readOnly": true,
	}
}
