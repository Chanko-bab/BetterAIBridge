package main

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// directorTestKernel builds a kernel whose latest body vocabulary contains
// realistic runtime labels ("轻点头（应和）"). The semantic action names are
// derived from these labels; tests assert the internal shape ids never reach the
// model-visible request/condition prompt.
func directorTestKernel(t *testing.T) *Kernel {
	t.Helper()
	k := newTestKernel(t, "阿辰")
	report := sampleBodyReport()
	report.Vocabulary.Spirits = []BodyVocabEntry{
		{Kind: "spirit", ID: "calm", Label: "平静"},
		{Kind: "spirit", ID: "anger", Label: "愤怒"},
	}
	report.Vocabulary.Actions = []BodyVocabEntry{
		{Kind: "action", ID: "glance_left", Label: "移开视线（瞟/留意）", Aliases: []string{"移开视线"}},
		{Kind: "action", ID: "small_nod", Label: "轻点头（应和）", Aliases: []string{"轻点头"}},
		{Kind: "action", ID: "tilt_head_left", Label: "歪头向左（好奇/卖萌）", Aliases: []string{"歪头向左"}},
	}
	k.BodyReport(report)
	return k
}

type bodyCommandSink struct {
	mu  sync.Mutex
	got []BodyCommand
}

func installBodyCommandSink(k *Kernel) *bodyCommandSink {
	s := &bodyCommandSink{}
	k.SetBodyEmitter(func(c BodyCommand) {
		s.mu.Lock()
		s.got = append(s.got, c)
		s.mu.Unlock()
	})
	return s
}

func (s *bodyCommandSink) snapshot() []BodyCommand {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]BodyCommand(nil), s.got...)
}

// seedInfoActive writes the events through the raw hub and admits them into the
// information store, mirroring recordRef without firing the body director. It
// lets tests prove the action-model window reads only InfoStore active entries:
// seeded gray/overflow entries remain in the raw hub but must not appear.
func seedInfoActive(t *testing.T, k *Kernel, events ...HubEvent) {
	t.Helper()
	if k == nil || k.hub == nil || k.info == nil {
		t.Fatal("seedInfoActive 需要 hub 与 info")
	}
	for i := range events {
		e := events[i]
		e.Format = InfoFormatV2
		if strings.TrimSpace(e.Visibility) == "" {
			e.Visibility = VisibilityAgent
		}
		if ok, err := k.hub.EmitRef(&e); err != nil || !ok {
			t.Fatalf("seedInfoActive emit[%d]: ok=%v err=%v", i, ok, err)
		}
		k.info.Admit(e)
	}
}

// seedChatHistoryFile writes legacy chat.jsonl lines and loads them into the
// UI-only k.history, exactly like a real restart would. The automatic action
// model must never see this content.
func seedChatHistoryFile(t *testing.T, k *Kernel, messages ...ChatMessage) {
	t.Helper()
	for _, m := range messages {
		k.persistMessage(m)
	}
	k.loadHistory()
}

func TestBodyDirectorDeltaReturnsToDominant(t *testing.T) {
	k := directorTestKernel(t)
	d := NewBodyDirector(k)
	d.holdDelay = 20 * time.Millisecond
	d.dominant = func() string { return "calm" }
	sink := installBodyCommandSink(k)
	d.HandleEmotionCue(EmotionBodyCue{Kind: "delta", Key: "anger"})
	first := sink.snapshot()
	if len(first) != 1 || first[0].Kind != "spirit" || first[0].ID != "anger" || first[0].Priority != 2 || first[0].Source != "body-emotion" {
		t.Fatalf("delta command: %+v", first)
	}
	time.Sleep(60 * time.Millisecond)
	got := sink.snapshot()
	if len(got) != 2 || got[1].Kind != "spirit" || got[1].ID != "calm" || got[1].Priority != 2 {
		t.Fatalf("return command: %+v", got)
	}
}

