package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// P6-T1：指标口径。这些测试先写死公式，实现按同一口径填数。

func TestMetricSnapshotRates(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	book := st.metricBook()
	for i := 0; i < 4; i++ {
		book.event("m")
	}
	book.reject("m", "权限关")
	for i := 0; i < 3; i++ {
		book.eligible("m")
	}
	book.batch("m")
	book.reply("m", 2, 2, 800*time.Millisecond, nil)
	book.reply("m", 1, 2, 200*time.Millisecond, nil)
	book.reply("m", 0, 2, 0, errors.New("boom"))

	v := book.snapshot("m", "演示")
	if v.Events != 4 || v.Rejected != 1 || v.Eligible != 3 {
		t.Fatalf("counters: %+v", v)
	}
	if v.RejectRate != 0.25 {
		t.Fatalf("reject rate = %v", v.RejectRate)
	}
	if v.Refs != 3 || v.HitRate != 1 {
		t.Fatalf("hit rate = %v (refs %d)", v.HitRate, v.Refs)
	}
	if v.Replies != 2 || v.RefComplete != 1 || v.RefCompleteRate != 0.5 {
		t.Fatalf("completeness: %+v", v)
	}
	if v.AvgReplyMs != 500 {
		t.Fatalf("avg latency = %d", v.AvgReplyMs)
	}
	if v.ReplyFails != 1 || v.LastError != "boom" {
		t.Fatalf("failure not recorded: %+v", v)
	}
}

func TestMetricSnapshotZeroSafe(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	v := st.metricBook().snapshot("none", "无")
	if v.HitRate != 0 || v.RefCompleteRate != 0 || v.RejectRate != 0 || v.AvgReplyMs != 0 {
		t.Fatalf("zero counters must not divide by zero: %+v", v)
	}
}

// TestMetricWiringEventGateway 确认网关把「收到 / 拒绝」都记进指标。
func TestMetricWiringEventGateway(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	agentDir := filepath.Join(root, "agents", "agent-x")
	if err := os.MkdirAll(agentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	k := &Kernel{agentDir: agentDir, agent: Agent{Slug: "agent-x", Name: "库蓉"}, hub: NewHub(agentDir), mem: NewMemStore(agentDir)}
	srv := httptest.NewServer(http.HandlerFunc(k.handleModuleEvent))
	defer srv.Close()
	st.SetKernelURL(srv.URL)

	post := func(text string) int {
		raw, _ := json.Marshal(map[string]any{"instance": "msg:g1", "actor": "user", "text": text})
		req := httptest.NewRequest(http.MethodPost, "/v1/modules/event", bytes.NewReader(raw))
		req.Header.Set(moduleGatewayHeader, ModuleToken())
		req.Header.Set(moduleHeader, "evt")
		rec := httptest.NewRecorder()
		st.handleModuleEvent(rec, req)
		return rec.Code
	}
	if code := post("第一条"); code != http.StatusOK {
		t.Fatalf("accept failed: %d", code)
	}
	_ = st.SetFunctionPermission("evt", "msg:g1", "context", false)
	if code := post("第二条"); code != http.StatusForbidden {
		t.Fatalf("reject failed: %d", code)
	}
	v := st.metricBook().snapshot("evt", "演示")
	if v.Events != 2 || v.Rejected != 1 || v.Eligible != 1 {
		t.Fatalf("event metrics: %+v", v)
	}
}

// TestMetricReplyCompleteness 用假内核返回 refs 计数，确认完整率按「引用数==批大小」算。
func TestMetricReplyCompleteness(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	installFunctionModule(t, st, "auto")
	kernelSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/modules/reply" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ok":true,"reply":"收到","id":"evt-1","refs":1}`)
	}))
	defer kernelSrv.Close()
	st.SetKernelURL(kernelSrv.URL)

	b := &aggBatch{key: aggKey{Module: "fpm", Instance: "msg:12345"}, project: "演示 PBAB", function: "msg", firstAt: time.Now().Add(-900 * time.Millisecond)}
	events := []aggEvent{{ID: "evt-1", Actor: ActorUser, Text: "a"}, {ID: "evt-2", Actor: ActorUser, Text: "b"}}
	st.replyToBatch(b, events)

	v := st.metricBook().snapshot("fpm", "演示 PBAB")
	if v.Replies != 1 || v.Refs != 1 || v.RefComplete != 0 || v.RefCompleteRate != 0 {
		t.Fatalf("incomplete reply should not count as complete: %+v", v)
	}
	if v.AvgReplyMs < 800 {
		t.Fatalf("latency should come from batch.firstAt: %d", v.AvgReplyMs)
	}
}

// TestModuleReplyResponseHasRefs 确认内核回复响应带回引用条数（供完整率用）。
func TestModuleReplyResponseHasRefs(t *testing.T) {
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"好的"}}]}`)
	}))
	defer llm.Close()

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
	raw, _ := json.Marshal(map[string]string{"api_key": "k", "base_url": llm.URL + "/v1", "model": "m"})
	if err := os.WriteFile(cfgPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)

	body, _ := json.Marshal(map[string]any{
		"project": "演示 PBAB", "function": "msg", "instance": "msg:1",
		"events": []map[string]any{{"id": "evt-1", "actor": "用户", "text": "在吗"}, {"id": "evt-2", "actor": "用户", "text": "人呢"}},
	})
	resp, err := http.Post(k.URL()+"/v1/modules/reply", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out struct {
		OK   bool `json:"ok"`
		Refs int  `json:"refs"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if !out.OK || out.Refs != 2 {
		t.Fatalf("reply response refs: %+v", out)
	}
}
