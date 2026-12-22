package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClampViewKeepsRanges(t *testing.T) {
	got := clampView(Live2DView{Scale: 9, OffsetX: -400, OffsetY: 400})
	if got.Scale != 1.6 || got.OffsetX != -100 || got.OffsetY != 100 {
		t.Fatalf("unexpected clamp: %+v", got)
	}
	if got.Version != live2DViewVersion || got.IdleMotion == nil || !*got.IdleMotion {
		t.Fatalf("clampView should stamp version and default idleMotion: %+v", got)
	}
}

func TestReadLive2DViewDefaultsWhenMissing(t *testing.T) {
	root := t.TempDir()
	got := readLive2DView(root, "agent-1")
	if got.Scale != 1 || got.OffsetX != 0 || got.OffsetY != 0 {
		t.Fatalf("unexpected default: %+v", got)
	}
	if got.IdleMotion == nil || !*got.IdleMotion || got.Version != live2DViewVersion {
		t.Fatalf("unexpected default idle/version: %+v", got)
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

func TestReadLive2DViewMigratesLegacyScale(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "live2d", "legacy")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	legacy := `{"scale":1.6,"offsetX":0,"offsetY":0,"exprWeight":1,"ampScale":1}`
	if err := os.WriteFile(filepath.Join(dir, live2DViewFile), []byte(legacy), 0o644); err != nil {
		t.Fatal(err)
	}
	got := readLive2DView(root, "legacy")
	if got.Scale != 1 {
		t.Fatalf("legacy scale = %v, want 1", got.Scale)
	}
	if got.Version != live2DViewVersion {
		t.Fatalf("version = %d, want %d", got.Version, live2DViewVersion)
	}

	// 新文件保留用户自己调的值。
	fresh := `{"version":2,"scale":1.4,"idleMotion":true}`
	if err := os.WriteFile(filepath.Join(dir, live2DViewFile), []byte(fresh), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readLive2DView(root, "legacy"); got.Scale != 1.4 {
		t.Fatalf("fresh scale = %v, want 1.4", got.Scale)
	}
}

// O-06/O-05：旧 view.json 的 exprWeight / ampScale / 背景字段读入不崩、被忽略，也不会再写回。
func TestReadLive2DViewIgnoresRemovedFields(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "live2d", "agent-1")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	old := `{"version":2,"scale":1.3,"offsetX":12,"offsetY":-8,"exprWeight":0.3,"ampScale":2,` +
		`"bg":"bg.png","bgType":"video","bgFit":"contain","bgOpacity":0.4,"bgEnabled":true,"idleMotion":false}`
	if err := os.WriteFile(filepath.Join(dir, live2DViewFile), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	got := readLive2DView(root, "agent-1")
	if got.Scale != 1.3 || got.OffsetX != 12 || got.OffsetY != -8 || got.IdleMotion == nil || *got.IdleMotion {
		t.Fatalf("removed fields should not change current settings: %+v", got)
	}
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"exprWeight"`, `"ampScale"`, `"bg"`, `"bgType"`, `"bgFit"`, `"bgOpacity"`, `"bgEnabled"`} {
		if strings.Contains(string(raw), key) {
			t.Fatalf("removed field %s still serialized: %s", key, raw)
		}
	}
}

// 保存只写当前字段并带版本；读回保留用户调过的 大小/左右/上下/微动（修复保存缺 version 导致 scale 被重置）。
func TestSaveLive2DViewRoundTripKeepsCurrentFieldsOnly(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	created, err := svc.CreateAgent("Nova", "安静", "搭档", "20", "165", "50")
	if err != nil {
		t.Fatal(err)
	}
	slug := created.Agent.Slug
	off := false
	if err := svc.SaveLive2DView(slug, Live2DView{Scale: 1.37, OffsetX: 12, OffsetY: -8, IdleMotion: &off}); err != nil {
		t.Fatal(err)
	}
	got := svc.Live2DView(slug)
	if got.Scale != 1.37 || got.OffsetX != 12 || got.OffsetY != -8 || got.IdleMotion == nil || *got.IdleMotion {
		t.Fatalf("view roundtrip lost settings: %+v", got)
	}
	if got.Version != live2DViewVersion {
		t.Fatalf("version = %d, want %d", got.Version, live2DViewVersion)
	}
	raw, err := os.ReadFile(filepath.Join(st.Root, "live2d", slug, live2DViewFile))
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"exprWeight", "ampScale", "bgType", "bgFit", "bgOpacity", "bgEnabled", `"bg"`} {
		if strings.Contains(string(raw), key) {
			t.Fatalf("saved view.json still contains %s: %s", key, raw)
		}
	}
}

// O-05：旧的 live2d/<slug>/bg/ 不再由静态层暴露；模型文件仍正常可读。
func TestServeLive2DFilesOnlyServesModel(t *testing.T) {
	root := t.TempDir()
	modelDir := filepath.Join(root, "live2d", "agent-1", "model")
	bgDir := filepath.Join(root, "live2d", "agent-1", "bg")
	if err := os.MkdirAll(modelDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(bgDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(modelDir, "model3.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bgDir, "bg.png"), []byte("old-bg"), 0o644); err != nil {
		t.Fatal(err)
	}
	handler := serveLive2DFiles(root)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/live2d/agent-1/model/model3.json", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("model file status = %d, want 200", rec.Code)
	}
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/live2d/agent-1/bg/bg.png", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("old live2d bg status = %d, want 404", rec.Code)
	}
}
