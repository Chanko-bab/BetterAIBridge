package main

import (
	"archive/zip"
	"os"
	"path/filepath"
	"testing"
)

func frameworkForMode(mode string) string {
	switch mode {
	case "shared":
		return "shared-common"
	case "service":
		return "unbound"
	}
	return ""
}

func writeDemoModule(t *testing.T, root, id, mode string) string {
	t.Helper()
	dir := filepath.Join(root, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"app": "0.7.0", "id":"` + id + `","name":"` + id + `","version":"0.1.0","binding":{"mode":"` + mode + `"},"framework":{"type":"` + frameworkForMode(mode) + `"},"entry":"run.cmd"}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\nping -n 20 127.0.0.1 >nul\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestInstallAndBindModules(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	if _, err := st.Create("a1"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Create("a2"); err != nil {
		t.Fatal(err)
	}
	exclusive := writeDemoModule(t, src, "demo-exclusive", "exclusive")
	shared := writeDemoModule(t, src, "demo-shared", "shared")

	if _, err := st.InstallModule(exclusive, false); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModule(shared, false); err != nil {
		t.Fatal(err)
	}
	mods, err := st.ListModules()
	if err != nil || len(mods) != 2 {
		t.Fatalf("modules: %+v %v", mods, err)
	}
	if err := st.BindModule("demo-exclusive", "a1"); err != nil {
		t.Fatal(err)
	}
	if err := st.BindModule("demo-exclusive", "a2"); err == nil {
		t.Fatal("exclusive module should not bind to a second agent")
	}
	if err := st.BindModule("demo-shared", "a1"); err == nil {
		t.Fatal("共享类不该用绑定；应在 PBAB 页选中")
	}
	if err := st.SetModuleMembers("demo-shared", []string{"a1", "a2"}); err != nil {
		t.Fatalf("共享类应能选中多个智能体：%v", err)
	}
	if _, err := st.InstallModule(exclusive, false); err == nil {
		t.Fatal("duplicate install should fail without force")
	}
}

func TestInstallModuleZipAndRejectTraversal(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	zipPath := filepath.Join(t.TempDir(), "demo.pbab")
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, _ := zw.Create("module.json")
	_, _ = w.Write([]byte(`{"app": "0.7.0", "id":"zip-demo","name":"Zip Demo","version":"1.0.0","binding":{"mode":"service"}}`))
	w, _ = zw.Create("README.md")
	_, _ = w.Write([]byte("demo"))
	_ = zw.Close()
	_ = f.Close()
	if _, err := st.InstallModule(zipPath, false); err != nil {
		t.Fatal(err)
	}
	mods, err := st.ListModules()
	if err != nil || len(mods) != 1 || mods[0].ID != "zip-demo" || mods[0].Mode != "service" {
		t.Fatalf("zip module: %+v %v", mods, err)
	}

	badPath := filepath.Join(t.TempDir(), "bad.pbab")
	bf, err := os.Create(badPath)
	if err != nil {
		t.Fatal(err)
	}
	bz := zip.NewWriter(bf)
	bw, _ := bz.Create("../escape.txt")
	_, _ = bw.Write([]byte("no"))
	_ = bz.Close()
	_ = bf.Close()
	if _, err := st.InstallModule(badPath, false); err == nil {
		t.Fatal("zip traversal should be rejected")
	}
}

func TestStartStopModule(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Create("小岚"); err != nil {
		t.Fatal(err)
	}
	slug := "xiaolan"
	src := t.TempDir()
	dir := writeDemoModule(t, src, "demo-run", "exclusive")
	if _, err := st.InstallModule(dir, false); err != nil {
		t.Fatal(err)
	}
	if err := st.BindModule("demo-run", slug); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("demo-run", true, slug); err != nil {
		t.Fatal(err)
	}
	view, err := st.StartModule("demo-run", slug)
	if err != nil {
		t.Fatal(err)
	}
	if !view.Running || view.PID <= 0 {
		t.Fatalf("not running: %+v", view)
	}
	if !pidAlive(view.PID) {
		t.Fatal("module pid is not alive")
	}
	if err := st.StopModule("demo-run"); err != nil {
		t.Fatal(err)
	}
	if pidAlive(view.PID) {
		t.Fatal("module pid still alive after stop")
	}
}

func TestAppServiceListModulesShowsBindingState(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	writeDemoModule(t, src, "demo-exclusive", "exclusive")
	writeDemoModule(t, src, "demo-shared", "shared")
	writeDemoModule(t, src, "demo-service", "service")
	if _, err := st.InstallModule(filepath.Join(src, "demo-exclusive"), false); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModule(filepath.Join(src, "demo-shared"), false); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModule(filepath.Join(src, "demo-service"), false); err != nil {
		t.Fatal(err)
	}
	owner := &AppService{store: st, mode: "selector"}
	av, err := owner.CreateAgent("阿苗", "安静", "搭档", "20", "165", "50")
	if err != nil {
		t.Fatal(err)
	}
	other, err := owner.CreateAgent("别人", "热闹", "朋友", "21", "170", "55")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.BindModule("demo-exclusive", av.Agent.Slug); err != nil {
		t.Fatal(err)
	}

	mine := &AppService{store: st, mode: "agent", slug: av.Agent.Slug}
	mods, err := mine.ListModules()
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]ModuleView{}
	for _, m := range mods {
		byID[m.ID] = m
	}
	ex := byID["demo-exclusive"]
	if !ex.BoundToMe || ex.BoundName != "阿苗" {
		t.Fatalf("exclusive bound to me: %+v", ex)
	}
	if sh := byID["demo-shared"]; sh.BoundTo != "" || sh.BoundToMe || sh.BoundName != "" {
		t.Fatalf("shared should have no binding: %+v", sh)
	}
	if svc := byID["demo-service"]; svc.BoundTo != "" || svc.BoundToMe {
		t.Fatalf("service should have no binding: %+v", svc)
	}

	his := &AppService{store: st, mode: "agent", slug: other.Agent.Slug}
	mods, err = his.ListModules()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range mods {
		if m.ID == "demo-exclusive" {
			if m.BoundToMe {
				t.Fatal("other agent must not own the exclusive binding")
			}
			if m.BoundName != "阿苗" {
				t.Fatalf("other agent should see owner name, got %q", m.BoundName)
			}
		}
	}
	if err := mine.UnbindModule("demo-exclusive"); err != nil {
		t.Fatal(err)
	}
	mods, err = mine.ListModules()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range mods {
		if m.ID == "demo-exclusive" && m.BoundTo != "" {
			t.Fatalf("unbind left binding: %+v", m)
		}
	}
}

func TestBindingsTolerateBOM(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	// 记事本保存的 JSON 常常带 BOM；不能因此把绑定全丢掉。
	body := append([]byte{0xEF, 0xBB, 0xBF}, []byte("{\n  \"demo\": \"a1\"\n}\n")...)
	if err := os.WriteFile(filepath.Join(data, "bindings.json"), body, 0o644); err != nil {
		t.Fatal(err)
	}
	if got := st.loadBindings()["demo"].Agent; got != "a1" {
		t.Fatalf("bindings with BOM lost: %q", got)
	}
}
