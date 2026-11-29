package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func testFileServer(t *testing.T, path string, data []byte) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != path {
			http.NotFound(w, r)
			return
		}
		http.ServeContent(w, r, filepath.Base(path), time.Now(), bytes.NewReader(data))
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func makeTestZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestRunPackInstallExtractsAndMarks(t *testing.T) {
	root := t.TempDir()
	zipBytes := makeTestZip(t, map[string]string{
		"piper/piper.exe":        "fake exe",
		"piper/espeak-ng-data/x": "data",
	})
	sum := sha256.Sum256(zipBytes)
	srv := testFileServer(t, "/bundle.zip", zipBytes)

	spec := PackSpec{
		ID: "test-pack", Kind: "tts", Name: "测试包", Version: "1",
		Files: []PackFile{{Name: "bundle.zip", URL: srv + "/bundle.zip", Bytes: int64(len(zipBytes)), SHA256: hex.EncodeToString(sum[:]), Extract: true}},
	}
	if err := runPackInstall(context.Background(), root, spec); err != nil {
		t.Fatalf("install: %v", err)
	}
	if !packInstalled(root, "test-pack") {
		t.Fatal("pack.json missing after install")
	}
	if got := findPackFile(root, "test-pack", "piper.exe"); got == "" {
		t.Fatal("piper.exe not found after extract")
	}
	if _, err := os.Stat(filepath.Join(root, "packs", "test-pack", "pack.json")); err != nil {
		t.Fatal(err)
	}
	// 删除
	svc := &AppService{store: &Store{Root: root}}
	if _, err := svc.RemovePack("test-pack"); err != nil {
		t.Fatal(err)
	}
	if packInstalled(root, "test-pack") {
		t.Fatal("still installed after remove")
	}
}

func TestRunPackInstallRejectsBadHash(t *testing.T) {
	root := t.TempDir()
	zipBytes := makeTestZip(t, map[string]string{"a.txt": "x"})
	srv := testFileServer(t, "/b.zip", zipBytes)
	spec := PackSpec{ID: "bad-hash", Version: "1", Files: []PackFile{{
		Name: "b.zip", URL: srv + "/b.zip", Bytes: int64(len(zipBytes)), SHA256: "deadbeef", Extract: true,
	}}}
	err := runPackInstall(context.Background(), root, spec)
	if err == nil {
		t.Fatal("expected checksum error")
	}
	if packInstalled(root, "bad-hash") {
		t.Fatal("pack must not be installed on checksum failure")
	}
}

func TestUnzipPackRejectsTraversal(t *testing.T) {
	root := t.TempDir()
	zipBytes := makeTestZip(t, map[string]string{"../escape.txt": "bad"})
	src := filepath.Join(root, "evil.zip")
	if err := os.WriteFile(src, zipBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(root, "out")
	if err := os.MkdirAll(dst, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := unzipPack(src, dst); err == nil {
		t.Fatal("expected traversal error")
	}
	if _, err := os.Stat(filepath.Join(root, "escape.txt")); err == nil {
		t.Fatal("file escaped the target dir")
	}
}

func TestPacksListAndUnknownPack(t *testing.T) {
	root := t.TempDir()
	packsSetRoot(root)
	svc := &AppService{store: &Store{Root: root}}
	list := svc.Packs()
	if len(list) == 0 {
		t.Fatal("embedded catalog is empty")
	}
	if _, err := svc.StartPack("no-such-pack"); err == nil {
		t.Fatal("expected error for unknown pack")
	}
	if _, err := svc.RemovePack("no-such-pack"); err != nil {
		t.Fatalf("remove unknown pack should be harmless: %v", err)
	}
}
