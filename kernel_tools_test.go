package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// toolCapture records every model request made through the fake OpenAI server.
type toolCapture struct {
	mu     sync.Mutex
	raw    []string
	bodies []map[string]any
}

func (c *toolCapture) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.raw)
}

func (c *toolCapture) request(i int) map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	if i < 0 || i >= len(c.bodies) {
		return nil
	}
	return c.bodies[i]
}

func (c *toolCapture) rawAt(i int) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if i < 0 || i >= len(c.raw) {
		return ""
	}
	return c.raw[i]
}

// newToolTestKernel creates an agent whose model endpoint is a local fake server
// returning the given raw completion responses in order.
func newToolTestKernel(t *testing.T, responses ...string) (*Kernel, *toolCapture) {
	t.Helper()
	cap := &toolCapture{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		cap.mu.Lock()
		idx := len(cap.raw)
		cap.raw = append(cap.raw, string(raw))
		cap.bodies = append(cap.bodies, body)
		cap.mu.Unlock()
		resp := `{"choices":[{"message":{"role":"assistant","content":""}}]}`
		if idx < len(responses) {
			resp = responses[idx]
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, resp)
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
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	return k, cap
}

func chatTextResponse(content string) string {
	b, _ := json.Marshal(map[string]any{
		"choices": []map[string]any{{"message": map[string]any{"role": "assistant", "content": content}}},
	})
	return string(b)
}

func chatToolResponse(content any, calls ...map[string]any) string {
	msg := map[string]any{"role": "assistant", "content": content}
	if len(calls) > 0 {
		msg["tool_calls"] = calls
	}
	b, _ := json.Marshal(map[string]any{"choices": []map[string]any{{"message": msg}}})
	return string(b)
}

func chatToolCall(name, args string) map[string]any {
	return map[string]any{
		"id": "call_" + name, "type": "function",
		"function": map[string]any{"name": name, "arguments": args},
	}
}

func requestMessages(t *testing.T, req map[string]any) []map[string]string {
	t.Helper()
	raw, ok := req["messages"].([]any)
	if !ok {
		t.Fatalf("request has no messages array: %#v", req)
	}
	out := make([]map[string]string, 0, len(raw))
	for i, item := range raw {
		m, ok := item.(map[string]any)
		if !ok {
			t.Fatalf("messages[%d] is not an object: %#v", i, item)
		}
		role, _ := m["role"].(string)
		content, _ := m["content"].(string)
		out = append(out, map[string]string{"role": role, "content": content})
	}
	return out
}

func requestTool(t *testing.T, req map[string]any, name string) (map[string]any, bool) {
	t.Helper()
	raw, _ := req["tools"].([]any)
	for _, item := range raw {
		tool, _ := item.(map[string]any)
		fn, _ := tool["function"].(map[string]any)
		if fn["name"] == name {
			return tool, true
		}
	}
	return nil, false
}

func requestHasTool(t *testing.T, req map[string]any, name string) bool {
	t.Helper()
	_, ok := requestTool(t, req, name)
	return ok
}

func TestDecodeChatContentAndToolArguments(t *testing.T) {
	contentCases := []struct {
		name string
		raw  string
		want string
	}{
		{"plain", `"你好"`, "你好"},
		{"null", `null`, ""},
		{"empty string", `""`, ""},
		{"text parts", `[{"type":"text","text":"分"},{"type":"text","text":"段"}]`, "分段"},
		{"ignored part", `[{"type":"image","text":"x"},{"type":"text","text":"y"}]`, "y"},
		{"object", `{"x":1}`, ""},
	}
	for _, tc := range contentCases {
		if got := decodeChatContent(json.RawMessage(tc.raw)); got != tc.want {
			t.Errorf("%s: decodeChatContent = %q, want %q", tc.name, got, tc.want)
		}
	}
	argCases := []struct {
		name string
		raw  string
		want string
	}{
		{"string encoded", `"{\"question\":\"q\"}"`, `{"question":"q"}`},
		{"direct object", `{"question":"q"}`, `{"question":"q"}`},
		{"null", `null`, ""},
		{"empty", `""`, ""},
		{"garbage", `not-json`, ""},
	}
	for _, tc := range argCases {
		if got := decodeToolArguments(json.RawMessage(tc.raw)); got != tc.want {
			t.Errorf("%s: decodeToolArguments = %q, want %q", tc.name, got, tc.want)
		}
	}
}

// Content may arrive as text parts; it is still handled as a normal [对话]
// reply and never parsed for function labels.
func TestChatHandlesContentParts(t *testing.T) {
	k, cap := newToolTestKernel(t,
		`{"choices":[{"message":{"role":"assistant","content":[{"type":"text","text":"第一段"},{"type":"text","text":"第二段"}]}}]}`,
	)
	reply, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "llm" || reply.Text != "第一段第二段" {
		t.Fatalf("content parts reply = %+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("model calls = %d, want 1", cap.count())
	}
	finishReplyForTest(t, k, reply)
}

// Several tool calls in one response each execute; still one model call.
// Arguments may be sent as an object by some gateways.
func TestMultipleQueryToolCallsInOneResponse(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse(nil,
			chatToolCall("query", `{"question":"我的功能有哪些？"}`),
			map[string]any{
				"id": "call_q2", "type": "function",
				"function": map[string]any{"name": "query", "arguments": map[string]any{"question": "我的模组有哪些？"}},
			},
		),
	)
	reply, err := k.Chat(context.Background(), "把功能和模组都列一下")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "tool/query" || reply.Text != "" {
		t.Fatalf("multi query reply = %+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("model calls = %d, want 1", cap.count())
	}
	requests, results := 0, 0
	for _, e := range k.info.ActiveEntries() {
		if e.Function != FuncTool {
			continue
		}
		if e.Actor == ActorAgent {
			requests++
		}
		if e.Actor == ActorResult {
			results++
		}
	}
	if requests != 2 || results != 2 {
		t.Fatalf("multi query events: requests=%d results=%d", requests, results)
	}
}

func nonSystemMessages(msgs []map[string]string) []map[string]string {
	var out []map[string]string
	for _, m := range msgs {
		if m["role"] != "system" {
			out = append(out, m)
		}
	}
	return out
}

// Seeded k.history is user-side UI history only: a model request must not carry
// it as messages (or anywhere else), while History() still returns it for the
// chat page.
func TestChatPayloadExcludesSeededHistory(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("好的。"))
	k.mu.Lock()
	k.history = []ChatMessage{
		{Role: "user", Content: "OLD-SECRET-USER", At: time.Now().Add(-time.Hour).Format(time.RFC3339)},
		{Role: "assistant", Content: "OLD-SECRET-ASSISTANT", At: time.Now().Add(-59 * time.Minute).Format(time.RFC3339)},
	}
	k.mu.Unlock()

	reply, err := k.Chat(context.Background(), "当前要说的话")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "llm" || reply.Text != "好的。" {
		t.Fatalf("text reply = %+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("model calls = %d, want 1", cap.count())
	}
	if raw := cap.rawAt(0); strings.Contains(raw, "OLD-SECRET") {
		t.Fatalf("chat history leaked into model request: %s", raw)
	}
	req := cap.request(0)
	msgs := requestMessages(t, req)
	if len(msgs) != 2 || msgs[0]["role"] != "system" || msgs[1]["role"] != "user" {
		t.Fatalf("messages must be system + minimal user trigger, got %#v", msgs)
	}
	if msgs[1]["content"] != chatUserTrigger {
		t.Fatalf("non-system message should be the fixed minimal trigger, got %q", msgs[1]["content"])
	}
	if strings.Contains(msgs[1]["content"], "当前要说的话") || strings.Contains(msgs[0]["content"], "OLD-SECRET") {
		t.Fatalf("history/trigger boundary broken: %#v", msgs)
	}
	// The current user message reaches the model only through the info-hub row
	// inside the system prompt.
	if !strings.Contains(msgs[0]["content"], "当前要说的话") {
		t.Fatalf("current user message missing from info-hub system context")
	}
	if _, ok := requestTool(t, req, toolNameQuery); !ok {
		t.Fatalf("query tool missing from request tools: %#v", req["tools"])
	}
	finishReplyForTest(t, k, reply)
	if hist := k.History(); len(hist) != 4 || hist[0].Content != "OLD-SECRET-USER" || hist[1].Content != "OLD-SECRET-ASSISTANT" {
		t.Fatalf("History() must remain intact for the UI: %#v", hist)
	}
}

// After one real turn, the next model request still has only system + minimal
// trigger as messages: no assistant/user history messages, even though the
// previous chat rows may be visible in the info-hub system context.
func TestChatPayloadExcludesPreviousTurnAsMessages(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("第一轮回复"), chatTextResponse("第二轮回复"))
	r1, err := k.Chat(context.Background(), "第一轮问题")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r1)
	r2, err := k.Chat(context.Background(), "第二轮问题")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r2)
	if cap.count() != 2 {
		t.Fatalf("model calls = %d, want 2", cap.count())
	}
	req := cap.request(1)
	msgs := requestMessages(t, req)
	if len(msgs) != 2 {
		t.Fatalf("second request messages = %#v", msgs)
	}
	if msgs[1]["role"] != "user" || msgs[1]["content"] != chatUserTrigger {
		t.Fatalf("second message must be the fixed trigger: %#v", msgs[1])
	}
	for _, m := range nonSystemMessages(msgs) {
		if strings.Contains(m["content"], "第一轮") || strings.Contains(m["content"], "第二轮") {
			t.Fatalf("chat history leaked as non-system message: %#v", m)
		}
	}
	// The current message is in the info-hub system context, and the previous
	// turn can also be there as info-hub rows (not as chat messages).
	if !strings.Contains(msgs[0]["content"], "第二轮问题") {
		t.Fatalf("current message missing from info-hub context")
	}
	if len(k.History()) != 4 {
		t.Fatalf("History() = %d entries, want 4", len(k.History()))
	}
}

