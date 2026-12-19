package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeDepsModule 写一个带 deps 声明的模组目录（entry 是 run.cmd）。
func writeDepsModule(t *testing.T, root, id string, deps []ModuleDep) string {
	t.Helper()
	dir := filepath.Join(root, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(map[string]any{
		"app": "0.7.0", "id": id, "name": id, "version": "0.1.0",
		"binding": map[string]string{"mode": "exclusive"},
		"entry":   "run.cmd",
		"deps":    deps,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "module.json"), body, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// serveZipPayload 起一个返回 zip 的本地服务，返回 dep 声明。
func serveZipPayload(t *testing.T, files map[string]string) (*httptest.Server, ModuleDep) {
	t.Helper()
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "voice.zip")
	writeZip(t, zipPath, files)
	body, err := os.ReadFile(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(body)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv, ModuleDep{
		Source: "voice",
		URLs:   []string{srv.URL + "/voice.zip"},
		SHA256: hex.EncodeToString(sum[:]),
		Size:   int64(len(body)),
		Target: "voice",
	}
}

// TestInstallModuleWithDeps 安装时下载并解包依赖，写 deps.json，模块目录就位。
func TestInstallModuleWithDeps(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	_, dep := serveZipPayload(t, map[string]string{"model/config.json": `{"v":1}`})
	src := writeDepsModule(t, t.TempDir(), "with-deps", []ModuleDep{dep})

	view, err := st.InstallModuleWith(src, false, "", nil)
	if err != nil {
		t.Fatalf("InstallModuleWith: %v", err)
	}
	if view.ID != "with-deps" {
		t.Errorf("view id = %q", view.ID)
	}
	modDir := st.ModuleDir("with-deps")
	if b, err := os.ReadFile(filepath.Join(modDir, "voice", "config.json")); err != nil || !strings.Contains(string(b), `"v":1`) {
		t.Fatalf("dep payload missing: %q err=%v", b, err)
	}
	var mf depsManifest
	raw, err := os.ReadFile(filepath.Join(modDir, "deps.json"))
	if err != nil {
		t.Fatalf("deps.json: %v", err)
	}
	if err := json.Unmarshal(raw, &mf); err != nil {
		t.Fatalf("deps.json 解析: %v", err)
	}
	if len(mf.Deps) != 1 || mf.Deps[0].Source != "voice" {
		t.Fatalf("deps.json = %+v", mf)
	}
	if _, err := os.Stat(mf.Deps[0].Payload); err != nil {
		t.Errorf("payload path %q: %v", mf.Deps[0].Payload, err)
	}
}

// TestInstallModuleWithDepsFailureLeavesNoModule sha 不符时模块目录不得出现。
func TestInstallModuleWithDepsFailureLeavesNoModule(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_, dep := serveZipPayload(t, map[string]string{"a.txt": "x"})
	dep.SHA256 = strings.Repeat("0", 64) // 故意错
	src := writeDepsModule(t, t.TempDir(), "bad-deps", []ModuleDep{dep})
	if _, err := st.InstallModuleWith(src, false, "", nil); err == nil {
		t.Fatal("want install error")
	}
	if _, err := os.Stat(st.ModuleDir("bad-deps")); !os.IsNotExist(err) {
		t.Fatal("failed install must not leave modules/<id>")
	}
}

// TestCheckModuleSourceShowsDepStatus 预检只读：未缓存 → download，缓存后 → cached。
func TestCheckModuleSourceShowsDepStatus(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_, dep := serveZipPayload(t, map[string]string{"a.txt": "x"})
	src := writeDepsModule(t, t.TempDir(), "check-deps", []ModuleDep{dep})

	check, err := st.CheckModuleSource(src)
	if err != nil {
		t.Fatalf("CheckModuleSource: %v", err)
	}
	if !check.OK {
		t.Fatalf("check not ok: %s", check.summary())
	}
	if len(check.Deps) != 1 || check.Deps[0].Status != "download" || check.Deps[0].Cached {
		t.Fatalf("deps = %+v", check.Deps)
	}
	if _, err := st.InstallModuleWith(src, false, "", nil); err != nil {
		t.Fatal(err)
	}
	check, err = st.CheckModuleSource(src)
	if err != nil {
		t.Fatal(err)
	}
	if len(check.Deps) != 1 || check.Deps[0].Status != "cached" || !check.Deps[0].Cached {
		t.Fatalf("deps after install = %+v", check.Deps)
	}
}

// TestCheckModuleSourceRejectsBadDeps 非法声明在预检阶段就是 issue，不进 modules/。
func TestCheckModuleSourceRejectsBadDeps(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := writeDepsModule(t, t.TempDir(), "bad-decl", []ModuleDep{{Source: "x", URLs: []string{"http://example.com/a.zip"}, SHA256: "nope"}})
	check, err := st.CheckModuleSource(src)
	if err != nil {
		t.Fatal(err)
	}
	if check.OK {
		t.Fatal("check should fail")
	}
	found := false
	for _, issue := range check.Issues {
		if issue.Field == "deps" {
			found = true
		}
	}
	if !found {
		t.Fatalf("issues = %+v", check.Issues)
	}
}

// 占位：fmt 用于错误消息断言时的格式化，防止将来删掉依赖。
var _ = fmt.Sprintf
