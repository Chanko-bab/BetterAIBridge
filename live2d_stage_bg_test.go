package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestStageBackgroundDefaultsEmptyAndKeepsAppearanceSeparate(t *testing.T) {
	agentDir := t.TempDir()
	if bg := loadStageBackground(agentDir); bg.Image != "" || bg.Opacity != 1 {
		t.Fatalf("stage background should default to none/1: %+v", bg)
	}
	appBefore, err := saveBackground(agentDir, pngDataURL(t, 320, 240), 0.5)
	if err != nil {
		t.Fatalf("save appearance background: %v", err)
	}
	if bg := loadStageBackground(agentDir); bg.Image != "" {
		t.Fatalf("appearance image leaked into stage background: %+v", bg)
	}
	if got := listStageBgGallery(agentDir); len(got) != 0 {
		t.Fatalf("appearance image leaked into stage gallery: %+v", got)
	}
	stage, err := saveStageBgImage(agentDir, pngDataURL(t, 320, 240), 0.2)
	if err != nil {
		t.Fatalf("save stage image: %v", err)
	}
	if stage.Image == "" || stage.Opacity != 0.3 {
		t.Fatalf("stage image should be selected with opacity clamped to 0.3: %+v", stage)
	}
	appAfter := loadAppearance(agentDir)
	if appAfter.Image != appBefore.Image || appAfter.Opacity != appBefore.Opacity {
		t.Fatalf("stage background changed appearance: before=%+v after=%+v", appBefore, appAfter)
	}
	second, err := saveStageBgImage(agentDir, jpegDataURL(t, 320, 240), 0.75)
	if err != nil || second.Image == "" || second.Image == stage.Image {
		t.Fatalf("second stage image: %+v %v", second, err)
	}
	if len(listStageBgGallery(agentDir)) != 2 {
		t.Fatalf("stage gallery should hold 2 images, got %d", len(listStageBgGallery(agentDir)))
	}
	if got, err := useStageBg(agentDir, stage.Image); err != nil || got.Image != stage.Image {
		t.Fatalf("switch stage background: %+v %v", got, err)
	}
	if err := setStageBgOpacity(agentDir, 9); err != nil {
		t.Fatal(err)
	}
	if bg := loadStageBackground(agentDir); bg.Opacity != 1 || bg.Image != stage.Image {
		t.Fatalf("opacity should clamp to 1 without changing image: %+v", bg)
	}
	if _, err := deleteStageBg(agentDir, stage.Image); err != nil {
		t.Fatal(err)
	}
	if bg := loadStageBackground(agentDir); bg.Image != "" {
		t.Fatalf("deleting active stage image should return to none: %+v", bg)
	}
	if len(listStageBgGallery(agentDir)) != 1 {
		t.Fatal("deleting active image should keep the other stage image")
	}
	if _, err := saveStageBgImage(agentDir, "data:image/png;base64,aGVsbG8=", 1); err == nil {
		t.Fatal("invalid/tiny stage image should keep existing validation")
	}
}

func TestStageBackgroundRoutesOnlyOwnedGalleryImages(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.Create("枫")
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, slug: agent.Slug}
	if view := svc.StageBackground(); view["started"] != true || view["hasImage"] != false {
		t.Fatalf("new agent should start with no stage background: %+v", view)
	}
	if err := svc.SaveStageBackground(pngDataURL(t, 320, 240), 0.65); err != nil {
		t.Fatalf("save stage background: %v", err)
	}
	view := svc.StageBackground()
	name, _ := view["image"].(string)
	if view["hasImage"] != true || name == "" || view["opacity"] != 0.65 {
		t.Fatalf("saved stage background not reported: %+v", view)
	}
	gallery := svc.StageBackgroundGallery()
	if len(gallery) != 1 || gallery[0].Name != name || !gallery[0].Active {
		t.Fatalf("stage gallery mismatch: %+v", gallery)
	}
	handler := serveStageBackgroundFiles(st.Root)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stage-bg/"+agent.Slug+"/"+name, nil))
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), "image/png") {
		t.Fatalf("stage image route: code=%d type=%q", rec.Code, rec.Header().Get("Content-Type"))
	}
	for _, path := range []string{
		"/stage-bg/" + agent.Slug + "/missing.png",
		"/stage-bg/" + agent.Slug + "/../appearance.json",
		"/stage-bg/no-such-agent/" + name,
		"/stage-bg/" + agent.Slug + "/not-image.txt",
	} {
		bad := httptest.NewRecorder()
		handler.ServeHTTP(bad, httptest.NewRequest(http.MethodGet, path, nil))
		if bad.Code != http.StatusNotFound {
			t.Fatalf("route %q should 404, got %d", path, bad.Code)
		}
	}
	if _, err := os.Stat(stageBgDir(st.AgentDir(agent.Slug)) + string(os.PathSeparator) + name); err != nil {
		t.Fatalf("stage file should live in stage gallery: %v", err)
	}
}
