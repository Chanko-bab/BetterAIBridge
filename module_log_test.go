package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newLogStore(t *testing.T) (*Store, string) {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(st.AgentDir("xiaolan"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := st.save([]Agent{{Slug: "xiaolan", Name: "小兰"}}); err != nil {
		t.Fatal(err)
	}
	dir := st.ModuleDir("logger")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"app": "0.7.0", "id":"logger","name":"日志模组","version":"0.1.0","entry":"run.cmd"}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	return st, dir
}

func writeLog(t *testing.T, st *Store, lines ...string) {
	t.Helper()
	f, err := st.openModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(strings.Join(lines, "\r\n") + "\r\n"); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestModuleLogMissingFile(t *testing.T) {
	st, _ := newLogStore(t)
	view, err := st.ModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if view.Exists || len(view.Lines) != 0 {
		t.Fatalf("expected empty log, got %+v", view)
	}
}

func TestOpenModuleLogCreatesDirAndFile(t *testing.T) {
	st, dir := newLogStore(t)
	writeLog(t, st, "[12:00] started", "[12:00] listening")
	path := filepath.Join(dir, "logs", "module.log")
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("log file not created: %v", err)
	}
	view, err := st.ModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if !view.Exists || len(view.Lines) != 2 {
		t.Fatalf("expected two lines, got %+v", view)
	}
	if view.Lines[1] != "[12:00] listening" {
		t.Fatalf("unexpected tail: %+v", view.Lines)
	}
}

func TestModuleLogTailLimit(t *testing.T) {
	st, _ := newLogStore(t)
	lines := make([]string, 0, 500)
	for i := 0; i < 500; i++ {
		lines = append(lines, "[12:00] line "+itoa(i))
	}
	writeLog(t, st, lines...)
	view, err := st.ModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Lines) != moduleLogTailLines {
		t.Fatalf("expected %d lines, got %d", moduleLogTailLines, len(view.Lines))
	}
	if !view.Truncated {
		t.Fatal("expected truncated flag for a long log")
	}
	if !strings.HasSuffix(view.Lines[len(view.Lines)-1], "line 499") {
		t.Fatalf("expected newest line last, got %q", view.Lines[len(view.Lines)-1])
	}
}

func TestModuleLogByteWindowDropsPartialLine(t *testing.T) {
	st, _ := newLogStore(t)
	// One very long first line makes the byte window start mid-line.
	long := "[12:00] " + strings.Repeat("x", moduleLogTailBytes)
	writeLog(t, st, long, "[12:01] after")
	view, err := st.ModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if !view.Truncated {
		t.Fatal("expected truncated flag")
	}
	if len(view.Lines) == 0 || view.Lines[len(view.Lines)-1] != "[12:01] after" {
		t.Fatalf("expected clean tail line, got %+v", view.Lines)
	}
	first := view.Lines[0]
	if strings.HasPrefix(first, "x") {
		t.Fatalf("first line looks like a mid-line fragment: %q", first[:min(40, len(first))])
	}
}

func TestClearModuleLog(t *testing.T) {
	st, _ := newLogStore(t)
	writeLog(t, st, "[12:00] keep")
	if err := st.ClearModuleLog("logger"); err != nil {
		t.Fatal(err)
	}
	view, err := st.ModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if view.Size != 0 || len(view.Lines) != 0 {
		t.Fatalf("expected empty after clear, got %+v", view)
	}
}

func TestOpenModuleLogRotatesLargeFile(t *testing.T) {
	st, _ := newLogStore(t)
	writeLog(t, st, "[12:00] old")
	path := st.moduleLogPath("logger")
	if err := os.Truncate(path, moduleLogMaxBytes+1); err != nil {
		t.Fatal(err)
	}
	writeLog(t, st, "[12:01] new")
	rotated := path + ".1"
	if _, err := os.Stat(rotated); err != nil {
		t.Fatalf("expected rotated file: %v", err)
	}
	view, err := st.ModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Lines) != 1 || view.Lines[0] != "[12:01] new" {
		t.Fatalf("expected only the new line, got %+v", view.Lines)
	}
}

func TestModuleLogRejectsBadID(t *testing.T) {
	st, _ := newLogStore(t)
	for _, id := range []string{"", "..", "../agents", `a\b`, "x..y"} {
		if _, err := st.ModuleLog(id); err == nil {
			t.Fatalf("expected error for id %q", id)
		}
		if err := st.ClearModuleLog(id); err == nil {
			t.Fatalf("expected clear error for id %q", id)
		}
	}
}

func TestModuleLogDecodesGBK(t *testing.T) {
	st, _ := newLogStore(t)
	// GBK bytes for "周六 中文", the shape cmd.exe produces on this machine.
	gbk := []byte{0xD6, 0xDC, 0xC1, 0xF9, 0x20, 0xD6, 0xD0, 0xCE, 0xC4}
	path := st.moduleLogPath("logger")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(gbk, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	view, err := st.ModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Lines) != 1 || view.Lines[0] != "周六 中文" {
		t.Fatalf("expected GBK to decode, got %#v", view.Lines)
	}
}

func TestModuleLogKeepsUTF8(t *testing.T) {
	st, _ := newLogStore(t)
	writeLog(t, st, "[12:00] 周六 中文")
	view, err := st.ModuleLog("logger")
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Lines) != 1 || view.Lines[0] != "[12:00] 周六 中文" {
		t.Fatalf("expected UTF-8 untouched, got %#v", view.Lines)
	}
}

func TestModuleLogUnknownModule(t *testing.T) {
	st, _ := newLogStore(t)
	if _, err := st.ModuleLog("nope"); err == nil {
		t.Fatal("expected error for unknown module")
	}
	if err := st.ClearModuleLog("nope"); err == nil {
		t.Fatal("expected clear error for unknown module")
	}
}
