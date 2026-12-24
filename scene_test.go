package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// 场景只追加、不合并同名；同名改回也是新的一段。
func TestSceneSetAppendsSegments(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	if err := st.save([]Agent{{Slug: "a1", Name: "小兰", Created: "2026-12-01T10:00:00+08:00"}}); err != nil {
		t.Fatal(err)
	}
	// 没有 scene.json 时默认 BAB。
	if got := st.Scene("a1").Current; got != sceneDefault {
		t.Fatalf("默认场景 = %q，想要 %q", got, sceneDefault)
	}
	if _, err := st.SetScene("a1", "家"); err != nil {
		t.Fatal(err)
	}
	s := st.Scene("a1")
	if s.Current != "家" || len(s.Segments) != 2 {
		t.Fatalf("第一次改场景后 current=%q segments=%d", s.Current, len(s.Segments))
	}
	if s.Segments[0].Name != sceneDefault || s.Segments[0].StartedAt != "2026-12-01T10:00:00+08:00" {
		t.Fatalf("旧段应回填创建时刻：%+v", s.Segments[0])
	}
	// 同名 = 不改。
	if _, err := st.SetScene("a1", "家"); err != nil {
		t.Fatal(err)
	}
	if got := len(st.Scene("a1").Segments); got != 2 {
		t.Fatalf("同名改场景不该加段，实际 %d", got)
	}
	// 改回 BAB 也算新的一段。
	if _, err := st.SetScene("a1", sceneDefault); err != nil {
		t.Fatal(err)
	}
	if got := len(st.Scene("a1").Segments); got != 3 {
		t.Fatalf("改回 BAB 应加一段，实际 %d", got)
	}
}

// 空名字被拒绝，且不动文件。
func TestSceneRejectsEmpty(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	if _, err := st.SetScene("missing", "  "); err == nil {
		t.Fatal("空场景名应报错")
	}
}

// 日摘要头：跨天沿用带“（延续）”，当天多段按顺序连起来。
func TestSceneDayHeader(t *testing.T) {
	loc := time.Local
	day := time.Date(2026, 12, 10, 12, 0, 0, 0, loc)
	st := SceneState{Current: "家", Segments: []SceneSegment{
		{Name: "BAB", StartedAt: "2026-12-08T09:00:00+08:00"},
		{Name: "家", StartedAt: "2026-12-10T09:00:00+08:00"},
		{Name: "学校", StartedAt: "2026-12-11T09:00:00+08:00"},
	}}
	if got, want := st.DaySceneHeader(day), "当天场景：BAB（延续） → 家"; got != want {
		t.Fatalf("当天场景头 = %q，想要 %q", got, want)
	}
	// 当天从 BAB 开始，上午换家，下午换学校。
	st2 := SceneState{Current: "学校", Segments: []SceneSegment{
		{Name: sceneDefault, StartedAt: "2026-12-01T09:00:00+08:00"},
		{Name: "家", StartedAt: "2026-12-10T09:00:00+08:00"},
		{Name: "学校", StartedAt: "2026-12-10T15:00:00+08:00"},
	}}
	if got, want := st2.DaySceneHeader(day), "当天场景：BAB（延续） → 家 → 学校"; got != want {
		t.Fatalf("多段场景头 = %q，想要 %q", got, want)
	}
	// 没有历史段时不加头。
	if got := (SceneState{Current: sceneDefault}).DaySceneHeader(day); got != "" {
		t.Fatalf("没有段不该有头：%q", got)
	}
}

