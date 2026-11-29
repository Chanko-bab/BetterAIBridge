package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 模组必须声明 app，且必须与启动器版本严格相等。
func TestCheckModuleDirRequiresMatchingApp(t *testing.T) {
	root := t.TempDir()

	missing := writeModule(t, root, "no-app",
		`{"id":"no-app","name":"No App","version":"0.1.0","entry":"run.cmd"}`,
		map[string]string{"run.cmd": "@echo off"})
	if check := checkModuleDir(missing); check.OK {
		t.Fatalf("缺少 app 不应通过：%v", check)
	}

	old := writeModule(t, root, "old-app",
		`{"id":"old-app","name":"Old","version":"0.1.0","app":"0.6.5","entry":"run.cmd"}`,
		map[string]string{"run.cmd": "@echo off"})
	check := checkModuleDir(old)
	if check.OK {
		t.Fatalf("版本不一致不应通过：%v", check)
	}
	if !strings.Contains(check.summary(), "版本不匹配") {
		t.Fatalf("错误里应说明版本不匹配：%s", check.summary())
	}

	ok := writeModule(t, root, "same-app",
		`{"id":"same-app","name":"Same","version":"0.1.0","app":"`+appVersion+`","entry":"run.cmd"}`,
		map[string]string{"run.cmd": "@echo off"})
	if check := checkModuleDir(ok); !check.OK {
		t.Fatalf("版本一致应通过：%v", check)
	}
}

// 运行数据目录：独占跟模组走，共享按智能体分，服务全局。
func TestModuleDataDirFollowsBindingMode(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		mode string
		slug string
		want []string
	}{
		{"exclusive", "xiaolan", []string{"data"}},
		{"shared", "xiaolan", []string{"data", "xiaolan"}},
		{"shared", "amiao", []string{"data", "amiao"}},
		{"service", "xiaolan", []string{"data"}},
		{"", "xiaolan", []string{"data"}},
	}
	for _, c := range cases {
		m := ModuleManifest{ID: "demo"}
		m.Binding.Mode = c.mode
		got := st.moduleDataDir(m, c.slug)
		want := filepath.Join(append([]string{st.ModuleDir("demo")}, c.want...)...)
		if got != want {
			t.Fatalf("mode=%q slug=%q 得到 %s，期望 %s", c.mode, c.slug, got, want)
		}
	}
}

// 列表要把版本不匹配如实报出来，让界面能禁用启动。
func TestListModulesReportsAppMismatch(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	writeModule(t, root, "wrong-app",
		`{"id":"wrong-app","name":"Wrong","version":"9.9.9","app":"0.6.5","entry":"run.cmd"}`,
		map[string]string{"run.cmd": "@echo off"})
	writeModule(t, root, "right-app",
		`{"id":"right-app","name":"Right","version":"0.1.0","app":"`+appVersion+`","entry":"run.cmd"}`,
		map[string]string{"run.cmd": "@echo off"})

	mods, err := st.ListModules()
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]ModuleView{}
	for _, m := range mods {
		seen[m.ID] = m
	}
	if m, ok := seen["wrong-app"]; !ok || m.AppOK {
		t.Fatalf("wrong-app 应存在且 AppOK=false：%+v", m)
	}
	if m, ok := seen["right-app"]; !ok || !m.AppOK {
		t.Fatalf("right-app 应存在且 AppOK=true：%+v", m)
	}
}

// 启动时也要再拦一次（防止装完之后被人改了 manifest）。
func TestStartModuleRejectsAppMismatch(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Create("小兰"); err != nil {
		t.Fatal(err)
	}
	writeModule(t, root, "wrong-app",
		`{"id":"wrong-app","name":"Wrong","version":"9.9.9","app":"0.6.5","entry":"run.cmd"}`,
		map[string]string{"run.cmd": "@echo off"})
	if _, err := st.StartModule("wrong-app", "xiaolan"); err == nil {
		t.Fatal("版本不匹配的模组不应被启动")
	}
}

// 数据目录在启动时会被建出来。
func TestModuleDataDirCreatedOnStart(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Create("小兰"); err != nil {
		t.Fatal(err)
	}
	writeModule(t, root, "shared-demo",
		`{"id":"shared-demo","name":"Shared","version":"0.1.0","app":"`+appVersion+`","binding":{"mode":"shared"},"entry":"run.cmd"}`,
		map[string]string{"run.cmd": "@echo off\r\nping -n 5 127.0.0.1 >nul\r\n"})
	view, err := st.StartModule("shared-demo", "xiaolan")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.StopModule(view.ID) }()
	dir := filepath.Join(st.ModuleDir("shared-demo"), "data", "xiaolan")
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		t.Fatalf("共享模组数据目录没有建出来：%s", dir)
	}
}
