package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 门模组调自己占的门会递归（被网关转发回自己），v1 必须直接拒绝。
func TestCallGateRejectsSelfCall(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	dir := writeGateModule(t, src, "gate-tts-demo", []string{"tts"}, "unbound")
	if _, err := st.InstallModule(dir, false); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("gate-tts-demo", true, ""); err != nil {
		t.Fatal(err)
	}
	// 门只有在“占有人还在跑”时才算新门；这里用测试进程自己当占有人。
	raw, err := json.Marshal(moduleRunning{PID: os.Getpid(), Agent: "agent-1", Started: "2026-12-13T00:00:00+08:00"})
	if err != nil {
		t.Fatal(err)
	}
	runPath := st.moduleRunningPath("gate-tts-demo")
	if err := os.MkdirAll(filepath.Dir(runPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(runPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st}
	if _, err := svc.CallGateFrom("gate-tts-demo", "tts", map[string]any{"agent": "a1", "text": "hi"}); err == nil ||
		!strings.Contains(err.Error(), "不能调用自己声明的门") {
		t.Fatalf("自调用应被拒绝，实际 err=%v", err)
	}
	// 别的调用方不该被这条规则误伤：它会被转发给门模组，这里只验证错误不是自调用。
	if _, err := svc.CallGateFrom("other-module", "tts", map[string]any{"agent": "a1", "text": "hi"}); err != nil &&
		strings.Contains(err.Error(), "不能调用自己声明的门") {
		t.Fatalf("别的模组调门不该被判自调用：%v", err)
	}
}
