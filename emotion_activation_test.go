package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSeedUsesInternalValuesAndBaselineDecay(t *testing.T) {
	dir := t.TempDir()
	e, err := NewEmotionEngine(dir, "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	if got, want := e.state.Values["anger"], styleOf("傲娇").Seeds["anger"]; got != want {
		t.Fatalf("seed 应按内部值直接读取：anger=%v want %v", got, want)
	}
	if got := e.state.ReasonHome; got != styleOf("傲娇").ReasonHome {
		t.Fatalf("reasonHome 应按内部值读取：%v", got)
	}
	e.brain = nil
	base := time.Date(2026, 1, 5, 12, 0, 0, 0, time.Local)
	e.clock = func() time.Time { return base }
	e.mu.Lock()
	e.state.Values["joy"] = 9000
	e.state.UpdatedAt = float64(base.Unix())
	e.mu.Unlock()
	e.clock = func() time.Time { return base.Add(48 * time.Hour) }
	e.mu.Lock()
	e.decayLocked(base.Add(48 * time.Hour))
	got := e.state.Values["joy"]
	want := styleOf("傲娇").Seeds["joy"]
	e.mu.Unlock()
	if math.Abs(got-want) > 1 {
		t.Fatalf("静置很久应回到个人基线 %v，实得 %v", want, got)
	}
}

func TestCustomProfileV2SeedsConverted(t *testing.T) {
	dir := t.TempDir()
	writeTestProfile(t, dir, CustomStyleProfile{
		Version:    2,
		Seeds:      map[string]float64{"anger": 40, "joy": -8, "calm": 20},
		ReasonHome: 30,
	})
	p, ok := loadCustomStyle(dir)
	if !ok {
		t.Fatal("profile should load")
	}
	if p.Version != 3 {
		t.Fatalf("迁移后应为 v3，实得 %d", p.Version)
	}
	if p.Seeds["anger"] != 7000 || p.Seeds["joy"] != 4600 {
		t.Fatalf("旧显示值应按 5000+50*x 换算：%+v", p.Seeds)
	}
	if _, ok := p.Seeds["calm"]; ok {
		t.Fatal("calm 不应留在 seeds")
	}
}

func TestNoSourceMeansNoActivation(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "清冷理智")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	base := time.Date(2026, 1, 5, 12, 0, 0, 0, time.Local)
	e.clock = func() time.Time { return base }
	e.mu.Lock()
	e.state.UpdatedAt = float64(base.Unix())
	e.mu.Unlock()
	e.clock = func() time.Time { return base.Add(3 * time.Hour) }
	e.mu.Lock()
	e.decayLocked(base.Add(3 * time.Hour))
	active := 0.0
	for _, a := range e.state.Activation {
		if a > active {
			active = a
		}
	}
	load := 0.0
	for _, v := range e.state.Load {
		if v > load {
			load = v
		}
	}
	e.mu.Unlock()
	if active != 0 || load != 0 {
		t.Fatalf("没有事件时不应出现激活/积压：activation=%v load=%v", active, load)
	}
}

