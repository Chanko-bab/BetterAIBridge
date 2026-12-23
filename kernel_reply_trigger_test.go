package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func waitKernel(t *testing.T, timeout time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("等待超时：%s", what)
}

func hubHasText(k *Kernel, function, actor, text string) bool {
	for _, e := range k.hub.Recent(80) {
		if e.Function == function && e.Actor == actor && strings.Contains(e.Text, text) {
			return true
		}
	}
	return false
}

func countHubSource(k *Kernel, source string) int {
	n := 0
	for _, e := range k.hub.Recent(80) {
		if e.Source == source {
			n++
		}
	}
	return n
}

// 本地 [对话] 的模型调用：清单列出全部可回复窗口并按“本轮触发最高”排序；
// 一次调用可用多个 reply，向同一 [对话] 回多条，并同时向 [查询] 发查询。
func TestReplyRosterAndMultipleFunctionReplies(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse(nil,
			chatToolCall("reply", `{"target":"local:chat","text":"第一句。"}`),
			chatToolCall("reply", `{"target":"local:chat","text":"第二句。"}`),
			chatToolCall("reply", `{"target":"local:query","text":"我的功能有哪些？"}`),
		),
	)
	reply, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatalf("Chat 失败：%v", err)
	}
	if !strings.Contains(reply.Text, "第一句。") || !strings.Contains(reply.Text, "第二句。") {
		t.Fatalf("同轮多条 [对话] 回复应都保留：%+v", reply)
	}
	if len(reply.Segments) < 2 || reply.MessageID == "" {
		t.Fatalf("多条 [对话] 回复应成为多段待回执发言：%+v", reply)
	}
	raw := cap.rawAt(0)
	for _, want := range []string{
		"# 本轮可回复的功能窗口（按优先级）",
		"1. [对话]（target: local:chat）— 本轮触发（最高）",
		"2. [查询]（target: local:query）",
		"3. [回忆]（target: local:recall）",
		"本轮触发源：[对话]",
		"target 必须填括号里的 ID",
		"也可以谁都不回",
	} {
		if !strings.Contains(raw, want) {
			t.Fatalf("模型请求缺少动态清单/协议 %q：%s", want, raw)
		}
	}
	if strings.Contains(raw, "target: local:body") {
		t.Fatalf("自动机不应把 [身体] 列入可回复目标：%s", raw)
	}
	if strings.Contains(raw, "本轮触发源包含 [对话]") == false {
		t.Fatalf("本轮 [对话] 触发应提示沉默语义：%s", raw)
	}
	// 请求里必须有通用 reply 工具，且 target 限定在本轮清单内。
	req := cap.request(0)
	if tool, ok := requestTool(t, req, "reply"); !ok {
		t.Fatalf("缺少通用 reply 工具：%#v", req["tools"])
	} else {
		fn, _ := tool["function"].(map[string]any)
		params, _ := fn["parameters"].(map[string]any)
		props, _ := params["properties"].(map[string]any)
		target, _ := props["target"].(map[string]any)
		enum, _ := target["enum"].([]any)
		joined := ""
		for _, v := range enum {
			joined += v.(string) + " "
		}
		if !strings.Contains(joined, "local:chat") || !strings.Contains(joined, "local:query") || strings.Contains(joined, "local:body") {
			t.Fatalf("reply 工具 target enum 不对：%v", enum)
		}
	}
	// reply(local:query) 走了查询窗口执行器。
	if countHubSource(k, "query-window") == 0 || countHubSource(k, "query-result") == 0 {
		t.Fatalf("reply(local:query) 未写入查询请求/结果：%+v", k.hub.Recent(20))
	}
	if k.autoTriggersEnabled() {
		t.Fatal("本测试不应启用后台触发")
	}
}