// 旧 "# 所在场景" 常驻层已退出：场景不作为每轮常驻层，也不因为 Agent.Scene
// 非默认就自动出现；[场景] 只由条件 helper 在条件成立时插到收束句之前。
func TestScenePromptLayer(t *testing.T) {
	now := time.Now()
	for _, scene := range []string{sceneDefault, "家"} {
		a := Agent{Name: "小兰", Scene: scene}
		p := BuildPromptWithMemoryLayers(a, "我是小兰。", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, now)
		if containsLayer(p, "scene") {
			t.Fatalf("旧常驻场景层不应出现（scene=%q）：%v", scene, p.LayerIDs())
		}
		if strings.Contains(p.System, "# 所在场景") || strings.Contains(p.System, "你所在的场景叫") {
			t.Fatalf("旧场景文案泄漏（scene=%q）：\n%s", scene, p.System)
		}
	}
	home := Agent{Name: "小兰", Scene: "家"}
	p := BuildPromptWithMemoryLayers(home, "我是小兰。", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, now)
	p = p.WithSceneCondition("家")
	if !containsLayer(p, "scene") {
		t.Fatal("WithSceneCondition 应追加 [场景] 条件层")
	}
	if !hasLayerText(p, "scene", "[场景] 你现在在「家」。") {
		t.Fatalf("场景层文案不对：%+v", p.Layers)
	}
	if promptLayerIndex(p, "scene") > promptLayerIndex(p, "closing") {
		t.Fatalf("场景条件应排在收束句之前：%v", p.LayerIDs())
	}
	if got := SceneConditionText("  "); got != "" {
		t.Fatalf("空场景不应生成条件：%q", got)
	}
}

func hasLayerText(p Prompt, id, want string) bool {
	for _, l := range p.Layers {
		if l.ID == id && strings.Contains(l.Body, want) {
			return true
		}
	}
	return false
}

func containsLayer(p Prompt, id string) bool {
	for _, l := range p.Layers {
		if l.ID == id {
			return true
		}
	}
	return false
}

// sceneModelCapture records the system message sent by main-chat model calls.
type sceneModelCapture struct {
	mu      sync.Mutex
	systems []string
}

func (c *sceneModelCapture) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.systems)
}

func (c *sceneModelCapture) systemAt(t *testing.T, i int) string {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	if i < 0 || i >= len(c.systems) {
		t.Fatalf("model request %d missing (have %d)", i, len(c.systems))
	}
	return c.systems[i]
}

func newSceneTestKernel(t *testing.T, initialScene string) (*Kernel, *sceneModelCapture) {
	return newSceneTestKernelWith(t, initialScene, nil)
}

