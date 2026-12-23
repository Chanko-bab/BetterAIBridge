package main

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"
)

// 每功能触发：外部事件（非本智能体自己的出站）到达某个 [功能] 时，可以叫起
// 一次模型调用。触发与“可回复”是两个独立轴：触发源不一定是可回复窗口
// （如 [状态]/[心情]），模型被叫起后仍只向当前可回复窗口回复。
//
// 触发历史 / 去重 / 批处理 / 防循环都收在这里；回复目标与排序在
// reply_targets.go。

const (
	// triggerMaxHops 是自触发链上限：本地/模组一次回复算第 0 跳，它产生的
	// 查询/回忆结果触发第 1 跳；第 1 跳再产生的同类结果最多到第 2 跳，再深
	// 就不再自动叫模型，避免 [查询]/[回忆] 互喂形成无限环。
	triggerMaxHops = 2
	// triggerBudgetPerMinute 是同一功能每 60 秒最多自动触发次数。防的是
	// “其他智能体 ←→ 本智能体”经模组往复这类深度计数抓不到的循环。
	triggerBudgetPerMinute = 12
	triggerBudgetWindow    = time.Minute
)

type triggerRecord struct {
	Seq  uint64
	At   time.Time
	Kind string
}

// turnTrigger 是一条已外部触发、待模型看到的事件。Cause 里的触发源会按
// 到达顺序排在回复清单最前；触发源不可回复时只作为“本轮触发源”展示。
type turnTrigger struct {
	TargetID string
	Label    string
	Kind     string
	EventID  string
	Text     string
	Actor    string
	Source   string
	Depth    int
	At       time.Time
}

type triggerState struct {
	mu      sync.Mutex
	seq     uint64
	history map[string]triggerRecord
	pending []turnTrigger
	worker  bool
	depth   int
	budget  map[string][]time.Time
}

// EnableAutoTriggers turns on the background event-trigger worker. The real
// app entry enables it; unit tests opt in from dedicated trigger tests.
func (k *Kernel) EnableAutoTriggers(on bool) {
	k.triggers.mu.Lock()
	k.autoTriggers = on
	k.triggers.mu.Unlock()
}

func (k *Kernel) autoTriggersEnabled() bool {
	k.triggers.mu.Lock()
	defer k.triggers.mu.Unlock()
	return k.autoTriggers
}

func (k *Kernel) currentTriggerDepth() int {
	k.triggers.mu.Lock()
	defer k.triggers.mu.Unlock()
	return k.triggers.depth
}

func (k *Kernel) setTriggerDepth(d int) {
	k.triggers.mu.Lock()
	k.triggers.depth = d
	k.triggers.mu.Unlock()
}

// triggerHistoryFor returns the most recent external trigger for a target.
func (k *Kernel) triggerHistoryFor(targetID string) (uint64, time.Time) {
	k.triggers.mu.Lock()
	defer k.triggers.mu.Unlock()
	rec, ok := k.triggers.history[targetID]
	if !ok {
		return 0, time.Time{}
	}
	return rec.Seq, rec.At
}

// noteTriggerHistory records one external trigger, increments the global
// sequence, and applies the per-function rate budget when auto triggers are
// on. Budget-exempt sources (direct local dialogue) still update history.
// Returns whether a new model call is allowed.
func (k *Kernel) noteTriggerHistory(t turnTrigger, depth int, budgetExempt bool) bool {
	now := time.Now()
	k.triggers.mu.Lock()
	defer k.triggers.mu.Unlock()
	k.triggers.seq++
	if k.triggers.history == nil {
		k.triggers.history = map[string]triggerRecord{}
	}
	k.triggers.history[t.TargetID] = triggerRecord{Seq: k.triggers.seq, At: now, Kind: t.Kind}
	allowed := depth <= triggerMaxHops
	if k.autoTriggers && !budgetExempt {
		if k.triggers.budget == nil {
			k.triggers.budget = map[string][]time.Time{}
		}
		cutoff := now.Add(-triggerBudgetWindow)
		old := k.triggers.budget[t.TargetID]
		kept := old[:0]
		for _, at := range old {
			if at.After(cutoff) {
				kept = append(kept, at)
			}
		}
		if len(kept) >= triggerBudgetPerMinute {
			allowed = false
		} else {
			kept = append(kept, now)
		}
		k.triggers.budget[t.TargetID] = kept
	}
	return allowed
}