// Legacy text responses keep working when tools are offered, and the request
// exposes query(question) with no body tool in auto mode.
func TestChatOffersQueryToolAndLegacyTextReply(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("这是模型回复"))
	reply, err := k.Chat(context.Background(), "在吗")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "llm" || reply.Text != "这是模型回复" {
		t.Fatalf("reply = %+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("model calls = %d, want 1", cap.count())
	}
	req := cap.request(0)
	tool, ok := requestTool(t, req, toolNameQuery)
	if !ok {
		t.Fatalf("query tool missing: %#v", req["tools"])
	}
	fn, _ := tool["function"].(map[string]any)
	params, _ := fn["parameters"].(map[string]any)
	props, _ := params["properties"].(map[string]any)
	if _, ok := props["question"]; !ok {
		t.Fatalf("query tool missing question parameter: %#v", params)
	}
	reqd, _ := params["required"].([]any)
	if len(reqd) != 1 || reqd[0] != "question" {
		t.Fatalf("query tool required = %#v", params["required"])
	}
	if requestHasTool(t, req, toolNameBody) {
		t.Fatalf("auto mode must not offer body tool: %#v", req["tools"])
	}
	for _, e := range k.hub.Recent(30) {
		if e.Function == FuncTool {
			t.Fatalf("plain text reply must not create a query event: %+v", e)
		}
	}
	finishReplyForTest(t, k, reply)
}

