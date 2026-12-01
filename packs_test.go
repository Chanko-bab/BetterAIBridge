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

func TestPackInstalledGlobalUsesRuntimeRoot(t *testing.T) {
	root := t.TempDir()
	packsSetRoot("")
	if packInstalledGlobal("piper-zh") {
		t.Fatal("empty root must report not installed")
	}
	dir := filepath.Join(root, "packs", "piper-zh")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "pack.json"), []byte(`{"id":"piper-zh"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	packsSetRoot(root)
	t.Cleanup(func() { packsSetRoot("") })
	if !packInstalledGlobal("piper-zh") {
		t.Fatal("installed pack must be visible once the data root is known")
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

// 数据根里的 catalog.json 覆盖内嵌目录；坏文件不能把下载器整体搞死。
func TestPacksCatalogOverride(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "packs"), 0o755); err != nil {
		t.Fatal(err)
	}
	custom := `{"version":2,"packs":[{"id":"mine","kind":"tts","name":"本地目录","version":"9",
		"files":[{"name":"a.bin","bytes":3,"sha256":"cc"}]}]}`
	if err := os.WriteFile(filepath.Join(root, "packs", "catalog.json"), []byte(custom), 0o644); err != nil {
		t.Fatal(err)
	}
	got := packsCatalogFor(root)
	if len(got) != 1 || got[0].ID != "mine" {
		t.Fatalf("override not used: %+v", got)
	}
	// 坏 JSON：回落到内嵌目录（至少要有 piper-zh）。
	if err := os.WriteFile(filepath.Join(root, "packs", "catalog.json"), []byte("{oops"), 0o644); err != nil {
		t.Fatal(err)
	}
	fallback := packsCatalogFor(root)
	if len(fallback) == 0 {
		t.Fatal("bad catalog must fall back to the embedded one")
	}
	// 没有覆盖文件时也是内嵌目录。
	_ = os.Remove(filepath.Join(root, "packs", "catalog.json"))
	if len(packsCatalogFor(root)) == 0 {
		t.Fatal("embedded catalog missing")
	}
}

func writeImportCatalog(t *testing.T, root string, sha string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, "packs"), 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"version":2,"packs":[{"id":"imp","kind":"tts","name":"导入测试","version":"1",
		"required":["piper.exe","voices/x.onnx"],
		"files":[{"name":"voices/x.onnx","bytes":2,"sha256":"` + sha + `"}]}]}`
	if err := os.WriteFile(filepath.Join(root, "packs", "catalog.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// 用户把包解压到任意文件夹，导入后应当被当成已安装，并按目录里的哈希核对。
func TestImportPackFolder(t *testing.T) {
	root := t.TempDir()
	xsum := sha256.Sum256([]byte("xx"))
	writeImportCatalog(t, root, hex.EncodeToString(xsum[:]))

	src := t.TempDir()
	if err := os.MkdirAll(filepath.Join(src, "voices"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(src, "piper.exe"), []byte("exe"), 0o644)
	_ = os.WriteFile(filepath.Join(src, "voices", "x.onnx"), []byte("xx"), 0o644)

	svc := &AppService{store: &Store{Root: root}}
	res, err := svc.ImportPackFolder("imp", src)
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	if res["files"] == nil {
		t.Fatalf("expected file manifest, got %+v", res)
	}
	if !packInstalled(root, "imp") {
		t.Fatal("pack.json not written")
	}
	if got := findPackFile(root, "imp", "piper.exe"); got == "" {
		t.Fatal("piper.exe not copied")
	}
	m, err := readPackManifest(root, "imp")
	if err != nil || m.Source != "local-folder" || len(m.Files) == 0 {
		t.Fatalf("manifest wrong: %+v err=%v", m, err)
	}
	// 缺文件要拒绝，并且不留下半装目录。
	if _, err := svc.ImportPackFolder("imp", src); err == nil {
		t.Fatal("second import should refuse (already installed)")
	}
}

func TestImportPackFolderRejectsMismatchedHash(t *testing.T) {
	root := t.TempDir()
	writeImportCatalog(t, root, "deadbeef")
	src := t.TempDir()
	_ = os.MkdirAll(filepath.Join(src, "voices"), 0o755)
	_ = os.WriteFile(filepath.Join(src, "piper.exe"), []byte("exe"), 0o644)
	_ = os.WriteFile(filepath.Join(src, "voices", "x.onnx"), []byte("xx"), 0o644)

	svc := &AppService{store: &Store{Root: root}}
	if _, err := svc.ImportPackFolder("imp", src); err == nil {
		t.Fatal("expected hash mismatch")
	}
	if packInstalled(root, "imp") {
		t.Fatal("must not install on hash mismatch")
	}
}

func TestImportPackFolderMissingFiles(t *testing.T) {
	root := t.TempDir()
	writeImportCatalog(t, root, "")
	src := t.TempDir() // 空文件夹
	svc := &AppService{store: &Store{Root: root}}
	if _, err := svc.ImportPackFolder("imp", src); err == nil {
		t.Fatal("expected missing-file error")
	}
}

// 语音正在用离线包时禁止删除，避免删完引擎选择还停在 local。
func TestRemovePackBlockedWhenInUse(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "packs", "piper-zh")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "pack.json"), []byte(`{"id":"piper-zh"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	agentCfg := filepath.Join(root, "agents", "me", "entity", "config")
	if err := os.MkdirAll(agentCfg, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(agentCfg, "voice.json"), []byte(`{"enabled":true,"tts":{"engine":"local"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: &Store{Root: root}}
	if _, err := svc.RemovePack("piper-zh"); err == nil {
		t.Fatal("expected refusal while local voice is on")
	}
	if !packInstalled(root, "piper-zh") {
		t.Fatal("pack was removed anyway")
	}
	// 换回系统引擎后就能删。
	if err := os.WriteFile(filepath.Join(agentCfg, "voice.json"), []byte(`{"tts":{"engine":"system"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RemovePack("piper-zh"); err != nil {
		t.Fatalf("remove after switching engine: %v", err)
	}
}

// 第一个地址 404 时要自动换第二个地址，而不是直接失败。
func TestDownloadPackFileFallsBackToSecondURL(t *testing.T) {
	root := t.TempDir()
	body := []byte("hello")
	bad := testFileServer(t, "/missing", body)
	good := testFileServer(t, "/ok", body)
	part := filepath.Join(root, "f.part")
	dest := filepath.Join(root, "f")
	used, err := downloadPackFile(context.Background(), packsRT.http, []string{bad + "/nope", good + "/ok"}, part, dest, int64(len(body)), 0)
	if err != nil {
		t.Fatalf("download: %v", err)
	}
	if used != good+"/ok" {
		t.Fatalf("unexpected source: %s", used)
	}
	got, err := os.ReadFile(dest)
	if err != nil || string(got) != "hello" {
		t.Fatalf("content wrong: %q err=%v", got, err)
	}
}