func TestAutoModeActionModelUsesInfoActiveNotChatHistory(t *testing.T) {
	k := directorTestKernel(t)
	d := k.bodyDirector

	// Seed a legacy chat.jsonl. It lives in k.history for the UI only and must
	// never appear in the automatic action model's input.
	const oldSecret = "OLD-CHAT-JSONL-SECRET"
	seedChatHistoryFile(t, k,
		ChatMessage{Role: "user", Content: oldSecret, At: "2026-12-20T10:00:00+08:00"},
		ChatMessage{Role: "assistant", Content: oldSecret + "-reply", At: "2026-12-20T10:01:00+08:00"},
	)
	if hist := k.History(); len(hist) < 2 || !strings.Contains(hist[0].Content, oldSecret) {
		t.Fatalf("旧 chat.jsonl 未成功 seed 到 History: %+v", hist)
	}

	var mu sync.Mutex
	var requests []BodyActionRequest
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		mu.Lock()
		requests = append(requests, req)
		mu.Unlock()
		return BodyActionChoice{Action: "轻点头"}, true
	}
	sink := installBodyCommandSink(k)

	// Recent active information-hub entries: two chat lines (user/assistant) plus
	// one non-chat event that must keep its canonical four-slot line.
	seedInfoActive(t, k,
		HubEvent{Function: FuncChat, Actor: ActorUser, Text: "今天完成了工作", At: "2026-12-22 14:58"},
		HubEvent{Function: FuncChat, Actor: ActorAgent, Text: "辛苦啦，要不要休息一下？", At: "2026-12-22 14:58"},
		HubEvent{Function: FuncBrain, Actor: ActorAgent, Text: "想到一件事：对方好像很累", At: "2026-12-22 14:59"},
	)

	// recordRef admits the trigger before firing the director; mirror that order.
	// First message contains old bodyGate words, second is ordinary chat: both
	// must trigger auto (gate no longer decides anything).
	first := HubEvent{Function: FuncChat, Actor: ActorUser, Visibility: VisibilityAgent, Text: "你能点点头吗", At: "2026-12-22 15:00"}
	seedInfoActive(t, k, first)
	d.HandleHubEvent(first)

	second := HubEvent{Function: FuncChat, Actor: ActorUser, Visibility: VisibilityAgent, Text: "今天天气不错", At: "2026-12-22 15:01"}
	seedInfoActive(t, k, second)
	d.HandleHubEvent(second)

	if len(requests) != 2 {
		t.Fatalf("auto 应调用动作模型两次（不按关键词跳过），got %d", len(requests))
	}
	for i, req := range requests {
		if len(req.Window) > bodyActionWindowMaxLines {
			t.Fatalf("请求 %d 窗口超过 10 行: %d", i, len(req.Window))
		}
		texts := make([]string, 0, len(req.Window))
		for _, l := range req.Window {
			texts = append(texts, l.Text)
		}
		joined := strings.Join(texts, "\n")
		for _, want := range []string{
			"今天完成了工作", "辛苦啦，要不要休息一下？", "想到一件事：对方好像很累",
			[]string{"你能点点头吗", "今天天气不错"}[i],
		} {
			if !strings.Contains(joined, want) {
				t.Fatalf("请求 %d 的 active 窗口缺少 %q: %+v", i, want, req.Window)
			}
		}
		if strings.Contains(joined, oldSecret) {
			t.Fatalf("请求 %d 泄露了旧 chat.jsonl 历史: %s", i, joined)
		}
		sawBrain := false
		for _, l := range req.Window {
			switch {
			case strings.Contains(l.Text, "想到一件事"):
				sawBrain = true
				if l.Role != "event" || !strings.Contains(l.Text, "[思考]") {
					t.Fatalf("非聊天 active 事件应保留规范行/事件角色: %+v", l)
				}
			case strings.Contains(l.Text, "今天完成了工作"), strings.Contains(l.Text, "你能点点头吗"), strings.Contains(l.Text, "今天天气不错"):
				if l.Role != "user" {
					t.Fatalf("用户聊天角色应为 user: %+v", l)
				}
			case strings.Contains(l.Text, "辛苦啦，要不要休息一下？"):
				if l.Role != "assistant" {
					t.Fatalf("智能体聊天角色应为 assistant: %+v", l)
				}
			}
		}
		if !sawBrain {
			t.Fatalf("请求 %d 缺少非聊天 active 事件: %+v", i, req.Window)
		}
		names := map[string]string{}
		for _, a := range req.Actions {
			names[a.Action] = a.Description
		}
		if names["轻点头"] != "应和" || names["歪头向左"] != "好奇/卖萌" || names["移开视线"] == "" {
			t.Fatalf("请求 %d 的语义动作表不对: %+v", i, req.Actions)
		}
		all := joined + "\n"
		for _, a := range req.Actions {
			all += a.Action + "|" + a.Description + "\n"
		}
		for _, banned := range []string{"small_nod", "glance_left", "tilt_head_left"} {
			if strings.Contains(all, banned) {
				t.Fatalf("请求 %d 泄露了内部形 id %q: %s", i, banned, all)
			}
		}
	}
	cmds := sink.snapshot()
	if len(cmds) != 2 {
		t.Fatalf("应派发两次动作命令，got %+v", cmds)
	}
	for _, c := range cmds {
		if c.Kind != "action" || c.ID != "small_nod" || c.Priority != 2 || c.Source != "body-auto" {
			t.Fatalf("auto 命令映射/优先级/来源不对: %+v", c)
		}
	}
}

