package main

// TTS：把一段文字合成成音频文件。
//
// 引擎：
//   system —— Windows 自带（System.Speech），离线、零依赖，音质一般；
//   openai —— 任何兼容 /audio/speech 的服务（OpenAI、硅基流动、本地网关…）；
//   edge   —— 微软在线语音（edge-tts-go），免费、不用 Key，需要联网；
//   local  —— 离线包（下载器还没做）。
//
// 缓存：<agent>/entity/state/tts_cache/<sha1>.mp3|.wav，>800 字节才算命中；
// 每次合成后顺手清理（最多 120 个、7 天前的丢掉）。

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/difyz9/edge-tts-go/pkg/communicate"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	ttsCacheMax     = 120
	ttsCacheMaxAge  = 7 * 24 * time.Hour
	ttsMinCacheSize = 800
	ttsMaxChars     = 600
	ttsTimeout      = 60 * time.Second
)

type ttsResult struct {
	Path        string
	ContentType string
	Engine      string
	Cached      bool
}

func ttsCacheDir(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "tts_cache")
}

// parsePercent 把 "+20%" / "-10%" 变成整数百分比；解析不了返回 0。
func parsePercent(s string) int {
	s = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(s), "%"))
	if s == "" {
		return 0
	}
	n, err := strconv.Atoi(s)
	if err != nil {
		return 0
	}
	if n < -100 {
		n = -100
	}
	if n > 200 {
		n = 200
	}
	return n
}

func ttsCacheKey(engine, model, voice, rate, text string) string {
	h := sha1.Sum([]byte(engine + "|" + model + "|" + voice + "|" + rate + "|" + text))
	return hex.EncodeToString(h[:])
}

func (s *AppService) ttsForAgent() (VoiceConfig, string, error) {
	dir := s.store.AgentDir(s.slug)
	cfg := loadVoiceConfig(dir)
	if !cfg.Enabled {
		return cfg, dir, fmt.Errorf("语音还没打开：先在设置 → 语音里打开")
	}
	if ok, why := ttsAvailable(cfg); !ok {
		return cfg, dir, fmt.Errorf("%s", why)
	}
	return cfg, dir, nil
}

// synthesize 是同步接口，返回音频文件路径与 MIME。
func (s *AppService) synthesize(ctx context.Context, text string, voiceOverride string) (ttsResult, error) {
	cfg, dir, err := s.ttsForAgent()
	if err != nil {
		return ttsResult{}, err
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return ttsResult{}, fmt.Errorf("没有要读的文字")
	}
	if n := len([]rune(text)); n > ttsMaxChars {
		text = string([]rune(text)[:ttsMaxChars]) + "…"
	}
	voice := strings.TrimSpace(voiceOverride)
	if voice == "" {
		voice = cfg.TTS.Voice
	}
	model := cfg.TTS.OpenAI.Model
	key := ttsCacheKey(cfg.TTS.Engine, model, voice, cfg.TTS.Rate, text)
	ext := ".mp3"
	if cfg.TTS.Engine == ttsEngineSystem || cfg.TTS.Engine == ttsEngineLocal {
		ext = ".wav"
	}
	out := filepath.Join(ttsCacheDir(dir), key+ext)
	if fi, err := os.Stat(out); err == nil && fi.Size() > ttsMinCacheSize {
		return ttsResult{Path: out, ContentType: ttsMIME(ext), Engine: cfg.TTS.Engine, Cached: true}, nil
	}
	if err := os.MkdirAll(ttsCacheDir(dir), 0o755); err != nil {
		return ttsResult{}, err
	}
	switch cfg.TTS.Engine {
	case ttsEngineSystem:
		err = synthSystemTTS(ctx, text, voice, parsePercent(cfg.TTS.Rate), out)
	case ttsEngineOpenAI:
		err = synthOpenAITTS(ctx, cfg.TTS.OpenAI, text, voice, cfg.TTS.Rate, out)
	case ttsEngineLocal:
		err = s.synthLocalTTS(ctx, text, out)
	case ttsEngineEdge:
		err = synthEdgeTTS(ctx, text, voice, cfg.TTS.Rate, out)
	default:
		err = fmt.Errorf("TTS 引擎 %s 还不可用", cfg.TTS.Engine)
	}
	if err != nil {
		_ = os.Remove(out)
		return ttsResult{}, err
	}
	if fi, statErr := os.Stat(out); statErr != nil || fi.Size() < ttsMinCacheSize {
		_ = os.Remove(out)
		return ttsResult{}, fmt.Errorf("语音引擎没有返回有效音频")
	}
	cleanTTSCache(dir)
	return ttsResult{Path: out, ContentType: ttsMIME(ext), Engine: cfg.TTS.Engine}, nil
}

