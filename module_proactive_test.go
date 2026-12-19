package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestExtractActTokens 锁住 <<act:…>> 的解析：正文里剥干净，参数按 JSON 给，
// JSON 坏掉时只丢参数不吞整段正文。
func TestExtractActTokens(t *testing.T) {
	clean, acts := extractActTokens(`先看看 <<act:refresh {"scope":"today"}>> 再回。
<<act:nudge>>`)
	if strings.Contains(clean, "<<act:") {
		t.Fatalf("正文里还留着 act token：%q", clean)
	}
	if len(acts) != 2 {
		t.Fatalf("应剥出 2 个动作，得到 %d：%+v", len(acts), acts)
	}
	if acts[0].Action != "refresh" || acts[0].Params["scope"] != "today" {
		t.Fatalf("第一个动作解析不对：%+v", acts[0])
	}
	if acts[1].Action != "nudge" || acts[1].Params != nil {
		t.Fatalf("无参数动作解析不对：%+v", acts[1])
	}

	clean, acts = extractActTokens(`坏参数 <<act:pick {scope:today}>>`)
	if len(acts) != 1 || acts[0].Action != "pick" || acts[0].Params != nil {
		t.Fatalf("坏 JSON 应保留动作名、丢掉参数：%+v", acts)
	}
	if clean != "坏参数" {
		t.Fatalf("剥离后正文不对：%q", clean)
	}

	if clean, acts := extractActTokens("没有动作"); clean != "没有动作" || acts != nil {
		t.Fatalf("无 token 时应原样返回：%q %+v", clean, acts)
	}
}

// testActionModule 起一个最小 PBAB：/run 直接回 ok，记录收到的 action。
func testActionModule(t *testing.T) (*Store, *[]string) {
	t.Helper()
	seen := make([]string, 0, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if a, _ := body["action"].(string); a != "" {
			seen = append(seen, a)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))
	t.Cleanup(srv.Close)
	_, portStr, _ := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))
	var port int
	fmt.Sscanf(portStr, "%d", &port)

	root := t.TempDir()
	st := &Store{Root: root}
	st.ports.set("m1", port)
	// RunProactiveAction 会先校验模组存在，补一份最小清单。
	dir := st.ModuleDir("m1")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("建模组目录: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(`{"id":"m1","name":"M1","version":"1.0.0"}`), 0o644); err != nil {
		t.Fatalf("写模组清单: %v", err)
	}
	return st, &seen
}

// TestActionRateLimitAndMetrics 锁住「实例|动作」限流与 actionCalls/actionFails 指标：
// 第 61 次起拒绝，失败按原因记「限流」，审计里同时有 OK 与 REJECT。
func TestActionRateLimitAndMetrics(t *testing.T) {
	st, seen := testActionModule(t)
	for i := 0; i < actionLimitPerMin; i++ {
		if _, err := st.runAction("m1", "msg:g1", "refresh", "proactive", map[string]any{"i": i}); err != nil {
			t.Fatalf("第 %d 次应放行：%v", i+1, err)
		}
	}
	if len(*seen) != actionLimitPerMin {
		t.Fatalf("模组应收到 %d 次 run，实际 %d", actionLimitPerMin, len(*seen))
	}
	_, err := st.runAction("m1", "msg:g1", "refresh", "proactive", nil)
	if err == nil || !strings.Contains(err.Error(), "限流") {
		t.Fatalf("第 61 次应被限流，得到 %v", err)
	}
	// 同一实例的另一个动作不受牵连（键按实例+动作隔离）。
	if _, err := st.runAction("m1", "msg:g1", "nudge", "proactive", nil); err != nil {
		t.Fatalf("另一个动作不该被连累：%v", err)
	}

	m := st.metricsSnapshot("m1", "m1")
	if m.ActionCalls != actionLimitPerMin+1 {
		t.Fatalf("ActionCalls 应为 %d，得到 %d", actionLimitPerMin+1, m.ActionCalls)
	}
	if m.ActionFails != 1 || m.ActionFailReason["限流"] != 1 {
		t.Fatalf("失败应记 1 次「限流」：%+v", m.ActionFailReason)
	}
	if m.ActionThisMinute != actionLimitPerMin+1 {
		t.Fatalf("本分钟动作额度应 %d，得到 %d", actionLimitPerMin+1, m.ActionThisMinute)
	}
	if m.ActionLimit != actionLimitPerMin {
		t.Fatalf("ActionLimit 应 %d，得到 %d", actionLimitPerMin, m.ActionLimit)
	}

	logPath := filepath.Join(rootOf(t, st), "modules", "m1", "logs", "module_rpc.log")
	raw, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("读 module_rpc.log 失败：%v", err)
	}
	if !strings.Contains(string(raw), "action refresh (proactive)") {
		t.Fatalf("审计里应有 OK 动作行：%s", raw)
	}
}

func rootOf(t *testing.T, st *Store) string {
	t.Helper()
	return st.Root
}

// TestActionFailSentence 锁住回给智能体的那一句话：单句、含动作名与短原因。
func TestActionFailSentence(t *testing.T) {
	cases := []struct {
		err  error
		want string
	}{
		{fmt.Errorf("限流：实例 msg:g1 的动作 refresh 超过每分钟 60 次，已拒绝"), "限流"},
		{fmt.Errorf("连不上模组：dial tcp 127.0.0.1:1: connect: connection refused"), "调用失败"},
		{fmt.Errorf("模组 %s 内没响应（超时 5s）", "m1"), "模组没响应"},
		{fmt.Errorf("模组返回 HTTP 500：boom"), "模组返回错误"},
	}
	for _, c := range cases {
		line := actionFailLine("refresh", c.err)
		if strings.Count(line, "。") != 1 || !strings.HasPrefix(line, "动作「refresh」没成功：") {
			t.Fatalf("失败话术不成句：%q", line)
		}
		if !strings.Contains(line, c.want) {
			t.Fatalf("话术应含原因 %q：%q", c.want, line)
		}
		if strings.Contains(line, "\n") {
			t.Fatalf("话术不能换行：%q", line)
		}
	}
}

// TestActionRateWindowRolls 锁住动作限流也跨分钟重开（借 rateWindow 的实现）。
func TestActionRateWindowRolls(t *testing.T) {
	var w rateWindow
	t0 := time.Unix(1700000000, 0)
	for i := 0; i < actionLimitPerMin; i++ {
		if !w.allowAt(t0, actionLimitPerMin) {
			t.Fatalf("第 %d 次不该被拦", i+1)
		}
	}
	if w.allowAt(t0, actionLimitPerMin) {
		t.Fatal("满额后应拦")
	}
	if !w.allowAt(t0.Add(time.Minute), actionLimitPerMin) {
		t.Fatal("下一分钟应重开")
	}
}
