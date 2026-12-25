package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

type replyCapture struct {
	mu     sync.Mutex
	bodies []map[string]any
}

func (c *replyCapture) add(body map[string]any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.bodies = append(c.bodies, body)
}

func (c *replyCapture) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.bodies)
}

func (c *replyCapture) last() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.bodies) == 0 {
		return nil
	}
	return c.bodies[len(c.bodies)-1]
}

func fakeRosterKernel(t *testing.T, reply string) (*httptest.Server, *replyCapture) {
	t.Helper()
	cap := &replyCapture{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health":
			w.WriteHeader(http.StatusOK)
		case "/v1/modules/reply":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			cap.add(body)
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": reply, "id": "h-1", "refs": 1})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, cap
}

func seedRosterModule(t *testing.T, st *Store) string {
	t.Helper()
	dir := filepath.Join(st.modulesRoot(), "room")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{
  "app": "0.7.0", "id": "room", "name": "测试共处", "version": "0.0.1",
  "registration": "auto", "framework": {"type": "shared-coexist"},
  "functions": [{"key": "chat", "name": "共处聊天", "endpoint": "run", "capabilities": ["replyable"]}]
}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	inst, err := st.RegisterFunction("room", "chat", "main", "共处聊天")
	if err != nil {
		t.Fatal(err)
	}
	return inst.ID
}

func gatewayTestRequest(t *testing.T, mux *http.ServeMux, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set(moduleHeader, "room")
	req.Header.Set(moduleGatewayHeader, ModuleToken())
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func TestModuleRosterStatus(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	instance := seedRosterModule(t, st)
	a, _ := st.Create("阿枫")
	b, _ := st.Create("库容")
	c, _ := st.Create("小兰")
	d, _ := st.Create("旁观者")
	members := []string{a.Slug, b.Slug, c.Slug}
	if err := st.SetModuleMembers("room", members); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("room", true, a.Slug); err != nil {
		t.Fatal(err)
	}
	if err := st.SetFunctionPermission("room", instance, "context", true); err != nil {
		t.Fatal(err)
	}
	srvA, _ := fakeRosterKernel(t, "A 的回应")
	srvB, _ := fakeRosterKernel(t, "B 的回应")
	srvD, _ := fakeRosterKernel(t, "D 的回应")
	if err := st.RegisterKernel(a.Slug, srvA.URL); err != nil {
		t.Fatal(err)
	}
	if err := st.RegisterKernel(b.Slug, srvB.URL); err != nil {
		t.Fatal(err)
	}
	if err := st.RegisterKernel(d.Slug, srvD.URL); err != nil {
		t.Fatal(err)
	}
	if err := savePresenceState(st.AgentDir(b.Slug), Presence{State: PresenceBusy, Base: PresenceBusy}); err != nil {
		t.Fatal(err)
	}
	mux := st.gatewayMux()

	rec := gatewayTestRequest(t, mux, http.MethodGet, "/v1/modules/roster?instance="+instance, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("roster HTTP %d：%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), srvA.URL) || strings.Contains(rec.Body.String(), "127.0.0.1") {
		t.Fatalf("roster 不应泄露内核地址：%s", rec.Body.String())
	}
	var view ModuleRosterView
	if err := json.Unmarshal(rec.Body.Bytes(), &view); err != nil {
		t.Fatal(err)
	}
	if !view.OK || len(view.Members) != 3 {
		t.Fatalf("roster view = %+v", view)
	}
	got := map[string]ModuleRosterMember{}
	for _, m := range view.Members {
		got[m.Slug] = m
	}
	if a := got[a.Slug]; !a.Online || !a.Running || a.Status != "online" || a.Name != "阿枫" {
		t.Fatalf("在线成员 A 不对：%+v", a)
	}
	if b := got[b.Slug]; b.Online || !b.Running || b.Status != "busy" {
		t.Fatalf("忙碌成员 B 不对：%+v", b)
	}
	if c := got[c.Slug]; c.Online || c.Running || c.Status != "offline" {
		t.Fatalf("未运行成员 C 不对：%+v", c)
	}
	if _, ok := got[d.Slug]; ok {
		t.Fatal("roster 不应包含未选中的 D")
	}

	if err := st.SetFunctionPermission("room", instance, "context", false); err != nil {
		t.Fatal(err)
	}
	if rec := gatewayTestRequest(t, mux, http.MethodGet, "/v1/modules/roster?instance="+instance, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("关上下文权限后的 roster 应 403：%d %s", rec.Code, rec.Body.String())
	}
	if err := st.SetFunctionPermission("room", instance, "context", true); err != nil {
		t.Fatal(err)
	}

	// 回复只转给选中的在线成员；归属字段以宿主登记为准。
	replyReq := map[string]any{
		"instance": instance, "agent": a.Slug,
		"project": "伪造项目", "function": "wrong", "window": "共处聊天",
		"source": "forged", "member": "forged",
		"description": "房间说明", "prompt": "请以你的身份发言", "identity": "你是阿枫",
		"events": []map[string]any{{"id": "m1", "actor": "用户", "text": "你们好"}},
	}
	rec = gatewayTestRequest(t, mux, http.MethodPost, "/v1/modules/agent-reply", replyReq)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "A 的回应") {
		t.Fatalf("agent-reply A：%d %s", rec.Code, rec.Body.String())
	}

	// B 忙碌、C 离线（已选中）均 409；D 在线但未选中 403。
	busyReq := map[string]any{"instance": instance, "agent": b.Slug, "events": replyReq["events"]}
	if rec := gatewayTestRequest(t, mux, http.MethodPost, "/v1/modules/agent-reply", busyReq); rec.Code != http.StatusConflict {
		t.Fatalf("忙碌成员应 409：%d %s", rec.Code, rec.Body.String())
	}
	offReq := map[string]any{"instance": instance, "agent": c.Slug, "events": replyReq["events"]}
	if rec := gatewayTestRequest(t, mux, http.MethodPost, "/v1/modules/agent-reply", offReq); rec.Code != http.StatusConflict {
		t.Fatalf("离线成员应 409：%d %s", rec.Code, rec.Body.String())
	}
	unselected := map[string]any{"instance": instance, "agent": d.Slug, "events": replyReq["events"]}
	if rec := gatewayTestRequest(t, mux, http.MethodPost, "/v1/modules/agent-reply", unselected); rec.Code != http.StatusForbidden {
		t.Fatalf("未选中成员应 403：%d %s", rec.Code, rec.Body.String())
	}

	// 再调一次 A，确认拦截分支之后仍可正常回复。
	rec = gatewayTestRequest(t, mux, http.MethodPost, "/v1/modules/agent-reply", replyReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("agent-reply 第二次：%d %s", rec.Code, rec.Body.String())
	}
}

func TestModuleAgentReplyOverridesOwnership(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	instance := seedRosterModule(t, st)
	a, _ := st.Create("阿枫")
	if err := st.SetModuleMembers("room", []string{a.Slug}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("room", true, a.Slug); err != nil {
		t.Fatal(err)
	}
	if err := st.SetFunctionPermission("room", instance, "context", true); err != nil {
		t.Fatal(err)
	}
	srvA, capA := fakeRosterKernel(t, "阿枫的回应")
	if err := st.RegisterKernel(a.Slug, srvA.URL); err != nil {
		t.Fatal(err)
	}
	reqBody := map[string]any{
		"instance": instance, "agent": a.Slug,
		"project": "伪造项目", "function": "wrong", "window": "自定义窗口名",
		"source": "forged", "member": "forged",
		"description": "房间说明", "prompt": "请发言", "identity": "你是阿枫",
		"events": []map[string]any{{"id": "m1", "actor": "用户", "text": "你们好"}},
	}
	rec := gatewayTestRequest(t, st.gatewayMux(), http.MethodPost, "/v1/modules/agent-reply", reqBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("agent-reply：%d %s", rec.Code, rec.Body.String())
	}
	body := capA.last()
	if body == nil {
		t.Fatal("假内核没有收到回复请求")
	}
	checks := map[string]string{
		"project": "room", "function": "共处聊天", "instance": instance,
		"source": "room", "member": a.Slug, "window": "自定义窗口名",
		"description": "房间说明", "prompt": "请发言", "identity": "你是阿枫",
	}
	for key, want := range checks {
		if got, _ := body[key].(string); got != want {
			t.Fatalf("透传字段 %s = %q，想要 %q；body=%v", key, got, want, body)
		}
	}
	if events, _ := body["events"].([]any); len(events) != 1 {
		t.Fatalf("events 没透传：%v", body["events"])
	}

	// 关上下文权限：proxy 也拒绝。
	if err := st.SetFunctionPermission("room", instance, "context", false); err != nil {
		t.Fatal(err)
	}
	rec = gatewayTestRequest(t, st.gatewayMux(), http.MethodPost, "/v1/modules/agent-reply", reqBody)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("关上下文权限后的 agent-reply 应 403：%d %s", rec.Code, rec.Body.String())
	}
}
