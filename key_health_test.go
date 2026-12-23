package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// --- helpers ---------------------------------------------------------------

// newKeyHealthKernel creates an agent whose llm.json is written exactly as the
// test asks (apiKey may be empty = 未配置), then builds the kernel from disk.
func newKeyHealthKernel(t *testing.T, apiKey, baseURL string) (*Kernel, *Store, Agent) {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: "阿辰"}, "你是小兰。", "sk-seed", "http://127.0.0.1:1/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(st.AgentDir(a.Slug), "entity", "config", "llm.json")
	raw, _ := json.Marshal(map[string]string{
		"api_key":  apiKey,
		"base_url": baseURL,
		"model":    "test-model",
	})
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(k.Stop)
	return k, st, a
}

// keyHealthMockServer is a fake OpenAI-compatible endpoint whose reply is
// switched by the test: mode 1 = HTTP 401, mode 2 = 200 with content, mode 3 =
// HTTP 500, mode 4 = HTTP 403. calls counts every request that reached it.
type keyHealthMockServer struct {
	srv   *httptest.Server
	mode  atomic.Int32
	calls atomic.Int32
}

func newKeyHealthMockServer(t *testing.T) *keyHealthMockServer {
	t.Helper()
	m := &keyHealthMockServer{}
	m.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.calls.Add(1)
		switch m.mode.Load() {
		case 1:
			http.Error(w, `{"error":{"message":"invalid api key"}}`, http.StatusUnauthorized)
		case 2:
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"我回来了。"}}]}`)
		case 3:
			http.Error(w, `{"error":{"message":"upstream exploded"}}`, http.StatusInternalServerError)
		case 4:
			http.Error(w, `{"error":{"message":"forbidden"}}`, http.StatusForbidden)
		default:
			http.Error(w, "no mode", http.StatusBadGateway)
		}
	}))
	t.Cleanup(m.srv.Close)
	return m
}

func keyHealthFactsWithTitle(facts []NannyFact, title string) *NannyFact {
	for i := range facts {
		if facts[i].ID == "model" && facts[i].Title == title {
			return &facts[i]
		}
	}
	return nil
}

func keyHealthModelFact(facts []NannyFact) *NannyFact {
	for i := range facts {
		if facts[i].ID == "model" {
			return &facts[i]
		}
	}
	return nil
}

func keyHealthAgentRows(k *Kernel, function string) []HubEvent {
	var out []HubEvent
	for _, e := range k.hub.Recent(80) {
		if e.Function == function && e.Actor == ActorAgent {
			out = append(out, e)
		}
	}
	return out
}

func keyHealthAssistantHistory(k *Kernel) []ChatMessage {
	var out []ChatMessage
	for _, m := range k.History() {
		if m.Role == "assistant" {
			out = append(out, m)
		}
	}
	return out
}

// --- missing key -----------------------------------------------------------

func TestMissingKeyShowsStickyNannyFactAndProducesNoReply(t *testing.T) {
	k, st, a := newKeyHealthKernel(t, "", "")
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}

	// 启动/首次读保姆栏就能识别无 Key，并给出明确、持久的一句。
	facts := svc.NannyFacts()
	f := keyHealthFactsWithTitle(facts, "API Key 未配置，智能体不会回复")
	if f == nil || f.Level != "bad" {
		t.Fatalf("missing-key nanny fact = %+v (all=%+v)", f, facts)
	}
	if strings.Contains(f.Note, "本地回显") {
		t.Fatalf("nanny note still promises local echo: %q", f.Note)
	}
	if st := k.Status(); st.State != "no_key" || st.HasKey {
		t.Fatalf("status = %+v", st)
	}

	// 发一句话：不回复、不落盘、不排队、不写任何智能体回复行。
	reply, err := svc.SendChat("你好")
	if err != nil {
		t.Fatalf("SendChat: %v", err)
	}
	if reply.Text != "" || reply.MessageID != "" || len(reply.Segments) != 0 || reply.Mode != "" {
		t.Fatalf("no-key chat must be silent, got %+v", reply)
	}
	if rows := keyHealthAgentRows(k, FuncChat); len(rows) != 0 {
		t.Fatalf("no-key chat wrote an agent reply row: %+v", rows)
	}
	if hist := keyHealthAssistantHistory(k); len(hist) != 0 {
		t.Fatalf("no-key chat wrote assistant history: %+v", hist)
	}
	// 用户那句仍然留在本机历史里（丢的只是「智能体回复」）。
	userKept := false
	for _, m := range k.History() {
		if m.Role == "user" && m.Content == "你好" {
			userKept = true
		}
	}
	if !userKept {
		t.Fatalf("user message should stay: %+v", k.History())
	}
	if pending := k.TakeProactive(); len(pending) != 0 {
		t.Fatalf("no-key chat queued a proactive bubble: %+v", pending)
	}
	if len(k.replies) != 0 {
		t.Fatalf("no-key chat opened a pending reply session: %+v", k.replies)
	}
	if file, _ := os.ReadFile(filepath.Join(k.agentDir, "entity", "state", "chat.jsonl")); strings.Contains(string(file), `"assistant"`) {
		t.Fatalf("chat.jsonl gained an assistant line: %s", file)
	}

	// 清空保姆栏不能把它藏起来；它只认「Key 修好」。
	kept := svc.DismissNannyFacts()
	if kept := keyHealthFactsWithTitle(kept, "API Key 未配置，智能体不会回复"); kept == nil {
		t.Fatalf("dismiss hid the missing-key fact: %+v", kept)
	}
	if again := svc.NannyFacts(); keyHealthModelFact(again) == nil {
		t.Fatalf("missing-key fact vanished after dismiss: %+v", again)
	}
	if _, err := os.Stat(filepath.Join(st.Root, "state", "nanny_dismissed.json")); err != nil {
		t.Fatalf("dismiss should still persist the other facts: %v", err)
	}

	// 配好 Key 并保存：提示清除（下一次发送才会真正校验这个 Key）。
	view, err := svc.SaveLLMConfig("sk-fixed-1234", "http://127.0.0.1:1/v1", "test-model", "")
	if err != nil || !view.HasKey {
		t.Fatalf("SaveLLMConfig: %+v %v", view, err)
	}
	after := svc.NannyFacts()
	if f := keyHealthModelFact(after); f != nil && strings.Contains(f.Title, "API Key") {
		t.Fatalf("key fact should clear after saving a key: %+v", after)
	}
}

func TestMissingKeyModuleReplySkipsWithoutOutbound(t *testing.T) {
	k, _, _ := newKeyHealthKernel(t, "", "")
	payload := map[string]any{
		"project": "演示", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"capabilities": []string{CapReplyable},
		"events":       []map[string]string{{"id": "e1", "actor": "张三", "text": "在吗"}},
	}
	raw, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", bytes.NewReader(raw))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"skipped":true`) || !strings.Contains(rec.Body.String(), `"reply":""`) {
		t.Fatalf("missing-key module reply = %d %s", rec.Code, rec.Body.String())
	}
	for _, e := range k.hub.Recent(40) {
		if e.Actor == ActorAgent && (e.Function == "演示群" || e.Function == "msg") {
			t.Fatalf("missing-key module reply wrote an outbound row: %+v", e)
		}
	}
}

