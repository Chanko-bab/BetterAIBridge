package main

import (
	"os"
	"testing"
	"time"
)

// 配置默认关闭写入、默认阴影；文件不存在也要自动补一份。
func TestMindConfigDefaultsAndRoundTrip(t *testing.T) {
	dir := t.TempDir()
	cfg := loadMindConfig(dir)
	if cfg.Enabled || !cfg.Shadow {
		t.Fatalf("默认应为 enabled=false shadow=true，实得 %+v", cfg)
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
	if cfg.Enabled != false || cfg.Shadow != true {
		t.Fatalf("坏配置应退回默认，实得 %+v", cfg)
	}
}

// ApplyBands 必须真的改状态，并且遵守「系数封顶 + 合计 80 点」。
func TestApplyBandsWritesStateWithCaps(t *testing.T) {
	dir := t.TempDir()
	e := newTestEmotionAt(t, dir)
	before, _ := e.state.Values["anger"]
	reasonBefore := e.state.Reason
	effects, reasonAfter := e.ApplyBands(map[string]int{"anger": 3}, -2)
	immediate, _ := e.state.Values["anger"]
	if immediate != before {
		t.Fatalf("ApplyBands 不应立刻跳值: %v -> %v", before, immediate)
	}
	if len(effects) != 1 || effects[0].Key != "anger" {
		t.Fatalf("effects 不对: %+v", effects)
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

// 一轮全 12 情绪都给 5 档时，合计不能超过 80 显示点。
func TestApplyBandsRespectsRoundCap(t *testing.T) {
	dir := t.TempDir()
	e := newTestEmotionAt(t, dir)
	changes := map[string]int{}
	for _, k := range emotionKeys {
		changes[k] = 5
	}
	effects, _ := e.ApplyBands(changes, 0)
	total := 0.0
	for _, ef := range effects {
		total += ef.After - ef.Before
	}
	if total > braEvalMaxRoundPoints+0.5 {
		t.Fatalf("合计 %v 超过上限 %v", total, braEvalMaxRoundPoints)
	}
}

// 配置打开才算「会写」。
func TestBrainEvalWritingNeedsConfig(t *testing.T) {
	dir := t.TempDir()
	b := NewBraEval(dir)
	if b.Writing() {
		t.Fatal("默认不该写")
	}
	b.SetSettings(mindConfig{Enabled: true, Shadow: true})
	if b.Writing() {
		t.Fatal("阴影模式不该写")
	}
	b.SetSettings(mindConfig{Enabled: true, Shadow: false})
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
