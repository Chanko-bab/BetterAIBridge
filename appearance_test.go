package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func pngDataURL(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x % 255), G: uint8(y % 255), B: 180, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

func jpegDataURL(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 200, G: uint8(x % 255), B: uint8(y % 255), A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestSaveBackgroundRoundTrip(t *testing.T) {
	dir := t.TempDir()
	app, err := saveBackground(dir, pngDataURL(t, 320, 240), 0.6)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if app.Image != "background.png" {
		t.Fatalf("image = %q", app.Image)
	}
	if app.Opacity != 0.6 {
		t.Fatalf("opacity = %v", app.Opacity)
	}
	if _, err := os.Stat(filepath.Join(appearanceDir(dir), "background.png")); err != nil {
		t.Fatalf("file missing: %v", err)
	}
	loaded := loadAppearance(dir)
	if loaded.Image != "background.png" || loaded.Opacity != 0.6 {
		t.Fatalf("loaded = %+v", loaded)
	}
}

func TestSaveBackgroundRejectsBadInput(t *testing.T) {
	dir := t.TempDir()
	cases := []string{
		"",
		"not-a-data-url",
		"data:image/png;base64,%%%%",
		"data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("hello")),
	}
	for _, c := range cases {
		if _, err := saveBackground(dir, c, 1); err == nil {
			t.Fatalf("expected error for %q", c)
		}
	}
	if _, err := os.Stat(appearanceConfigPath(dir)); !os.IsNotExist(err) {
		t.Fatalf("config should not be written on failure")
	}
}

func TestSaveBackgroundRejectsTinyImage(t *testing.T) {
	if _, err := saveBackground(t.TempDir(), pngDataURL(t, 64, 48), 1); err == nil {
		t.Fatal("expected error for tiny image")
	}
}

func TestSaveBackgroundReplacesOldExtension(t *testing.T) {
	dir := t.TempDir()
	if _, err := saveBackground(dir, pngDataURL(t, 320, 240), 1); err != nil {
		t.Fatalf("png: %v", err)
	}
	if _, err := saveBackground(dir, jpegDataURL(t, 320, 240), 1); err != nil {
		t.Fatalf("jpeg: %v", err)
	}
	entries, err := os.ReadDir(appearanceDir(dir))
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	if len(names) != 1 || names[0] != "background.jpg" {
		t.Fatalf("dir = %v", names)
	}
}

func TestResetBackgroundRemovesImage(t *testing.T) {
	dir := t.TempDir()
	if _, err := saveBackground(dir, pngDataURL(t, 320, 240), 0.4); err != nil {
		t.Fatalf("save: %v", err)
	}
	if err := resetBackground(dir); err != nil {
		t.Fatalf("reset: %v", err)
	}
	app := loadAppearance(dir)
	if app.Image != "" {
		t.Fatalf("image = %q", app.Image)
	}
	if app.Opacity != 0.4 {
		t.Fatalf("opacity should be kept, got %v", app.Opacity)
	}
	if _, err := os.Stat(filepath.Join(appearanceDir(dir), "background.png")); !os.IsNotExist(err) {
		t.Fatalf("image file should be gone")
	}
}

func TestClampOpacity(t *testing.T) {
	cases := map[float64]float64{-1: 0.3, 0: 0.3, 0.3: 0.3, 0.75: 0.75, 1: 1, 2: 1}
	for in, want := range cases {
		if got := clampOpacity(in); got != want {
			t.Fatalf("clampOpacity(%v) = %v, want %v", in, got, want)
		}
	}
}

func TestHandleBackgroundServesImage(t *testing.T) {
	dir := t.TempDir()
	raw := []byte("\x89PNG\r\n\x1a\nfake")
	if err := os.MkdirAll(appearanceDir(dir), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appearanceDir(dir), "background.png"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := saveAppearance(dir, Appearance{Image: "background.png", Opacity: 1}); err != nil {
		t.Fatal(err)
	}
	k := &Kernel{agentDir: dir}
	rec := httptest.NewRecorder()
	k.handleBackground(rec, httptest.NewRequest(http.MethodGet, "/background", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if !bytes.Equal(rec.Body.Bytes(), raw) {
		t.Fatalf("body mismatch: %q", rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("cache-control = %q", got)
	}
}

func TestHandleBackgroundMissingImage(t *testing.T) {
	k := &Kernel{agentDir: t.TempDir()}
	rec := httptest.NewRecorder()
	k.handleBackground(rec, httptest.NewRequest(http.MethodGet, "/background", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d", rec.Code)
	}
}

func TestLoadAppearanceDropsMissingFile(t *testing.T) {
	dir := t.TempDir()
	if err := saveAppearance(dir, Appearance{Image: "background.png", Opacity: 1}); err != nil {
		t.Fatal(err)
	}
	app := loadAppearance(dir)
	if app.Image != "" {
		t.Fatalf("missing file should be dropped, got %q", app.Image)
	}
	if !strings.EqualFold(app.Image, "") {
		t.Fatalf("unexpected image %q", app.Image)
	}
}
