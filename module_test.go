package main

import (
	"archive/zip"
	"os"
	"path/filepath"
	"testing"
)

func writeDemoModule(t *testing.T, root, id, mode string) string {
	t.Helper()
	dir := filepath.Join(root, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"id":"` + id + `","name":"` + id + `","version":"0.1.0","binding":{"mode":"` + mode + `"},"entry":"run.cmd"}`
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
	if err := st.BindModule("demo-shared", "a1"); err != nil {
		t.Fatal(err)
	}
	if err := st.BindModule("demo-shared", "a2"); err != nil {
		t.Fatalf("shared module should allow another agent: %v", err)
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
	_, _ = w.Write([]byte(`{"id":"zip-demo","name":"Zip Demo","version":"1.0.0","binding":{"mode":"service"}}`))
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
