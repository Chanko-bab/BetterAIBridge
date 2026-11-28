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

func TestSaveBackgroundAddsToGallery(t *testing.T) {
	dir := t.TempDir()
	app, err := saveBackground(dir, pngDataURL(t, 320, 240), 0.6)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if app.Image == "" || !strings.HasSuffix(app.Image, ".png") {
		t.Fatalf("image = %q", app.Image)
	}
	if app.Opacity != 0.6 {
		t.Fatalf("opacity = %v", app.Opacity)
	}
	if _, err := os.Stat(filepath.Join(appearanceDir(dir), app.Image)); err != nil {
		t.Fatalf("file missing: %v", err)
	}
	loaded := loadAppearance(dir)
	if loaded.Image != app.Image || loaded.Opacity != 0.6 {
		t.Fatalf("loaded = %+v", loaded)
	}
	if got := len(listGallery(dir)); got != 1 {
		t.Fatalf("gallery = %d", got)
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

func TestGalleryKeepsPreviousImages(t *testing.T) {
	dir := t.TempDir()
	first, err := saveBackground(dir, pngDataURL(t, 320, 240), 1)
	if err != nil {
		t.Fatalf("png: %v", err)
	}
	second, err := saveBackground(dir, jpegDataURL(t, 320, 240), 1)
	if err != nil {
		t.Fatalf("jpeg: %v", err)
	}
	if first.Image == second.Image {
		t.Fatalf("两次导入应是不同的图册项")
	}
	if got := len(listGallery(dir)); got != 2 {
		t.Fatalf("gallery = %d, want 2", got)
	}
	if loadAppearance(dir).Image != second.Image {
		t.Fatalf("导入后应切到新图")
	}
}

func TestUseBackgroundSwitchesAndRejectsUnknown(t *testing.T) {
	dir := t.TempDir()
	first, err := saveBackground(dir, pngDataURL(t, 320, 240), 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := saveBackground(dir, jpegDataURL(t, 320, 240), 1); err != nil {
		t.Fatal(err)
	}
	app, err := useBackground(dir, first.Image)
	if err != nil {
		t.Fatalf("use: %v", err)
	}
	if app.Image != first.Image || loadAppearance(dir).Image != first.Image {
		t.Fatalf("切换失败: %+v", loadAppearance(dir))
	}
	if _, err := useBackground(dir, "nope.png"); err == nil {
		t.Fatal("不存在的图应该报错")
	}
	if _, err := useBackground(dir, "../escape.png"); err == nil {
		t.Fatal("带路径的名字应该报错")
	}
}

func TestResetBackgroundKeepsGallery(t *testing.T) {
	dir := t.TempDir()
	app, err := saveBackground(dir, pngDataURL(t, 320, 240), 0.4)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if err := resetBackground(dir); err != nil {
		t.Fatalf("reset: %v", err)
	}
	loaded := loadAppearance(dir)
	if loaded.Image != "" {
		t.Fatalf("image = %q", loaded.Image)
	}
	if loaded.Opacity != 0.4 {
		t.Fatalf("opacity should be kept, got %v", loaded.Opacity)
	}
	if _, err := os.Stat(filepath.Join(appearanceDir(dir), app.Image)); err != nil {
		t.Fatalf("图册文件不应被 reset 删掉: %v", err)
	}
}

func TestDeleteBackgroundClearsActive(t *testing.T) {
	dir := t.TempDir()
	app, err := saveBackground(dir, pngDataURL(t, 320, 240), 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := deleteBackground(dir, app.Image); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if loadAppearance(dir).Image != "" {
		t.Fatal("删掉当前图后应回到默认")
	}
	if _, err := os.Stat(filepath.Join(appearanceDir(dir), app.Image)); !os.IsNotExist(err) {
		t.Fatal("文件应被删除")
	}
	if _, err := deleteBackground(dir, "../x.png"); err == nil {
		t.Fatal("非法名字应报错")
	}
}

func TestTypographyNormalization(t *testing.T) {
	dir := t.TempDir()
	if err := saveAppearance(dir, Appearance{Font: "Segoe UI", FontSize: 120}); err != nil {
		t.Fatal(err)
	}
	loaded := loadAppearance(dir)
	if loaded.Font != "Segoe UI" || loaded.FontSize != 120 {
		t.Fatalf("读回 = %+v", loaded)
	}
	if got := normalizeFont("Comic Sans MS"); got != "" {
		t.Fatalf("白名单外应回落默认，got %q", got)
	}
	if got := normalizeFontSize(117); got != 100 {
		t.Fatalf("字号只接受 100/110/120，got %d", got)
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

func TestHandleBackgroundByName(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(appearanceDir(dir), 0o755); err != nil {
		t.Fatal(err)
	}
	raw := []byte("\x89PNG\r\n\x1a\nfake2")
	if err := os.WriteFile(filepath.Join(appearanceDir(dir), "bg-1.png"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	k := &Kernel{agentDir: dir}
	rec := httptest.NewRecorder()
	k.handleBackground(rec, httptest.NewRequest(http.MethodGet, "/background?img=bg-1.png", nil))
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), raw) {
		t.Fatalf("按名取图失败: %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	k.handleBackground(rec, httptest.NewRequest(http.MethodGet, "/background?img=../x.png", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("非法名字应 404，got %d", rec.Code)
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
}