// triggerForEvent classifies one hub event written in the local scope. Module
// events are triggered by the existing module aggregation path instead.
func (k *Kernel) triggerForEvent(e HubEvent) (turnTrigger, bool) {
	if strings.TrimSpace(e.Text) == "" || e.Visibility == VisibilityDebug {
		return turnTrigger{}, false
	}
	// Module-scope events (source pbab:*) use the module aggregate path; they
	// must not also enter the local trigger queue.
	if infoModuleScope(e) != LocalModuleName {
		return turnTrigger{}, false
	}
	fn := infoFunctionName(e)
	base := turnTrigger{
		Actor:  e.Actor,
		Text:   strings.TrimSpace(e.Text),
		Source: e.Source,
		At:     time.Now(),
	}
	switch fn {
	case FuncChat:
		if e.Actor != ActorUser && e.Actor != ActorGuest {
			return turnTrigger{}, false
		}
		base.TargetID = replyTargetChat
		base.Label = localTargetLabel(FuncChat)
		base.Kind = triggerKindDialogue
		return base, true
	case FuncTool:
		if e.Source != "query-result" || e.Actor != ActorResult {
			return turnTrigger{}, false
		}
		base.TargetID = replyTargetQuery
		base.Label = localTargetLabel(FuncTool)
		base.Kind = triggerKindQueryResult
		return base, true
	case FuncRecall:
		if e.Source != "recall-result" {
			return turnTrigger{}, false
		}
		base.TargetID = replyTargetRecall
		base.Label = localTargetLabel(FuncRecall)
		base.Kind = triggerKindRecallResult
		return base, true
	case FuncPresence:
		if e.Source != "presence" || e.Actor != ActorUser {
			return turnTrigger{}, false
		}
		base.TargetID = replyTargetPresence
		base.Label = localTargetLabel(FuncPresence)
		base.Kind = triggerKindPresence
		return base, true
	case FuncEmotion:
		// drainNotices writes only thresholded/strong emotion changes with
		// Source=emotion; ordinary mood state is not a hub event. These are
		// low-priority triggers, not reply targets.
		if e.Source != "emotion" {
			return turnTrigger{}, false
		}
		base.TargetID = replyTargetEmotion
		base.Label = localTargetLabel(FuncEmotion)
		base.Kind = triggerKindEmotion
		return base, true
	}
	return turnTrigger{}, false
}

// observeTriggerEvent is called after a hub event has been admitted. It keeps
// the trigger history for priority ordering, and enqueues a background turn
// for secondary triggers. Direct local [对话] is handled synchronously by Chat
// itself (it is recorded here only so its recency/priority is known).
func (k *Kernel) observeTriggerEvent(e HubEvent, eventID string) {
	t, ok := k.triggerForEvent(e)
	if !ok {
		return
	}
	t.EventID = eventID
	t.At = time.Now()
	depth := k.currentTriggerDepth() + 1
	t.Depth = depth
	exempt := t.Kind == triggerKindDialogue
	allowed := k.noteTriggerHistory(t, depth, exempt)
	if t.Kind == triggerKindDialogue {
		return // the synchronous local Chat turn is this trigger's call
	}
	if !allowed || !k.autoTriggersEnabled() {
		return
	}
	k.enqueueTrigger(t)
}

// enqueueTrigger appends one external trigger to the single pending queue and
// makes sure one worker is draining it. Events that arrive while a model call
// is running stay in pending for the next batch.
func (k *Kernel) enqueueTrigger(t turnTrigger) {
	k.triggers.mu.Lock()
	if t.EventID != "" {
		for _, p := range k.triggers.pending {
			if p.EventID == t.EventID && p.TargetID == t.TargetID {
				k.triggers.mu.Unlock()
				return
			}
		}
	}
	k.triggers.pending = append(k.triggers.pending, t)
	start := !k.triggers.worker
	if start {
		k.triggers.worker = true
	}
	k.triggers.mu.Unlock()
	if start {
		go k.drainTriggerQueue()
	}
}

// drainTriggerQueue is the single queue worker: one model call at a time (it
// takes chatMu inside runTriggeredTurn). Pending events are taken as one batch;
// anything arriving during the call waits for the next loop.
func (k *Kernel) drainTriggerQueue() {
	for {
		k.triggers.mu.Lock()
		if len(k.triggers.pending) == 0 {
			k.triggers.worker = false
			k.triggers.mu.Unlock()
			return
		}
		batch := k.triggers.pending
		k.triggers.pending = nil
		k.triggers.mu.Unlock()
		if len(batch) == 0 {
			continue
		}
		k.runTriggeredTurn(batch)
	}
}