// --- invalid key -----------------------------------------------------------

func TestInvalidKeySilencesChatWithoutErrorAndShowsStickyNannyFact(t *testing.T) {
	srv := newKeyHealthMockServer(t)
	srv.mode.Store(1)
	k, st, a := newKeyHealthKernel(t, "sk-revoked", srv.srv.URL+"/v1")
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	var pushed [][]NannyFact
	svc.emitNanny = func(facts []NannyFact) { pushed = append(pushed, facts) }

	// 没发请求前不能瞎报「Key 失效」。
	if f := keyHealthFactsWithTitle(svc.NannyFacts(), "API Key 失效，智能体不会回复"); f != nil {
		t.Fatalf("invalid-key fact shown before any 401: %+v", f)
	}
	pushed = nil

	// 401 不是错误气泡：静默返回空回复、零智能体行、零语音/主动队列。
	reply, err := svc.SendChat("你好")
	if err != nil {
		t.Fatalf("401 chat should be silent success, got error: %v", err)
	}
	if reply.Text != "" || reply.MessageID != "" || len(reply.Segments) != 0 {
		t.Fatalf("401 chat must not reply: %+v", reply)
	}
	if srv.calls.Load() != 1 {
		t.Fatalf("model calls = %d, want 1", srv.calls.Load())
	}
	if rows := keyHealthAgentRows(k, FuncChat); len(rows) != 0 {
		t.Fatalf("401 chat wrote an agent reply row: %+v", rows)
	}
	if hist := keyHealthAssistantHistory(k); len(hist) != 0 {
		t.Fatalf("401 chat wrote assistant history: %+v", hist)
	}
	if pending := k.TakeProactive(); len(pending) != 0 {
		t.Fatalf("401 chat queued a bubble: %+v", pending)
	}
	if len(k.replies) != 0 {
		t.Fatalf("401 chat opened a pending reply session: %+v", k.replies)
	}
	// 失效状态要主动推给已经打开的保姆栏（不是等用户刷新）。
	pushedInvalid := false
	for _, facts := range pushed {
		if keyHealthFactsWithTitle(facts, "API Key 失效，智能体不会回复") != nil {
			pushedInvalid = true
		}
	}
	if !pushedInvalid {
		t.Fatalf("invalid-key nanny fact was not pushed on 401: %+v", pushed)
	}

	// 状态已落盘、已推送给打开的保姆栏；提示明确且不可清掉。
	problem := k.KeyProblem()
	if problem.Kind != keyProblemInvalid || problem.Status != http.StatusUnauthorized {
		t.Fatalf("KeyProblem = %+v", problem)
	}
	if _, err := os.Stat(keyHealthPath(k.agentDir)); err != nil {
		t.Fatalf("invalid key state not persisted: %v", err)
	}
	facts := svc.NannyFacts()
	f := keyHealthFactsWithTitle(facts, "API Key 失效，智能体不会回复")
	if f == nil || f.Level != "bad" || !strings.Contains(f.Note, "401") {
		t.Fatalf("invalid-key nanny fact = %+v (all=%+v)", f, facts)
	}
	kept := svc.DismissNannyFacts()
	if keyHealthFactsWithTitle(kept, "API Key 失效，智能体不会回复") == nil {
		t.Fatalf("dismiss hid the invalid-key fact: %+v", kept)
	}

	// 修复后（换 Key 保存）提示立刻清除；下一次发送才重新校验。
	view, err := svc.SaveLLMConfig("sk-new-5678", srv.srv.URL+"/v1", "test-model", "")
	if err != nil || !view.HasKey {
		t.Fatalf("SaveLLMConfig: %+v %v", view, err)
	}
	if p := k.KeyProblem(); p.Kind != keyProblemOK {
		t.Fatalf("KeyProblem after save = %+v", p)
	}
	if f := keyHealthFactsWithTitle(svc.NannyFacts(), "API Key 失效，智能体不会回复"); f != nil {
		t.Fatalf("invalid-key fact should clear after fixing the key: %+v", f)
	}
	if _, err := os.Stat(keyHealthPath(k.agentDir)); !os.IsNotExist(err) {
		t.Fatalf("persisted key_health.json should be removed after save: %v", err)
	}
}

