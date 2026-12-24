package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestVoiceConfigNormalizeDefaults(t *testing.T) {
	var cfg VoiceConfig
	normalizeVoiceConfig(&cfg)
	if cfg.TTS.Engine != ttsEngineEdge {
		t.Fatalf("tts engine = %q, want edge", cfg.TTS.Engine)
	}
	if cfg.ASR.Engine != asrEngineSystem {
		t.Fatalf("asr engine = %q, want system", cfg.ASR.Engine)
	}
	if cfg.TTS.Rate != "+0%" || cfg.ASR.Language != "zh" {
		t.Fatalf("rate/lang = %q/%q", cfg.TTS.Rate, cfg.ASR.Language)
	}
}

func TestLoadVoiceConfigDefaultsEdgeWithoutReadAloud(t *testing.T) {
	cfg := loadVoiceConfig(t.TempDir())
	if !cfg.Enabled || cfg.ReadAloud || cfg.TTS.Engine != ttsEngineEdge {
		t.Fatalf("fresh voice config = enabled:%v readAloud:%v engine:%q, want true/false/edge", cfg.Enabled, cfg.ReadAloud, cfg.TTS.Engine)
	}
}

func TestVoiceConfigRoundTripKeepsOpenAI(t *testing.T) {
	dir := t.TempDir()
	cfg := VoiceConfig{Enabled: true, ReadAloud: true}
	cfg.TTS.Engine = ttsEngineOpenAI
	cfg.TTS.OpenAI.Base = "https://example.com/v1/"
	cfg.TTS.OpenAI.Key = "sk-secret"
	cfg.TTS.OpenAI.Model = "tts-1"
	cfg.TTS.OpenAI.Voice = "nova"
	cfg.ASR.Engine = asrEngineOpenAI
	cfg.ASR.OpenAI.Base = "https://example.com/v1"
	cfg.ASR.OpenAI.Key = "sk-asr"
	cfg.ASR.OpenAI.Model = "whisper-1"
	cfg.Level.Enabled = true
	if err := saveVoiceConfig(dir, cfg); err != nil {
		t.Fatalf("save: %v", err)
	}
	got := loadVoiceConfig(dir)
	if !got.Level.Enabled || !got.ReadAloud {
		t.Fatalf("round trip lost flags: %+v", got)
	}
	if got.TTS.OpenAI.Base != "https://example.com/v1" {
		t.Fatalf("base not trimmed: %q", got.TTS.OpenAI.Base)
	}
	if got.TTS.OpenAI.Key != "sk-secret" || got.ASR.OpenAI.Key != "sk-asr" {
		t.Fatalf("keys lost")
	}
	info, err := os.Stat(voiceConfigPath(dir))
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("voice.json too permissive: %v", info.Mode().Perm())
	}
}

func TestVoiceViewHidesKeys(t *testing.T) {
	cfg := VoiceConfig{Enabled: true}
	cfg.TTS.Engine = ttsEngineOpenAI
	cfg.TTS.OpenAI.Base = "https://x/v1"
	cfg.TTS.OpenAI.Key = "sk-tts"
	cfg.ASR.Engine = asrEngineOpenAI
	cfg.ASR.OpenAI.Base = "https://x/v1"
	cfg.ASR.OpenAI.Key = "sk-asr"
	view := voiceView(cfg, "zh-CN-XiaoxiaoNeural")
	if tts, ok := view["tts"].(TTSSettings); ok && tts.OpenAI.Key != "" {
		t.Fatalf("tts key leaked: %q", tts.OpenAI.Key)
	}
	if asr, ok := view["asr"].(ASRSettings); ok && asr.OpenAI.Key != "" {
		t.Fatalf("asr key leaked: %q", asr.OpenAI.Key)
	}
	if view["ttsKeySet"] != true || view["asrKeySet"] != true {
		t.Fatalf("keySet flags wrong: %v/%v", view["ttsKeySet"], view["asrKeySet"])
	}
	if view["ttsReady"] != true || view["asrReady"] != true {
		t.Fatalf("readiness wrong: %v/%v", view["ttsReady"], view["asrReady"])
	}
}

func TestTTSAvailableRules(t *testing.T) {
	var cfg VoiceConfig
	cfg.TTS.Engine = ttsEngineSystem
	if ok, _ := ttsAvailable(cfg); !ok {
		t.Fatalf("system engine should be available on windows")
	}
	cfg.TTS.Engine = ttsEngineOpenAI
	if ok, why := ttsAvailable(cfg); ok || !strings.Contains(why, "地址或 Key") {
		t.Fatalf("openai without base/key = %v %q", ok, why)
	}
	cfg.TTS.OpenAI.Base = "https://x/v1"
	cfg.TTS.OpenAI.Key = "k"
	if ok, _ := ttsAvailable(cfg); !ok {
		t.Fatalf("openai with base/key should be available")
	}
	cfg.TTS.Engine = ttsEngineEdge
	if ok, why := ttsAvailable(cfg); !ok || why != "" {
		t.Fatalf("edge should be available now: %v %q", ok, why)
	}
	cfg.TTS.Engine = ttsEngineLocal
	if ok, why := ttsAvailable(cfg); ok || !strings.Contains(why, "离线包") {
		t.Fatalf("local should be unavailable: %v %q", ok, why)
	}
}

