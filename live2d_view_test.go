package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestClampViewKeepsRanges(t *testing.T) {
	got := clampView(Live2DView{Scale: 9, OffsetX: -400, OffsetY: 400, ExprWeight: 0, AmpScale: 3})
	if got.Scale != 1.6 || got.OffsetX != -120 || got.OffsetY != 120 || got.ExprWeight != 0.3 || got.AmpScale != 1.5 {
		t.Fatalf("unexpected clamp: %+v", got)
	}
}

func TestReadLive2DViewDefaultsWhenMissing(t *testing.T) {
	root := t.TempDir()
	got := readLive2DView(root, "agent-1")
	if got.Scale != 1 || got.ExprWeight != 1 || got.AmpScale != 1 {
		t.Fatalf("unexpected default: %+v", got)
	}
}

func TestReadLive2DViewIgnoresBrokenJSON(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "live2d", "agent-1")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, live2DViewFile), []byte("{oops"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := readLive2DView(root, "agent-1")
	if got.Scale != 1 {
		t.Fatalf("unexpected: %+v", got)
	}
}
