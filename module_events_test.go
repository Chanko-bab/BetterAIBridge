package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// seedEventModule 落一个「已绑定 + 已启用 + 实例 active + 进入上下文权限开」的模组。
func seedEventModule(t *testing.T, st *Store) {
	t.Helper()
	writeFunctionModule(t, st.modulesRoot(), "evt", "auto")
	inst, err := st.RegisterFunction("evt", "msg", "g1", "演示群")
	if err != nil {
		t.Fatal(err)
	}
	if inst.Status != FunctionActive {
		t.Fatalf("auto 注册应直接 active：%+v", inst)
	}
	bindings := st.loadBindings()
	bindings["evt"] = ModuleBinding{
		Agent:   "agent-x",
		Enabled: true,
		Permissions: map[string]FunctionPermission{
			inst.ID: {Context: true},
		},
	}
	if err := st.saveBindings(bindings); err != nil {
		t.Fatal(err)
	}
}

func TestModuleEventGate(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	if _, _, err := st.moduleEventGate("evt", "msg:g1"); err != nil {
		t.Fatalf("应放行：%v", err)
	}
	if _, _, err := st.moduleEventGate("evt", "msg:nope"); err == nil || !strings.Contains(err.Error(), "不存在") {
		t.Fatalf("实例不存在应报错：%v", err)
	}
	// 关掉权限。
	_ = st.SetFunctionPermission("evt", "msg:g1", "context", false)
	if _, _, err := st.moduleEventGate("evt", "msg:g1"); err == nil || !strings.Contains(err.Error(), "进入上下文") {
		t.Fatalf("权限关应拒绝：%v", err)
	}
	_ = st.SetFunctionPermission("evt", "msg:g1", "context", true)
	// 关掉启用：模组页的启停开关。
	bindings := st.loadBindings()
	b := bindings["evt"]
	b.Enabled = false
	bindings["evt"] = b
	_ = st.saveBindings(bindings)
	if _, _, err := st.moduleEventGate("evt", "msg:g1"); err == nil || !strings.Contains(err.Error(), "未启用") {
		t.Fatalf("未启用应拒绝：%v", err)
	}
	// 未绑定。
	bindings["evt"] = ModuleBinding{Enabled: true}
	_ = st.saveBindings(bindings)
	if _, _, err := st.moduleEventGate("evt", "msg:g1"); err == nil || !strings.Contains(err.Error(), "绑定") {
		t.Fatalf("未绑定应拒绝：%v", err)
	}
}

// TestGatewayEventToKernel 端到端：网关 → 内核 handler → hub 行字段。
func TestGatewayEventToKernel(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	agentDir := filepath.Join(root, "agents", "agent-x")
	if err := os.MkdirAll(agentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	k := &Kernel{
		agentDir: agentDir,
		agent:    Agent{Slug: "agent-x", Name: "库蓉"},
		hub:      NewHub(agentDir),
		mem:      NewMemStore(agentDir),
	}
	kernelSrv := httptest.NewServer(http.HandlerFunc(k.handleModuleEvent))
	defer kernelSrv.Close()
	st.SetKernelURL(kernelSrv.URL)

	post := func(body map[string]any) (int, map[string]any) {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/v1/modules/event", bytes.NewReader(raw))
		req.Header.Set(moduleGatewayHeader, ModuleToken())
		req.Header.Set(moduleHeader, "evt")
		rec := httptest.NewRecorder()
		st.handleModuleEvent(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}

	code, out := post(map[string]any{"instance": "msg:g1", "actor": "user", "object": "张三", "intent": "消息", "text": "群里问了一句"})
	if code != http.StatusOK || out["ok"] != true {
		t.Fatalf("应写入成功：%d %v", code, out)
	}
	hubPath := filepath.Join(agentDir, "entity", "state", "message_hub.jsonl")
	raw, err := os.ReadFile(hubPath)
	if err != nil {
		t.Fatal(err)
	}
	line := strings.TrimSpace(strings.Split(strings.TrimSpace(string(raw)), "\n")[0])
	var e HubEvent
	if err := json.Unmarshal([]byte(line), &e); err != nil {
		t.Fatalf("hub 行不是 JSON：%s", line)
	}
	// [功能] is the accessible conversation instance (演示群), and [对象] is the
	// person inside it (张三) — not the declared action kind "msg" nor a role.
	if e.Project != "演示 PBAB" || e.Function != "演示群" || e.Actor != "张三" || e.Source != "pbab:evt" || e.Visibility != VisibilityAgent {
		t.Fatalf("hub 字段不对：%+v", e)
	}

	// 权限关掉后应 403，并且不新增行。
	_ = st.SetFunctionPermission("evt", "msg:g1", "context", false)
	code, _ = post(map[string]any{"instance": "msg:g1", "text": "再问一句"})
	if code != http.StatusForbidden {
		t.Fatalf("权限关应 403，得到 %d", code)
	}
	raw2, _ := os.ReadFile(hubPath)
	if strings.Count(string(raw2), "\n") != strings.Count(string(raw), "\n") {
		t.Fatalf("被拒事件不应写 hub")
	}
}
