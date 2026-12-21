package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func activeProactiveConfig() ProactiveConfig {
	cfg := defaultProactiveConfig()
	cfg.Enabled = true
	cfg.DryRun = false
	return cfg
}

func proactiveSignalsAt(now time.Time) proactiveSignals {
	return proactiveSignals{
		Now: now, Trigger: "turn",
		Urge: 0.9, Source: "reach", HasKey: true, Hide: 1, Focused: true, Rand: 0.99,
	}
}

func TestProactiveDefaultsAreOff(t *testing.T) {
	cfg := defaultProactiveConfig()
	if cfg.Enabled || !cfg.DryRun {
		t.Fatalf("默认应是关闭并干跑，得到 enabled=%v dry=%v", cfg.Enabled, cfg.DryRun)
	}
}

// 状态已不是 proactiveSignals 的输入：decideProactive 不能按 Busy/Away 拒绝
// 或降阈值；这里只保留真正非状态的硬停（关闭、干跑、无 Key、输入中）。
func TestDecideProactiveHonoursHardStops(t *testing.T) {
	now := time.Now()
	cfg := activeProactiveConfig()

	if ok, why := decideProactive(defaultProactiveConfig(), proactiveState{}, proactiveSignalsAt(now)); ok || why != "disabled" {
		t.Fatalf("关闭时应拒绝，得到 %v %s", ok, why)
	}
	dry := cfg
	dry.DryRun = true
	if ok, why := decideProactive(dry, proactiveState{}, proactiveSignalsAt(now)); ok || why != "dry-run" {
		t.Fatalf("干跑时应拒绝，得到 %v %s", ok, why)
	}
	nokey := proactiveSignalsAt(now)
	nokey.HasKey = false
	if ok, why := decideProactive(cfg, proactiveState{}, nokey); ok || why != "no-key" {
		t.Fatalf("无 Key 时应拒绝，得到 %v %s", ok, why)
	}
	typing := proactiveSignalsAt(now)
	typing.Typing = true
	if ok, why := decideProactive(cfg, proactiveState{}, typing); ok || why != "silent-gate" {
		t.Fatalf("正在输入时应拒绝，得到 %v %s", ok, why)
	}
}

func TestDecideProactiveThresholdsAndCooldowns(t *testing.T) {
	now := time.Now()
	cfg := activeProactiveConfig()

	low := proactiveSignalsAt(now)
	low.Urge = 0.5
	if ok, why := decideProactive(cfg, proactiveState{}, low); ok || why != "urge-low" {
		t.Fatalf("低于普通冲动门槛应拒绝，得到 %v %s", ok, why)
	}
	gap := proactiveState{LastTS: now.Add(-2 * time.Minute).Unix()}
	if ok, why := decideProactive(cfg, gap, proactiveSignalsAt(now)); ok || why != "gap" {
		t.Fatalf("八分钟全局间隔应拒绝，得到 %v %s", ok, why)
	}
	capState := proactiveState{StreakLimit: 3, Consecutive: 3}
	if ok, why := decideProactive(cfg, capState, proactiveSignalsAt(now)); ok || why != "streak-cap" {
		t.Fatalf("连发上限应拒绝，得到 %v %s", ok, why)
	}
	interrupted := proactiveState{LastInterruptTS: now.Add(-5 * time.Minute).Unix()}
	if ok, why := decideProactive(cfg, interrupted, proactiveSignalsAt(now)); ok || why != "interrupted" {
		t.Fatalf("刚被打断应拒绝，得到 %v %s", ok, why)
	}
}

func TestDecideProactiveTriggerWindows(t *testing.T) {
	now := time.Now()
	cfg := activeProactiveConfig()

	recent := proactiveState{LastUserTS: now.Add(-3 * time.Minute).Unix()}
	idle := proactiveSignalsAt(now)
	idle.Trigger = "idle"
	if ok, why := decideProactive(cfg, recent, idle); ok || why != "idle" {
		t.Fatalf("刚说过话时空闲触发应拒绝，得到 %v %s", ok, why)
	}
	weakTurn := proactiveSignalsAt(now)
	weakTurn.Urge = 0.62
	if ok, why := decideProactive(cfg, recent, weakTurn); ok || why != "turn-urge-low" {
		t.Fatalf("回合触发需要 ≥0.75，得到 %v %s", ok, why)
	}
	presence := proactiveSignalsAt(now)
	presence.Trigger = "presence"
	if ok, why := decideProactive(cfg, recent, presence); ok || why != "presence-gap" {
		t.Fatalf("切回在线十分钟内应拒绝，得到 %v %s", ok, why)
	}
}

func TestDecideProactiveProbability(t *testing.T) {
	now := time.Now()
	cfg := activeProactiveConfig()
	st := proactiveState{LastUserTS: now.Add(-time.Hour).Unix()}

	silent := proactiveSignalsAt(now)
	silent.Urge = 0.8
	silent.Rand = 0.1 // p≈0.25，摇到 0.1 就咽回去
	if ok, why := decideProactive(cfg, st, silent); ok || why != "probability" {
		t.Fatalf("低随机数应沉默，得到 %v %s", ok, why)
	}
	speak := proactiveSignalsAt(now)
	speak.Urge = 0.8
	speak.Rand = 0.9
	if ok, _ := decideProactive(cfg, st, speak); !ok {
		t.Fatal("高随机数且其它条件满足时应开口")
	}
}

