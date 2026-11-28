package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 语音引擎还没接入，这一组测试只保证「意愿」能正确存取、坏文件不炸。

func TestVoiceDefaultsAreOff(t *testing.T) {
	cfg := loadVoiceConfig(t.TempDir())
	if cfg.Enabled || cfg.ReadAloud {
		t.Fatalf("默认应全关，got %+v", cfg)
	}
	view := voiceView(cfg)
	if view["engineReady"] != false {
		t.Fatalf("引擎未接入时 engineReady 必须是 false，got %v", view["engineReady"])
	}
	if !strings.Contains(view["note"].(string), "还没接入") {
		t.Fatalf("说明应写明引擎未接入: %v", view["note"])
	}
}

func TestVoiceRoundTrip(t *testing.T) {
	dir := t.TempDir()
	if err := saveVoiceConfig(dir, VoiceConfig{Enabled: true, ReadAloud: true}); err != nil {
		t.Fatal(err)
	}
	cfg := loadVoiceConfig(dir)
	if !cfg.Enabled || !cfg.ReadAloud {
		t.Fatalf("读回丢了开关: %+v", cfg)
	}
	if cfg.UpdatedAt == "" {
		t.Fatal("应写入 updatedAt")
	}
	path := voiceConfigPath(dir)
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), "\"read_aloud\": true") {
		t.Fatalf("落盘字段名不对: %s", b)
	}
	if _, err := os.Stat(path + ".tmp"); err == nil {
		t.Fatal("不应残留 .tmp")
	}
}

func TestVoiceBadFileFallsBackToDefaults(t *testing.T) {
	dir := t.TempDir()
	path := voiceConfigPath(dir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg := loadVoiceConfig(dir)
	if cfg.Enabled || cfg.ReadAloud {
		t.Fatalf("坏文件应按默认值处理，got %+v", cfg)
	}
}

func TestVoiceEngineIsTrimmed(t *testing.T) {
	dir := t.TempDir()
	if err := saveVoiceConfig(dir, VoiceConfig{Engine: "  sapi  "}); err != nil {
		t.Fatal(err)
	}
	if got := loadVoiceConfig(dir).Engine; got != "sapi" {
		t.Fatalf("Engine 应去掉空白，got %q", got)
	}
}
