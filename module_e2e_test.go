package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
	"time"
)

// TestPbabEndToEnd 是 P5 收尾的端到端验收（内核用假内核代替，其余全真）：
// 装包 → 绑定 → 待审批实例 → 批准 → 开“进入上下文” → 启用 →
// 模组经网关上行一条事件 → 聚合窗口 → 假内核回一句带 <<call:join>> 的回复 →
// 动作 run（带回注册建议 → 新实例待审批）→ 正文 run 回传。
func TestPbabEndToEnd(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	const moduleID = "e2e"
	const slug = "agent-1"

	// 1. 装包（写目录即可；真实安装只是多校验与拷贝）。
	dir := filepath.Join(root, "modules", moduleID)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"app":"0.7.0","id":"e2e","name":"端到端模组","version":"0.1.0",
		"entry":"x.cmd","registration":"approval",
		"functions":[{"key":"msg","name":"发消息","description":"往群里发消息","agentPrompt":"用 run 回话",
		"capabilities":["replyable"],"aggregate":{"windowMs":60,"maxBatch":20}}]}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}

	// 2. 绑定 + 启用 + 实例权限（等价于面板上的三次点击）。
	if err := st.BindModule(moduleID, slug); err != nil {
		t.Fatal(err)
	}
	bindings := map[string]ModuleBinding{
		moduleID: {Agent: slug, Enabled: true},
	}
	if err := st.saveBindings(bindings); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RegisterFunction(moduleID, "msg", "g1", "家人群"); err != nil {
		t.Fatal(err)
	}
	if err := st.ApproveFunction(moduleID, "msg:g1", true, ""); err != nil {
		t.Fatal(err)
	}
	if err := st.SetFunctionPermission("e2e", "msg:g1", "context", true); err != nil {
		t.Fatal(err)
	}

	// 3. 假内核：记录请求，回一句带动作标记的话。
	var kMu sync.Mutex
	var kernelBody moduleReplyBody
	kernel := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body moduleReplyBody
		_ = json.NewDecoder(r.Body).Decode(&body)
		kMu.Lock()
		kernelBody = body
		kMu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": true, "id": "hub-e2e-1",
			"reply": "好，我去看看。\n<<call:join {\"group\":\"9\"}>>",
		})
	}))
	defer kernel.Close()
	st.SetKernelURL(kernel.URL)

	// 4. 假模组：/v1/run 记录两次调用（动作 + 正文），动作那次带回注册建议。
	var mMu sync.Mutex
	var runs []map[string]any
	module := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		_ = json.NewDecoder(r.Body).Decode(&payload)
		mMu.Lock()
		runs = append(runs, payload)
		mMu.Unlock()
		if payload["action"] == "join" {
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "register": []map[string]any{
				{"kind": "msg", "local": "9", "name": "九号群"},
			}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "sent": 1})
	}))
	defer module.Close()
	u, _ := url.Parse(module.URL)
	port, _ := strconv.Atoi(u.Port())
	st.ports.set(moduleID, port)

	// 5. 网关：真实 handler + 真实 token。
	gw := httptest.NewServer(http.HandlerFunc(st.handleModuleEvent))
	defer gw.Close()
	payload := map[string]any{"instance": "msg:g1", "text": "群里问你今晚有空吗", "actor": "user", "intent": "chat"}
	raw, _ := json.Marshal(payload)
	req, _ := http.NewRequest(http.MethodPost, gw.URL, bytes.NewReader(raw))
	req.Header.Set(moduleGatewayHeader, ModuleToken())
	req.Header.Set("X-Bab-Module", moduleID)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("事件上行应 200，实际 %d", resp.StatusCode)
	}

	// 6. 等聚合窗口 + 假内核 + 两次 run。
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mMu.Lock()
		n := len(runs)
		mMu.Unlock()
		if n >= 2 {
			break
		}
		time.Sleep(40 * time.Millisecond)
	}

	kMu.Lock()
	kb := kernelBody
	kMu.Unlock()
	if kb.Instance != "msg:g1" || len(kb.Events) != 1 {
		t.Fatalf("内核收到的批次不对：%+v", kb)
	}

	mMu.Lock()
	got := append([]map[string]any(nil), runs...)
	mMu.Unlock()
	if len(got) != 2 || got[0]["action"] != "join" || got[1]["reply"] != "好，我去看看。" {
		t.Fatalf("模组收到的调用不对：%+v", got)
	}

	// 7. 动作带回的注册建议应落成待审批实例。
	rawFn, err := os.ReadFile(st.functionsPath(moduleID))
	if err != nil {
		t.Fatal(err)
	}
	var fn functionFile
	if err := json.Unmarshal(rawFn, &fn); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, inst := range fn.Instances {
		if inst.ID == "msg:9" && inst.Status == "pending" {
			found = true
		}
	}
	if !found {
		t.Fatalf("动作建议的 msg:9 没落成待审批：%+v", fn.Instances)
	}
}