func TestAutoModeSkipsHiddenAndLifecycleEvents(t *testing.T) {
	k := directorTestKernel(t)
	d := k.bodyDirector
	var calls int32
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		atomic.AddInt32(&calls, 1)
		return BodyActionChoice{Action: "轻点头"}, true
	}
	sink := installBodyCommandSink(k)
	for _, e := range []HubEvent{
		{Function: FuncBody, Visibility: VisibilityAgent, Text: "轻点头"},
		{Function: FuncPresence, Visibility: VisibilityAgent, Text: "上线了"},
		{Function: FuncDebug, Visibility: VisibilityAgent, Text: "调试"},
		{Function: FuncBrain, Visibility: VisibilityDebug, Text: "隐藏"},
	} {
		d.HandleHubEvent(e)
	}
	// 旧关键词路径已退役：auto 下 HandleUserText 是 no-op，不额外调模型。
	d.HandleUserText("请点个头")
	if got := atomic.LoadInt32(&calls); got != 0 {
		t.Fatalf("不应调用动作模型，got %d", got)
	}
	seedInfoActive(t, k, HubEvent{Function: FuncChat, Actor: ActorUser, Text: "正在聊的事", At: "2026-12-22 15:00"})
	d.HandleHubEvent(HubEvent{Function: FuncBrain, Visibility: VisibilityAgent, Text: "想到一件事"})
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("普通 agent 可见事件应触发 auto，got %d", got)
	}
	if cmds := sink.snapshot(); len(cmds) != 1 {
		t.Fatalf("应只有一条自动动作命令: %+v", cmds)
	}
}

func TestAutoModeSingleFlightDropsBusyTrigger(t *testing.T) {
	k := directorTestKernel(t)
	d := k.bodyDirector
	started := make(chan struct{})
	release := make(chan struct{})
	var calls int32
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		atomic.AddInt32(&calls, 1)
		close(started)
		<-release
		return BodyActionChoice{Action: "轻点头"}, true
	}
	sink := installBodyCommandSink(k)
	seedInfoActive(t, k, HubEvent{Function: FuncChat, Actor: ActorUser, Text: "正在聊的事", At: "2026-12-22 15:00"})
	done := make(chan struct{})
	go func() {
		d.HandleHubEvent(HubEvent{Function: FuncBrain, Visibility: VisibilityAgent, Text: "第一件事"})
		close(done)
	}()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("第一次动作模型调用未开始")
	}
	d.HandleHubEvent(HubEvent{Function: FuncBrain, Visibility: VisibilityAgent, Text: "第二件事"})
	close(release)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("第一次动作模型调用未返回")
	}
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("在途时的新触发应忙丢，模型调用数=%d", got)
	}
	if cmds := sink.snapshot(); len(cmds) != 1 {
		t.Fatalf("只应有一条命令: %+v", cmds)
	}
}

