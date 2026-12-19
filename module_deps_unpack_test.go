package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeZip(t *testing.T, path string, files map[string]string) {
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
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

func writeTarGz(t *testing.T, path string, files map[string]string) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, body := range files {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestUnpackZipStripsSingleRoot 单顶层目录被去掉，文件落到 dest 根下。
func TestUnpackZipStripsSingleRoot(t *testing.T) {
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "voice.zip")
	writeZip(t, zipPath, map[string]string{
		"model-v1/config.json":  `{"ok":true}`,
		"model-v1/bin/tool.exe": "MZ",
	})
	dest := filepath.Join(dir, "module", "voice")
	if err := unpackDep(zipPath, dest); err != nil {
		t.Fatalf("unpackDep: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(dest, "config.json")); err != nil || !strings.Contains(string(b), "ok") {
		t.Fatalf("config.json = %q err=%v", b, err)
	}
	if b, err := os.ReadFile(filepath.Join(dest, "bin", "tool.exe")); err != nil || string(b) != "MZ" {
		t.Fatalf("tool.exe = %q err=%v", b, err)
	}
	if _, err := os.Stat(filepath.Join(dest, "model-v1")); !os.IsNotExist(err) {
		t.Fatal("single root dir should be stripped")
	}
}

// TestUnpackZipKeepsMultiRoot 多顶层条目时不剥层。
func TestUnpackZipKeepsMultiRoot(t *testing.T) {
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "pack.zip")
	writeZip(t, zipPath, map[string]string{"a/x.txt": "1", "b/y.txt": "2"})
	dest := filepath.Join(dir, "out")
	if err := unpackDep(zipPath, dest); err != nil {
		t.Fatalf("unpackDep: %v", err)
	}
	for _, rel := range []string{"a/x.txt", "b/y.txt"} {
		if _, err := os.Stat(filepath.Join(dest, filepath.FromSlash(rel))); err != nil {
			t.Errorf("%s missing: %v", rel, err)
		}
	}
}

// TestUnpackTarGz tar.gz 与 zip 规则一致。
func TestUnpackTarGz(t *testing.T) {
	dir := t.TempDir()
	tarPath := filepath.Join(dir, "voice.tar.gz")
	writeTarGz(t, tarPath, map[string]string{"pkg/readme.txt": "hi"})
	dest := filepath.Join(dir, "out")
	if err := unpackDep(tarPath, dest); err != nil {
		t.Fatalf("unpackDep: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(dest, "readme.txt")); err != nil || string(b) != "hi" {
		t.Fatalf("readme = %q err=%v", b, err)
	}
}

// TestUnpackPlainFileCopies 非归档按普通文件复制到 target 路径。
func TestUnpackPlainFileCopies(t *testing.T) {
	dir := t.TempDir()
	payload := filepath.Join(dir, "payload")
	if err := os.WriteFile(payload, []byte("bin"), 0o644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "module", "models", "tts.bin")
	if err := unpackDep(payload, dest); err != nil {
		t.Fatalf("unpackDep: %v", err)
	}
	if b, err := os.ReadFile(dest); err != nil || string(b) != "bin" {
		t.Fatalf("dest = %q err=%v", b, err)
	}
}

// TestUnpackZipRejectsTraversal 越界路径拒绝。
func TestUnpackZipRejectsTraversal(t *testing.T) {
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "evil.zip")
	writeZip(t, zipPath, map[string]string{"../evil.txt": "x"})
	if err := unpackDep(zipPath, filepath.Join(dir, "out")); err == nil || !strings.Contains(err.Error(), "越界") {
		t.Fatalf("err = %v, want 越界", err)
	}
}

// TestApplyDepsStopsOnFirstFailure 任一依赖失败立即返回，错误带 source。
func TestApplyDepsStopsOnFirstFailure(t *testing.T) {
	dir := t.TempDir()
	payload := filepath.Join(dir, "payload")
	_ = os.WriteFile(payload, []byte("ok"), 0o644)
	deps := []*ModuleDep{
		{Source: "a", Target: "a.bin"},
		{Source: "b", Target: "b.bin"},
	}
	calls := 0
	err := applyDeps(dir, deps, func(d *ModuleDep) (string, error) {
		calls++
		if d.Source == "b" {
			return "", os.ErrNotExist
		}
		return payload, nil
	})
	if err == nil || calls != 2 {
		t.Fatalf("err=%v calls=%d, want fail on b", err, calls)
	}
	if _, statErr := os.Stat(filepath.Join(dir, "a.bin")); statErr != nil {
		t.Errorf("first dep should land before failure: %v", statErr)
	}
}
