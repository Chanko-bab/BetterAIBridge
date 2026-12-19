package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestModuleAuditCounts 审计视图按行分类：ok / REJECT / 失败 / HTTP。
func TestModuleAuditCounts(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeFunctionModule(t, st.modulesRoot(), "aud", "auto")
	st.rpcLog("aud", "msg ok 12ms")
	st.rpcLog("aud", "event REJECT 限流")
	st.rpcLog("aud", "msg 失败 5s：连不上模组")
	st.rpcLog("aud", "detail HTTP 500 3ms：boom")
	st.rpcLog("aud", "event OK reply msg:1 id=abc refs=1")

	v, err := st.ModuleAudit("aud", 200)
	if err != nil {
		t.Fatal(err)
	}
	if !v.Exists || v.OK != 2 || v.Reject != 1 || v.Fails != 2 {
		t.Fatalf("audit counts: %+v", v)
	}
	if len(v.Lines) != 5 || !strings.Contains(v.Lines[0], "msg ok") {
		t.Fatalf("audit lines: %+v", v.Lines)
	}
}

// TestModuleAuditLimitKeepsTail 超过 limit 只留尾部，且头部算截断。
func TestModuleAuditLimitKeepsTail(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeFunctionModule(t, st.modulesRoot(), "aud", "auto")
	for i := 0; i < 10; i++ {
		st.rpcLog("aud", "msg ok 1ms")
	}
	v, err := st.ModuleAudit("aud", 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(v.Lines) != 3 || !v.Truncated {
		t.Fatalf("limit should keep 3 tail lines and mark truncated: %+v", v)
	}
	if v.OK != 3 {
		t.Fatalf("only visible lines are counted: %+v", v)
	}
}

// TestModuleAuditRotates 超过上限时旧内容进 .1，不再无限长。
func TestModuleAuditRotates(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "module_rpc.log")
	old := strings.Repeat("x", 64)
	for i := 0; i < 4; i++ {
		appendRotated(path, old+"\n", 100)
	}
	if _, err := os.Stat(path + ".1"); err != nil {
		t.Fatalf("rotated file missing: %v", err)
	}
	if st, err := os.Stat(path); err == nil && st.Size() > 100 {
		t.Fatalf("active log should stay small after rotation: %d", st.Size())
	}
	if st, err := os.Stat(path + ".1"); err != nil || st.Size() == 0 {
		t.Fatalf("rotated file should hold the old content: %v", err)
	}
}