func TestASRAvailableRules(t *testing.T) {
	var cfg VoiceConfig
	cfg.ASR.Engine = asrEngineOpenAI
	if ok, _ := asrAvailable(cfg); ok {
		t.Fatalf("openai asr without key should be unavailable")
	}
	cfg.ASR.OpenAI.Base = "https://x/v1"
	cfg.ASR.OpenAI.Key = "k"
	if ok, _ := asrAvailable(cfg); !ok {
		t.Fatalf("openai asr with key should be available")
	}
	cfg.ASR.Engine = asrEngineLocal
	if ok, _ := asrAvailable(cfg); ok {
		t.Fatalf("local asr should be unavailable")
	}
}

func TestParsePercentAndCacheKey(t *testing.T) {
	cases := map[string]int{"+20%": 20, "-10%": -10, "": 0, "abc": 0, " 30 ": 30, "500%": 200}
	for in, want := range cases {
		if got := parsePercent(in); got != want {
			t.Fatalf("parsePercent(%q) = %d, want %d", in, got, want)
		}
	}
	a := ttsCacheKey("system", "", "v", "+0%", "你好")
	b := ttsCacheKey("system", "", "v", "+0%", "你好")
	c := ttsCacheKey("system", "", "v", "+0%", "你好！")
	if a != b || a == c || len(a) != 40 {
		t.Fatalf("cache key mismatch: %q %q %q", a, b, c)
	}
}

func TestCleanTTSCacheDropsOldFiles(t *testing.T) {
	dir := t.TempDir()
	cache := ttsCacheDir(dir)
	if err := os.MkdirAll(cache, 0o755); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(cache, "old.mp3")
	fresh := filepath.Join(cache, "fresh.mp3")
	for _, p := range []string{old, fresh} {
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	past := time.Now().Add(-8 * 24 * time.Hour)
	if err := os.Chtimes(old, past, past); err != nil {
		t.Fatal(err)
	}
	cleanTTSCache(dir)
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatalf("old cache file should be gone")
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Fatalf("fresh cache file should stay: %v", err)
	}
}

func TestSynthesizeRejectsWhenVoiceOff(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "agents", "x")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{slug: "x", store: &Store{Root: root}}
	if err := saveVoiceConfig(dir, VoiceConfig{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.synthesize(context.Background(), "你好", ""); err == nil || !strings.Contains(err.Error(), "语音还没打开") {
		t.Fatalf("expected voice-off error, got %v", err)
	}
}

func TestTranscribeRejectsWhenASROff(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "agents", "x")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{slug: "x", store: &Store{Root: root}}
	cfg := VoiceConfig{Enabled: true}
	cfg.ASR.Enabled = false
	if err := saveVoiceConfig(dir, cfg); err != nil {
		t.Fatal(err)
	}
	wav := filepath.Join(dir, "a.wav")
	if err := os.WriteFile(wav, []byte("RIFF"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.transcribeFile(context.Background(), wav, "zh"); err == nil || !strings.Contains(err.Error(), "识别还没打开") {
		t.Fatalf("expected asr-off error, got %v", err)
	}
}

// 系统 TTS 真跑一次：只在显式设置 BAB_TEST_TTS=1 时执行。
func TestSystemTTSOptional(t *testing.T) {
	if os.Getenv("BAB_TEST_TTS") != "1" {
		t.Skip("set BAB_TEST_TTS=1 to run the real system TTS")
	}
	root := t.TempDir()
	dir := filepath.Join(root, "agents", "x")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{slug: "x", store: &Store{Root: root}}
	cfg := VoiceConfig{Enabled: true}
	cfg.TTS.Engine = ttsEngineSystem
	if err := saveVoiceConfig(dir, cfg); err != nil {
		t.Fatal(err)
	}
	res, err := svc.synthesize(context.Background(), "语音测试", "")
	if err != nil {
		t.Fatalf("synthesize: %v", err)
	}
	fi, err := os.Stat(res.Path)
	if err != nil || fi.Size() < 800 {
		t.Fatalf("bad audio: %v", err)
	}
}

// 系统 TTS→ASR 串起来跑一次：只在 BAB_TEST_STT=1 时执行，用来确认本机是否装了中文识别。
func TestSystemSTTOptional(t *testing.T) {
	if os.Getenv("BAB_TEST_STT") != "1" {
		t.Skip("set BAB_TEST_STT=1 to run the real system ASR")
	}
	root := t.TempDir()
	dir := filepath.Join(root, "agents", "x")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{slug: "x", store: &Store{Root: root}}
	cfg := VoiceConfig{Enabled: true}
	cfg.TTS.Engine = ttsEngineSystem
	cfg.ASR.Enabled = true
	cfg.ASR.Engine = asrEngineSystem
	cfg.ASR.Language = "zh-CN"
	if err := saveVoiceConfig(dir, cfg); err != nil {
		t.Fatal(err)
	}
	res, err := svc.synthesize(context.Background(), "你好，我是小兰。语音测试。", "")
	if err != nil {
		t.Fatalf("synthesize: %v", err)
	}
	text, engine, err := svc.transcribeFile(context.Background(), res.Path, "zh-CN")
	if err != nil {
		t.Fatalf("transcribe (%s): %v", engine, err)
	}
	t.Logf("system ASR said: %q", text)
	if strings.TrimSpace(text) == "" {
		t.Fatalf("empty transcript")
	}
}
