package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEnableDisableIdempotent(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	xiao, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	dir := installPack(t, root, "en-bound", "bound")
	if _, err := st.InstallModuleWith(dir, false, xiao.Slug, nil); err != nil {
		t.Fatal(err)
	}
	// 启用不代拉进程。
	if err := st.SetModuleEnabled("en-bound", true, ""); err != nil {
		t.Fatal(err)
	}
	b := st.loadBindings()["en-bound"]
	if !b.Enabled {
		t.Fatal("应已启用")
	}
	// 重复启用：不报错、不重复写。
	if err := st.SetModuleEnabled("en-bound", true, ""); err != nil {
		t.Fatalf("重复启用应幂等：%v", err)
	}
	// 停用：幂等。
	if err := st.SetModuleEnabled("en-bound", false, ""); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("en-bound", false, ""); err != nil {
		t.Fatalf("重复停用应幂等：%v", err)
	}
	if st.loadBindings()["en-bound"].Enabled {
		t.Fatal("应已停用")
	}
}

func TestEnableRequiresBindingByClass(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	xiao, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	// 绑定类没有主人：启用报错（用缺省 framework 的包装出“未绑定”状态）。
	if _, err := st.InstallModuleWith(installPack(t, root, "en-noagent", ""), false, "", nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("en-noagent", true, ""); err == nil {
		t.Fatal("绑定类缺主人不应能启用")
	}
	// 共享类没有成员：报错。
	if _, err := st.InstallModuleWith(installPack(t, root, "en-nomember", "shared-common"), false, "", []string{xiao.Slug}); err != nil {
		t.Fatal(err)
	}
	bindings := st.loadBindings()
	b := bindings["en-nomember"]
	b.Members = nil
	bindings["en-nomember"] = b
	if err := st.saveBindings(bindings); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("en-nomember", true, ""); err == nil {
		t.Fatal("共享类缺成员不应能启用")
	}
}

func TestUnboundCannotStart(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	dir := installPack(t, root, "en-unbound", "unbound")
	if _, err := st.InstallModuleWith(dir, false, "", nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("en-unbound", true, ""); err != nil {
		t.Fatalf("非绑定类应可登记启用：%v", err)
	}
	if _, err := st.StartModule("en-unbound", ""); err == nil {
		t.Fatal("非绑定类不应启动进程")
	}
}

func TestStartModuleIdempotent(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	xiao, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	dir := installPack(t, root, "en-start", "bound")
	if _, err := st.InstallModuleWith(dir, false, xiao.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("en-start", true, xiao.Slug); err != nil {
		t.Fatal(err)
	}
	v1, err := st.StartModule("en-start", xiao.Slug)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.StopModule(v1.ID) }()
	v2, err := st.StartModule("en-start", xiao.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if v2.PID != v1.PID {
		t.Fatalf("重复启动应复用进程：%d vs %d", v1.PID, v2.PID)
	}
}

// 门模组（非绑定类 + 声明门）必须能起进程，否则没人接门调用。
func TestGateModuleCanStart(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "packs", "en-gate")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"id":"en-gate","name":"en-gate","version":"1.0.0","app":"` + appVersion + `","framework":{"type":"unbound"},"entry":"run.cmd","gates":[{"name":"tts","version":1}]}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\nping -n 3 127.0.0.1 >nul\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(dir, false, "", nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("en-gate", true, ""); err != nil {
		t.Fatal(err)
	}
	v, err := st.StartModule("en-gate", "")
	if err != nil {
		t.Fatalf("门模组应能启动：%v", err)
	}
	defer func() { _ = st.StopModule(v.ID) }()
	if !v.Running || v.PID <= 0 {
		t.Fatalf("门模组未跑起来：%+v", v)
	}
}

// 模组启动时必须拿到 BAB_LAUNCHER_URL，否则门模组没法回连门入口。
func TestModuleStartInjectsLauncherURL(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	xiao, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "packs", "env-demo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"id":"env-demo","name":"env-demo","version":"1.0.0","app":"` + appVersion + `","framework":{"type":"bound"},"entry":"run.cmd"}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := "@echo off\r\n> \"%BAB_MODULE_DATA%\\launcher_url.txt\" echo %BAB_LAUNCHER_URL%\r\nping -n 2 127.0.0.1 >nul\r\n"
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte(cmd), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(dir, false, xiao.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("env-demo", true, xiao.Slug); err != nil {
		t.Fatal(err)
	}
	v, err := st.StartModule("env-demo", xiao.Slug)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.StopModule(v.ID) }()
	dataDir := st.moduleDataDir(v.ModuleManifest, xiao.Slug)
	var got string
	for i := 0; i < 40; i++ {
		raw, err := os.ReadFile(filepath.Join(dataDir, "launcher_url.txt"))
		if err == nil {
			got = strings.TrimSpace(string(raw))
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !strings.HasPrefix(got, "http://127.0.0.1:") {
		t.Fatalf("BAB_LAUNCHER_URL 未注入：%q", got)
	}
}
