package main

import (
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestVersionAtLeast(t *testing.T) {
	cases := []struct {
		have string
		need string
		want bool
	}{
		{"Python 3.12.1", ">=3.10", true},
		{"Python 3.12.1", "3.10", true},
		{"Python 3.9.7", ">=3.10", false},
		{"v20.11.0", ">=18", true},
		{"v16.20.2", ">=18", false},
		{"3.10", ">=3.10.0", true},
		{"3.10.0", ">=3.10.0", true},
		{"3.10.0", ">=3.10.1", false},
		{"garbage", ">=1", false},
	}
	for _, c := range cases {
		if got := versionAtLeast(c.have, c.need); got != c.want {
			t.Fatalf("versionAtLeast(%q,%q)=%v want %v", c.have, c.need, got, c.want)
		}
	}
}

func TestEntryInterpreter(t *testing.T) {
	cases := map[string]string{
		"run.py":    "python",
		"server.js": "node",
		"x.mjs":     "node",
		"boot.ps1":  "powershell",
		"run.cmd":   "",
		"app.exe":   "",
	}
	for entry, want := range cases {
		if got := entryInterpreter(entry); got != want {
			t.Fatalf("entryInterpreter(%q)=%q want %q", entry, got, want)
		}
	}
}

func TestCheckModuleRequiresMissingExecutable(t *testing.T) {
	report := checkModuleRequires(t.TempDir(), ModuleManifest{
		ID: "x", Entry: "run.cmd",
		Requires: &ModuleRequires{Executables: []string{"definitely-not-a-real-binary-xyz"}},
	})
	if len(report.Items) != 1 {
		t.Fatalf("expected one requirement, got %+v", report.Items)
	}
	item := report.Items[0]
	if item.OK || !item.Blocking || !strings.Contains(item.Message, "找不到可执行文件") {
		t.Fatalf("unexpected item: %+v", item)
	}
	if len(report.Blocking) != 1 {
		t.Fatalf("expected one blocking message, got %+v", report.Blocking)
	}
}

func TestCheckModuleRequiresPython(t *testing.T) {
	if _, err := exec.LookPath("python"); err != nil {
		t.Skip("no python on this machine")
	}
	report := checkModuleRequires(t.TempDir(), ModuleManifest{
		ID: "x", Entry: "run.py",
		Requires: &ModuleRequires{Python: ">=3.0"},
	})
	if len(report.Items) != 1 || report.Items[0].Kind != "python" || !report.Items[0].OK {
		t.Fatalf("python requirement should pass: %+v", report.Items)
	}
}

func TestCheckModuleRequiresImplicitPythonFromEntry(t *testing.T) {
	if _, err := exec.LookPath("python"); err != nil {
		t.Skip("no python on this machine")
	}
	report := checkModuleRequires(t.TempDir(), ModuleManifest{ID: "x", Entry: "main.py"})
	if len(report.Items) != 1 || report.Items[0].Kind != "python" {
		t.Fatalf("expected implicit python check, got %+v", report.Items)
	}
}

func TestCheckModuleRequiresBusyPortWarnsOnly(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	report := checkModuleRequires(t.TempDir(), ModuleManifest{
		ID: "x", Entry: "run.cmd",
		Requires: &ModuleRequires{Ports: []int{port}},
	})
	if len(report.Items) != 1 {
		t.Fatalf("expected one item, got %+v", report.Items)
	}
	item := report.Items[0]
	if item.OK || item.Blocking {
		t.Fatalf("busy port should be non-blocking failure: %+v", item)
	}
	if len(report.Blocking) != 0 {
		t.Fatalf("busy port must not block: %+v", report.Blocking)
	}
}

func TestCheckModuleRequiresPortFree(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	report := checkModuleRequires(t.TempDir(), ModuleManifest{
		ID: "x", Entry: "run.cmd",
		Requires: &ModuleRequires{Ports: []int{port}},
	})
	if len(report.Items) != 1 || !report.Items[0].OK {
		t.Fatalf("expected free port: %+v", report.Items)
	}
}

func TestCheckModuleRequiresMissingFileWarnsOnly(t *testing.T) {
	report := checkModuleRequires(t.TempDir(), ModuleManifest{
		ID: "x", Entry: "run.cmd",
		Requires: &ModuleRequires{Files: []string{"data/model.bin"}},
	})
	if len(report.Items) != 1 || report.Items[0].OK || report.Items[0].Blocking {
		t.Fatalf("missing runtime file should warn only: %+v", report.Items)
	}
}

func TestCheckModuleDirBlocksOnMissingRequirement(t *testing.T) {
	dir := t.TempDir()
	manifest := `{"app": "0.7.0", "id":"dep","name":"依赖模组","version":"0.1.0","entry":"run.cmd","requires":{"executables":["definitely-not-a-real-binary-xyz"]}}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	check := checkModuleDir(dir)
	if check.OK {
		t.Fatal("expected install to be blocked")
	}
	if !strings.Contains(check.summary(), "找不到可执行文件") {
		t.Fatalf("summary should name the missing binary: %s", check.summary())
	}
	if len(check.Requirements) != 1 {
		t.Fatalf("expected requirement list, got %+v", check.Requirements)
	}
}

func TestCheckModuleDirPortBusyDoesNotBlock(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	dir := t.TempDir()
	manifest := `{"app": "0.7.0", "id":"p","name":"端口模组","version":"0.1.0","entry":"run.cmd","requires":{"ports":[` + itoa(port) + `]}}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	check := checkModuleDir(dir)
	if !check.OK {
		t.Fatalf("busy port must not block install: %v", check.summary())
	}
	if len(check.Warnings) == 0 {
		t.Fatal("busy port should be reported as a warning")
	}
}