// Busy 不再拦主动发言：同样的高冲动在 Busy 下仍会生成并排队（旧代码会先
// 返回 "busy"）。概率门是随机的，所以多次重置非状态状态直到命中；旧门控下
// 无论多少次都不会生成。
func TestTryProactiveNotGatedByBusyPresence(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"我有点想你了。"}}]}`)
	}))
	defer srv.Close()

	k := newTestKernel(t, "阿辰")
	k.mu.Lock()
	k.config.APIKey = "test"
	k.config.BaseURL = srv.URL
	k.mu.Unlock()

	confDir := filepath.Join(k.agentDir, "entity", "config")
	if err := os.MkdirAll(confDir, 0o755); err != nil {
		t.Fatal(err)
	}
	conf := `{"enabled":true,"dry_run":false,"min_online":0.1,"gap_sec":1,"idle_sec":1}`
	if err := os.WriteFile(filepath.Join(confDir, "proactive.json"), []byte(conf), 0o644); err != nil {
		t.Fatal(err)
	}
	// 高 love + 无用户发言 = reach 冲动足够；只改非状态输入。
	k.emotion.mu.Lock()
	k.emotion.state.Values["love"] = emotionUnitMax
	k.emotion.state.UpdatedAt = float64(time.Now().Unix())
	k.emotion.mu.Unlock()
	if err := savePresence(k.agentDir, PresenceBusy, "panel", time.Now()); err != nil {
		t.Fatal(err)
	}

	for attempt := 0; attempt < 40; attempt++ {
		saveProactiveState(k.agentDir, proactiveState{})
		k.tryProactive("idle")
		if msgs := k.TakeProactive(); len(msgs) > 0 {
			return
		}
	}
	t.Fatal("Busy 状态仍拦住了主动发言：40 次尝试均未生成")
}

func TestProactiveUrgePrecedence(t *testing.T) {
	rises := []emotionBandRise{{Key: "anger", From: 0, To: 2}, {Key: "sadness", From: 0, To: 1}}
	if u, src := proactiveUrge(rises, map[string]int{}, DriveSnapshot{}, "", 0.3); u < 0.75 || src != "emotion:sadness" {
		t.Fatalf("两档上升应给 0.75 左右与 emotion 来源，得到 %.2f %s", u, src)
	}
	bands := map[string]int{"shame": 2}
	if u, src := proactiveUrge(nil, bands, DriveSnapshot{}, "", 0.2); u < 0.6 || src != "unresolved:shame" {
		t.Fatalf("未解决的羞愧应成为来源，得到 %.2f %s", u, src)
	}
	if u, src := proactiveUrge(nil, nil, DriveSnapshot{}, "reach", 0.8); u != 0.8 || src != "reach" {
		t.Fatalf("驱动最高时应取驱动，得到 %.2f %s", u, src)
	}
}

func TestAppendProactiveQueuesSegmentsOnce(t *testing.T) {
	k := &Kernel{}
	k.appendProactive("有点想你了。")
	got := k.TakeProactive()
	if len(got) != 1 || got[0].Content != "有点想你了。" || len(got[0].Segments) == 0 {
		t.Fatalf("第一次应取到一条带分段的消息，got %+v", got)
	}
	if again := k.TakeProactive(); len(again) != 0 {
		t.Fatalf("取过之后应该为空，got %+v", again)
	}
}

func TestProactiveDryRunLogsWouldHave(t *testing.T) {
	dir := t.TempDir()
	k := &Kernel{agentDir: dir, hub: NewHub(dir), mem: NewMemStore(dir)}
	k.noteProactiveWouldHave(0.62, "emotion:anger", "dry-run", true)
	events := NewHub(dir).RecentSince(10, time.Now().Add(-time.Hour))
	if len(events) != 1 {
		t.Fatalf("干跑应留下一条调试行，得到 %+v", events)
	}
	if events[0].Function != FuncBrain || events[0].Visibility != VisibilityDebug {
		t.Fatalf("干跑行应是调试可见性：%+v", events[0])
	}
	if !strings.Contains(events[0].Text, "emotion:anger") {
		t.Fatalf("干跑行应带来源：%q", events[0].Text)
	}
	k.noteProactiveWouldHave(0.62, "emotion:anger", "dry-run", false)
	if got := NewHub(dir).RecentSince(10, time.Now().Add(-time.Hour)); len(got) != 1 {
		t.Fatalf("非干跑不应写调试行，得到 %d 条", len(got))
	}
}

func TestProactiveStateRoundTripAndUserReset(t *testing.T) {
	dir := t.TempDir()
	st := proactiveState{Consecutive: 2, StreakLimit: 3, PendingUrge: 0.7, SilentCount: 2}
	saveProactiveState(dir, st)
	got := loadProactiveState(dir)
	if got.Consecutive != 2 || got.StreakLimit != 3 || got.PendingUrge != 0.7 || got.SilentCount != 2 {
		t.Fatalf("状态没有往返：%+v", got)
	}
	k := &Kernel{agentDir: dir}
	k.proactiveOnUser(time.Now())
	got = loadProactiveState(dir)
	if got.Consecutive != 0 || got.StreakLimit != 0 || got.PendingUrge != 0 || got.SilentCount != 0 {
		t.Fatalf("用户说话后应清零连发与沉默计数：%+v", got)
	}
}
