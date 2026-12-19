package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// 进程重启后模组还在跑（独占/服务模组）：端口要从 module_running 记录里接回来，
// 否则 health / 测试调用会报“模组没声明 port，也没有正在运行的端口”。
func TestAdoptRunningPortAfterRestart(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(moduleGatewayHeader) != ModuleToken() {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	port, _ := strconv.Atoi(srv.URL[len("http://127.0.0.1:"):])

	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	rec := moduleRunning{PID: os.Getpid(), Agent: "a", Started: "2026-12-12T00:00:00+08:00", Port: port}
	b, err := json.Marshal(rec)
	if err != nil {
		t.Fatal(err)
	}
	path := st.moduleRunningPath("m1")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}

	got, err := st.moduleBaseURL("m1")
	if err != nil {
		t.Fatalf("moduleBaseURL: %v", err)
	}
	if want := "http://127.0.0.1:" + strconv.Itoa(port); got != want {
		t.Fatalf("address = %q, want %q", got, want)
	}
}

// 升级前的旧记录没有 port 字段：保持原来的报错，不猜端口。
func TestLegacyRecordWithoutPortStillErrors(t *testing.T) {
	dir := t.TempDir()
	st := &Store{Root: dir}
	path := filepath.Join(dir, "module_running", "m2.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(moduleRunning{PID: os.Getpid(), Agent: "a"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.moduleBaseURL("m2"); err == nil {
		t.Fatal("expected error when record has no port")
	}
}

// 进程重启后 token 要沿用同一个：还在跑的模组只认启动时下发的那个。
func TestModuleTokenPersistsAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "module_token")
	first := readOrCreateModuleToken(path)
	if first == "" || first == "dev-token" {
		t.Fatalf("token = %q", first)
	}
	if second := readOrCreateModuleToken(path); second != first {
		t.Fatalf("token changed across restart: %q != %q", second, first)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(b) != first {
		t.Fatalf("file content = %q, want %q", b, first)
	}
}