func TestForbiddenIsAlsoTreatedAsInvalidKey(t *testing.T) {
	srv := newKeyHealthMockServer(t)
	srv.mode.Store(4)
	k, st, a := newKeyHealthKernel(t, "sk-forbidden", srv.srv.URL+"/v1")
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}

	reply, err := svc.SendChat("你好")
	if err != nil || reply.Text != "" || reply.MessageID != "" {
		t.Fatalf("403 chat should be silent: reply=%+v err=%v", reply, err)
	}
	if p := k.KeyProblem(); p.Kind != keyProblemInvalid || p.Status != http.StatusForbidden {
		t.Fatalf("KeyProblem = %+v", p)
	}
	f := keyHealthFactsWithTitle(svc.NannyFacts(), "API Key 失效，智能体不会回复")
	if f == nil || !strings.Contains(f.Note, "403") {
		t.Fatalf("403 nanny fact = %+v", f)
	}
	if rows := keyHealthAgentRows(k, FuncChat); len(rows) != 0 {
		t.Fatalf("403 chat wrote an agent reply row: %+v", rows)
	}
}

func TestChatHTTPAuthFailureReturnsSilentOK(t *testing.T) {
	srv := newKeyHealthMockServer(t)
	srv.mode.Store(1)
	k, _, _ := newKeyHealthKernel(t, "sk-revoked", srv.srv.URL+"/v1")
	if err := k.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(k.Stop)

	code, out := postChat(t, k.Port(), "你好")
	if code != http.StatusOK || out["ok"] != true {
		t.Fatalf("401 /chat should be a silent OK, got %d %#v", code, out)
	}
	reply, _ := out["reply"].(map[string]any)
	if reply["text"] != "" || reply["mode"] != "" || reply["messageId"] != nil {
		t.Fatalf("401 /chat must not return a reply or error text: %#v", reply)
	}
	if p := k.KeyProblem(); p.Kind != keyProblemInvalid || p.Status != http.StatusUnauthorized {
		t.Fatalf("KeyProblem after HTTP 401 = %+v", p)
	}
	if rows := keyHealthAgentRows(k, FuncChat); len(rows) != 0 {
		t.Fatalf("HTTP 401 wrote an agent reply row: %+v", rows)
	}
}

