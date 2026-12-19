package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeModule builds a module directory under <root>/modules/<id>. The manifest
// is passed as raw JSON so tests can express broken shapes too.
func writeModule(t *testing.T, root, id, manifest string, files map[string]string) string {
	t.Helper()
	dir := filepath.Join(root, "modules", id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	for name, body := range files {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestCheckModuleDirAcceptsMinimalModule(t *testing.T) {
	root := t.TempDir()
	dir := writeModule(t, root, "hello", `{"app": "0.7.0", "id":"hello","name":"Hello","version":"0.1.0","entry":"run.cmd"}`, map[string]string{
		"run.cmd": "@echo off",
	})
	check := checkModuleDir(dir)
	if !check.OK {
		t.Fatalf("应当通过：%+v", check)
	}
	if check.ID != "hello" || check.Mode != "exclusive" {
		t.Fatalf("字段不对：%+v", check)
	}
	if check.Name != "Hello" || check.Version != "0.1.0" {
		t.Fatalf("名称/版本不对：%+v", check)
	}
}

func TestCheckModuleDirRejectsMissingEntry(t *testing.T) {
	root := t.TempDir()
	dir := writeModule(t, root, "broken", `{"app": "0.7.0", "id":"broken","name":"Broken","entry":"nope.exe"}`, nil)
	check := checkModuleDir(dir)
	if check.OK {
		t.Fatal("声明的入口不存在，应当失败")
	}
	if !strings.Contains(check.summary(), "找不到入口") {
		t.Fatalf("错误摘要不对：%s", check.summary())
	}
}

func TestCheckModuleDirAllowsMissingEntryWithWarning(t *testing.T) {
	root := t.TempDir()
	dir := writeModule(t, root, "data-only", `{"app": "0.7.0", "id":"data-only","name":"Data"}`, nil)
	check := checkModuleDir(dir)
	if !check.OK {
		t.Fatalf("没有 entry 只是警告：%+v", check)
	}
	if len(check.Warnings) == 0 {
		t.Fatal("应当有警告")
	}
}

func TestCheckModuleDirReportsBrokenBridgeAsWarning(t *testing.T) {
	root := t.TempDir()
	dir := writeModule(t, root, "bridge-bad", `{
		"app": "0.7.0", "id":"bridge-bad","name":"Bridge",
		"bridge":{"display_name":"桥","functions":[{"app": "0.7.0", "id":"f1","capabilities":["callable"],"defaultIntent":"call"}]}
	}`, nil)
	check := checkModuleDir(dir)
	if !check.OK {
		t.Fatalf("桥注册问题只是警告，不该拦住安装：%+v", check)
	}
	joined := strings.Join(check.Warnings, " | ")
	if !strings.Contains(joined, "project_id") {
		t.Fatalf("警告里应当提到 project_id：%s", joined)
	}
}

func TestInstallRejectsInvalidModule(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(t.TempDir(), "pack")
	if err := os.MkdirAll(src, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "module.json"), []byte(`{"app": "0.7.0", "id":"bad","name":"Bad","entry":"missing.exe"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModule(src, false); err == nil {
		t.Fatal("校验失败时不该安装")
	}
	if _, err := os.Stat(filepath.Join(root, "modules", "bad")); !os.IsNotExist(err) {
		t.Fatal("失败时不该留下目录")
	}
}

func TestUninstallRemovesDirAndBacksUpConfig(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	writeModule(t, root, "hello", `{"app": "0.7.0", "id":"hello","name":"Hello","version":"0.1.0"}`, map[string]string{
		"config.json": `{"token":"abc"}`,
		"data/x.txt":  "keep me out of the backup",
	})
	if err := st.saveBindings(map[string]ModuleBinding{"hello": {Agent: "xiaolan"}}); err != nil {
		t.Fatal(err)
	}

	res, err := st.UninstallModule("hello")
	if err != nil {
		t.Fatal(err)
	}
	if res.ID != "hello" || res.Name != "Hello" || res.Files != 2 {
		t.Fatalf("结果不对：%+v", res)
	}
	if _, err := os.Stat(filepath.Join(root, "modules", "hello")); !os.IsNotExist(err) {
		t.Fatal("目录应当被删除")
	}
	if _, err := os.Stat(filepath.Join(res.Backup, "config.json")); err != nil {
		t.Fatalf("配置应当备份：%v", err)
	}
	// 运行数据现在保留在备份目录里（卸载不丢 data/）。
	if _, err := os.Stat(filepath.Join(res.Backup, "data", "x.txt")); err != nil {
		t.Fatalf("data/ 应随备份保留：%v", err)
	}
	if res.DataDir == "" {
		t.Fatal("结果里应带保留后的 data 路径")
	}
	bindings := st.loadBindings()
	if _, ok := bindings["hello"]; ok {
		t.Fatal("绑定应当被清理")
	}
}

func TestUninstallUnknownModuleFails(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UninstallModule("nope"); err == nil {
		t.Fatal("不存在的模组应当报错")
	}
	if _, err := st.UninstallModule("../evil"); err == nil {
		t.Fatal("非法 id 应当报错")
	}
}

func TestCheckModuleSourceDoesNotInstall(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(t.TempDir(), "pack")
	if err := os.MkdirAll(src, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "module.json"), []byte(`{"app": "0.7.0", "id":"peek","name":"Peek"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	check, err := st.CheckModuleSource(src)
	if err != nil {
		t.Fatal(err)
	}
	if !check.OK || check.ID != "peek" {
		t.Fatalf("检查结果不对：%+v", check)
	}
	if _, err := os.Stat(filepath.Join(root, "modules", "peek")); !os.IsNotExist(err) {
		t.Fatal("只是检查，不该安装")
	}
}

func TestValidateInstalled(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	writeModule(t, root, "hello", `{"app": "0.7.0", "id":"hello","name":"Hello"}`, nil)
	check, err := st.ValidateInstalled("hello")
	if err != nil {
		t.Fatal(err)
	}
	if !check.OK {
		t.Fatalf("已安装模块应当通过：%+v", check)
	}
	if _, err := st.ValidateInstalled("nope"); err == nil {
		t.Fatal("未安装应当报错")
	}
}
