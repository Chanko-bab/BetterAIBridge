package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func writeRunningRecord(t *testing.T, st *Store, id string, pid, port int) {
	t.Helper()
	path := st.moduleRunningPath(id)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"pid":` + strconv.Itoa(pid) + `,"agent":"a","started":"2026-12-12T20:00:00+08:00","port":` + strconv.Itoa(port) + `}`
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestRecoveryAdoptsReachableModule(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" || r.Header.Get(moduleGatewayHeader) != ModuleToken() {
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
	writeRunningRecord(t, st, "rec-ok", os.Getpid(), port)
	pid, ok := st.moduleRunningPID("rec-ok")
	if !ok || pid != os.Getpid() {
		t.Fatalf("应收养：ok=%v pid=%d", ok, pid)
	}
	if st.ports.get("rec-ok") != port {
		t.Fatalf("端口应接回：%d", st.ports.get("rec-ok"))
	}
	if _, err := os.Stat(st.moduleRunningPath("rec-ok")); err != nil {
		t.Fatal("收养后记录应保留")
	}
}

func TestRecoveryClearsUnreachableModule(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized) // 活着但 token 不对 = 不可用
	}))
	url := srv.URL
	port, _ := strconv.Atoi(url[len("http://127.0.0.1:"):])
	srv.Close() // 端口关掉，模拟半启动/卡死

	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeRunningRecord(t, st, "rec-dead", os.Getpid(), port)
	if pid, ok := st.moduleRunningPID("rec-dead"); ok {
		t.Fatalf("端口不可达不应算运行：%d", pid)
	}
	if _, err := os.Stat(st.moduleRunningPath("rec-dead")); !os.IsNotExist(err) {
		t.Fatal("不可达的记录应被清理")
	}
	if st.ports.get("rec-dead") != 0 {
		t.Fatal("不应接回端口")
	}
}

func TestRecoveryUnauthorizedIsUnreachable(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	port, _ := strconv.Atoi(srv.URL[len("http://127.0.0.1:"):])

	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeRunningRecord(t, st, "rec-401", os.Getpid(), port)
	if _, ok := st.moduleRunningPID("rec-401"); ok {
		t.Fatal("401 不应算运行")
	}
}

func TestRecoveryDeadPidRecordRemoved(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeRunningRecord(t, st, "rec-pid", 999999, 0)
	if _, ok := st.moduleRunningPID("rec-pid"); ok {
		t.Fatal("死 pid 不应算运行")
	}
	if _, err := os.Stat(st.moduleRunningPath("rec-pid")); !os.IsNotExist(err) {
		t.Fatal("死 pid 的记录应被清理")
	}
}