// synthLocalTTS 用下载器装好的 piper 离线包合成 WAV。
// 包目录里 piper.exe 在最外层或子目录里，模型在 voices/ 下，都用文件名找。
func (s *AppService) synthLocalTTS(ctx context.Context, text, out string) error {
	root := s.store.Root
	if !packInstalled(root, "piper-zh") {
		return fmt.Errorf("离线语音还没下载：到设置 → 下载器里下载一次（约 80 MB）")
	}
	exe := findPackFile(root, "piper-zh", "piper.exe")
	if exe == "" {
		return fmt.Errorf("离线语音包里没有 piper.exe，删掉重新下载一次")
	}
	model := findPackFile(root, "piper-zh", "zh_CN-huayan-medium.onnx")
	if model == "" {
		return fmt.Errorf("离线语音包里没有中文模型，删掉重新下载一次")
	}
	cmd := exec.CommandContext(ctx, exe, "--model", model, "--output_file", out)
	cmd.Dir = filepath.Dir(exe)
	cmd.Stdin = strings.NewReader(text)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	// GUI 进程没有控制台：不接 Stdout 时子进程继承的是无效句柄，
	// piper 写日志会直接 0xc0000409 崩掉。给一个 NUL 兜底。
	cmd.Stdout = io.Discard
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("离线语音失败：%s", msg)
	}
	return nil
}

func ttsMIME(ext string) string {
	if ext == ".wav" {
		return "audio/wav"
	}
	return "audio/mpeg"
}

// edgeDefaultVoice 是没填音色时的默认中文女声。
const edgeDefaultVoice = "zh-CN-XiaoxiaoNeural"

// edgePercent 把 "+10%" / "10" / "" 规整成 edge 需要的 "+10%"。
func edgePercent(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return "+0%"
	}
	sign := "+"
	if strings.HasPrefix(s, "-") {
		sign = "-"
		s = s[1:]
	} else {
		s = strings.TrimPrefix(s, "+")
	}
	s = strings.TrimSuffix(s, "%")
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil {
		return "+0%"
	}
	if n < 0 {
		sign, n = "-", -n
	}
	if n > 100 {
		n = 100
	}
	return fmt.Sprintf("%s%d%%", sign, n)
}

// synthEdgeTTS 用 edge-tts-go 走微软在线语音（免费、无需 Key、需要联网）。
func synthEdgeTTS(ctx context.Context, text, voice, rate, out string) error {
	voice = strings.TrimSpace(voice)
	if voice == "" || !strings.Contains(voice, "Neural") {
		voice = edgeDefaultVoice
	}
	cctx, cancel := context.WithTimeout(ctx, ttsTimeout)
	defer cancel()
	c, err := communicate.NewCommunicate(text, voice, edgePercent(rate), "+0%", "+0Hz", "", 15, 60)
	if err != nil {
		return fmt.Errorf("edge 语音连接失败：%v", err)
	}
	audio, errs := c.Stream(cctx)
	var buf bytes.Buffer
	for {
		select {
		case <-cctx.Done():
			return fmt.Errorf("edge 语音超时")
		case e, ok := <-errs:
			if ok && e != nil {
				return fmt.Errorf("edge 语音失败：%v", e)
			}
		case ch, ok := <-audio:
			if !ok {
				if buf.Len() == 0 {
					return fmt.Errorf("edge 语音没有返回音频")
				}
				return writeFileAtomic(out, buf.Bytes(), 0o644)
			}
			if ch.Type == "audio" && len(ch.Data) > 0 {
				buf.Write(ch.Data)
			}
		}
	}
}