// newSceneTestKernelWith creates a test kernel whose model endpoint returns a
// plain text reply. initialScene "" means no scene.json (default BAB); a
// non-empty value is persisted before NewKernel. onRequest (optional) runs
// inside the fake model handler before responding, so a test can simulate a
// scene switch while a Chat request is in flight.
func newSceneTestKernelWith(t *testing.T, initialScene string, onRequest func(k *Kernel, requestIndex int)) (*Kernel, *sceneModelCapture) {
	t.Helper()
	cap := &sceneModelCapture{}
	var k *Kernel
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var req struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(raw, &req)
		sys := ""
		for _, m := range req.Messages {
			if m.Role == "system" {
				sys = m.Content
				break
			}
		}
		// Small auxiliary model calls (recall gate, etc.) also hit this test
		// server; capture only main-chat requests (the system guide is unique).
		if strings.Contains(sys, "# 系统与你同在") {
			cap.mu.Lock()
			idx := len(cap.systems)
			cap.systems = append(cap.systems, sys)
			cap.mu.Unlock()
			if onRequest != nil {
				onRequest(k, idx)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"知道了。"}}]}`)
	}))
	t.Cleanup(srv.Close)

	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: "阿辰"}, "你是小兰。", "test-key", srv.URL+"/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	dir := st.AgentDir(a.Slug)
	if initialScene != "" {
		if err := SaveScene(dir, SceneState{Current: initialScene}); err != nil {
			t.Fatal(err)
		}
	}
	k, err = NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	return k, cap
}

func sceneCondition(scene string) string { return "[场景] 你现在在「" + scene + "」。" }

// Initial non-default scene: PromptPreview shows the condition without
// consuming it; the first successful Chat sends it once; later turns do not.
func TestSceneConditionInitialNonDefaultPreviewAndOneShotChat(t *testing.T) {
	k, cap := newSceneTestKernel(t, "家")

	p := k.PromptPreview()
	if !hasLayerText(p, "scene", sceneCondition("家")) {
		t.Fatalf("PromptPreview missing initial [场景]: %v", p.LayerIDs())
	}
	if i, j := promptLayerIndex(p, "scene"), promptLayerIndex(p, "closing"); !(i >= 0 && i < j) {
		t.Fatalf("[场景] condition must sit before closing: scene=%d closing=%d (%v)", i, j, p.LayerIDs())
	}
	if strings.Contains(p.System, "# 所在场景") || strings.Contains(p.System, "你所在的场景叫") {
		t.Fatalf("old resident scene layer leaked: %s", p.System)
	}
	if again := k.PromptPreview(); !hasLayerText(again, "scene", sceneCondition("家")) {
		t.Fatal("PromptPreview must not consume the pending scene condition")
	}

	r1, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatal(err)
	}
	if r1.Mode != "llm" {
		t.Fatalf("chat reply = %+v", r1)
	}
	if cap.count() != 1 {
		t.Fatalf("model calls = %d, want 1", cap.count())
	}
	sys := cap.systemAt(t, 0)
	if !strings.Contains(sys, sceneCondition("家")) {
		t.Fatalf("first Chat system missing initial [场景]:\n%s", sys)
	}
	if strings.Index(sys, sceneCondition("家")) > strings.Index(sys, promptClosingSentence) {
		t.Fatalf("[场景] condition must appear before the closing sentence:\n%s", sys)
	}
	finishReplyForTest(t, k, r1)

	if hasLayerText(k.PromptPreview(), "scene", "") {
		t.Fatalf("initial [场景] was not consumed after Chat: %v", k.PromptPreview().LayerIDs())
	}
	r2, err := k.Chat(context.Background(), "再聊一句")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r2)
	if cap.count() != 2 {
		t.Fatalf("model calls = %d, want 2", cap.count())
	}
	if strings.Contains(cap.systemAt(t, 1), "你现在在「") {
		t.Fatalf("scene condition repeated on the next turn:\n%s", cap.systemAt(t, 1))
	}
}

// Initial default BAB (missing file or explicit default): no scene condition.
func TestSceneConditionInitialDefaultIsEmpty(t *testing.T) {
	for _, tc := range []struct {
		name  string
		scene string
	}{
		{"missing scene file", ""},
		{"explicit BAB", sceneDefault},
	} {
		t.Run(tc.name, func(t *testing.T) {
			k, cap := newSceneTestKernel(t, tc.scene)
			if p := k.PromptPreview(); containsLayer(p, "scene") || hasLayerText(p, "scene", "") {
				t.Fatalf("default initial scene must not add a condition: %v", p.LayerIDs())
			}
			r, err := k.Chat(context.Background(), "你好")
			if err != nil {
				t.Fatal(err)
			}
			finishReplyForTest(t, k, r)
			if sys := cap.systemAt(t, 0); strings.Contains(sys, "你现在在「") {
				t.Fatalf("default initial scene leaked a condition:\n%s", sys)
			}
		})
	}
}

// NoteSceneChange must not write a [现场] hub event; it arms a one-shot
// condition instead. The first Chat consumes it; the next one is clean.
func TestNoteSceneChangeArmsOneShotWithoutLegacyEvent(t *testing.T) {
	k, cap := newSceneTestKernel(t, sceneDefault)
	before := len(k.hub.Recent(500))
	k.NoteSceneChange(sceneDefault, "家")
	if got := len(k.hub.Recent(500)); got != before {
		t.Fatalf("NoteSceneChange wrote %d hub events; [现场] should not be written", got-before)
	}
	for _, e := range k.hub.Recent(200) {
		if e.Function == FuncSystem {
			t.Fatalf("NoteSceneChange wrote a retired [现场] event: %+v", e)
		}
	}
	k.mu.Lock()
	scene, agentScene := k.scene, k.agent.Scene
	k.mu.Unlock()
	if scene != "家" || agentScene != "家" {
		t.Fatalf("kernel scene not updated: scene=%q agent.Scene=%q", scene, agentScene)
	}
	if !hasLayerText(k.PromptPreview(), "scene", sceneCondition("家")) {
		t.Fatalf("pending [场景] not previewed: %v", k.PromptPreview().LayerIDs())
	}

	r1, err := k.Chat(context.Background(), "我到家了")
	if err != nil {
		t.Fatal(err)
	}
	if sys := cap.systemAt(t, 0); !strings.Contains(sys, sceneCondition("家")) {
		t.Fatalf("Chat system missing changed scene condition:\n%s", sys)
	}
	finishReplyForTest(t, k, r1)
	if hasLayerText(k.PromptPreview(), "scene", "") {
		t.Fatal("changed scene condition was not consumed after Chat")
	}

	r2, err := k.Chat(context.Background(), "还在吗")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r2)
	if strings.Contains(cap.systemAt(t, 1), "你现在在「") {
		t.Fatalf("changed scene condition repeated:\n%s", cap.systemAt(t, 1))
	}
}

// A second scene change arms a second one-shot condition; returning to BAB is
// also a real change and gets its own condition.
func TestSceneChangeAgainAndReturnToDefaultArmConditions(t *testing.T) {
	k, cap := newSceneTestKernel(t, sceneDefault)

	k.NoteSceneChange(sceneDefault, "家")
	r1, err := k.Chat(context.Background(), "到家了")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r1)
	if !strings.Contains(cap.systemAt(t, 0), sceneCondition("家")) {
		t.Fatalf("first change missing condition:\n%s", cap.systemAt(t, 0))
	}

	k.NoteSceneChange("家", "学校")
	if !hasLayerText(k.PromptPreview(), "scene", sceneCondition("学校")) {
		t.Fatal("second change did not arm a new condition")
	}
	r2, err := k.Chat(context.Background(), "到学校了")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r2)
	sys2 := cap.systemAt(t, 1)
	if !strings.Contains(sys2, sceneCondition("学校")) || strings.Contains(sys2, sceneCondition("家")) {
		t.Fatalf("second change should send only the new scene:\n%s", sys2)
	}
	// Consumed: the following turn has no condition.
	r3, err := k.Chat(context.Background(), "然后呢")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r3)
	if strings.Contains(cap.systemAt(t, 2), "你现在在「") {
		t.Fatalf("second scene condition repeated:\n%s", cap.systemAt(t, 2))
	}

	// Returning from a concrete scene to BAB still tells the agent it moved.
	k.NoteSceneChange("学校", sceneDefault)
	r4, err := k.Chat(context.Background(), "回来了")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r4)
	if sys4 := cap.systemAt(t, 3); !strings.Contains(sys4, sceneCondition(sceneDefault)) {
		t.Fatalf("return to BAB change missing condition:\n%s", sys4)
	}
	r5, err := k.Chat(context.Background(), "嗯")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r5)
	if strings.Contains(cap.systemAt(t, 4), "你现在在「") {
		t.Fatalf("return-to-BAB condition repeated:\n%s", cap.systemAt(t, 4))
	}
	for _, e := range k.hub.Recent(500) {
		if e.Function == FuncSystem {
			t.Fatalf("scene changes wrote retired [现场] events: %+v", e)
		}
	}
}

func TestSameSceneNoteSceneChangeDoesNotArm(t *testing.T) {
	k, cap := newSceneTestKernel(t, sceneDefault)
	k.NoteSceneChange(sceneDefault, sceneDefault)
	if containsLayer(k.PromptPreview(), "scene") {
		t.Fatal("same-scene NoteSceneChange must not arm a condition")
	}
	r, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r)
	if strings.Contains(cap.systemAt(t, 0), "你现在在「") {
		t.Fatalf("same-scene call sent a condition:\n%s", cap.systemAt(t, 0))
	}
}

// A scene switch made while a model request is in flight must not be swallowed
// by the in-flight turn's consumption: the next turn still gets the new scene.
func TestSceneChangeDuringInFlightChatKeepsNewPending(t *testing.T) {
	k, cap := newSceneTestKernelWith(t, "家", func(k *Kernel, idx int) {
		if idx == 0 {
			k.NoteSceneChange("家", "学校")
		}
	})
	r1, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r1)
	if !strings.Contains(cap.systemAt(t, 0), sceneCondition("家")) {
		t.Fatalf("in-flight turn should still have used the old pending scene:\n%s", cap.systemAt(t, 0))
	}
	if hasLayerText(k.PromptPreview(), "scene", sceneCondition("家")) {
		t.Fatalf("old pending should have been consumed: %v", k.PromptPreview().LayerIDs())
	}
	if !hasLayerText(k.PromptPreview(), "scene", sceneCondition("学校")) {
		t.Fatalf("new pending scene was swallowed by the in-flight turn: %v", k.PromptPreview().LayerIDs())
	}
	r2, err := k.Chat(context.Background(), "下一句")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r2)
	if !strings.Contains(cap.systemAt(t, 1), sceneCondition("学校")) {
		t.Fatalf("next Chat missing the in-flight scene change:\n%s", cap.systemAt(t, 1))
	}
}

// [现场] is retired from builtins, /context settings and default rules; an old
// saved 现场 rule is ignored, yet old rows remain readable in the gray log.
func TestLegacySceneRetiredFromSettingsAndDefaultRules(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if len(BuiltinFunctions()) != 9 {
		t.Fatalf("builtin catalog = %d, want 9 after [现场] retirement", len(BuiltinFunctions()))
	}
	settings := k.info.Settings()
	if len(settings) != len(BuiltinFunctions())-1 {
		t.Fatalf("context settings = %d, want %d (心情 has a fixed lifecycle)", len(settings), len(BuiltinFunctions())-1)
	}
	for _, s := range settings {
		if s.Function == FuncSystem {
			t.Fatalf("[现场] leaked into kernel context settings: %+v", s)
		}
		if s.Function == FuncEmotion {
			t.Fatalf("[心情] must not be a configurable context row: %+v", s)
		}
	}
	svc := &AppService{kernel: k}
	for _, s := range svc.InfoContextSettings() {
		if s.Function == FuncSystem {
			t.Fatalf("[现场] leaked into /context settings: %+v", s)
		}
		if s.Function == FuncEmotion {
			t.Fatalf("[心情] leaked into /context settings: %+v", s)
		}
	}
	if err := k.info.SetLocalRule(FuncSystem, true, 10); err == nil {
		t.Fatal("SetLocalRule([现场]) should fail after retirement")
	}
	if err := svc.SetInfoContext(FuncSystem, true, 10); err == nil {
		t.Fatal("SetInfoContext([现场]) should fail after retirement")
	}
	if err := k.info.SetLocalRule(FuncEmotion, true, 10); err == nil {
		t.Fatal("SetLocalRule([心情]) should fail: fixed lifecycle")
	}
	if err := svc.SetInfoContext(FuncEmotion, true, 10); err == nil {
		t.Fatal("SetInfoContext([心情]) should fail: fixed lifecycle")
	}
	if _, ok := defaultInfoRules()[infoKey(LocalModuleName, FuncSystem)]; ok {
		t.Fatal("defaultInfoRules still includes [现场]")
	}
	if _, ok := defaultInfoRules()[infoKey(LocalModuleName, FuncEmotion)]; ok {
		t.Fatal("defaultInfoRules still includes [心情]")
	}

	// Old config with a 现场 rule: it must not reactivate old rows or reappear
	// in settings; other rules survive.
	path := filepath.Join(k.agentDir, "entity", "state", "info_context.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	cfg := `{"rules":{"本地|现场":{"include":true,"max":10},"本地|对话":{"include":true,"max":3}}}`
	if err := os.WriteFile(path, []byte(cfg), 0o644); err != nil {
		t.Fatal(err)
	}
	legacy := HubEvent{At: "2026-12-20 10:00", Function: FuncSystem, Actor: ActorUser, Text: "场景：BAB → 家", Memory: MemorySkip, Format: InfoFormatV2}
	if ok, err := k.hub.Emit(legacy); err != nil || !ok {
		t.Fatalf("emit legacy [现场] failed: ok=%v err=%v", ok, err)
	}
	reloaded := NewInfoStore(k.agentDir, k.hub)
	for _, e := range reloaded.ActiveEntries() {
		if e.Function == FuncSystem {
			t.Fatalf("old config re-activated [现场]: %+v", e)
		}
	}
	chatSetting := false
	for _, s := range reloaded.Settings() {
		if s.Function == FuncSystem {
			t.Fatalf("[现场] listed after reload: %+v", s)
		}
		if s.Function == FuncChat {
			chatSetting = true
			if !s.Include || s.Max != 3 {
				t.Fatalf("unrelated chat rule lost: %+v", s)
			}
		}
	}
	if !chatSetting {
		t.Fatal("chat context setting missing after reload")
	}
	// Old row is not lost: it is readable in the gray log/tree as [现场].
	grayFound := false
	for _, g := range reloaded.GrayEntries(k.agent) {
		if g.Event.Function == FuncSystem && strings.Contains(g.Line, "[现场]") && strings.Contains(g.Line, "场景：BAB → 家") {
			grayFound = true
		}
	}
	if !grayFound {
		t.Fatalf("old [现场] row not readable in gray log: %+v", reloaded.GrayEntries(k.agent))
	}
	displayFound := false
	for _, b := range reloaded.GrayTree(k.agent).Buckets {
		for _, m := range b.Modules {
			for _, f := range m.Functions {
				if f.Function == FuncSystem && f.Display == FuncSystem {
					displayFound = true
				}
			}
		}
	}
	if !displayFound {
		t.Fatalf("old [现场] function display missing from gray tree: %+v", reloaded.GrayTree(k.agent))
	}
}

// Old rows (both five-slot legacy and four-slot Format-2) still render [现场];
// the legacy name 系统 maps to 现场 for read compatibility.
func TestLegacySceneRowsStillRenderAsScene(t *testing.T) {
	a := Agent{Name: "小兰", UserNickname: "阿辰"}
	legacy := HubEvent{At: "2026-12-20 10:00", Project: ProjectBAB, Function: FuncSystem, Actor: ActorUser, Text: "场景：BAB → 家"}
	if line := legacy.LineWith(a); !strings.Contains(line, "[现场]") || !strings.Contains(line, "场景：BAB → 家") {
		t.Fatalf("legacy [现场] line broken: %s", line)
	}
	alias := legacy
	alias.Function = "系统"
	if line := alias.LineWith(a); !strings.Contains(line, "[现场]") {
		t.Fatalf("legacy 系统 alias should render as 现场: %s", line)
	}
	v2 := legacy
	v2.Format = InfoFormatV2
	if line := v2.LineWith(a); !strings.Contains(line, "[BAB][现场][阿辰]") {
		t.Fatalf("Format-2 old [现场] line broken: %s", line)
	}
}

// 本地内置事件的第一格跟写入时的场景走：默认 BAB；切场景后新行用场景名，
// 旧行不改。上下文规则仍按“内置功能”同一位置生效，不因场景名换了键而失效。
func TestBuiltinSlotUsesSceneAndContextRuleSurvivesSceneChange(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	if err := k.info.SetLocalRule(FuncChat, true, 1); err != nil {
		t.Fatal(err)
	}
	at := time.Now()
	oldID, ok, _ := k.recordRef(HubEvent{
		At: at.Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorUser,
		Text: "旧场景的话", Memory: MemoryWrite, Visibility: VisibilityAgent,
	})
	if !ok || oldID == "" {
		t.Fatal("默认场景事件没有写入")
	}
	k.NoteSceneChange(sceneDefault, "家")
	newID, ok, _ := k.recordRef(HubEvent{
		At: at.Add(time.Minute).Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorUser,
		Text: "新场景的话", Memory: MemoryWrite, Visibility: VisibilityAgent,
	})
	if !ok || newID == "" {
		t.Fatal("切场景后的事件没有写入")
	}
	active := k.info.ActiveEntries()
	if len(active) != 1 || active[0].ID != newID {
		t.Fatalf("上下文规则应在新场景仍生效且只留 1 条：%+v", active)
	}
	if line := active[0].LineWith(k.agent); !strings.Contains(line, "[家][对话][阿辰]：新场景的话") {
		t.Fatalf("新场景行第一格应为家：%s", line)
	}
	gray := k.info.GrayEntries(k.agent)
	foundOld := false
	for _, g := range gray {
		if g.Event.ID == oldID {
			foundOld = true
			if !strings.Contains(g.Line, "[BAB][对话][阿辰]：旧场景的话") {
				t.Fatalf("旧行不应回溯改名：%s", g.Line)
			}
			if g.Module != ProjectBAB {
				t.Fatalf("旧行灰目录应按写入时场景 BAB，实际 %q", g.Module)
			}
		}
	}
	if !foundOld {
		t.Fatalf("旧场景事件未按上限进入灰日志：%+v", gray)
	}
	for _, e := range k.hub.Recent(10) {
		if e.ID == newID && e.Project != "家" {
			t.Fatalf("hub 新事件应保存场景名，实际 %q", e.Project)
		}
	}
}
