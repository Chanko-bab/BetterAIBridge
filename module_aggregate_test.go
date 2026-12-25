package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestModuleReplySystemBlock(t *testing.T) {
	events := []moduleReplyEvent{
		{ID: "e1", Actor: ActorUser, Text: "今晚有空吗？"},
		{ID: "e2", Actor: ActorGuest, Text: "群里有 3 条未读"},
	}
	sys := moduleReplySystem("BASE", "演示 PBAB", "演示群", "往群里发消息", "用 msg 的 run 回", events)
	for _, want := range []string{"BASE", "# 你正在「演示 PBAB」的「演示群」里说话", "演示群",
		"往群里发消息", "用 msg 的 run 回", "优先用 reply 工具"} {
		if !strings.Contains(sys, want) {
			t.Fatalf("系统提示缺 %q：\n%s", want, sys)
		}
	}
	// 对话正文只能从信息统筹进入；events 不再拼第二份。
	if strings.Contains(sys, "今晚有空吗") || strings.Contains(sys, "群里有 3 条未读") {
		t.Fatalf("moduleReplySystem 不应再直接注入 events 正文：\n%s", sys)
	}
}

// TestAggregateTwoEventsOneReply 是 P4 的验收：两条同实例事件进同一窗口，
// 只请内核回一次，回复引用两条 eventId，并回传模组一次。
func TestAggregateTwoEventsOneReply(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}

	var mu sync.Mutex
	var kernelCalls int
	var gotEvents []moduleReplyEvent
	kernel := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body moduleReplyBody
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		kernelCalls++
		gotEvents = body.Events
		mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "reply": "有空，稍等。", "id": "hub-1"})
	}))
	defer kernel.Close()
	st.SetKernelURL(kernel.URL)

	var runMu sync.Mutex
	var runPayload map[string]any
	module := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		_ = json.NewDecoder(r.Body).Decode(&payload)
		runMu.Lock()
		runPayload = payload
		runMu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))
	defer module.Close()

	dir := filepath.Join(root, "modules", "agg")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"app":"0.7.0","id":"agg","name":"演示 PBAB","version":"0.1.0",
		"entry":"x.cmd","functions":[{"key":"msg","name":"发消息","aggregate":{"windowMs":80,"maxBatch":20}}]}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(module.URL)
	port, _ := strconv.Atoi(u.Port())
	st.ports.set("agg", port)

	st.enqueueModuleEvent("agg", "演示 PBAB", "msg", "msg:g1", "e1", ActorUser, "今晚有空吗？", "", 1, "", "module", "演示群", "")
	st.enqueueModuleEvent("agg", "演示 PBAB", "msg", "msg:g1", "e2", ActorGuest, "群里还有一句", "", 1, "", "module", "演示群", "")
	st.enqueueModuleEvent("agg", "演示 PBAB", "msg", "msg:g1", "e3", ActorAgent, "我自己说的", "", 1, "", "module", "演示群", "")
	st.enqueueModuleEvent("agg", "演示 PBAB", "msg", "msg:g1", "e4", ActorGuest, "只是提示", "hint", 2, "", "module", "演示群", "")

	time.Sleep(600 * time.Millisecond)
	mu.Lock()
	calls := kernelCalls
	evs := gotEvents
	mu.Unlock()
	if calls != 1 {
		t.Fatalf("应只请内核回一次，实际 %d", calls)
	}
	if len(evs) != 2 || evs[0].ID != "e1" || evs[1].ID != "e2" {
		t.Fatalf("批次事件不对：%+v", evs)
	}
	runMu.Lock()
	payload := runPayload
	runMu.Unlock()
	if payload == nil {
		t.Fatal("没有回传模组")
	}
	refs, _ := payload["references"].([]any)
	if len(refs) != 2 || payload["reply"] != "有空，稍等。" {
		t.Fatalf("回传内容不对：%+v", payload)
	}
}
