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

// P7 B1：permissions.memory / emotion 真正进入 MemoryWorthy 与情绪判定。
// 权限关：事件仍进 hub（可见），不进记忆、不动情绪，指标按原因记 skip。
// 权限开：记忆写入、情绪增长，指标记 write/bump。

func TestPermissionMemoryEmotion(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	agentDir := filepath.Join(root, "agents", "agent-x")
	if err := os.MkdirAll(agentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	emo, err := NewEmotionEngine(agentDir, "")
	if err != nil {
		t.Fatal(err)
	}
	k := &Kernel{
		agentDir: agentDir,
		agent:    Agent{Slug: "agent-x", Name: "库蓉"},
		hub:      NewHub(agentDir),
		mem:      NewMemStore(agentDir),
		emotion:  emo,
	}
	kernelSrv := httptest.NewServer(http.HandlerFunc(k.handleModuleEvent))
	defer kernelSrv.Close()
	st.SetKernelURL(kernelSrv.URL)

	post := func(text string) map[string]any {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{
			"instance": "msg:g1", "actor": "user", "intent": "消息", "text": text,
		})
		req := httptest.NewRequest(http.MethodPost, "/v1/modules/event", bytes.NewReader(raw))
		req.Header.Set(moduleGatewayHeader, ModuleToken())
		req.Header.Set(moduleHeader, "evt")
		rec := httptest.NewRecorder()
		st.handleModuleEvent(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("事件应写入成功：%d %s", rec.Code, rec.Body.String())
		}
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out
	}

	hubPath := filepath.Join(agentDir, "entity", "state", "message_hub.jsonl")
	countHub := func() int {
		raw, err := os.ReadFile(hubPath)
		if err != nil {
			return 0
		}
		return len(strings.Split(strings.TrimSpace(string(raw)), "\n"))
	}
	containsMem := func(text string) bool {
		for _, e := range k.hub.Recent(20) {
			if e.Memory == MemoryWrite && strings.Contains(e.Text, text) {
				return true
			}
		}
		return false
	}
	emotionValues := func() string {
		b, _ := json.Marshal(emo.StateView()["values"])
		return string(b)
	}

	// 1) 权限全关（seedEventModule 只开了 context）。
	beforeHub := countHub()
	beforeEmo := emotionValues()
	out := post("谢谢你，今天辛苦了")
	if out["memory"] != false || out["emotion"] != false {
		t.Fatalf("权限关时内核应回报 false：%v", out)
	}
	if countHub() != beforeHub+1 {
		t.Fatalf("权限关也要进 hub（可见）：%d -> %d", beforeHub, countHub())
	}
	if containsMem("谢谢你") {
		t.Fatal("权限关不应写记忆")
	}
	if emotionValues() != beforeEmo {
		t.Fatal("权限关不应动情绪")
	}
	v := st.metricBook().snapshot("evt", "演示")
	if v.MemWrites != 0 || v.MemSkips != 1 || v.MemSkipByReason["权限未开"] != 1 {
		t.Fatalf("记忆指标不对：%+v", v)
	}
	if v.EmotionSkips != 1 || v.EmotionSkipByReason["权限未开"] != 1 || v.EmotionBumps != 0 {
		t.Fatalf("情绪指标不对：%+v", v)
	}

	// 2) 开权限后同一条事件：记忆写入、情绪变化。
	if err := st.SetFunctionPermission("evt", "msg:g1", "memory", true); err != nil {
		t.Fatal(err)
	}
	if err := st.SetFunctionPermission("evt", "msg:g1", "emotion", true); err != nil {
		t.Fatal(err)
	}
	out = post("谢谢你，今天辛苦了")
	if out["memory"] != true || out["emotion"] != true {
		t.Fatalf("权限开时内核应回报 true：%v", out)
	}
	if !containsMem("谢谢你") {
		t.Fatal("权限开应写记忆")
	}
	if emotionValues() == beforeEmo {
		t.Fatal("权限开应让情绪值变化")
	}
	v = st.metricBook().snapshot("evt", "演示")
	if v.MemWrites != 1 || v.MemSkips != 1 {
		t.Fatalf("记忆指标应累计：%+v", v)
	}
	if v.EmotionBumps != 1 || v.EmotionSkips != 1 {
		t.Fatalf("情绪指标应累计：%+v", v)
	}
	if v.MemSkipByReason["权限未开"] != 1 || v.EmotionSkipByReason["权限未开"] != 1 {
		t.Fatalf("原因应保留：%+v", v)
	}
}