// 其它可回复窗口按最近触发时间从近到远排；从未触发的排最后。
func TestReplyRosterUsesTriggerRecency(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("好。"))
	// 先触发查询（seq 1），再触发回忆（seq 2）；紧接着的 [对话] 本轮最高。
	if !k.noteTriggerHistory(turnTrigger{TargetID: replyTargetQuery, Kind: triggerKindQueryResult}, 1, false) {
		t.Fatal("query 触发史不应被预算拦截")
	}
	if !k.noteTriggerHistory(turnTrigger{TargetID: replyTargetRecall, Kind: triggerKindRecallResult}, 1, false) {
		t.Fatal("recall 触发史不应被预算拦截")
	}
	if _, err := k.Chat(context.Background(), "在吗"); err != nil {
		t.Fatal(err)
	}
	raw := cap.rawAt(0)
	iChat := strings.Index(raw, "1. [对话]（target: local:chat）— 本轮触发（最高）")
	iRecall := strings.Index(raw, "[回忆]（target: local:recall）— 上一次触发")
	iQuery := strings.Index(raw, "[查询]（target: local:query）— 上上次触发")
	if iChat < 0 || iRecall < 0 || iQuery < 0 {
		t.Fatalf("清单未按本轮源→上次→上上次排列：%s", raw)
	}
	if !(iChat < iRecall && iRecall < iQuery) {
		t.Fatalf("优先级顺序不对 chat=%d recall=%d query=%d", iChat, iRecall, iQuery)
	}
}

// [身体] 是条件回复目标：自动机不出现，主动机才进入 reply 清单。
func TestBodyIsConditionalReplyTarget(t *testing.T) {
	k := directorTestKernel(t)
	targets := k.replyTargetsForTurn(time.Now(), agentTurnContext{})
	for _, target := range targets {
		if target.ID == replyTargetBody {
			t.Fatalf("自动机不应有 [身体] 回复目标：%+v", targets)
		}
	}
	if err := k.SetBodyMode(BodyModeActive); err != nil {
		t.Fatalf("切主动机失败：%v", err)
	}
	targets = k.replyTargetsForTurn(time.Now(), agentTurnContext{})
	found := false
	for _, target := range targets {
		if target.ID == replyTargetBody && target.Label == "[身体]" {
			found = true
		}
	}
	if !found {
		t.Fatalf("主动机应把 [身体] 列入回复目标：%+v", targets)
	}
	hasBody := false
	for _, v := range replyTargetIDs(targets) {
		if v == replyTargetBody {
			hasBody = true
		}
	}
	if !hasBody {
		t.Fatalf("主动机 reply 工具 target 清单缺 [身体]：%v", replyTargetIDs(targets))
	}
	// 通用 reply 的 [身体] 处理器：自动机拒绝，主动机才执行并记 [身体][我]。
	if err := k.deliverBodyReply("轻点头", "reply-tool", time.Now()); err == nil {
		t.Fatal("自动机不应接受 [身体] 回复")
	}
	sink := installBodyCommandSink(k)
	if err := k.deliverBodyReply("轻点头", "reply-tool", time.Now()); err != nil {
		t.Fatalf("主动机 reply 目标动作失败：%v", err)
	}
	if len(sink.snapshot()) == 0 {
		t.Fatal("主动机目标动作没有下发到身体")
	}
	if !hubHasText(k, FuncBody, ActorAgent, "轻点头") {
		t.Fatalf("主动机 reply 未记 [身体][我]：%+v", k.hub.Recent(20))
	}
}

// 本轮 [对话] 触发但模型只回了别的功能：不报错、不写 [对话] 回复、只留
// “对方选择沉默”保姆事实；下一次用户消息清掉旧提示。
func TestDialogueTriggerSilenceLeavesNannyFact(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse(nil, chatToolCall("query", `{"question":"我的功能有哪些？"}`)),
		chatTextResponse("在的。"),
	)
	reply, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatalf("只回其它功能不应报错：%v", err)
	}
	if reply.Text != "" || reply.MessageID != "" || len(reply.Segments) != 0 {
		t.Fatalf("没有 [对话] 回复时不应产生气泡/语音：%+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("没有启用自动触发/也没有重试，模型调用数=%d", cap.count())
	}
	if hubHasText(k, FuncChat, ActorAgent, "") {
		t.Fatalf("不应写 [对话][我] 空回复")
	}
	fact, ok := k.replySilenceFact()
	if !ok || fact.Title != "对方选择沉默" || fact.sticky {
		t.Fatalf("应留下可清空的“对方选择沉默”：%+v ok=%v", fact, ok)
	}
	if !strings.Contains(fact.ID, "reply-silence:") {
		t.Fatalf("沉默事实 ID 应唯一带序号：%q", fact.ID)
	}
	// 新用户消息清掉上一轮沉默提示，并正常得到回复。
	reply, err = k.Chat(context.Background(), "还在吗")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Text != "在的。" {
		t.Fatalf("第二轮应正常回复：%+v", reply)
	}
	if _, ok := k.replySilenceFact(); ok {
		t.Fatal("新用户消息后旧沉默提示应消失")
	}
}

