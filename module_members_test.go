package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// seedMemberModule 建一个有主人、开了上下文/动作权限的模组实例。
func seedMemberModule(t *testing.T, st *Store) (agentSlug, instance string) {
	t.Helper()
	writeFunctionModule(t, st.modulesRoot(), "evt", "auto")
	inst, err := st.RegisterFunction("evt", "msg", "g1", "演示群")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	bindings := st.loadBindings()
	bindings["evt"] = ModuleBinding{
		Agent:   agent.Slug,
		Enabled: true,
		Permissions: map[string]FunctionPermission{
			inst.ID: {Context: true, Actions: true},
		},
	}
	if err := st.saveBindings(bindings); err != nil {
		t.Fatal(err)
	}
	return agent.Slug, inst.ID
}

// kernelStub 假内核：记下收到的 hub 行，回一个 id。
type kernelStub struct {
	lines []kernelEventPayload
}

func (k *kernelStub) server(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var p kernelEventPayload
		_ = json.NewDecoder(r.Body).Decode(&p)
		k.lines = append(k.lines, p)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "id": "k-1"})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func memberRequest(t *testing.T, mux *http.ServeMux, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set(moduleHeader, "evt")
	req.Header.Set(moduleGatewayHeader, ModuleToken())
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func TestMemberEndpoints(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	owner, instance := seedMemberModule(t, st)
	stub := &kernelStub{}
	st.SetKernelURL(stub.server(t).URL)
	mux := st.gatewayMux()

	// 成员表：列出智能体，并标出主人。
	rec := memberRequest(t, mux, http.MethodGet, "/v1/modules/members?instance="+instance, nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), owner) {
		t.Fatalf("members: %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"owner":true`) {
		t.Fatalf("主人标记缺失：%s", rec.Body.String())
	}
	// 关上下文权限 → 成员表不可见。
	_ = st.SetFunctionPermission("evt", instance, "context", false)
	if rec := memberRequest(t, mux, http.MethodGet, "/v1/modules/members?instance="+instance, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("关上下文权限应 403：%d", rec.Code)
	}
	_ = st.SetFunctionPermission("evt", instance, "context", true)

	// turn start：写一行回合边界，状态记为「回合中」。
	rec = memberRequest(t, mux, http.MethodPost, "/v1/modules/turn", map[string]any{"instance": instance, "agent": owner, "turn": "start"})
	if rec.Code != http.StatusOK {
		t.Fatalf("turn: %d %s", rec.Code, rec.Body.String())
	}
	if len(stub.lines) != 1 || !strings.Contains(stub.lines[0].Text, "开始") {
		t.Fatalf("回合行不对：%+v", stub.lines)
	}

	// respond：缺 ref 直接 400；补齐后写 hub 并带 id。
	rec = memberRequest(t, mux, http.MethodPost, "/v1/modules/respond", map[string]any{"instance": instance, "agent": owner, "to": "msg:g1", "text": "在"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("缺 ref 应 400：%d", rec.Code)
	}
	rec = memberRequest(t, mux, http.MethodPost, "/v1/modules/respond", map[string]any{"instance": instance, "agent": owner, "to": "msg:g1", "ref": "k-0", "text": "在，刚刚看到"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "k-1") {
		t.Fatalf("respond: %d %s", rec.Code, rec.Body.String())
	}
	if got := stub.lines[len(stub.lines)-1].Text; got != "在，刚刚看到" {
		t.Fatalf("hub 行文本不对：%q", got)
	}

	// 没有动作权限 → 403。
	_ = st.SetFunctionPermission("evt", instance, "actions", false)
	rec = memberRequest(t, mux, http.MethodPost, "/v1/modules/turn", map[string]any{"instance": instance, "agent": owner, "turn": "start"})
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "动作权限") {
		t.Fatalf("关动作权限应 403：%d %s", rec.Code, rec.Body.String())
	}
	_ = st.SetFunctionPermission("evt", instance, "actions", true)

	// 非主人不能发言。
	other, err := st.Create("小禾")
	if err != nil {
		t.Fatal(err)
	}
	rec = memberRequest(t, mux, http.MethodPost, "/v1/modules/respond", map[string]any{"instance": instance, "agent": other.Slug, "to": "msg:g1", "ref": "k-0", "text": "我也在"})
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "不是主人") {
		t.Fatalf("非主人应 403：%d %s", rec.Code, rec.Body.String())
	}
}
