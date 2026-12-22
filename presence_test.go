package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPresenceDefaultsToOnline(t *testing.T) {
	p := loadPresence(t.TempDir())
	if p.State != PresenceOnline || p.Base != PresenceOnline {
		t.Fatalf("没有 presence.json 时应视为在线，got %+v", p)
	}
}

func TestPresenceRoundTrip(t *testing.T) {
	dir := t.TempDir()
	now := time.Unix(1_764_000_000, 0)
	if err := savePresence(dir, PresenceBusy, "panel", now); err != nil {
		t.Fatal(err)
	}
	p := loadPresence(dir)
	if p.State != PresenceBusy || p.Base != PresenceBusy || p.Source != "panel" || p.At == "" {
		t.Fatalf("读回 %+v", p)
	}
}

func TestPresenceRejectsUnknownState(t *testing.T) {
	if err := savePresence(t.TempDir(), "sleeping", "panel", time.Now()); err == nil {
		t.Fatal("未知状态应该报错")
	}
}

// 旧 presence.json 没有 base_state：按旧语义把 state 同时当作 base。
func TestPresenceOldFileWithoutBaseFallsBack(t *testing.T) {
	dir := t.TempDir()
	path := presencePath(dir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"state":"busy","at":"2026-12-21T20:00:00+08:00","source":"panel"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	p := loadPresence(dir)
	if p.State != PresenceBusy || p.Base != PresenceBusy {
		t.Fatalf("旧文件读回 %+v", p)
	}
}

// 状态只做软提示：原先的 presenceBlock 行为规范已删除；会进信息统筹的只有
// 客观事实句，不含「别主动开口」「只在被叫到时」之类行为指令。
func TestPresenceFactTextIsObjective(t *testing.T) {
	cases := map[string]string{
		PresenceOnline: "将自己的状态改为了在线",
		PresenceBusy:   "将自己的状态改为了忙碌",
		PresenceAway:   "将自己的状态改为了离线",
	}
	for state, want := range cases {
		if got := presenceFactText(state); got != want {
			t.Errorf("presenceFactText(%q) = %q, want %q", state, got, want)
		}
	}
	if got := presenceFactText("weird"); got != "" {
		t.Errorf("未知状态应返回空句，got %q", got)
	}
}

func TestPresenceLabelCN(t *testing.T) {
	cases := map[string]string{PresenceOnline: "在线", PresenceBusy: "忙碌", PresenceAway: "离线", "weird": "在线"}
	for in, want := range cases {
		if got := presenceLabelCN(in); got != want {
			t.Fatalf("presenceLabelCN(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPresenceRulesDefaultsAndRoundTrip(t *testing.T) {
	dir := t.TempDir()
	r := loadPresenceRules(dir)
	if r.Mode != PresenceModeFollow || r.QuietEnter || r.QuietLeave || r.QuietSwitch {
		t.Fatalf("缺文件默认应为跟随自动且不抑制：%+v", r)
	}
	want := PresenceRules{Mode: PresenceModeForceOffline, QuietEnter: true, QuietLeave: false, QuietSwitch: true}
	if err := savePresenceRules(dir, want); err != nil {
		t.Fatal(err)
	}
	if got := loadPresenceRules(dir); got != want {
		t.Fatalf("规则读回 %+v，want %+v", got, want)
	}
	// 坏文件 / 未知 mode 保守回退：坏 JSON=默认；未知 mode=跟随自动（保留能识别的开关）。
	path := presenceRulesPath(dir)
	if err := os.WriteFile(path, []byte(`{"mode":"weird","quiet_enter":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := loadPresenceRules(dir); got.Mode != PresenceModeFollow || !got.QuietEnter {
		t.Fatalf("未知 mode 应回退为跟随自动并保留开关：%+v", got)
	}
	if err := os.WriteFile(path, []byte("not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := loadPresenceRules(dir); got != defaultPresenceRules() {
		t.Fatalf("坏文件应回退默认：%+v", got)
	}
	if err := savePresenceRules(dir, PresenceRules{Mode: "bogus"}); err == nil {
		t.Fatal("未知 mode 不应写入")
	}
}

func TestSetPresenceNotifiesTrayHook(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	var got string
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, onPresenceChanged: func(s string) { got = s }}
	if err := svc.SetPresence(PresenceBusy); err != nil {
		t.Fatal(err)
	}
	if got != PresenceBusy {
		t.Fatalf("hook = %q", got)
	}
	if loadPresence(st.AgentDir(a.Slug)).State != PresenceBusy {
		t.Fatal("状态没落盘")
	}
}

type presenceFixture struct {
	st    *Store
	a     Agent
	k     *Kernel
	svc   *AppService
	dir   string
	hooks []string
}

func newPresenceFixture(t *testing.T) *presenceFixture {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	f := &presenceFixture{st: st, a: a, k: k, dir: st.AgentDir(a.Slug)}
	f.svc = &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	f.svc.onPresenceChanged = func(s string) { f.hooks = append(f.hooks, s) }
	return f
}

func (f *presenceFixture) facts() []HubEvent {
	var out []HubEvent
	for _, e := range f.k.hub.Recent(200) {
		if e.Function == FuncPresence {
			out = append(out, e)
		}
	}
	return out
}

func (f *presenceFixture) factTexts() []string {
	var out []string
	for _, e := range f.facts() {
		out = append(out, e.Text)
	}
	return out
}

func wantFactTexts(t *testing.T, f *presenceFixture, want ...string) {
	t.Helper()
	got := f.factTexts()
	if len(got) != len(want) {
		t.Fatalf("状态事实句 = %q，want %q", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("状态事实句[%d] = %q，want %q（all=%q）", i, got[i], want[i], got)
		}
	}
}

func wantStoredPresence(t *testing.T, dir, wantState, wantBase string) {
	t.Helper()
	p := loadPresence(dir)
	if p.State != wantState || p.Base != wantBase {
		t.Fatalf("presence.json state=%q base=%q，want state=%q base=%q（%+v）", p.State, p.Base, wantState, wantBase, p)
	}
}

// 手动切换：只有 effective 真的改变才写事实句；同一个状态连点两次不重复写。
func TestManualSwitchWritesFactOnlyOnActualChange(t *testing.T) {
	f := newPresenceFixture(t)

	if err := f.svc.SetPresence(PresenceBusy); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceBusy, PresenceBusy)
	wantFactTexts(t, f, "将自己的状态改为了忙碌")
	ev := f.facts()[0]
	if ev.Actor != ActorUser || ev.Source != "presence" || ev.Memory != MemorySkip || ev.Visibility != VisibilityAgent {
		t.Fatalf("事实句事件字段不对：%+v", ev)
	}

	if err := f.svc.SetPresence(PresenceBusy); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f, "将自己的状态改为了忙碌") // 无变化 → 不重复写

	if err := f.svc.setPresence(PresenceOnline, "tray"); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceOnline)
	wantFactTexts(t, f, "将自己的状态改为了忙碌", "将自己的状态改为了在线")
}

// 自动生命周期（启动/显示/隐藏/最小化/恢复/退出）可以更新状态文件与界面，
// 但绝不冒充用户写「将自己的状态改为了…」；之后用户手动切一次仍会写。
func TestAutoLifecycleDoesNotWriteFact(t *testing.T) {
	f := newPresenceFixture(t)
	steps := []struct{ state, source string }{
		{PresenceOnline, "boot"},
		{PresenceOnline, "show"},
		{PresenceBusy, "hide"},
		{PresenceBusy, "minimise"},
		{PresenceOnline, "restore"},
		{PresenceAway, "quit"},
		{PresenceOnline, "boot"},
	}
	for _, s := range steps {
		if err := f.svc.setPresence(s.state, s.source); err != nil {
			t.Fatalf("%s/%s: %v", s.state, s.source, err)
		}
	}
	wantFactTexts(t, f) // 自动生命周期不写
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceOnline)

	if err := f.svc.SetPresence(PresenceBusy); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f, "将自己的状态改为了忙碌")
}

// 不提示按**目标状态**分类：进入=变为在线，离开=变为离线，切换=其余（忙碌）。
func TestQuietEnterSuppressesOnlyOnlineFact(t *testing.T) {
	f := newPresenceFixture(t)
	if err := f.svc.SetPresenceRules(PresenceModeFollow, true, false, false); err != nil {
		t.Fatal(err)
	}
	if err := f.svc.SetPresence(PresenceBusy); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f, "将自己的状态改为了忙碌")
	if err := f.svc.SetPresence(PresenceOnline); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceOnline)
	wantFactTexts(t, f, "将自己的状态改为了忙碌") // 进入在线被抑制
}

func TestQuietSwitchSuppressesBusyFact(t *testing.T) {
	f := newPresenceFixture(t)
	if err := f.svc.SetPresenceRules(PresenceModeFollow, false, false, true); err != nil {
		t.Fatal(err)
	}
	if err := f.svc.SetPresence(PresenceBusy); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceBusy, PresenceBusy)
	wantFactTexts(t, f) // 切到忙碌被抑制
	if err := f.svc.SetPresence(PresenceOnline); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f, "将自己的状态改为了在线") // 进入在线仍提示
}

func TestQuietLeaveSuppressesOfflineFact(t *testing.T) {
	f := newPresenceFixture(t)
	// 从跟随自动切到强制离线：离开提示开 → 不写离线事实句。
	if err := f.svc.SetPresenceRules(PresenceModeForceOffline, false, true, false); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceAway, PresenceOnline)
	wantFactTexts(t, f)
	// 再切强制在线：进入提示关 → 写在线事实句。
	if err := f.svc.SetPresenceRules(PresenceModeForceOnline, false, true, false); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceOnline)
	wantFactTexts(t, f, "将自己的状态改为了在线")
}

// 强制在线：隐藏/最小化/恢复都不改写在线；退出仍落实际离线（进程已不在），
// 下次启动继续强制在线；全程自动生命周期不写事实句。
func TestForcedOnlineIgnoresAutomaticLifecycle(t *testing.T) {
	f := newPresenceFixture(t)
	if err := f.svc.SetPresenceRules(PresenceModeForceOnline, false, false, false); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceOnline)
	wantFactTexts(t, f) // online→online 没有变化

	if err := f.svc.setPresence(PresenceBusy, "hide"); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceBusy)
	if err := f.svc.setPresence(PresenceBusy, "minimise"); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceBusy)
	if err := f.svc.setPresence(PresenceOnline, "restore"); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceOnline)

	if err := f.svc.setPresence(PresenceAway, "quit"); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceAway, PresenceAway) // 退出不冒充强制在线
	if v := f.svc.Presence(); v["state"] != PresenceAway || v["label"] != "离线" {
		t.Fatalf("退出后视图应显示实际离线，got %#v", v)
	}

	if err := f.svc.setPresence(PresenceOnline, "boot"); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceOnline) // 下次启动强制在线重新生效
	wantFactTexts(t, f)
}

// 强制在线时聊天页/托盘的手动按钮不能覆盖强制状态；改用「跟随自动」后恢复
// 最近一次真实生命周期状态（隐藏中=忙碌），该模式切换本身是用户动作、会写事实句。
func TestForcedOnlineBlocksManualSwitchAndFollowResumesBase(t *testing.T) {
	f := newPresenceFixture(t)
	if err := f.svc.SetPresenceRules(PresenceModeForceOnline, false, false, false); err != nil {
		t.Fatal(err)
	}
	if err := f.svc.setPresence(PresenceBusy, "hide"); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceBusy)

	if err := f.svc.SetPresence(PresenceBusy); err == nil {
		t.Fatal("强制在线时 panel 不应改写状态")
	}
	if err := f.svc.setPresence(PresenceOnline, "tray"); err == nil {
		t.Fatal("强制在线时 tray 不应改写状态")
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceBusy)
	wantFactTexts(t, f) // 被拒绝的手动点击不写事实句

	if err := f.svc.SetPresenceRules(PresenceModeFollow, false, false, false); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceBusy, PresenceBusy)
	wantFactTexts(t, f, "将自己的状态改为了忙碌")
	if len(f.hooks) == 0 || f.hooks[len(f.hooks)-1] != PresenceBusy {
		t.Fatalf("托盘 hook 应收到最终 busy，got %v", f.hooks)
	}
}

// 强制离线：自动生命周期不改写离线；退出/重启后仍离线；手动按钮被拒绝；
// 切回跟随自动后按 base（启动后为在线）恢复，并写在线事实句。
func TestForcedOfflineReappliesAfterQuitAndBoot(t *testing.T) {
	f := newPresenceFixture(t)
	if err := f.svc.SetPresenceRules(PresenceModeForceOffline, false, false, false); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceAway, PresenceOnline)
	wantFactTexts(t, f, "将自己的状态改为了离线")

	// 当前视图（设置页/聊天页读它）：effective 离线、base 在线、模式强制离线。
	view := f.svc.Presence()
	if view["ok"] != true || view["state"] != PresenceAway || view["label"] != "离线" ||
		view["base_state"] != PresenceOnline || view["mode"] != PresenceModeForceOffline ||
		view["mode_label"] != "强制离线" || view["forced"] != true {
		t.Fatalf("Presence() 视图不对：%#v", view)
	}

	for _, s := range []struct{ state, source string }{
		{PresenceOnline, "show"},
		{PresenceBusy, "hide"},
		{PresenceAway, "quit"},
		{PresenceOnline, "boot"},
	} {
		if err := f.svc.setPresence(s.state, s.source); err != nil {
			t.Fatalf("%s/%s: %v", s.state, s.source, err)
		}
	}
	wantStoredPresence(t, f.dir, PresenceAway, PresenceOnline) // 自动生命周期仍不改写离线（boot 后 base 在线）
	wantFactTexts(t, f, "将自己的状态改为了离线")                         // 自动生命周期不写

	if err := f.svc.SetPresence(PresenceOnline); err == nil {
		t.Fatal("强制离线时 panel 不应改写状态")
	}
	if err := f.svc.setPresence(PresenceBusy, "panel"); err == nil {
		t.Fatal("强制离线时 panel 不应改写状态")
	}
	wantStoredPresence(t, f.dir, PresenceAway, PresenceOnline)
	wantFactTexts(t, f, "将自己的状态改为了离线")

	if err := f.svc.SetPresenceRules(PresenceModeFollow, false, false, false); err != nil {
		t.Fatal(err)
	}
	wantStoredPresence(t, f.dir, PresenceOnline, PresenceOnline)
	wantFactTexts(t, f, "将自己的状态改为了离线", "将自己的状态改为了在线")
}

// 设置里切换模式：只有 effective 真的改变才写事实句；只改开关不写；非法值拒绝。
func TestSettingsModeChangeWritesFactOnlyOnEffectiveChange(t *testing.T) {
	f := newPresenceFixture(t)

	// 跟随自动(online) → 强制在线：effective 不变，不写。
	if err := f.svc.SetPresenceRules(PresenceModeForceOnline, false, false, false); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f)

	// 强制在线 → 强制离线：online→away，是用户手动改变状态，写离线。
	if err := f.svc.SetPresenceRules(PresenceModeForceOffline, false, false, false); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f, "将自己的状态改为了离线")

	// 只改 quiet 开关：effective 不变，不再写。
	if err := f.svc.SetPresenceRules(PresenceModeForceOffline, true, true, true); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f, "将自己的状态改为了离线")

	// 强制离线 → 强制在线：away→online，写在线。
	if err := f.svc.SetPresenceRules(PresenceModeForceOnline, false, false, false); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f, "将自己的状态改为了离线", "将自己的状态改为了在线")

	// 强制在线 → 跟随自动：base 仍是在线，effective 不变，不写。
	if err := f.svc.SetPresenceRules(PresenceModeFollow, false, false, false); err != nil {
		t.Fatal(err)
	}
	wantFactTexts(t, f, "将自己的状态改为了离线", "将自己的状态改为了在线")

	if err := f.svc.SetPresenceRules("bogus", false, false, false); err == nil {
		t.Fatal("未知状态模式应被拒绝")
	}
	if r := loadPresenceRules(f.dir); r.Mode != PresenceModeFollow {
		t.Fatalf("拒绝非法模式后规则不应改变：%+v", r)
	}
}

// 自设规则按智能体落盘；新 AppService 实例读取到同一套规则与状态。
func TestPresenceRulesPersistPerAgent(t *testing.T) {
	f := newPresenceFixture(t)
	if err := f.svc.SetPresenceRules(PresenceModeForceOffline, true, false, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(presenceRulesPath(f.dir)); err != nil {
		t.Fatalf("presence_rules.json 应落盘：%v", err)
	}
	got := loadPresenceRules(f.dir)
	if got.Mode != PresenceModeForceOffline || !got.QuietEnter || got.QuietLeave || !got.QuietSwitch {
		t.Fatalf("规则文件读回 %+v", got)
	}
	other := &AppService{store: f.st, mode: "agent", slug: f.a.Slug}
	view := other.Presence()
	if view["ok"] != true || view["state"] != PresenceAway || view["mode"] != PresenceModeForceOffline ||
		view["quiet_enter"] != true || view["quiet_leave"] != false || view["quiet_switch"] != true {
		t.Fatalf("新实例读到的视图不对：%#v", view)
	}
}

// 直接调用 NotePresence：record 开关控制是否可记；一分钟内同状态合并仍保留
// （真实的连续手动切换是不同状态，不受该合并影响）。
func TestNotePresenceSourceAndRecordSwitch(t *testing.T) {
	f := newPresenceFixture(t)
	if f.k.NotePresence(PresenceBusy, "hide", false) {
		t.Fatal("record=false 不应写事实句")
	}
	if !f.k.NotePresence(PresenceBusy, "panel", true) {
		t.Fatal("record=true 应写事实句")
	}
	if f.k.NotePresence(PresenceBusy, "panel", true) {
		t.Fatal("一分钟内同状态应合并")
	}
	wantFactTexts(t, f, "将自己的状态改为了忙碌")
	if !strings.Contains(f.facts()[0].Text, "忙碌") {
		t.Fatalf("unexpected fact: %+v", f.facts()[0])
	}
}
