package main

import (
	"archive/zip"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 手工验证用：把真实旧库打成 v1 包并导入。BAB_REAL_ENTITY 未设置时跳过。
func TestManualLegacyLibraryImport(t *testing.T) {
	src := strings.TrimSpace(os.Getenv("BAB_REAL_ENTITY"))
	if src == "" {
		t.Skip("BAB_REAL_ENTITY not set")
	}
	zipPath := filepath.Join(t.TempDir(), "real-old.babpak")
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	err = filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		if strings.HasPrefix(info.Name(), ".") {
			return nil
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		w, err := zw.Create("entity/" + filepath.ToSlash(rel))
		if err != nil {
			return err
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		_, err = io.Copy(w, in)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	st := newArchiveStore(t)
	info, err := st.InspectArchive(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("info: legacy=%v key=%v chat=%+v memory=%+v files=%d", info.Legacy, info.HasKey, info.Chat, info.Memory, info.Files)

	agent, report, err := st.ImportArchiveFile(zipPath, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("agent=%s slug=%s", agent.Name, agent.Slug)
	t.Logf("report: memory=%d days=%d digests=%d chat=%d session=%q", report.MemoryLines, report.MemoryDays, report.Digests, report.ChatLines, report.ChatSession)
	t.Logf("doors=%v skipped=%v warnings=%v", report.Doors, report.Skipped, report.Warnings)
	if report.MemoryLines < 100 {
		t.Fatalf("memory lines too few: %d", report.MemoryLines)
	}
	if report.ChatLines == 0 {
		t.Fatalf("chat lines 0")
	}
	if report.MemoryDays == 0 {
		t.Fatalf("memory days 0")
	}
	if _, err := os.Stat(filepath.Join(st.AgentDir(agent.Slug), "entity", "memory", "2026.10.28.txt")); err != nil {
		t.Logf("note: no 2026.10.28.txt (%v)", err)
	}
}
