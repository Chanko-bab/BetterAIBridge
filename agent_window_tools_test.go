package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
)

func bindWindowTestModule(t *testing.T, k *Kernel, moduleID string, modulePort int) {
	t.Helper()
	st := k.store
	writeFunctionModule(t, st.modulesRoot(), moduleID, "auto")
	if _, err := st.RegisterFunction(moduleID, "msg", "g1", "演示群"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RegisterFunction(moduleID, "notice", "n1", "通知窗"); err != nil {
		t.Fatal(err)
	}
	manifestPath := filepath.Join(st.modulesRoot(), moduleID, "module.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	var manifest map[string]any
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest["port"] = modulePort
	raw, _ = json.Marshal(manifest)
	if err := os.WriteFile(manifestPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	bindings := st.loadBindings()
	bindings[moduleID] = ModuleBinding{Agent: k.slug, Enabled: true}
	if err := st.saveBindings(bindings); err != nil {
		t.Fatal(err)
	}
}

// Every replyable module conversation is a [功能] window and gets its own tool.
// Calling that tool sends to the other window without replacing the current
// window's reply (which is allowed to be empty).
func TestModuleWindowToolTargetsAndProactiveSend(t *testing.T) {
	var mu sync.Mutex
	var runReqs []map[string]any
	moduleSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/run" {
			http.NotFound(w, r)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		mu.Lock()
		runReqs = append(runReqs, body)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer moduleSrv.Close()
	u, err := url.Parse(moduleSrv.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	toolName := moduleWindowToolName("demo", "msg:g1")
	k, cap := newToolTestKernel(t, chatToolResponse(nil, chatToolCall(toolName, `{"text":"群里好"}`)))
	bindWindowTestModule(t, k, "demo", port)

	targets := k.moduleWindowTargets()
	if len(targets) != 1 {
		t.Fatalf("window targets = %+v", targets)
	}
	for _, target := range targets {
		if target.Kind != "msg" || target.Window != "演示群" {
			t.Fatalf("hint-only or wrong window offered as target: %+v", target)
		}
	}
	tools := k.agentToolDefs()
	found := false
	for _, tool := range tools {
		fn, _ := tool["function"].(map[string]any)
		if fn["name"] == toolName {
			found = true
			desc, _ := fn["description"].(string)
			if !strings.Contains(desc, "演示群") || !strings.Contains(desc, "演示 PBAB") {
				t.Fatalf("window tool description lacks window identity: %s", desc)
			}
		}
	}
	if !found {
		t.Fatalf("replyable module window tool missing from %#v", tools)
	}

	reply, err := k.Chat(context.Background(), "去群里说一声")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "tool/window" || strings.TrimSpace(reply.Text) != "" {
		t.Fatalf("window-only turn = %+v (current window reply is optional)", reply)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(runReqs) != 1 || runReqs[0]["instance"] != "msg:g1" || runReqs[0]["reply"] != "群里好" {
		t.Fatalf("module run requests = %#v", runReqs)
	}
	var sent bool
	for _, e := range k.info.ActiveEntries() {
		if e.Project == "演示 PBAB" && e.Function == "演示群" && e.Actor == ActorAgent && e.Text == "群里好" {
			sent = true
		}
	}
	if !sent {
		t.Fatalf("window send not recorded under [演示群][我]: %#v", k.info.ActiveEntries())
	}
	// The tool call never fabricates a local [对话] assistant reply.
	for _, e := range k.info.ActiveEntries() {
		if e.Function == FuncChat && e.Actor == ActorAgent {
			t.Fatalf("window tool fabricated a local chat reply: %+v", e)
		}
	}
	_ = cap
}

// Module-window model turns see the same aggregated information hub as every
// other window; local chat.jsonl history is still not dumped into them.
func TestModuleReplyUsesUnifiedInfoContextAndWindowLabel(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("收到。"))
	k.record(HubEvent{
		At: "2026-12-22 09:00", Function: FuncChat, Actor: ActorUser,
		Text: "共同上下文-对话", Memory: MemoryWrite, Visibility: VisibilityAgent,
	})
	payload := map[string]any{
		"project": "演示", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"capabilities": []string{"replyable"},
		"description":  "往群里发消息", "prompt": "用 msg 的 run 回",
		"ingestEvents": true,
		"events":       []map[string]string{{"id": "e1", "kind": "user", "actor": "用户", "text": "新事件内容"}},
	}
	raw, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", strings.NewReader(string(raw)))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("module reply status=%d body=%s", rec.Code, rec.Body.String())
	}
	modelReq := cap.rawAt(0)
	for _, want := range []string{"共同上下文-对话", "演示群", "新事件内容"} {
		if !strings.Contains(modelReq, want) {
			t.Fatalf("module reply prompt missing unified context %q: %s", want, modelReq)
		}
	}
	var recorded bool
	for _, e := range k.info.ActiveEntries() {
		if e.Function == "演示群" && e.Actor == ActorAgent && e.Text == "收到。" {
			recorded = true
		}
	}
	if !recorded {
		t.Fatalf("module reply not recorded under [演示群][我]: %#v", k.info.ActiveEntries())
	}
}

// A turn in a module [功能] window can choose [对话] as its consumer window:
// it sends a message there (visible to the user and recorded [对话][我]) without
// pretending the module window itself produced a reply.
func TestChatWindowToolCanSpeakFromAnotherWindow(t *testing.T) {
	k, _ := newToolTestKernel(t, chatToolResponse(nil, chatToolCall("chat", `{"text":"我在这儿。"}`)))
	reply, err := k.ChatInWindow(context.Background(), "演示", "演示群", "pbab:demo", "群里有人问")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Mode != "tool/chat" || strings.TrimSpace(reply.Text) != "" {
		t.Fatalf("cross-window chat turn = %+v", reply)
	}
	var localAgent, moduleAgent bool
	for _, e := range k.info.ActiveEntries() {
		if e.Function == FuncChat && e.Actor == ActorAgent && e.Text == "我在这儿。" {
			localAgent = true
		}
		if e.Function == "演示群" && e.Actor == ActorAgent {
			moduleAgent = true
		}
	}
	if !localAgent {
		t.Fatalf("[对话][我] missing after chat window tool: %#v", k.info.ActiveEntries())
	}
	if moduleAgent {
		t.Fatalf("chat window tool fabricated a reply in the module window: %#v", k.info.ActiveEntries())
	}
	pending := k.TakeProactive()
	if len(pending) != 1 || pending[0].Content != "我在这儿。" {
		t.Fatalf("chat window tool did not queue the bubble: %#v", pending)
	}
}

// A module-window turn may choose to stay silent in that window: empty model
// output is not an error and fabricates no [功能][我] row.
func TestModuleReplyMayChooseSilence(t *testing.T) {
	k, _ := newToolTestKernel(t)
	payload := map[string]any{
		"project": "演示", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"capabilities": []string{"replyable"},
		"events":       []map[string]string{{"id": "e1", "actor": "张三", "text": "在吗"}},
	}
	raw, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", strings.NewReader(string(raw)))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"skipped":true`) {
		t.Fatalf("silent module reply = %d %s", rec.Code, rec.Body.String())
	}
	for _, e := range k.info.ActiveEntries() {
		if e.Function == "演示群" && e.Actor == ActorAgent {
			t.Fatalf("silence fabricated a module reply: %+v", e)
		}
	}
}

// 模块回复回合里模型若仍使用旧 window_* 工具点当前模块窗口，必须与 reply 一样
// 作为当前回复返回给外层（写 [模组ID][房间]、交给 room-round），不能直接写
// [模块名][功能] 并转发，否则调度器会当成沉默、让下一位补位，出现两人回答。
func TestLegacyWindowToolInModuleReplyDefersToCurrentRoom(t *testing.T) {
	var mu sync.Mutex
	runCount := 0
	moduleSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/run" {
			http.NotFound(w, r)
			return
		}
		mu.Lock()
		runCount++
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer moduleSrv.Close()
	u, err := url.Parse(moduleSrv.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	toolName := moduleWindowToolName("demo", "msg:g1")
	k, cap := newToolTestKernel(t, chatToolResponse(nil, chatToolCall(toolName, `{"text":"群里好"}`)))
	bindWindowTestModule(t, k, "demo", port)

	payload := map[string]any{
		"project": "demo", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"source": "demo", "member": k.slug, "capabilities": []string{"replyable"},
		"overview": "演示概览",
		"events":   []map[string]any{{"id": "e1", "kind": "user", "actor": "用户", "text": "在吗"}},
	}
	raw, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", bytes.NewReader(raw))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("module reply status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"reply":"群里好"`) {
		t.Fatalf("旧 window 工具在当前窗口应作为 room-round 回复返回：%s", rec.Body.String())
	}
	mu.Lock()
	gotRuns := runCount
	mu.Unlock()
	if gotRuns != 0 {
		t.Fatalf("当前窗口的旧 window 工具不应直接转发模组 run，实际 %d 次", gotRuns)
	}
	var normal, split int
	for _, e := range k.info.ActiveEntries() {
		if e.Actor == ActorAgent && e.Text == "群里好" {
			if e.Project == "demo" && e.Function == "演示群" {
				normal++
			}
			if e.Project == "演示 PBAB" && e.Function == "演示群" {
				split++
			}
		}
	}
	if normal != 1 || split != 0 {
		t.Fatalf("当前窗口回复应只写 [demo][演示群]：normal=%d split=%d entries=%+v", normal, split, k.info.ActiveEntries())
	}
	_ = cap
}