func TestModuleReplyAuthFailureSkipsWithoutOutboundAndRecordsState(t *testing.T) {
	srv := newKeyHealthMockServer(t)
	srv.mode.Store(1)
	k, st, a := newKeyHealthKernel(t, "sk-revoked", srv.srv.URL+"/v1")
	payload := map[string]any{
		"project": "演示", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"capabilities": []string{CapReplyable},
		"events":       []map[string]string{{"id": "e1", "actor": "张三", "text": "在吗"}},
	}
	raw, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", bytes.NewReader(raw))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"skipped":true`) || !strings.Contains(rec.Body.String(), `"reply":""`) {
		t.Fatalf("401 module reply = %d %s", rec.Code, rec.Body.String())
	}
	if srv.calls.Load() != 1 {
		t.Fatalf("model calls = %d, want 1", srv.calls.Load())
	}
	if p := k.KeyProblem(); p.Kind != keyProblemInvalid || p.Status != http.StatusUnauthorized {
		t.Fatalf("KeyProblem = %+v", p)
	}
	for _, e := range k.hub.Recent(40) {
		if e.Actor == ActorAgent && (e.Function == "演示群" || e.Function == "msg") {
			t.Fatalf("401 module reply wrote an outbound row: %+v", e)
		}
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	if f := keyHealthFactsWithTitle(svc.NannyFacts(), "API Key 失效，智能体不会回复"); f == nil {
		t.Fatalf("module reply 401 did not reach the nanny: %+v", svc.NannyFacts())
	}
}