// synthSystemTTS 用 Windows 自带语音合成。
func synthSystemTTS(ctx context.Context, text, voice string, ratePercent int, out string) error {
	if runtime.GOOS != "windows" {
		return fmt.Errorf("系统语音只在 Windows 上可用")
	}
	tmpDir, err := os.MkdirTemp("", "bab-tts-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)
	txtPath := filepath.Join(tmpDir, "text.txt")
	scriptPath := filepath.Join(tmpDir, "synth.ps1")
	if err := os.WriteFile(txtPath, []byte(text), 0o600); err != nil {
		return err
	}
	script := `param([string]$TextFile,[string]$OutFile,[int]$Rate,[string]$Voice)
Add-Type -AssemblyName System.Speech
$t = [IO.File]::ReadAllText($TextFile,[Text.Encoding]::UTF8)
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($Voice -ne "") { try { $s.SelectVoice($Voice) } catch {} }
try { $s.Rate = $Rate } catch {}
$s.SetOutputToWaveFile($OutFile)
$s.Speak($t)
$s.Dispose()
`
	if err := os.WriteFile(scriptPath, []byte(script), 0o600); err != nil {
		return err
	}
	rate := ratePercent / 10 // -10..10
	if rate < -10 {
		rate = -10
	}
	if rate > 10 {
		rate = 10
	}
	cctx, cancel := context.WithTimeout(ctx, ttsTimeout)
	defer cancel()
	cmd := exec.CommandContext(cctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
		"-File", scriptPath, "-TextFile", txtPath, "-OutFile", out, "-Rate", strconv.Itoa(rate), "-Voice", voice)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("系统语音合成失败：%s", msg)
	}
	return nil
}

// synthOpenAITTS 调兼容 /audio/speech 的服务。
func synthOpenAITTS(ctx context.Context, cfg OpenAIVoice, text, voice, rate string, out string) error {
	base := strings.TrimRight(strings.TrimSpace(cfg.Base), "/")
	if base == "" || cfg.Key == "" {
		return fmt.Errorf("OpenAI 兼容语音还没填地址或 Key")
	}
	model := cfg.Model
	if model == "" {
		model = "tts-1"
	}
	if voice == "" {
		voice = "alloy"
	}
	body := map[string]any{
		"model":           model,
		"voice":           voice,
		"input":           text,
		"response_format": "mp3",
	}
	if p := parsePercent(rate); p != 0 {
		speed := 1 + float64(p)/100
		if speed < 0.25 {
			speed = 0.25
		}
		if speed > 4 {
			speed = 4
		}
		body["speed"] = speed
	}
	payload, _ := json.Marshal(body)
	cctx, cancel := context.WithTimeout(ctx, ttsTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodPost, base+"/audio/speech", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.Key)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("语音服务连不上：%w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("语音服务返回 %d：%s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// cleanTTSCache 删过期与超量的缓存；失败不影响合成。
func cleanTTSCache(agentDir string) {
	dir := ttsCacheDir(agentDir)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type item struct {
		name string
		mod  time.Time
		size int64
	}
	items := make([]item, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		items = append(items, item{name: e.Name(), mod: fi.ModTime(), size: fi.Size()})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].mod.After(items[j].mod) })
	now := time.Now()
	for i, it := range items {
		if i >= ttsCacheMax || now.Sub(it.mod) > ttsCacheMaxAge {
			_ = os.Remove(filepath.Join(dir, it.name))
		}
	}
}

// TTSCacheStats 给设置页/详情用：几个文件、多大。
func (s *AppService) TTSCacheStats() map[string]any {
	dir := ttsCacheDir(s.store.AgentDir(s.slug))
	var files int
	var size int64
	if entries, err := os.ReadDir(dir); err == nil {
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			if fi, err := e.Info(); err == nil {
				files++
				size += fi.Size()
			}
		}
	}
	return map[string]any{"files": files, "bytes": size}
}
