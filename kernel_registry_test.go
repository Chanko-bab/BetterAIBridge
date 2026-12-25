package main

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestKernelRegistryLifecycle(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			w.WriteHeader(http.StatusOK)
			return
		}
		http.NotFound(w, r)
	}))
	if err := st.RegisterKernel("a", srv.URL+"/"); err != nil {
		t.Fatalf("登记内核：%v", err)
	}
	if got := st.liveKernelURL("a"); got != srv.URL {
		t.Fatalf("活内核地址 = %q，想要 %q", got, srv.URL)
	}
	if err := st.RegisterKernel("a", "http://example.com:80"); err == nil {
		t.Fatal("非 loopback 地址不能登记")
	}
	if err := st.RegisterKernel("../a", srv.URL); err == nil {
		t.Fatal("非法 slug 不能登记")
	}

	// 不是当前进程写的记录，延迟退出时不能删掉。
	other := kernelRecord{Slug: "b", URL: srv.URL, PID: os.Getpid() + 999999, Started: time.Now().Format(time.RFC3339)}
	raw, _ := json.Marshal(other)
	if err := os.WriteFile(st.kernelRecordPath("b"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	st.UnregisterKernel("b")
	if _, err := os.Stat(st.kernelRecordPath("b")); err != nil {
		t.Fatalf("别进程的记录被误删：%v", err)
	}

	st.UnregisterKernel("a")
	if got := st.liveKernelURL("a"); got != "" {
		t.Fatalf("注销后仍可达：%q", got)
	}
	// 登记可重复覆盖（进程重开/单测复用）。
	if err := st.RegisterKernel("a", srv.URL); err != nil {
		t.Fatalf("再登记：%v", err)
	}
	srv.Close()
	if got := st.liveKernelURL("a"); got != "" {
		t.Fatalf("健康检查失败后不应算在线：%q", got)
	}
}

func TestListModulesCarriesRunningPort(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	writeFunctionModule(t, st.modulesRoot(), "view-port", "auto")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			w.WriteHeader(http.StatusOK)
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	port := srv.Listener.Addr().(*net.TCPAddr).Port
	rec := moduleRunning{PID: os.Getpid(), Started: time.Now().Format(time.RFC3339), Port: port}
	raw, _ := json.Marshal(rec)
	if err := os.MkdirAll(filepath.Dir(st.moduleRunningPath("view-port")), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(st.moduleRunningPath("view-port"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	views, err := st.ListModules()
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range views {
		if v.ID != "view-port" {
			continue
		}
		if !v.Running || v.PID != os.Getpid() || v.Port != port {
			t.Fatalf("运行视图没带实际端口：running=%v pid=%d port=%d，想要 port=%d", v.Running, v.PID, v.Port, port)
		}
		return
	}
	t.Fatal("没有找到 view-port 模组")
}
