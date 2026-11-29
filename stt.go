package main

// ASR：把一段录音（16 kHz 单声道 WAV）转成文字。
//
// 引擎：
//   system —— Windows 自带 System.Speech 听写（要装中文语音识别，否则会明确报错）；
//   openai —— 任何兼容 /audio/transcriptions 的服务（whisper-1 等）；
//   local  —— 离线包（下载器还没做）。
//
// 录音由前端做（WAV），这里只接收文件路径。

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
)

const (
	sttTimeout  = 120 * time.Second
	sttMaxBytes = 25 << 20
)

func (s *AppService) transcribeFile(ctx context.Context, wavPath, language string) (string, string, error) {
	cfg := loadVoiceConfig(s.store.AgentDir(s.slug))
	if !cfg.ASR.Enabled {
		return "", "", fmt.Errorf("语音识别还没打开：先在设置 → 语音里打开")
	}
	if ok, why := asrAvailable(cfg); !ok {
		return "", "", fmt.Errorf("%s", why)
	}
	if fi, err := os.Stat(wavPath); err != nil || fi.Size() == 0 {
		return "", "", fmt.Errorf("录音是空的")
	} else if fi.Size() > sttMaxBytes {
		return "", "", fmt.Errorf("录音太大（%d 字节），超过 25 MB", fi.Size())
	}
	lang := strings.TrimSpace(language)
	if lang == "" {
		lang = cfg.ASR.Language
	}
	switch cfg.ASR.Engine {
	case asrEngineSystem:
		text, err := recognizeSystemWAV(ctx, wavPath, lang)
		return text, cfg.ASR.Engine, err
	case asrEngineOpenAI:
		text, err := recognizeOpenAI(ctx, cfg.ASR.OpenAI, wavPath, lang)
		return text, cfg.ASR.Engine, err
	}
	return "", cfg.ASR.Engine, fmt.Errorf("ASR 引擎 %s 还不可用", cfg.ASR.Engine)
}

// recognizeSystemWAV 用 Windows 自带听写识别一个 WAV。
func recognizeSystemWAV(ctx context.Context, wavPath, language string) (string, error) {
	if runtime.GOOS != "windows" {
		return "", fmt.Errorf("系统识别只在 Windows 上可用")
	}
	tmpDir, err := os.MkdirTemp("", "bab-stt-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmpDir)
	scriptPath := filepath.Join(tmpDir, "stt.ps1")
	script := `param([string]$Wav,[string]$Lang)
Add-Type -AssemblyName System.Speech
$culture = if ($Lang -ne "") { try { [Globalization.CultureInfo]::GetCultureInfo($Lang) } catch { $null } } else { $null }
$r = if ($culture) { New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture) } else { New-Object System.Speech.Recognition.SpeechRecognitionEngine }
$r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
$r.SetInputToWaveFile($Wav)
try {
  $res = $r.Recognize()
  if ($res) { [Console]::Out.Write($res.Text) }
} finally { $r.Dispose() }
`
	if err := os.WriteFile(scriptPath, []byte(script), 0o600); err != nil {
		return "", err
	}
	cctx, cancel := context.WithTimeout(ctx, sttTimeout)
	defer cancel()
	cmd := exec.CommandContext(cctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
		"-File", scriptPath, "-Wav", wavPath, "-Lang", language)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return "", fmt.Errorf("系统识别失败：%s（要装中文语音识别）", msg)
	}
	text := strings.TrimSpace(stdout.String())
	if text == "" {
		return "", fmt.Errorf("系统没有听清这录音")
	}
	return text, nil
}

// recognizeOpenAI 走兼容 /audio/transcriptions。
func recognizeOpenAI(ctx context.Context, cfg OpenAIVoice, wavPath, language string) (string, error) {
	base := strings.TrimRight(strings.TrimSpace(cfg.Base), "/")
	if base == "" || cfg.Key == "" {
		return "", fmt.Errorf("OpenAI 兼容识别还没填地址或 Key")
	}
	model := cfg.Model
	if model == "" {
		model = "whisper-1"
	}
	f, err := os.Open(wavPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	if err := w.WriteField("model", model); err != nil {
		return "", err
	}
	if language != "" {
		_ = w.WriteField("language", language)
	}
	_ = w.WriteField("response_format", "json")
	part, err := w.CreateFormFile("file", "speech.wav")
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(part, f); err != nil {
		return "", err
	}
	if err := w.Close(); err != nil {
		return "", err
	}
	cctx, cancel := context.WithTimeout(ctx, sttTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodPost, base+"/audio/transcriptions", &buf)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+cfg.Key)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("识别服务连不上：%w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode/100 != 2 {
		return "", fmt.Errorf("识别服务返回 %d：%s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var out struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return "", fmt.Errorf("识别服务返回的不是 JSON：%s", strings.TrimSpace(string(body)))
	}
	text := strings.TrimSpace(out.Text)
	if text == "" {
		return "", fmt.Errorf("没有识别出内容")
	}
	return text, nil
}

// 给前端一个「录音上限」的数字，避免两边写死。
func (s *AppService) VoiceLimits() map[string]any {
	return map[string]any{
		"maxSeconds": 90,
		"minSeconds": 0.5,
		"maxBytes":   sttMaxBytes,
		"sampleRate": 16000,
		"channels":   1,
		"format":     "wav",
		"pttKey":     loadVoiceConfig(s.store.AgentDir(s.slug)).PTTKey,
	}
}