// 查询结果（[查询][结果]）触发下一轮模型调用；仍用同一套 reply 与优先级。
func TestQueryResultTriggersBackgroundTurn(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse(nil, chatToolCall("query", `{"question":"我的功能有哪些？"}`)),
		chatToolResponse(nil, chatToolCall("reply", `{"target":"local:chat","text":"查到了。"}`)),
	)
	k.EnableAutoTriggers(true)
	reply, err := k.Chat(context.Background(), "我的功能有哪些")
	if err != nil {
		t.Fatalf("首轮失败：%v", err)
	}
	if reply.Text != "" {
		t.Fatalf("首轮只查不答 [对话] 应为空：%+v", reply)
	}
	waitKernel(t, 3*time.Second, "查询结果触发第二轮", func() bool {
		return cap.count() >= 2 && hubHasText(k, FuncChat, ActorAgent, "查到了。")
	})
	if got := cap.count(); got != 2 {
		t.Fatalf("查询结果应只触发一次后续调用，calls=%d", got)
	}
	sys := cap.rawAt(1)
	for _, want := range []string{
		"# 本轮触发", "查询结果", "本轮触发源：[查询]",
		"1. [查询]（target: local:query）— 本轮触发（最高）",
		"2. [对话]（target: local:chat）— 上一次触发",
	} {
		if !strings.Contains(sys, want) {
			t.Fatalf("触发回合请求缺 %q：%s", want, sys)
		}
	}
	var gotPending bool
	for _, m := range k.TakeProactive() {
		if m.Role == "assistant" && m.Content == "查到了。" {
			gotPending = true
		}
	}
	if !gotPending {
		t.Fatal("触发回合对 [对话] 的回复应进入聊天待显示队列")
	}
	// 查询结果触发的回合已经向 [对话] 出声，先前的沉默提示应被清掉。
	if _, ok := k.replySilenceFact(); ok {
		t.Fatal("触发回合已回复 [对话]，沉默提示应清除")
	}
	time.Sleep(80 * time.Millisecond)
	if got := cap.count(); got != 2 {
		t.Fatalf("查询结果不应递归再触发，calls=%d", got)
	}
}

// 回忆结果（[回忆][我]，source=recall-result）也触发下一轮；通过通用 reply
// 向 [回忆] 发请求，再在下一轮向 [对话] 回复。
func TestRecallResultTriggersBackgroundTurn(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse(nil, chatToolCall("reply", `{"target":"local:recall","text":"总目"}`)),
		chatToolResponse(nil, chatToolCall("reply", `{"target":"local:chat","text":"我想起来了。"}`)),
	)
	k.EnableAutoTriggers(true)
	if _, err := k.Chat(context.Background(), "你还记得什么"); err != nil {
		t.Fatal(err)
	}
	waitKernel(t, 3*time.Second, "回忆结果触发第二轮", func() bool {
		return cap.count() >= 2 && hubHasText(k, FuncChat, ActorAgent, "我想起来了。")
	})
	if countHubSource(k, "recall-window") == 0 || countHubSource(k, "recall-result") == 0 {
		t.Fatalf("reply(local:recall) 应写入回忆请求/结果：%+v", k.hub.Recent(20))
	}
	sys := cap.rawAt(1)
	for _, want := range []string{
		"# 本轮触发", "回忆结果", "本轮触发源：[回忆]",
		"1. [回忆]（target: local:recall）— 本轮触发（最高）",
	} {
		if !strings.Contains(sys, want) {
			t.Fatalf("回忆触发回合请求缺 %q：%s", want, sys)
		}
	}
	if got := cap.count(); got != 2 {
		t.Fatalf("回忆结果应只触发一次后续调用，calls=%d", got)
	}
}

