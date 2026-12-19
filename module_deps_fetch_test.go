package main

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func depFixture(t *testing.T, srv *httptest.Server, body string, size int64) *ModuleDep {
	t.Helper()
	sum := sha256.Sum256([]byte(body))
	return &ModuleDep{
		Source: "voice",
		URLs:   []string{srv.URL + "/payload"},
		SHA256: hex.EncodeToString(sum[:]),
		Size:   size,
	}
}

// TestFetchDepDownloadsAndCaches 首次下载落盘，第二次直接命中缓存（不再请求）。
func TestFetchDepDownloadsAndCaches(t *testing.T) {
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		_, _ = w.Write([]byte("hello-dep"))
	}))
	defer srv.Close()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dep := depFixture(t, srv, "hello-dep", 9)
	path, err := st.FetchDep(dep)
	if err != nil {
		t.Fatalf("FetchDep: %v", err)
	}
	if hits != 1 {
		t.Errorf("hits = %d, want 1", hits)
	}
	if !strings.HasSuffix(filepath.ToSlash(path), "/payload") {
		t.Errorf("path = %q, want .../payload", path)
	}
	if st.depCacheDir(dep.SHA256) != filepath.Dir(path) {
		t.Errorf("cache dir mismatch: %q", st.depCacheDir(dep.SHA256))
	}
	body, err := os.ReadFile(path)
	if err != nil || string(body) != "hello-dep" {
		t.Fatalf("payload = %q err=%v", body, err)
	}
	if _, err := st.FetchDep(dep); err != nil {
		t.Fatalf("second FetchDep: %v", err)
	}
	if hits != 1 {
		t.Errorf("cache miss: hits = %d", hits)
	}
}

// TestFetchDepRejectsWrongSHA 校验失败不落盘，并提示手动放置目录。
func TestFetchDepRejectsWrongSHA(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("corrupted"))
	}))
	defer srv.Close()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dep := depFixture(t, srv, "expected", 0) // sha 与响应内容不符
	_, err = st.FetchDep(dep)
	if err == nil {
		t.Fatal("want error for sha mismatch")
	}
	if !strings.Contains(err.Error(), "sha256 不符") {
		t.Fatalf("err = %v", err)
	}
	if !strings.Contains(err.Error(), "可手动把文件") {
		t.Fatalf("err missing offline hint: %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(st.depCacheDir(dep.SHA256), "payload")); !os.IsNotExist(statErr) {
		t.Fatal("corrupt payload must not be kept")
	}
}

// TestFetchDepFallsBackToSecondURL 第一个地址 404 时用第二个。
func TestFetchDepFallsBackToSecondURL(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/missing" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte("ok"))
	}))
	defer srv.Close()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dep := depFixture(t, srv, "ok", 2)
	dep.URLs = []string{srv.URL + "/missing", srv.URL + "/payload"}
	if _, err := st.FetchDep(dep); err != nil {
		t.Fatalf("FetchDep: %v", err)
	}
}

// TestFetchDepSizeMismatch 声明大小不符要报错。
func TestFetchDepSizeMismatch(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("12345"))
	}))
	defer srv.Close()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dep := depFixture(t, srv, "12345", 99)
	if _, err := st.FetchDep(dep); err == nil || !strings.Contains(err.Error(), "大小") {
		t.Fatalf("err = %v, want size mismatch", err)
	}
}