func TestAutoModeNoneAndUnknownActionDoNotDispatch(t *testing.T) {
	k := directorTestKernel(t)
	d := k.bodyDirector
	choices := []BodyActionChoice{
		{Action: "none"},
		{Action: "目录外动作"},
		{Action: "轻点头"},
	}
	idx := 0
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		c := choices[idx]
		idx++
		return c, true
	}
	sink := installBodyCommandSink(k)
	seedInfoActive(t, k, HubEvent{Function: FuncChat, Actor: ActorUser, Text: "正在聊的事", At: "2026-12-22 15:00"})
	d.HandleHubEvent(HubEvent{Function: FuncBrain, Visibility: VisibilityAgent, Text: "第一件事"})
	d.HandleHubEvent(HubEvent{Function: FuncBrain, Visibility: VisibilityAgent, Text: "第二件事"})
	if cmds := sink.snapshot(); len(cmds) != 0 {
		t.Fatalf("none/目录外动作不应派发: %+v", cmds)
	}
	d.HandleHubEvent(HubEvent{Function: FuncBrain, Visibility: VisibilityAgent, Text: "第三件事"})
	cmds := sink.snapshot()
	if len(cmds) != 1 || cmds[0].ID != "small_nod" {
		t.Fatalf("none/未知动作后应能继续正常触发: %+v", cmds)
	}
}

func TestSetBodyModeActiveCancelsInFlightAutoResult(t *testing.T) {
	k := directorTestKernel(t)
	// A separate director stands in for callers/tests that construct their own;
	// SetBodyMode must still cancel the in-flight request for this kernel.
	d := NewBodyDirector(k)
	started := make(chan struct{})
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		close(started)
		<-ctx.Done()
		// Even if a provider ignores cancellation and returns a valid choice,
		// the old-mode generation must keep it from dispatching.
		return BodyActionChoice{Action: "轻点头"}, true
	}
	sink := installBodyCommandSink(k)
	seedInfoActive(t, k, HubEvent{Function: FuncChat, Actor: ActorUser, Text: "正在聊的事", At: "2026-12-22 15:00"})
	done := make(chan struct{})
	go func() {
		d.HandleHubEvent(HubEvent{Function: FuncBrain, Visibility: VisibilityAgent, Text: "想点什么"})
		close(done)
	}()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("自动动作模型调用未开始")
	}
	if err := k.SetBodyMode(BodyModeActive); err != nil {
		t.Fatalf("切主动机失败: %v", err)
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("切模式后未取消独立 director 的在途调用")
	}
	if cmds := sink.snapshot(); len(cmds) != 0 {
		t.Fatalf("切到主动机后旧 auto 结果不得下发: %+v", cmds)
	}
	if k.BodyMode() != BodyModeActive {
		t.Fatalf("mode=%q", k.BodyMode())
	}
	if p := k.BodyConditionPrompt(); p == "" {
		t.Fatal("主动机应有 [身体] 条件提示")
	}
}

