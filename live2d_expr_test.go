package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func writeExprFixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	must := func(rel string, body string) {
		path := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	must("kumi.model3.json", `{"Version":3,"FileReferences":{
		"Moc":"kumi.moc3",
		"Textures":["t.png"],
		"Expressions":[{"Name":"微笑","File":"exp/smile.exp3.json"}]
	}}`)
	must("kumi.moc3", "fake")
	must("t.png", "fake")
	must("kumi.cdi3.json", `{"Version":3,"Parameters":[
		{"Id":"ParamMouthForm","Name":"Mouth Form"},
		{"Id":"ParamCheek","Name":"Cheek Puff"}
	]}`)
	must("exp/smile.exp3.json", `{"Type":"Live2D Expression","Parameters":[]}`)
	must("exp/脸红.exp3.json", `{"Type":"Live2D Expression","Parameters":[]}`)
	must("exp/隐藏水印.exp3.json", `{"Type":"Live2D Expression","Parameters":[]}`)
	return dir
}

func TestBuildExpressionCatalogPrefersModel3(t *testing.T) {
	dir := writeExprFixture(t)
	specs := buildExpressionCatalog(dir)
	if len(specs) == 0 {
		t.Fatal("empty catalog")
	}
	byID := map[string]ExpressionSpec{}
	for _, s := range specs {
		byID[s.ID] = s
	}
	happy, ok := byID["happy"]
	if !ok || happy.Source != "model3" || happy.File == "" {
		t.Fatalf("happy should come from model3, got %+v", happy)
	}
	if _, ok := byID["shy"]; !ok {
		t.Fatal("shy should be discovered from exp/脸红.exp3.json")
	}
	if _, ok := byID["neutral"]; !ok {
		t.Fatal("neutral must always exist")
	}
}

func TestBuildExpressionCatalogMarksWatermarkUtility(t *testing.T) {
	dir := writeExprFixture(t)
	specs := buildExpressionCatalog(dir)
	found := false
	for _, s := range specs {
		if s.Utility {
			found = true
			if s.Label != "隐藏水印" {
				t.Fatalf("utility label = %q", s.Label)
			}
		}
		if !s.Utility && s.Label == "隐藏水印" {
			t.Fatal("watermark must not appear as a normal expression")
		}
	}
	if !found {
		t.Fatal("隐藏水印.exp3.json should be kept as utility")
	}
}

func TestParseExpressionsFileRejectsBroken(t *testing.T) {
	raw := []byte(`{"version":1,"items":[
		{"id":"happy","label":"笑","source":"file","file":"a.exp3.json"},
		{"id":"BAD","label":"bad"},
		{"id":"fileless","label":"x","source":"file"}
	]}`)
	specs, ok := parseExpressionsFile(raw)
	if !ok || len(specs) != 1 || specs[0].ID != "happy" {
		t.Fatalf("got %+v ok=%v", specs, ok)
	}
}

func TestEnsureExpressionsWritesCache(t *testing.T) {
	dir := writeExprFixture(t)
	specs := ensureExpressions(dir, dir)
	if len(specs) == 0 {
		t.Fatal("expected specs")
	}
	raw, err := os.ReadFile(filepath.Join(dir, live2DExpressionsFile))
	if err != nil {
		t.Fatalf("cache not written: %v", err)
	}
	var f expressionFile
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatalf("bad cache: %v", err)
	}
	if f.Version != live2DExpressionsVersion || len(f.Items) == 0 {
		t.Fatalf("unexpected cache %+v", f)
	}
	// 第二次应从缓存读，结果稳定。
	again := ensureExpressions(dir, dir)
	if len(again) != len(specs) {
		t.Fatalf("cache mismatch %d != %d", len(again), len(specs))
	}
}

func TestShyFallbackLeavesCheekToFaceRedLine(t *testing.T) {
	ops, ok := paramExpressions["shy"]
	if !ok || len(ops) == 0 {
		t.Fatal("shy fallback should keep its mouth-form op")
	}
	for _, op := range ops {
		if op.ID == "ParamCheek" {
			t.Fatalf("shy fallback must not write ParamCheek (FaceRedLine owns it): %+v", op)
		}
	}
}

func TestBuildExpressionCatalogPrefersVTubeHotkey(t *testing.T) {
	dir := t.TempDir()
	expDir := filepath.Join(dir, "exp")
	if err := os.MkdirAll(expDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(expDir, "\u8138\u7ea2.exp3.json"), []byte(`{"Type":"Live2D Expression","Parameters":[]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	vtb := `{"Hotkeys":[{"Name":"\u8138\u7ea2","Action":"ToggleExpression","File":"\u8138\u7ea2.exp3.json"}]}`
	if err := os.WriteFile(filepath.Join(dir, "m.vtube.json"), []byte(vtb), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "m.model3.json"), []byte(`{"Version":3,"FileReferences":{"Moc":"m.moc3"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	specs := buildExpressionCatalog(dir)
	var shy *ExpressionSpec
	for i := range specs {
		if specs[i].ID == "shy" {
			shy = &specs[i]
		}
	}
	if shy == nil {
		t.Fatalf("shy missing: %+v", specs)
	}
	if shy.Level != "vts" {
		t.Fatalf("level = %q, want vts", shy.Level)
	}
	if shy.Evidence != "\u8138\u7ea2" {
		t.Fatalf("evidence = %q", shy.Evidence)
	}
	if shy.File != "exp/\u8138\u7ea2.exp3.json" {
		t.Fatalf("file = %q", shy.File)
	}
}
