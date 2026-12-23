package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func startTestKernel(t *testing.T, st *Store, slug string) *Kernel {
	t.Helper()
	k, err := NewKernel(st, slug)
	if err != nil {
		t.Fatal(err)
	}
	if err := k.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(k.Stop)
	return k
}

func postChat(t *testing.T, port int, text string) (int, map[string]any) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"text": text})
	resp, err := http.Post("http://127.0.0.1:"+itoa(port)+"/chat", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("bad json %q: %v", raw, err)
	}
	return resp.StatusCode, out
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [24]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

func TestKernelStartsAndFallsBackWithoutKey(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)
	if k.Port() <= 0 {
		t.Fatal("kernel did not listen")
	}
	if status := k.Status(); status.State != "no_key" || status.Engine != "go" || status.Port != k.Port() {
		t.Fatalf("bad status: %+v", status)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	if reply, err := svc.SendChat("通过绑定发送"); err != nil || reply.Text != "" || reply.MessageID != "" {
		t.Fatalf("无 Key 的 SendChat 应静默返回空回复：%+v %v", reply, err)
	}
	code, out := postChat(t, k.Port(), "你好")
	if code != http.StatusOK || out["ok"] != true {
		t.Fatalf("chat response: %d %#v", code, out)
	}
	reply, _ := out["reply"].(map[string]any)
	if reply["text"] != "" || reply["mode"] != "" || reply["messageId"] != nil {
		t.Fatalf("无 Key 时不应伪造本地回复或错误气泡：%#v", reply)
	}
	for _, e := range k.hub.Recent(30) {
		if e.Function == FuncChat && e.Actor == ActorAgent {
			t.Fatalf("无 Key 时写了智能体回复行：%+v", e)
		}
	}
	if f := keyHealthFactsWithTitle(svc.NannyFacts(), "API Key 未配置，智能体不会回复"); f == nil {
		t.Fatalf("保姆栏缺少无 Key 提示：%+v", svc.NannyFacts())
	}
}

func TestSaveLLMConfigAppliesWithoutRestart(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}

	view, err := svc.SaveLLMConfig("sk-test-1234", "https://example.com/v1", "demo-model", "")
	if err != nil {
		t.Fatal(err)
	}
	if !view.HasKey || view.KeyHint != "…1234" || view.Model != "demo-model" || view.BaseURL != "https://example.com/v1" {
		t.Fatalf("bad config view: %+v", view)
	}
	if status := k.Status(); !status.HasKey || status.Model != "demo-model" {
		t.Fatalf("kernel did not apply config: %+v", status)
	}
	raw, err := os.ReadFile(filepath.Join(st.AgentDir(a.Slug), "entity", "config", "llm.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.HasPrefix(string(raw), "\ufeff") {
		t.Fatal("llm.json should not gain a BOM")
	}
	// An empty key keeps the previous key.
	view, err = svc.SaveLLMConfig("", "https://example.com/v1", "demo-model-2", "")
	if err != nil {
		t.Fatal(err)
	}
	if !view.HasKey || view.Model != "demo-model-2" {
		t.Fatalf("empty key should preserve key: %+v", view)
	}
}

func TestChatHistoryPersistsAcrossKernelRestart(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"记得。"}}]}`)
	}))
	defer srv.Close()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小岚"}, "你是小岚。", "sk-test", srv.URL+"/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)
	reply, err := k.Chat(context.Background(), "记得这句话")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, reply)
	if len(k.History()) != 2 {
		t.Fatalf("in-memory history = %d", len(k.History()))
	}
	k.Stop()

	k2, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if got := k2.History(); len(got) != 2 || got[0].Content != "记得这句话" || got[1].Role != "assistant" {
		t.Fatalf("persisted history: %#v", got)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k2}
	if got, err := svc.ChatHistory(); err != nil || len(got) != 2 {
		t.Fatalf("AppService.ChatHistory: %#v %v", got, err)
	}
}

func TestKernelCallsOpenAICompatibleEndpoint(t *testing.T) {
	var gotAuth, gotModel string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		gotAuth = r.Header.Get("Authorization")
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		gotModel, _ = req["model"].(string)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"这是模型回复"}}]}`)
	}))
	defer server.Close()

	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(st.AgentDir(a.Slug), "entity", "config", "llm.json")
	b, _ := json.Marshal(map[string]string{
		"api_key":  "test-key",
		"base_url": server.URL + "/v1",
		"model":    "test-model",
	})
	if err := os.WriteFile(cfgPath, b, 0o644); err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)
	code, out := postChat(t, k.Port(), "在吗")
	if code != http.StatusOK || out["ok"] != true {
		t.Fatalf("chat response: %d %#v", code, out)
	}
	reply, _ := out["reply"].(map[string]any)
	if reply["mode"] != "llm" || reply["text"] != "这是模型回复" {
		t.Fatalf("bad llm reply: %#v", reply)
	}
	if gotAuth != "Bearer test-key" || gotModel != "test-model" {
		t.Fatalf("request auth/model: %q %q", gotAuth, gotModel)
	}
}

// TestChatReplyReferencesUserEvent keeps the timeline self-describing: the
// assistant line must cite the user line it answers, and both stay memory
// material. The segment ack path (finishReply) is what calls appendAssistant in
// production, so the test drives the same two calls directly.
func TestChatReplyReferencesUserEvent(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)

	userID, hubOK, _ := k.recordRef(HubEvent{
		Function: FuncChat, Actor: ActorUser, Text: "你好",
		Knowledge: KnowledgeTold, Importance: 2, Memory: MemoryWrite, Source: "chat",
	})
	if !hubOK || userID == "" {
		t.Fatalf("user event not recorded: %v", hubOK)
	}
	k.mu.Lock()
	k.lastUserEvent = userID
	k.mu.Unlock()
	k.appendAssistant("我是小岚。")

	events := readHubEvents(t, data, a.Slug)
	var reply HubEvent
	for _, e := range events {
		if e.Actor == ActorAgent && e.Function == FuncChat {
			reply = e
		}
	}
	if reply.ID == "" {
		t.Fatalf("missing reply event: %#v", events)
	}
	if len(reply.References) != 1 || reply.References[0] != userID {
		t.Fatalf("reply references = %#v, want %q", reply.References, userID)
	}
	if reply.Memory != MemoryWrite {
		t.Fatalf("reply memory = %q, want write", reply.Memory)
	}
}
func readHubEvents(t *testing.T, data, slug string) []HubEvent {
	t.Helper()
	path := filepath.Join(data, "agents", slug, "entity", "state", "message_hub.jsonl")
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var out []HubEvent
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var e HubEvent
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			t.Fatalf("bad hub line %q: %v", line, err)
		}
		out = append(out, e)
	}
	return out
}
