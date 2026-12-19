package main

import (
	"os"
	"path/filepath"
	"testing"
)

func installPack(t *testing.T, root, id, framework string) string {
	t.Helper()
	fw := ""
	if framework != "" {
		fw = `,"framework":{"type":"` + framework + `"}`
	}
	dir := filepath.Join(root, "packs", id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"id":"` + id + `","name":"` + id + `","version":"1.0.0","app":"` + appVersion + `"` + fw + `,"entry":"run.cmd"}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\nping -n 3 127.0.0.1 >nul\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestInstallBindingByClass(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	xiao, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	miao, err := st.Create("阿渺")
	if err != nil {
		t.Fatal(err)
	}

	// 绑定类：写入 agent，enabled=false。
	dir := installPack(t, root, "fc-bound", "bound")
	view, err := st.InstallModuleWith(dir, false, xiao.Slug, nil)
	if err != nil {
		t.Fatal(err)
	}
	if view.Class != string(ClassBound) || view.BoundTo != xiao.Slug || view.Enabled {
		t.Fatalf("bound 视图不对：%+v", view)
	}
	if b := st.loadBindings()["fc-bound"]; b.Agent != xiao.Slug || b.Enabled || len(b.Members) != 0 {
		t.Fatalf("bound 绑定不对：%+v", b)
	}

	// 绑定类不带主人：合法（装完游离，绑定回 PBAB 页）。
	if _, err := st.InstallModuleWith(installPack(t, root, "fc-bound-2", "bound"), false, "", nil); err != nil {
		t.Fatalf("绑定类应能不带 agent 安装：%v", err)
	}

	// 共用类：成员去重、目录建立。
	commonDir := installPack(t, root, "fc-common", "shared-common")
	view, err = st.InstallModuleWith(commonDir, false, "", []string{xiao.Slug, miao.Slug, xiao.Slug, " "})
	if err != nil {
		t.Fatal(err)
	}
	if view.Class != string(ClassSharedCommon) {
		t.Fatalf("common class=%s", view.Class)
	}
	b := st.loadBindings()["fc-common"]
	if len(b.Members) != 2 || b.Agent != "" || b.Enabled {
		t.Fatalf("common 绑定不对：%+v", b)
	}
	for _, slug := range []string{xiao.Slug, miao.Slug} {
		p := filepath.Join(st.ModuleDir("fc-common"), "data", "members", slug)
		if fi, err := os.Stat(p); err != nil || !fi.IsDir() {
			t.Fatalf("成员分片目录没建：%s", p)
		}
	}

	// 共处类：房间目录建立。
	coexistDir := installPack(t, root, "fc-coexist", "shared-coexist")
	if _, err := st.InstallModuleWith(coexistDir, false, "", []string{xiao.Slug}); err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(filepath.Join(st.ModuleDir("fc-coexist"), "data", "room")); err != nil || !fi.IsDir() {
		t.Fatal("共处类房间目录没建出来")
	}

	// 非绑定类：不收绑定输入；漏传则正常装。
	unboundDir := installPack(t, root, "fc-unbound", "unbound")
	if _, err := st.InstallModuleWith(unboundDir, false, xiao.Slug, nil); err == nil {
		t.Fatal("非绑定类给 agent 应报错")
	}
	if _, err := st.InstallModuleWith(unboundDir, false, "", nil); err != nil {
		t.Fatalf("非绑定类应可安装：%v", err)
	}
}

func TestInstallBindingValidatesAgents(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Create("小兰"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "fc-x", "bound"), false, "nobody", nil); err == nil {
		t.Fatal("不存在的智能体应报错")
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "fc-y", "shared-common"), false, "", nil); err != nil {
		t.Fatalf("共享类应能不带成员安装（选中在 PBAB 页）：%v", err)
	}
	// 放不存在的成员也应报错，且不留下安装目录。
	if _, err := st.InstallModuleWith(installPack(t, root, "fc-z", "shared-common"), false, "", []string{"nobody"}); err == nil {
		t.Fatal("不存在的成员应报错")
	}
	if _, err := os.Stat(st.ModuleDir("fc-z")); err == nil {
		t.Fatal("校验失败不应留下安装目录")
	}
}

// 缺 framework 的旧式包按绑定类装，允许不带 agent（安装后再绑）。
func TestInstallLegacyPackNoFramework(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	view, err := st.InstallModuleWith(installPack(t, root, "fc-legacy", ""), false, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if view.Class != string(ClassBound) || view.BoundTo != "" || view.Enabled {
		t.Fatalf("legacy 视图不对：%+v", view)
	}
}
