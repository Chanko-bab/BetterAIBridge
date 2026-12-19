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
	"time"
)

// TestRateWindowMinuteRollover 锁住窗口行为：同分钟到上限就拦，跨分钟自动重开。
func TestRateWindowMinuteRollover(t *testing.T) {
	var w rateWindow
	t0 := time.Unix(1700000000, 0)
	for i := 0; i < 3; i++ {
		if !w.allowAt(t0, 3) {
			t.Fatalf("第 %d 次不该被拦", i+1)
		}
	}
	if w.allowAt(t0, 3) {
		t.Fatal("超过上限应被拦")
	}
	if got := w.countAt(t0); got != 3 {
		t.Fatalf("本分钟已用应 3，得到 %d", got)
	}
	if !w.allowAt(t0.Add(time.Minute), 3) {
		t.Fatal("下一分钟应重新放行")
	}
	if got := w.countAt(t0.Add(time.Minute)); got != 1 {
		t.Fatalf("下一分钟已用应 1，得到 %d", got)
	}
}

// seedKernelForEvents 起一个真内核（hub 落盘到 root/agents/agent-x），返回可关闭的 server。
func seedKernelForEvents(t *testing.T, st *Store, root string) *httptest.Server {
	t.Helper()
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
	srv := httptest.NewServer(http.HandlerFunc(k.handleModuleEvent))
	st.SetKernelURL(srv.URL)
	return srv
}

// TestEventRateLimitRejects 端到端：第 121 条事件拿 429，hub 不新增行，指标记一次拒绝。
func TestEventRateLimitRejects(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	srv := seedKernelForEvents(t, st, root)
	defer srv.Close()

	post := func() (int, map[string]any) {
		raw, _ := json.Marshal(map[string]any{"instance": "msg:g1", "actor": "user", "text": "限流测试"})
		req := httptest.NewRequest(http.MethodPost, "/v1/modules/event", bytes.NewReader(raw))
		req.Header.Set(moduleGatewayHeader, ModuleToken())
		req.Header.Set(moduleHeader, "evt")
		rec := httptest.NewRecorder()
		st.handleModuleEvent(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	for i := 0; i < eventLimitPerMin; i++ {
		if code, out := post(); code != http.StatusOK {
			t.Fatalf("第 %d 条应放行：%d %v", i+1, code, out)
		}
	}
	hubPath := filepath.Join(root, "agents", "agent-x", "entity", "state", "message_hub.jsonl")
	before, _ := os.ReadFile(hubPath)
	code, out := post()
	if code != http.StatusTooManyRequests {
		t.Fatalf("超限应 429，得到 %d %v", code, out)
	}
	after, _ := os.ReadFile(hubPath)
	if strings.Count(string(after), "\n") != strings.Count(string(before), "\n") {
		t.Fatal("被限流的事件不应写 hub")
	}
	if rejected := st.metricBook().snapshot("evt", "").Rejected; rejected == 0 {
		t.Fatal("限流应计入拒绝指标")
	}
	v := st.metricsSnapshot("evt", "演示")
	if v.EventLimit != eventLimitPerMin || v.RPCLimit != rpcLimitPerMin {
		t.Fatalf("指标应带上限额度：%+v", v)
	}
}

// TestModuleRPCLimitBlocks 锁住 RPC 限流：额度用完时不发请求，直接报中文错误。
func TestModuleRPCLimitBlocks(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	st.ports.set("evt", 1) // 不需要真监听：额度先耗尽，不会真的拨号。

	now := time.Now()
	for i := 0; i < rpcLimitPerMin; i++ {
		if !st.rpcRates.get("evt").allowAt(now, rpcLimitPerMin) {
			t.Fatalf("第 %d 次不该被拦", i+1)
		}
	}
	c := newModuleRPC(st, "evt")
	if _, err := c.call("detail", nil); err == nil || !strings.Contains(err.Error(), "限流") {
		t.Fatalf("超限应报限流：%v", err)
	}
	if fails := st.metricBook().snapshot("evt", "").RPCFails; fails == 0 {
		t.Fatal("被限流的 RPC 应计入失败指标")
	}
}