func triggerTextClipped(s string, max int) string {
	s = strings.TrimSpace(s)
	if max <= 0 {
		return s
	}
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}

// triggerTurnBlock tells the model which external events woke this call. Some
// trigger sources ([状态]/[心情]) are intentionally not in the active context,
// so their text must travel here.
func (k *Kernel) triggerTurnBlock(batch []turnTrigger, now time.Time) string {
	var b strings.Builder
	b.WriteString("# 本轮触发\n以下外部事件让你被叫起（按到达顺序）：\n")
	limit := len(batch)
	if limit > 4 {
		limit = 4
	}
	for i := 0; i < limit; i++ {
		t := batch[i]
		who := strings.TrimSpace(t.Actor)
		if who == "" {
			who = "事件"
		}
		fmt.Fprintf(&b, "%d. %s · %s · %s：%s\n", i+1, t.Label, triggerKindLabel(t.Kind), who, triggerTextClipped(t.Text, 800))
	}
	if len(batch) > limit {
		fmt.Fprintf(&b, "（另有 %d 条触发事件未展开。）\n", len(batch)-limit)
	}
	_ = now
	return b.String()
}

// runTriggeredTurn runs one background model call for a batch of secondary
// triggers (query/recall results, status facts, strong mood hints...).
// It uses the same reply tool/roster as every other main call. There is no
// "current window": every reply target is dispatched by its handler; plain
// content is only a compatibility fallback to [对话] when no explicit reply was
// used.
func (k *Kernel) runTriggeredTurn(batch []turnTrigger) {
	if len(batch) == 0 || !k.autoTriggersEnabled() {
		return
	}
	k.chatMu.Lock()
	defer k.chatMu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	k.cancelMu.Lock()
	k.chatCancel = cancel
	k.cancelMu.Unlock()
	defer func() {
		cancel()
		k.cancelMu.Lock()
		k.chatCancel = nil
		k.cancelMu.Unlock()
	}()

	maxDepth := 0
	for _, t := range batch {
		if t.Depth > maxDepth {
			maxDepth = t.Depth
		}
	}
	depth := maxDepth + 1
	k.setTriggerDepth(depth)
	defer k.setTriggerDepth(0)

	now := time.Now()
	k.mu.Lock()
	cfg := k.config
	agent := k.agent
	persona := k.system
	k.mu.Unlock()
	if strings.TrimSpace(cfg.APIKey) == "" {
		return
	}
	// 已经明确失效、尚无人修好 Key 时不再空打接口；改好 Key/SaveConfig 会清状态。
	if k.KeyProblem().Kind == keyProblemInvalid {
		return
	}

	system := agentSystemBase(persona)
	if k.info != nil {
		if contextText, n := k.info.ContextText(agent); n > 0 && strings.TrimSpace(contextText) != "" {
			system += "\n\n# 你的感知\n" + contextText
		}
	}
	system += "\n\n" + k.triggerTurnBlock(batch, now)
	turn := agentTurnContext{Causes: batch, Depth: depth}
	system += k.replyRosterBlock(now, turn)
	if k.BodyMode() == BodyModeActive {
		if body := strings.TrimSpace(k.BodyConditionPrompt()); body != "" {
			system += "\n\n# 身体条件\n" + body
		}
	}
	tools := k.agentToolDefsForTurn(now, turn)
	result, err := callChatCompletionWithToolsAndTrigger(ctx, cfg, system, tools, chatUserTrigger)
	if err != nil {
		if ctx.Err() != nil {
			return // interrupted by a newer direct message; no error/no reply
		}
		if k.noteModelAuthFailure(err) {
			return
		}
		// 背景触发失败不弹气泡、不写假回复；网络/5xx 保持静默。
		return
	}
	outcome, _ := k.runAgentToolCallsForTurn(turn, result.ToolCalls, now)
	content := strings.TrimSpace(result.Content)
	// 旧 content 只作兼容回退：没有显式 reply 时才当作对 [对话] 说的话。
	if content != "" && outcome.ReplyCalls == 0 {
		_ = k.deliverLocalChatText(content, "trigger", now)
	}
}

// ensureTriggerHistoryForTest clears trigger state between assertions if needed.
func (k *Kernel) resetTriggerStateForTest() {
	k.triggers.mu.Lock()
	defer k.triggers.mu.Unlock()
	k.triggers.history = nil
	k.triggers.pending = nil
	k.triggers.budget = nil
	k.triggers.seq = 0
	k.triggers.depth = 0
}