// A tool_calls-only response executes the query window once and returns a
// mode-only ChatReply. No second model call, no chat bubble, no prose parsing.
func TestQueryToolCallPureTool(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse(nil, chatToolCall("query", `{"question":"我的功能有哪些？"}`)),
		chatTextResponse("好。"),
	)
	reply, err := k.Chat(context.Background(), "请帮我看看有哪些功能可以用")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "tool/query" || reply.Text != "" || reply.MessageID != "" || len(reply.Segments) != 0 {
		t.Fatalf("pure query tool reply = %+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("query tool must not trigger a second model call, got %d", cap.count())
	}
	// The agent's target action is recorded as [查询][我], and the capability
	// result as [查询][结果], both active in the same window.
	reqFound, resFound := false, false
	for _, e := range k.info.ActiveEntries() {
		if e.Function != FuncTool {
			continue
		}
		switch e.Actor {
		case ActorAgent:
			reqFound = strings.Contains(e.Text, "我的功能有哪些？")
		case ActorResult:
			resFound = strings.HasPrefix(e.Text, "可用功能：")
		}
	}
	if !reqFound || !resFound {
		t.Fatalf("query request/result missing from active info: %#v", k.info.ActiveEntries())
	}
	// Pure tool turn: only the user's message is in UI history; the model did
	// not say anything in [对话].
	if hist := k.History(); len(hist) != 1 || hist[0].Role != "user" {
		t.Fatalf("pure tool turn History() = %#v", hist)
	}
	// Active query rows are in the next model request's system context.
	r2, err := k.Chat(context.Background(), "接着聊")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r2)
	second := requestMessages(t, cap.request(1))
	if !strings.Contains(second[0]["content"], "[BAB][查询][我]：我的功能有哪些？") || !strings.Contains(second[0]["content"], "可用功能：") {
		t.Fatalf("query rows not visible in next info-hub context: %s", second[0]["content"])
	}
}