// 用户手动改状态（[状态]）是触发源但不可回复；模型可以仍向 [对话] 回复，
// 且不算“对话触发”，不弹沉默提示。旧 content 作为兼容回退进 [对话]。
func TestStatusFactTriggersBackgroundTurn(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("主人，忙的话也歇一会儿。"))
	k.EnableAutoTriggers(true)
	if !k.NotePresence(PresenceBusy, "panel", true) {
		t.Fatal("手动改状态应写 [状态] 事实")
	}
	waitKernel(t, 3*time.Second, "状态事实触发后台回合", func() bool {
		return cap.count() >= 1 && hubHasText(k, FuncChat, ActorAgent, "歇一会儿")
	})
	sys := cap.rawAt(0)
	for _, want := range []string{
		"# 本轮触发", "状态变化", "本轮触发源：[状态]（只读，不可回复）",
		"1. [对话]（target: local:chat）— 从未触发",
	} {
		if !strings.Contains(sys, want) {
			t.Fatalf("状态触发回合请求缺 %q：%s", want, sys)
		}
	}
	if _, ok := k.replySilenceFact(); ok {
		t.Fatal("非 [对话] 触发不应弹“对方选择沉默”")
	}
	gotPending := false
	for _, m := range k.TakeProactive() {
		if strings.Contains(m.Content, "歇一会儿") {
			gotPending = true
		}
	}
	if !gotPending {
		t.Fatal("状态触发回合的兼容 content 应进入 [对话] 待显示队列")
	}
}

// 心情强变提示是低优先级触发源（不可回复）；同样不产生沉默提示。
func TestMoodStrongChangeTriggersBackgroundTurn(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("我先缓一缓。"))
	k.EnableAutoTriggers(true)
	k.record(HubEvent{
		Function: FuncEmotion, Actor: ActorAgent, Source: "emotion",
		Text: "我忽然觉得很委屈。", Intent: IntentHint, Visibility: VisibilityAgent,
	})
	waitKernel(t, 3*time.Second, "心情强变触发后台回合", func() bool {
		return cap.count() >= 1 && hubHasText(k, FuncChat, ActorAgent, "缓一缓")
	})
	sys := cap.rawAt(0)
	for _, want := range []string{
		"# 本轮触发", "心情强变", "本轮触发源：[心情]（只读，不可回复）",
	} {
		if !strings.Contains(sys, want) {
			t.Fatalf("心情触发回合请求缺 %q：%s", want, sys)
		}
	}
	if _, ok := k.replySilenceFact(); ok {
		t.Fatal("非 [对话] 触发不应弹“对方选择沉默”")
	}
}

// 思考/直觉/身体/仪表/自己的查询请求/自己的出站都不触发模型调用。
func TestNonTriggeringEventsDoNotCallModel(t *testing.T) {
	k, cap := newToolTestKernel(t)
	k.EnableAutoTriggers(true)
	k.record(HubEvent{Function: FuncBrain, Actor: ActorAgent, Source: "emotion", Text: "一个念头"})
	k.record(HubEvent{Function: FuncSmallBrain, Actor: ActorAgent, Source: "intuition", Text: "一个直觉"})
	k.record(HubEvent{Function: FuncBody, Actor: ActorAgent, Source: "body-tool", Text: "轻点头"})
	k.record(HubEvent{Function: FuncDebug, Actor: ActorAgent, Source: "substrate", Text: "仪表读数"})
	k.record(HubEvent{Function: FuncTool, Actor: ActorAgent, Source: "query-window", Text: "我的功能有哪些？"})
	k.record(HubEvent{Function: FuncChat, Actor: ActorAgent, Source: "chat", Text: "我自己的话"})
	time.Sleep(250 * time.Millisecond)
	if got := cap.count(); got != 0 {
		t.Fatalf("这些事件不应触发模型调用，calls=%d", got)
	}
}

// 触发链最多两跳：本地对话→查询结果（1）→触发回合再查询（2）已到上限，
// 第二次查询结果不再自动叫模型，防 [查询]/[回忆] 互喂成环。
func TestTriggerChainDepthStopsRunaway(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse(nil, chatToolCall("query", `{"question":"我的功能有哪些？"}`)),
		chatToolResponse(nil, chatToolCall("query", `{"question":"我的模组有哪些？"}`)),
		chatTextResponse("不应被叫起"),
	)
	k.EnableAutoTriggers(true)
	if _, err := k.Chat(context.Background(), "查一下"); err != nil {
		t.Fatal(err)
	}
	waitKernel(t, 3*time.Second, "第二次查询结果落盘", func() bool {
		return cap.count() >= 2 && countHubSource(k, "query-result") >= 2
	})
	time.Sleep(250 * time.Millisecond)
	if got := cap.count(); got != 2 {
		t.Fatalf("超过触发链上限不应再自动调用，calls=%d", got)
	}
}