func TestEventSplitsVisibleLoadAndActivation(t *testing.T) {
	dir := t.TempDir()
	e, err := NewEmotionEngine(dir, "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	base := time.Date(2026, 1, 5, 12, 0, 0, 0, time.Local)
	e.clock = func() time.Time { return base }
	e.mu.Lock()
	e.state.Values["anger"] = 5000
	e.state.Reason = 90
	e.state.UpdatedAt = float64(base.Unix())
	e.state.Load = map[string]float64{}
	e.state.Activation = map[string]float64{}
	e.mu.Unlock()
	e.ApplyEvent("anger", 0.7, "测试", "unit", 1)

	raw := 0.7 * emotionUnit * reasonEffectFactor(90) * e.profileStrength("anger")
	express := 1 - 0.35*0.9
	visible := raw * express
	held := raw * (1 - express)
	releaseReason := 1 - 0.25*0.9
	release := held * 0.35 * releaseReason
	activation := clamp(0.5+visible/1000+release/2000, 0, 1)

	e.mu.Lock()
	defer e.mu.Unlock()
	gotVisible := e.state.Values["anger"] - 5000
	if math.Abs(gotVisible-(visible+release)) > 1e-6 {
		t.Fatalf("Values 增量=%v want %v", gotVisible, visible+release)
	}
	if math.Abs(e.state.Load["anger"]-(held-release)) > 1e-6 {
		t.Fatalf("Load=%v want %v", e.state.Load["anger"], held-release)
	}
	if math.Abs(e.state.Activation["anger"]-activation) > 1e-6 {
		t.Fatalf("Activation=%v want %v", e.state.Activation["anger"], activation)
	}
}

func TestEmptyWhyOrSourceIsRejected(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	e.mu.Lock()
	before := e.state.Values["anger"]
	eventsBefore := e.state.EventsToday
	e.mu.Unlock()
	e.ApplyEvent("anger", 2, "", "unit", 1)
	e.ApplyEvent("anger", 2, "原因", "", 1)
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.state.Values["anger"] != before || e.state.EventsToday != eventsBefore {
		t.Fatalf("空 why/source 不应生效：%+v", e.state.Values["anger"])
	}
}

func TestLoadAndActivationDecayByHalfLife(t *testing.T) {
	base := time.Date(2026, 1, 5, 12, 0, 0, 0, time.Local)
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	e.mu.Lock()
	e.state.Values["anger"] = 5000
	e.state.Load["anger"] = 1000
	e.state.Activation["anger"] = 0.8
	e.state.UpdatedAt = float64(base.Unix())
	e.mu.Unlock()
	cur := base.Add(180 * time.Minute)
	e.mu.Lock()
	e.decayLocked(cur)
	load180 := e.state.Load["anger"]
	act180 := e.state.Activation["anger"]
	e.state.Load["anger"] = 1000
	e.state.Activation["anger"] = 0.8
	e.state.UpdatedAt = float64(cur.Unix())
	e.mu.Unlock()
	cur = cur.Add(5 * time.Minute)
	e.mu.Lock()
	e.decayLocked(cur)
	act5 := e.state.Activation["anger"]
	e.mu.Unlock()
	if math.Abs(load180-500) > 1 {
		t.Fatalf("Load 180 分钟后应为 500，实得 %v", load180)
	}
	if act180 >= 0.01 {
		t.Fatalf("Activation 180 分钟后应归零，实得 %v", act180)
	}
	if math.Abs(act5-0.4) > 0.01 {
		t.Fatalf("Activation 5 分钟后应约为 0.4，实得 %v", act5)
	}
}

func TestApplyMainBandsProjectsFromSinglePrimary(t *testing.T) {
	e, err := NewEmotionEngine(t.TempDir(), "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	e.brain = nil
	e.mu.Lock()
	for _, k := range emotionKeys {
		e.state.Values[k] = 5000
	}
	e.state.Reason = 0
	e.state.Load = map[string]float64{}
	e.state.Activation = map[string]float64{}
	e.mu.Unlock()
	effects, _ := e.ApplyMainBands("anger", 2, 0)
	if len(effects) != 4 { // anger + push disgust/envy + suppress anxiety
		t.Fatalf("want 4 effects, got %d: %+v", len(effects), effects)
	}
	// Brain-evaluated band changes now ramp over 1.5s; only the effects'
	// targets change immediately, the visible values follow the ramp.
	e.clock = func() time.Time { return time.Now().Add(2 * time.Second) }
	_ = e.StateView()
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.state.Activation["anger"] <= 0.5 {
		t.Fatalf("主情绪应被激活：%v", e.state.Activation["anger"])
	}
	if !(e.state.Values["anger"] > 5000 && e.state.Values["disgust"] > 5000 && e.state.Values["envy"] > 5000) {
		t.Fatalf("主情绪和推动目标应上升：anger=%v disgust=%v envy=%v", e.state.Values["anger"], e.state.Values["disgust"], e.state.Values["envy"])
	}
	if e.state.Values["anxiety"] >= 5000 {
		t.Fatalf("被压制的 anxiety 应下降：%v", e.state.Values["anxiety"])
	}
}

func TestOldStateFieldsIgnoredAndNewMapsInitialized(t *testing.T) {
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "entity", "emotion")
	if err := os.MkdirAll(stateDir, 0o755); err != nil {
		t.Fatal(err)
	}
	raw := map[string]any{
		"version": 2, "unit": "act10000", "started": true,
		"values": map[string]float64{"anger": 7200},
		"reason": 20, "reason_home": 10, "reason_model": "reason-v1",
		"updated_at":          float64(time.Now().Unix()),
		"activation_pressure": 0.8, "activation_emotion": "fear", "activation_seed": 123,
	}
	b, _ := json.Marshal(raw)
	if err := os.WriteFile(filepath.Join(stateDir, "state.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	e, err := NewEmotionEngine(dir, "傲娇")
	if err != nil {
		t.Fatal(err)
	}
	if e.state.Version != 3 {
		t.Fatalf("version=%d", e.state.Version)
	}
	if e.state.Values["anger"] != 7200 {
		t.Fatalf("旧值应保留：%v", e.state.Values["anger"])
	}
	if e.state.Load == nil || e.state.Activation == nil {
		t.Fatal("新 map 应初始化")
	}
	if e.state.Load["fear"] != 0 || e.state.Activation["fear"] != 0 {
		t.Fatal("旧激活字段不应生效")
	}
}

func TestSimActivationMode(t *testing.T) {
	rep, err := runEmotionSim("傲娇", "被夸", 1)
	if err != nil {
		t.Fatal(err)
	}
	if rep.ActivationMax <= 0 {
		t.Fatal("开启事件后模拟应记录到激活值")
	}
}
