package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowStateDefaults(t *testing.T) {
	dir := t.TempDir()
	st := loadWindowState(dir)
	if st.Width != defaultWindowWidth || st.Height != defaultWindowHeight {
		t.Fatalf("默认尺寸不对：%+v", st)
	}
	if st.X != 0 || st.Y != 0 {
		t.Fatalf("没有记录位置时不该恢复位置：%+v", st)
	}
}

func TestWindowStateRoundTrip(t *testing.T) {
	dir := t.TempDir()
	want := windowState{Width: 1280, Height: 860, X: 120, Y: 64}
	if err := saveWindowState(dir, want); err != nil {
		t.Fatalf("saveWindowState: %v", err)
	}
	got := loadWindowState(dir)
	if got != want {
		t.Fatalf("读回不一致：want %+v got %+v", want, got)
	}
}

func TestWindowStateClampsTooSmall(t *testing.T) {
	dir := t.TempDir()
	if err := saveWindowState(dir, windowState{Width: 200, Height: 100}); err != nil {
		t.Fatalf("saveWindowState: %v", err)
	}
	got := loadWindowState(dir)
	if got.Width < minWindowWidth || got.Height < minWindowHeight {
		t.Fatalf("过小的尺寸没有被抬到下限：%+v", got)
	}
}

func TestWindowStateIgnoresBrokenJson(t *testing.T) {
	dir := t.TempDir()
	path := windowStatePath(dir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := loadWindowState(dir)
	if got.Width != defaultWindowWidth || got.Height != defaultWindowHeight {
		t.Fatalf("坏文件应退回默认：%+v", got)
	}
}

func TestNormalizeTheme(t *testing.T) {
	cases := map[string]string{
		"":       "light",
		"light":  "light",
		"dark":   "dark",
		"SYSTEM": "system",
		"weird":  "light",
	}
	for in, want := range cases {
		if got := normalizeTheme(in); got != want {
			t.Fatalf("normalizeTheme(%q)=%q want %q", in, got, want)
		}
	}
}

func TestSaveThemeRoundTrip(t *testing.T) {
	dir := t.TempDir()
	app := loadAppearance(dir)
	app.Theme = normalizeTheme("dark")
	if err := saveAppearance(dir, app); err != nil {
		t.Fatalf("saveAppearance: %v", err)
	}
	if got := loadAppearance(dir).Theme; got != "dark" {
		t.Fatalf("主题没存住：%q", got)
	}
}

func TestThemeIsPerAgent(t *testing.T) {
	a := t.TempDir()
	b := t.TempDir()

	appA := loadAppearance(a)
	appA.Theme = "dark"
	if err := saveAppearance(a, appA); err != nil {
		t.Fatalf("save A: %v", err)
	}

	if got := loadAppearance(a).Theme; got != "dark" {
		t.Fatalf("A 的主题应为 dark，实为 %q", got)
	}
	if got := loadAppearance(b).Theme; got != "light" {
		t.Fatalf("B 没动过，应保持默认 light，实为 %q", got)
	}
}
