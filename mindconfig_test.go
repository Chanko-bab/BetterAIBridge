package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 配置默认由进程开关接线、shadow=false；文件不存在也要自动补一份。
func TestMindConfigDefaultsAndRoundTrip(t *testing.T) {
	dir := t.TempDir()
	cfg := loadMindConfig(dir)
	if cfg.Enabled || cfg.Shadow {
		t.Fatalf("默认应为 enabled=false shadow=false，实得 %+v", cfg)
	}
	if _, err := os.Stat(mindConfigPath(dir)); err != nil {
		t.Fatalf("默认配置应落盘: %v", err)
	}
	if err := saveMindConfig(dir, mindConfig{Enabled: true, Shadow: false}); err != nil {
		t.Fatal(err)
	}
	got := loadMindConfig(dir)
	if !got.Enabled || got.Shadow {
		t.Fatalf("读回不一致: %+v", got)
	}
}

// 坏文件退回默认，不让配置把评估卡死。
func TestMindConfigBadJSONFallsBack(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(mindConfigPath(dir)[:len(mindConfigPath(dir))-len("/mind.json")], 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mindConfigPath(dir), []byte("{bad"), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg := loadMindConfig(dir)
	if cfg.Enabled != false || cfg.Shadow != false {
		t.Fatalf("坏配置应退回默认，实得 %+v", cfg)
	}
}

// 旧版默认（enabled=false shadow=true）迁移成接线；显式阴影配置保持只读。
func TestMindConfigLegacyShadowMigratesToWriting(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(mindConfigPath(dir)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mindConfigPath(dir), []byte(`{"enabled":false,"shadow":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := loadMindConfig(dir); got.Shadow {
		t.Fatalf("legacy shadow default should migrate: %+v", got)
	}
	raw, err := os.ReadFile(mindConfigPath(dir))
	if err != nil || !strings.Contains(string(raw), `"shadow": false`) {
		t.Fatalf("migrated config not saved: %s %v", raw, err)
	}
	if err := os.WriteFile(mindConfigPath(dir), []byte(`{"enabled":true,"shadow":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := loadMindConfig(dir); !got.Shadow {
		t.Fatalf("explicit shadow config must stay: %+v", got)
	}
}

// ApplyMainBands 必须真的改状态，并且只由主情绪派生。
func TestApplyMainBandsWritesStateWithCaps(t *testing.T) {
	dir := t.TempDir()
	e := newTestEmotionAt(t, dir)
	before, _ := e.state.Values["anger"]
	reasonBefore := e.state.Reason
	effects, reasonAfter := e.ApplyMainBands("anger", 3, -2)
	immediate, _ := e.state.Values["anger"]
	if immediate != before {
		t.Fatalf("ApplyBands 不应立刻跳值: %v -> %v", before, immediate)
	}
	if len(effects) < 1 || effects[0].Key != "anger" || effects[0].Kind != "main" {
		t.Fatalf("首个 effect 必须是主情绪: %+v", effects)
	}
	if effects[0].After <= effects[0].Before {
		t.Fatalf("effects 目标应上升: %+v", effects[0])
	}
	if reasonAfter >= reasonBefore {
		t.Fatalf("理智应下降: %v -> %v", reasonBefore, reasonAfter)
	}
	// 过渡是运行态：ApplyBands 落盘的是当前值，目标在 1.5s 内走到。
	reloaded := newTestEmotionAt(t, dir)
	if got, _ := reloaded.state.Values["anger"]; got != immediate {
		t.Fatalf("没有落盘当前值: %v != %v", got, immediate)
	}
	e.clock = func() time.Time { return time.Now().Add(2 * time.Second) }
	_ = e.StateView()
	if final := e.state.Values["anger"]; final <= before {
		t.Fatalf("过渡结束后 anger 应上升: %v -> %v", before, final)
	}
}

// 5 档投影也必须守住值域与主情绪压制关系。
func TestApplyMainBandsStaysInRangeAndUnderPrimary(t *testing.T) {
	dir := t.TempDir()
	e := newTestEmotionAt(t, dir)
	e.mu.Lock()
	for _, k := range emotionKeys {
		e.state.Values[k] = 9000
	}
	e.mu.Unlock()
	effects, _ := e.ApplyMainBands("joy", 5, 0)
	e.clock = func() time.Time { return time.Now().Add(2 * time.Second) }
	_ = e.StateView()
	e.mu.Lock()
	defer e.mu.Unlock()
	mainAfter := e.state.Values["joy"]
	for _, ef := range effects {
		got := e.state.Values[ef.Key]
		if got < 0 || got > emotionUnitMax {
			t.Fatalf("%s out of range: %v", ef.Key, got)
		}
		if ef.Kind == "push" && got > mainAfter+0.01 {
			t.Fatalf("pushed %s=%v exceeded main=%v", ef.Key, got, mainAfter)
		}
	}
}

// 进程开关打开 + shadow=false 才会写；旧配置 enabled=false 不再拦接线。
func TestBrainEvalWritingNeedsConfig(t *testing.T) {
	dir := t.TempDir()
	b := NewBraEval(dir)
	if b.Writing() {
		t.Fatal("未打开进程开关时不该写")
	}
	b.enabled = true
	if !b.Writing() {
		t.Fatal("进程开关打开 + shadow=false 应接线写入")
	}
	b.SetSettings(mindConfig{Shadow: true})
	if b.Writing() {
		t.Fatal("阴影模式不该写")
	}
	b.SetSettings(mindConfig{Shadow: false})
	if !b.Writing() {
		t.Fatal("开写模式应允许写")
	}
}

func newTestEmotionAt(t *testing.T, dir string) *EmotionEngine {
	t.Helper()
	e, err := NewEmotionEngine(dir, "温柔共情")
	if err != nil {
		t.Fatalf("NewEmotionEngine: %v", err)
	}
	return e
}