func TestInvalidKeyIsPersistedAcrossRestart(t *testing.T) {
	srv := newKeyHealthMockServer(t)
	srv.mode.Store(1)
	k, st, a := newKeyHealthKernel(t, "sk-revoked", srv.srv.URL+"/v1")
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	if _, err := svc.SendChat("你好"); err != nil {
		t.Fatal(err)
	}
	k.Stop()

	// 重启后即使还没发请求，保姆栏仍应记得「Key 失效」。
	k2, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(k2.Stop)
	if p := k2.KeyProblem(); p.Kind != keyProblemInvalid || p.Status != http.StatusUnauthorized {
		t.Fatalf("reloaded KeyProblem = %+v", p)
	}
	svc2 := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k2}
	if f := keyHealthFactsWithTitle(svc2.NannyFacts(), "API Key 失效，智能体不会回复"); f == nil {
		t.Fatalf("invalid-key fact did not survive restart: %+v", svc2.NannyFacts())
	}

	// 外部改好 llm.json 后「重载配置」也清掉旧状态（重新校验时若仍错会再记）。
	path := filepath.Join(k2.agentDir, "entity", "config", "llm.json")
	raw, _ := json.Marshal(map[string]string{
		"api_key":  "sk-fixed",
		"base_url": srv.srv.URL + "/v1",
		"model":    "test-model",
	})
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := k2.ReloadConfig(); err != nil {
		t.Fatal(err)
	}
	if p := k2.KeyProblem(); p.Kind != keyProblemOK {
		t.Fatalf("KeyProblem after reload = %+v", p)
	}
}

func TestSuccessfulCallClearsPersistedInvalidKey(t *testing.T) {
	srv := newKeyHealthMockServer(t)
	srv.mode.Store(1)
	k, st, a := newKeyHealthKernel(t, "sk-then-fixed", srv.srv.URL+"/v1")
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	if _, err := svc.SendChat("第一次"); err != nil {
		t.Fatal(err)
	}
	if p := k.KeyProblem(); p.Kind != keyProblemInvalid {
		t.Fatalf("KeyProblem after 401 = %+v", p)
	}

	// 不保存配置，只让下一次请求成功：同样算「重新校验通过」，清掉提示。
	srv.mode.Store(2)
	reply, err := svc.SendChat("第二次")
	if err != nil {
		t.Fatalf("second Chat: %v", err)
	}
	if reply.Text != "我回来了。" || reply.Mode != "llm" {
		t.Fatalf("second reply = %+v", reply)
	}
	finishReplyForTest(t, k, reply)
	if p := k.KeyProblem(); p.Kind != keyProblemOK {
		t.Fatalf("KeyProblem after success = %+v", p)
	}
	if f := keyHealthFactsWithTitle(svc.NannyFacts(), "API Key 失效，智能体不会回复"); f != nil {
		t.Fatalf("invalid-key fact should clear after success: %+v", f)
	}
	if _, err := os.Stat(keyHealthPath(k.agentDir)); !os.IsNotExist(err) {
		t.Fatalf("persisted key_health.json should be removed after success: %v", err)
	}
	if rows := keyHealthAgentRows(k, FuncChat); len(rows) != 1 {
		t.Fatalf("recovered turn should write exactly one agent row: %+v", rows)
	}
}

// --- other failures must not be mistaken for a key problem -----------------

func TestServerErrorIsNotTreatedAsInvalidKey(t *testing.T) {
	srv := newKeyHealthMockServer(t)
	srv.mode.Store(3)
	k, st, a := newKeyHealthKernel(t, "sk-good", srv.srv.URL+"/v1")
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}

	_, err := svc.SendChat("你好")
	if err == nil {
		t.Fatal("5xx chat should still surface an error, not silently succeed")
	}
	if p := k.KeyProblem(); p.Kind != keyProblemOK {
		t.Fatalf("5xx must not be recorded as a key problem: %+v", p)
	}
	if _, statErr := os.Stat(keyHealthPath(k.agentDir)); !os.IsNotExist(statErr) {
		t.Fatalf("5xx wrote key_health.json: %v", statErr)
	}
	for _, f := range svc.NannyFacts() {
		if f.ID == "model" && strings.Contains(f.Title, "API Key") {
			t.Fatalf("5xx showed a key fact: %+v", f)
		}
	}
	if rows := keyHealthAgentRows(k, FuncChat); len(rows) != 0 {
		t.Fatalf("5xx wrote an agent reply row: %+v", rows)
	}
	if hist := keyHealthAssistantHistory(k); len(hist) != 0 {
		t.Fatalf("5xx wrote assistant history: %+v", hist)
	}

	// 模块回传遇到 5xx 也照常报错（502），不能记成 Key 失效或伪造成回复。
	payload := map[string]any{
		"project": "演示", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"capabilities": []string{CapReplyable},
		"events":       []map[string]string{{"id": "e1", "actor": "张三", "text": "在吗"}},
	}
	raw, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", bytes.NewReader(raw))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("5xx module reply status = %d, body=%s", rec.Code, rec.Body.String())
	}
	if p := k.KeyProblem(); p.Kind != keyProblemOK {
		t.Fatalf("5xx module reply recorded as key problem: %+v", p)
	}
	for _, e := range k.hub.Recent(60) {
		if e.Actor == ActorAgent && (e.Function == "演示群" || e.Function == "msg") {
			t.Fatalf("5xx module reply wrote an outbound row: %+v", e)
		}
	}
}