func TestAutoModeWindowEmptyWhenActiveEmptyOrNoInfo(t *testing.T) {
	const oldSecret = "HISTORY-ONLY-SECRET"
	k := directorTestKernel(t)
	seedChatHistoryFile(t, k,
		ChatMessage{Role: "user", Content: oldSecret, At: "2026-12-20T10:00:00+08:00"},
		ChatMessage{Role: "assistant", Content: oldSecret + "-reply", At: "2026-12-20T10:01:00+08:00"},
	)
	if len(k.info.ActiveEntries()) != 0 {
		t.Fatalf("前置条件：active 应为空: %+v", k.info.ActiveEntries())
	}
	d := k.bodyDirector
	var calls int32
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		atomic.AddInt32(&calls, 1)
		return BodyActionChoice{Action: "轻点头"}, true
	}
	sink := installBodyCommandSink(k)
	d.HandleHubEvent(HubEvent{Function: FuncChat, Actor: ActorUser, Visibility: VisibilityAgent, Text: "你能点点头吗"})
	if got := atomic.LoadInt32(&calls); got != 0 {
		t.Fatalf("active 为空时不得回退读 History 调模型，calls=%d", got)
	}
	if cmds := sink.snapshot(); len(cmds) != 0 {
		t.Fatalf("active 为空时不应派发命令: %+v", cmds)
	}

	// 没有 InfoStore 时同样为空，不读 History / hub。
	k2 := directorTestKernel(t)
	seedChatHistoryFile(t, k2, ChatMessage{Role: "user", Content: oldSecret + "-2", At: "2026-12-20T10:00:00+08:00"})
	k2.info = nil
	d2 := k2.bodyDirector
	var calls2 int32
	d2.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		atomic.AddInt32(&calls2, 1)
		return BodyActionChoice{Action: "轻点头"}, true
	}
	d2.HandleHubEvent(HubEvent{Function: FuncChat, Actor: ActorUser, Visibility: VisibilityAgent, Text: "你能点点头吗"})
	if got := atomic.LoadInt32(&calls2); got != 0 {
		t.Fatalf("无 InfoStore 时不得回退调模型，calls=%d", got)
	}
}

func TestAutoModeWindowReadsOnlyActiveNotGrayFromRawHub(t *testing.T) {
	k := directorTestKernel(t)
	if err := k.info.SetLocalRule(FuncChat, true, 2); err != nil {
		t.Fatalf("设置 chat 上限失败: %v", err)
	}
	seedInfoActive(t, k,
		HubEvent{Function: FuncChat, Actor: ActorUser, Text: "最早的灰掉聊天", At: "2026-12-22 14:57"},
		HubEvent{Function: FuncChat, Actor: ActorUser, Text: "保留聊天一", At: "2026-12-22 14:58"},
		HubEvent{Function: FuncChat, Actor: ActorUser, Text: "保留聊天二", At: "2026-12-22 14:59"},
	)
	if active := k.info.ActiveEntries(); len(active) != 2 {
		t.Fatalf("chat max=2 应只留 2 条 active: %+v", active)
	}
	// 灰条仍在 raw hub 里（证明不是靠“hub 里没有”才没出现）；窗口只能读 active。
	hubHasGray := false
	for _, e := range k.hub.Recent(20) {
		if e.Text == "最早的灰掉聊天" {
			hubHasGray = true
		}
	}
	if !hubHasGray {
		t.Fatal("前置条件：灰条应仍存在于 raw hub")
	}

	d := k.bodyDirector
	var mu sync.Mutex
	var requests []BodyActionRequest
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		mu.Lock()
		requests = append(requests, req)
		mu.Unlock()
		return BodyActionChoice{Action: "轻点头"}, true
	}
	trigger := HubEvent{Function: FuncChat, Actor: ActorUser, Visibility: VisibilityAgent, Text: "保留聊天三", At: "2026-12-22 15:00"}
	seedInfoActive(t, k, trigger) // 再挤掉一条：保留聊天一也变灰
	d.HandleHubEvent(trigger)
	if len(requests) != 1 {
		t.Fatalf("应调用一次动作模型，got %d", len(requests))
	}
	var joined strings.Builder
	for _, l := range requests[0].Window {
		joined.WriteString(l.Text + "\n")
	}
	got := joined.String()
	for _, banned := range []string{"最早的灰掉聊天", "保留聊天一"} {
		if strings.Contains(got, banned) {
			t.Fatalf("窗口泄露了已灰/非 active 条目 %q: %s", banned, got)
		}
	}
	for _, want := range []string{"保留聊天二", "保留聊天三"} {
		if !strings.Contains(got, want) {
			t.Fatalf("窗口缺少 active 条目 %q: %s", want, got)
		}
	}
}