// content + tool_calls: execute the window and still treat the prose as [对话].
func TestQueryToolWithProseContent(t *testing.T) {
	k, cap := newToolTestKernel(t,
		chatToolResponse("查到了，你有这些功能。", chatToolCall("query", `{"question":"我的功能有哪些？"}`)),
	)
	reply, err := k.Chat(context.Background(), "帮我看看")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "llm" || reply.Text != "查到了，你有这些功能。" || reply.MessageID == "" {
		t.Fatalf("mixed reply = %+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("model calls = %d, want 1", cap.count())
	}
	finishReplyForTest(t, k, reply)
	queryEvents, chatReplies := 0, 0
	for _, e := range k.info.ActiveEntries() {
		if e.Function == FuncTool {
			queryEvents++
		}
		if e.Function == FuncChat && e.Actor == ActorAgent && strings.Contains(e.Text, "查到了") {
			chatReplies++
		}
	}
	if queryEvents == 0 || chatReplies != 1 {
		t.Fatalf("mixed turn events: query=%d chatReplies=%d", queryEvents, chatReplies)
	}
}

// Text that looks like the old marker is ordinary chat prose; only tools route
// to function windows.
func TestQueryLiteralInProseIsNotAToolCall(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("[查询]我的功能有哪些？"))
	reply, err := k.Chat(context.Background(), "随便聊聊")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "llm" || reply.Text != "[查询]我的功能有哪些？" {
		t.Fatalf("literal text reply = %+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("model calls = %d, want 1", cap.count())
	}
	for _, e := range k.info.ActiveEntries() {
		if e.Function == FuncTool {
			t.Fatalf("prose literal created a query event: %+v", e)
		}
	}
}

// Malformed/unknown tool calls are errors, not silent second model calls or
// fake window events.
func TestToolCallErrorHandling(t *testing.T) {
	cases := []struct {
		name string
		call map[string]any
	}{
		{"empty question", chatToolCall("query", `{"question":"  "}`)},
		{"bad arguments", chatToolCall("query", `not-json`)},
		{"unknown tool", chatToolCall("not_a_tool", `{}`)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			k, cap := newToolTestKernel(t, chatToolResponse(nil, tc.call))
			if _, err := k.Chat(context.Background(), "试试工具"); err == nil {
				t.Fatal("expected an error for an invalid tool call")
			}
			if cap.count() != 1 {
				t.Fatalf("invalid tool call must not trigger a second model call, got %d", cap.count())
			}
			for _, e := range k.hub.Recent(30) {
				if e.Function == FuncTool || e.Function == FuncBody {
					t.Fatalf("invalid tool call must not write window events: %+v", e)
				}
			}
		})
	}
}