func TestNetworkErrorIsNotTreatedAsInvalidKey(t *testing.T) {
	k, st, a := newKeyHealthKernel(t, "sk-good", "http://127.0.0.1:1/v1")
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}
	if _, err := svc.SendChat("你好"); err == nil {
		t.Fatal("network failure should still surface an error")
	}
	if p := k.KeyProblem(); p.Kind != keyProblemOK {
		t.Fatalf("network error recorded as key problem: %+v", p)
	}
	if _, err := os.Stat(keyHealthPath(k.agentDir)); !os.IsNotExist(err) {
		t.Fatalf("network error wrote key_health.json: %v", err)
	}
	if f := keyHealthFactsWithTitle(svc.NannyFacts(), "API Key 失效，智能体不会回复"); f != nil {
		t.Fatalf("network error showed an invalid-key fact: %+v", f)
	}
}

// --- proactive -------------------------------------------------------------

func TestDecideProactiveRefusesInvalidKey(t *testing.T) {
	now := time.Now()
	cfg := activeProactiveConfig()
	st := proactiveState{LastUserTS: now.Add(-time.Hour).Unix()}
	sig := proactiveSignalsAt(now)
	sig.Urge = 0.9
	sig.Rand = 0.99
	sig.KeyInvalid = true
	if ok, why := decideProactive(cfg, st, sig); ok || why != "key-invalid" {
		t.Fatalf("invalid key should silence proactive, got %v %q", ok, why)
	}
	// 同一个信号去掉失效标记后，原本应能开口（证明上面的拒绝只来自 KeyInvalid）。
	sig.KeyInvalid = false
	if ok, why := decideProactive(cfg, st, sig); !ok {
		t.Fatalf("control case should speak, got %v %q", ok, why)
	}
}

func TestProactiveStaysSilentWhenKeyIsInvalid(t *testing.T) {
	srv := newKeyHealthMockServer(t)
	srv.mode.Store(1)
	k, st, a := newKeyHealthKernel(t, "sk-revoked", srv.srv.URL+"/v1")
	svc := &AppService{store: st, mode: "agent", slug: a.Slug, kernel: k}

	// 第一次对话被 401：记下失效状态。
	if _, err := svc.SendChat("你好"); err != nil {
		t.Fatal(err)
	}
	callsAfterChat := srv.calls.Load()

	confDir := filepath.Join(k.agentDir, "entity", "config")
	if err := os.MkdirAll(confDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(confDir, "proactive.json"), []byte(`{"enabled":true,"dry_run":false,"min_online":0.1,"gap_sec":1,"idle_sec":1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	k.emotion.mu.Lock()
	k.emotion.state.Values["love"] = emotionUnitMax
	k.emotion.state.UpdatedAt = float64(time.Now().Unix())
	k.emotion.mu.Unlock()

	for i := 0; i < 10; i++ {
		saveProactiveState(k.agentDir, proactiveState{})
		k.tryProactive("idle")
	}
	if got := k.TakeProactive(); len(got) != 0 {
		t.Fatalf("proactive spoke while key invalid: %+v", got)
	}
	if got := srv.calls.Load(); got != callsAfterChat {
		t.Fatalf("proactive called the model while key invalid: calls %d -> %d", callsAfterChat, got)
	}
}