// 同一功能每分钟自动触发有上限，防其他对象/智能体往复造成无限循环。
func TestTriggerBudgetPerTarget(t *testing.T) {
	k, _ := newToolTestKernel(t)
	k.EnableAutoTriggers(true)
	for i := 0; i < triggerBudgetPerMinute; i++ {
		if !k.noteTriggerHistory(turnTrigger{TargetID: replyTargetQuery, Kind: triggerKindQueryResult}, 1, false) {
			t.Fatalf("第 %d 次不应超预算", i+1)
		}
	}
	if k.noteTriggerHistory(turnTrigger{TargetID: replyTargetQuery, Kind: triggerKindQueryResult}, 1, false) {
		t.Fatal("同一功能一分钟内超过预算应被拦截")
	}
	if !k.noteTriggerHistory(turnTrigger{TargetID: replyTargetChat, Kind: triggerKindDialogue}, 1, true) {
		t.Fatal("直接 [对话] 不受自动触发预算限制")
	}
}

// 模块回复端点：当前模组窗口是本轮源（最高），通用 reply 指向它能保持
// 原有“返回正文/引用/回传模组”的语义。
func TestModuleReplyGenericReplyToCurrentWindow(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse(nil, chatToolCall("reply", `{"target":"mod:demo:msg:g1","text":"群里好"}`)),
	)
	bindWindowTestModule(t, k, "demo", 1)
	payload := map[string]any{
		"project": "演示 PBAB", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"capabilities": []string{"replyable"}, "source": "demo",
		"description": "往群里发消息", "prompt": "在群里回话",
		"events": []map[string]string{{"id": "e1", "actor": "用户", "text": "群里有人问"}},
	}
	raw, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", strings.NewReader(string(raw)))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	if out["reply"] != "群里好" {
		t.Fatalf("当前模组窗口的 reply 应随原有回传协议返回：%+v", out)
	}
	if !hubHasText(k, "演示群", ActorAgent, "群里好") {
		t.Fatalf("未写 [演示群][我]：%+v", k.hub.Recent(20))
	}
	sys := cap.rawAt(0)
	for _, want := range []string{
		"# 本轮可回复的功能窗口（按优先级）",
		"1. 模组「演示 PBAB」的「演示群」（target: mod:demo:msg:g1）— 本轮触发（最高）",
		"本轮触发源：模组「演示 PBAB」的「演示群」",
	} {
		if !strings.Contains(sys, want) {
			t.Fatalf("模组回合请求缺 %q：%s", want, sys)
		}
	}
}

// 模块回合可以回复别的 [功能]：[查询] 直接执行查询窗口；[对话] 进入聊天
// 待显示队列。当前模组窗口可选不回。
func TestModuleReplyCanTargetOtherFunctions(t *testing.T) {
	k, _ := newToolTestKernel(t,
		chatToolResponse(nil,
			chatToolCall("reply", `{"target":"local:query","text":"我的功能有哪些？"}`),
			chatToolCall("reply", `{"target":"local:chat","text":"我在这儿。"}`),
		),
	)
	bindWindowTestModule(t, k, "demo", 1)
	payload := map[string]any{
		"project": "演示 PBAB", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"capabilities": []string{"replyable"}, "source": "demo",
		"events": []map[string]string{{"id": "e1", "actor": "用户", "text": "群里有人问"}},
	}
	raw, _ := json.Marshal(payload)
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", strings.NewReader(string(raw)))
		rec := httptest.NewRecorder()
		k.handleModuleReply(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("第 %d 次模块回合失败：%d %s", i+1, rec.Code, rec.Body.String())
		}
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if out["reply"] != "" || out["skipped"] != true {
			t.Fatalf("当前模组窗口没回应 skipped：%+v", out)
		}
	}
	if countHubSource(k, "query-window") == 0 || countHubSource(k, "query-result") == 0 {
		t.Fatalf("reply(local:query) 未执行查询：%+v", k.hub.Recent(30))
	}
	if !hubHasText(k, FuncChat, ActorAgent, "我在这儿。") {
		t.Fatalf("reply(local:chat) 未写 [对话][我]：%+v", k.hub.Recent(30))
	}
	gotPending := false
	for _, m := range k.TakeProactive() {
		if strings.Contains(m.Content, "我在这儿。") {
			gotPending = true
		}
	}
	if !gotPending {
		t.Fatal("reply(local:chat) 应进入聊天待显示队列")
	}
}