// Malformed model responses surface as errors; a well-formed but empty message
// (no prose, no tool calls) is a deliberate silent turn and only leaves the
// nanny-bar "对方选择沉默" fact (no error bubble, no fabricated reply).
func TestChatModelResponseErrors(t *testing.T) {
	cases := []struct {
		name string
		resp string
	}{
		{"not json", "not-json"},
		{"no choices", `{"choices":[]}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			k, cap := newToolTestKernel(t, tc.resp)
			if _, err := k.Chat(context.Background(), "你好"); err == nil {
				t.Fatal("expected an error for a broken model response")
			}
			if cap.count() != 1 {
				t.Fatalf("broken response must not be retried, calls=%d", cap.count())
			}
			for _, e := range k.hub.Recent(20) {
				if e.Function == FuncTool || e.Function == FuncBody {
					t.Fatalf("broken response must not write window events: %+v", e)
				}
			}
		})
	}
	t.Run("empty message is silence", func(t *testing.T) {
		k, cap := newToolTestKernel(t, `{"choices":[{"message":{"role":"assistant","content":null}}]}`)
		reply, err := k.Chat(context.Background(), "你好")
		if err != nil {
			t.Fatalf("空回复不应报错：%v", err)
		}
		if reply.Text != "" || reply.MessageID != "" || len(reply.Segments) != 0 {
			t.Fatalf("空回复不应产生气泡/语音：%+v", reply)
		}
		if cap.count() != 1 {
			t.Fatalf("空回复不应重试，calls=%d", cap.count())
		}
		fact, ok := k.replySilenceFact()
		if !ok || fact.Title != "对方选择沉默" {
			t.Fatalf("空回复应留下保姆栏“对方选择沉默”，得到 %+v ok=%v", fact, ok)
		}
	})
}

// Module replies must not receive k.history either; only the module system
// prompt (persona + this batch) and the minimal trigger go to the model.
func TestModuleReplyExcludesChatHistory(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("收到。"))
	k.mu.Lock()
	k.history = []ChatMessage{
		{Role: "user", Content: "OLD-MODULE-SECRET-USER"},
		{Role: "assistant", Content: "OLD-MODULE-SECRET-ASSISTANT"},
	}
	k.mu.Unlock()

	payload := map[string]any{
		"project": "演示", "function": "msg", "instance": "msg:g1",
		"description": "往群里发消息", "prompt": "用 msg 的 run 回",
		"ingestEvents": true,
		"events": []map[string]string{
			{"id": "e1", "kind": "user", "actor": "用户", "text": "新事件内容"},
		},
	}
	b, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", bytes.NewReader(b))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("module reply status=%d body=%s", rec.Code, rec.Body.String())
	}
	if cap.count() != 1 {
		t.Fatalf("model calls = %d, want 1", cap.count())
	}
	if raw := cap.rawAt(0); strings.Contains(raw, "OLD-MODULE-SECRET") {
		t.Fatalf("chat history leaked into module reply request: %s", raw)
	}
	msgs := requestMessages(t, cap.request(0))
	if len(msgs) != 2 || msgs[0]["role"] != "system" || msgs[1]["role"] != "user" {
		t.Fatalf("module reply messages = %#v", msgs)
	}
	if msgs[1]["content"] != moduleReplyUserTrigger {
		t.Fatalf("module reply trigger = %q", msgs[1]["content"])
	}
	if !strings.Contains(msgs[0]["content"], "新事件内容") || !strings.Contains(msgs[0]["content"], "往群里发消息") {
		t.Fatalf("module batch/system missing: %s", msgs[0]["content"])
	}
	// No new UI chat history is fabricated by a module reply.
	if hist := k.History(); len(hist) != 2 || hist[0].Content != "OLD-MODULE-SECRET-USER" {
		t.Fatalf("module reply mutated History(): %#v", hist)
	}
}

// Proactive generation also must not send k.history; it uses the system prompt
// plus the info-hub active context plus its "nobody is talking" instruction.
func TestProactivePayloadExcludesChatHistory(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("我有点想你了。"))
	k.mu.Lock()
	k.history = []ChatMessage{
		{Role: "user", Content: "OLD-PROACTIVE-SECRET-USER"},
		{Role: "assistant", Content: "OLD-PROACTIVE-SECRET-ASSISTANT"},
	}
	k.mu.Unlock()

	// Info-hub active context is the allowed context for the proactive call.
	if ok, _ := k.record(HubEvent{
		Function: FuncChat, Actor: ActorUser, Text: "最近的一条信息统筹",
		Knowledge: KnowledgeTold, Importance: 1, Memory: MemorySkip, Source: "chat",
	}); !ok {
		t.Fatal("failed to record info-hub context")
	}

	confDir := k.agentDir + "/entity/config"
	if err := writeFileForTest(confDir+"/proactive.json", `{"enabled":true,"dry_run":false,"min_online":0.1,"gap_sec":1,"idle_sec":1}`); err != nil {
		t.Fatal(err)
	}
	k.emotion.mu.Lock()
	k.emotion.state.Values["love"] = emotionUnitMax
	k.emotion.state.UpdatedAt = float64(time.Now().Unix())
	k.emotion.mu.Unlock()

	spoke := false
	for attempt := 0; attempt < 40; attempt++ {
		saveProactiveState(k.agentDir, proactiveState{})
		k.tryProactive("idle")
		if msgs := k.TakeProactive(); len(msgs) > 0 {
			spoke = true
			break
		}
	}
	if !spoke {
		t.Fatal("proactive generation did not fire in 40 attempts")
	}
	if cap.count() < 1 {
		t.Fatal("proactive generation made no model request")
	}
	for i := 0; i < cap.count(); i++ {
		if raw := cap.rawAt(i); strings.Contains(raw, "OLD-PROACTIVE-SECRET") {
			t.Fatalf("chat history leaked into proactive model request %d: %s", i, raw)
		}
	}
	lastReq := cap.request(cap.count() - 1)
	msgs := requestMessages(t, lastReq)
	if len(msgs) != 2 || msgs[1]["role"] != "user" || msgs[1]["content"] != proactiveUserTrigger {
		t.Fatalf("proactive messages = %#v", msgs)
	}
	if !strings.Contains(msgs[0]["content"], "最近的一条信息统筹") {
		t.Fatalf("info-hub active context missing from proactive system: %s", msgs[0]["content"])
	}
	if !strings.Contains(msgs[0]["content"], "现在没人在说话") {
		t.Fatalf("proactive instruction missing from system: %s", msgs[0]["content"])
	}
	if hist := k.History(); len(hist) < 2 || hist[0].Content != "OLD-PROACTIVE-SECRET-USER" {
		t.Fatalf("proactive mutated seeded UI history: %#v", hist)
	}
}

// Body tool is exposed only in active mode. In active mode the request carries
// the semantic action table (no shape ids) and the [身体] condition prompt;
// auto mode keeps the old query-only tool list.
func TestBodyToolOfferedOnlyInActiveMode(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("好。"), chatTextResponse("好。"))

	// auto (default): no body tool, no body condition prompt.
	r1, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r1)
	if requestHasTool(t, cap.request(0), toolNameBody) {
		t.Fatalf("auto mode offered body tool: %#v", cap.request(0)["tools"])
	}
	// The new resident system guide mentions the [身体] window in general, so
	// check the active-only condition wording instead.
	if strings.Contains(cap.rawAt(0), "这是你在荧幕上的化身") || strings.Contains(cap.rawAt(0), "可用动作（动作名：说明）：") {
		t.Fatalf("auto mode leaked body condition prompt")
	}
	// active: body tool appears with semantic action names only.
	k.BodyReport(sampleBodyReport())
	if err := k.SetBodyMode(BodyModeActive); err != nil {
		t.Fatal(err)
	}
	if p := k.PromptPreview(); !strings.Contains(p.System, "这是你在荧幕上的化身") || strings.Contains(p.System, "严禁任何形式的自述行为") {
		t.Fatalf("PromptPreview should reflect the active body turn: %s", p.System)
	}
	r2, err := k.Chat(context.Background(), "在吗")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, r2)
	req := cap.request(1)
	bodyTool, ok := requestTool(t, req, toolNameBody)
	if !ok {
		t.Fatalf("active mode missing body tool: %#v", req["tools"])
	}
	fn, _ := bodyTool["function"].(map[string]any)
	params, _ := fn["parameters"].(map[string]any)
	props, _ := params["properties"].(map[string]any)
	actionProp, _ := props["action"].(map[string]any)
	rawEnum, _ := actionProp["enum"].([]any)
	var names []string
	for _, v := range rawEnum {
		if s, ok := v.(string); ok {
			names = append(names, s)
		}
	}
	if !toolListContains(names, "轻点头") || !toolListContains(names, "移开视线") {
		t.Fatalf("body enum should use semantic names, got %#v", names)
	}
	if strings.Contains(cap.rawAt(1), "small_nod") || strings.Contains(cap.rawAt(1), "glance_left") {
		t.Fatalf("active request leaked internal shape ids: %s", cap.rawAt(1))
	}
	msgs := requestMessages(t, req)
	if !strings.Contains(msgs[0]["content"], "这是你在荧幕上的化身") ||
		!strings.Contains(msgs[0]["content"], "轻点头") {
		t.Fatalf("active body condition prompt missing from system: %s", msgs[0]["content"])
	}
	if strings.Contains(msgs[0]["content"], "严禁任何形式的自述行为") {
		t.Fatalf("active body turn should lift the self-narration ban")
	}
}

// A body tool call in active mode goes through RunBodyAction and records the
// agent's target action as [身体][我]; no second model call, no text parsing.
func TestBodyToolCallActiveExecutesAndRecords(t *testing.T) {
	k, cap := newToolTestKernel(t, chatToolResponse(nil, chatToolCall("body", `{"action":"轻点头"}`)))
	k.BodyReport(sampleBodyReport())
	var mu sync.Mutex
	var commands []BodyCommand
	k.SetBodyEmitter(func(cmd BodyCommand) {
		mu.Lock()
		commands = append(commands, cmd)
		mu.Unlock()
	})
	if err := k.SetBodyMode(BodyModeActive); err != nil {
		t.Fatal(err)
	}

	reply, err := k.Chat(context.Background(), "请做个轻点头")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "tool/body" || reply.Text != "" || reply.MessageID != "" {
		t.Fatalf("body tool reply = %+v", reply)
	}
	if cap.count() != 1 {
		t.Fatalf("body tool must not trigger a second model call, got %d", cap.count())
	}
	mu.Lock()
	defer mu.Unlock()
	found := false
	for _, c := range commands {
		if c.Kind == "action" && c.ID == "small_nod" && c.Priority == 0 && c.Source == "active" {
			found = true
		}
	}
	if !found {
		t.Fatalf("body action command missing (got %+v)", commands)
	}
	// [身体][我] is the agent's target action; the actual shape event is still
	// left to the renderer's later BodyReport.
	bodyEvent := false
	for _, e := range k.info.ActiveEntries() {
		if e.Function == FuncBody && e.Actor == ActorAgent && e.Text == "轻点头" {
			bodyEvent = true
		}
	}
	if !bodyEvent {
		t.Fatalf("[身体][我] target action missing from active info: %#v", k.info.ActiveEntries())
	}
	for _, e := range k.info.ActiveEntries() {
		if e.Function == FuncChat && e.Actor == ActorAgent {
			t.Fatalf("body tool call must not fabricate a [对话] reply: %+v", e)
		}
	}
}

// A body tool call is refused in auto mode even if a model hallucinates it;
// no command, no body event, no extra model call.
func TestBodyToolRefusedInAutoMode(t *testing.T) {
	k, cap := newToolTestKernel(t, chatToolResponse(nil, chatToolCall("body", `{"action":"轻点头"}`)))
	var mu sync.Mutex
	var commands []BodyCommand
	k.SetBodyEmitter(func(cmd BodyCommand) {
		mu.Lock()
		commands = append(commands, cmd)
		mu.Unlock()
	})
	if _, err := k.Chat(context.Background(), "做个动作"); err == nil {
		t.Fatal("body tool call in auto mode should be rejected")
	}
	if cap.count() != 1 {
		t.Fatalf("refused body tool triggered extra model call: %d", cap.count())
	}
	mu.Lock()
	defer mu.Unlock()
	if len(commands) != 0 {
		t.Fatalf("auto mode must not dispatch a body action: %+v", commands)
	}
	for _, e := range k.hub.Recent(30) {
		if e.Function == FuncBody && e.Actor == ActorAgent {
			t.Fatalf("auto mode must not write [身体][我]: %+v", e)
		}
	}
}

func toolListContains(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}
