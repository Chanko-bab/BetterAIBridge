package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func trayTestPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(30 + x*3), G: uint8(70 + y*2), B: 190, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func trayTestDataURL(raw []byte) string {
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(raw)
}

func trayTestDraft(t *testing.T) CreateDraft {
	t.Helper()
	return CreateDraft{
		Name: "Nova", UserNickname: "阿辰", Style: "温柔共情",
		APIKey: "test-key", BaseURL: "http://example.invalid/v1", Model: "mock",
	}
}

func TestTrayIconPresetsCatalogIncludesSix64PixelPNGs(t *testing.T) {
	presets := (&AppService{}).TrayIconPresets()
	if len(presets) != 6 {
		t.Fatalf("want 6 presets, got %d", len(presets))
	}
	want := []struct{ id, name string }{
		{"bluefish", "小蓝鱼"},
		{"qingbo", "青波鱼"},
		{"yezhou", "叶舟鱼"},
		{"nuanyang", "暖阳鱼"},
		{"taoxin", "桃心鱼"},
		{"yuemian", "月眠鱼"},
	}
	seen := map[string]bool{}
	for i, preset := range presets {
		if preset.ID != want[i].id || preset.Name != want[i].name {
			t.Fatalf("preset %d = %+v, want %+v", i, preset, want[i])
		}
		if seen[preset.ID] {
			t.Fatalf("duplicate preset id %q", preset.ID)
		}
		seen[preset.ID] = true
		const prefix = "data:image/png;base64,"
		if !strings.HasPrefix(preset.DataURL, prefix) {
			t.Fatalf("%s data URL missing PNG prefix", preset.ID)
		}
		raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(preset.DataURL, prefix))
		if err != nil {
			t.Fatalf("%s data URL: %v", preset.ID, err)
		}
		if _, err := decodeTrayIconPNG(raw); err != nil {
			t.Fatalf("%s embedded PNG invalid: %v", preset.ID, err)
		}
	}
	if presets[0].ID != trayIconDefaultID {
		t.Fatalf("first preset must be the current default fish, got %q", presets[0].ID)
	}
	defaultRaw, _ := trayIconPresetPNG(trayIconDefaultID)
	if !bytes.Equal(loadAgentTrayIcon(t.TempDir(), ""), defaultRaw) {
		t.Fatal("missing trayIcon choice should load the original default fish bytes")
	}
}

func TestNormalizeTrayIconChoice(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"", ""},
		{"preset:bluefish", "preset:bluefish"},
		{"  preset:yuemian  ", "preset:yuemian"},
		{"custom", "custom"},
	} {
		got, err := normalizeTrayIconChoice(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("normalize(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
		}
	}
	for _, bad := range []string{"bluefish", "preset:unknown", "preset:", "avatar", "custom:x"} {
		if got, err := normalizeTrayIconChoice(bad); err == nil {
			t.Fatalf("normalize(%q) should fail, got %q", bad, got)
		}
	}
}

func TestNormalizeTrayIconDataURLReencodesAndValidates(t *testing.T) {
	raw := trayTestPNG(t, trayIconPixels, trayIconPixels)
	withTrailing := append(append([]byte{}, raw...), make([]byte, 2048)...)
	got, err := normalizeTrayIconDataURL(trayTestDataURL(withTrailing))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) >= len(withTrailing) {
		t.Fatalf("re-encoded PNG should drop trailing junk: %d -> %d", len(withTrailing), len(got))
	}
	if _, err := decodeTrayIconPNG(got); err != nil {
		t.Fatalf("normalized PNG invalid: %v", err)
	}
	if _, err := normalizeTrayIconDataURL(trayTestDataURL(trayTestPNG(t, 63, 64))); err == nil {
		t.Fatal("non-64×64 PNG must fail")
	}
	if _, err := normalizeTrayIconDataURL("data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(raw)); err == nil {
		t.Fatal("non-PNG data URL must fail")
	}
	if _, err := normalizeTrayIconDataURL("data:image/png;base64,not-base64!"); err == nil {
		t.Fatal("invalid base64 must fail")
	}
	if _, err := normalizeTrayIconDataURL("data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("not an image"))); err == nil {
		t.Fatal("disguised bytes must fail")
	}
	tooLarge := trayTestPNG(t, trayIconPixels, trayIconPixels)
	tooLarge = append(tooLarge, make([]byte, trayIconMaxBytes)...)
	if _, err := normalizeTrayIconDataURL(trayTestDataURL(tooLarge)); err == nil {
		t.Fatal("oversized PNG must fail")
	}
}

func TestNormalizeTrayIconDataURLPreservesTransparency(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, trayIconPixels, trayIconPixels))
	img.SetNRGBA(3, 4, color.NRGBA{R: 20, G: 130, B: 210, A: 96})
	img.SetNRGBA(63, 63, color.NRGBA{R: 240, G: 180, B: 70, A: 0})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	got, err := normalizeTrayIconDataURL(trayTestDataURL(buf.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := png.Decode(bytes.NewReader(got))
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, a1 := decoded.At(3, 4).RGBA()
	_, _, _, a2 := decoded.At(63, 63).RGBA()
	if a1>>8 != 96 || a2 != 0 {
		t.Fatalf("transparency changed: alpha at (3,4)=%d, at (63,63)=%d", a1>>8, a2>>8)
	}
}

func TestCreateAgentFromDraftPersistsPresetTrayIcon(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	draft := trayTestDraft(t)
	draft.TrayIcon = "preset:yuemian"
	view, err := svc.CreateAgentFromDraft(draft, "# 我是谁\n我是 Nova。\n")
	if err != nil {
		t.Fatal(err)
	}
	if view.TrayIcon != "preset:yuemian" {
		t.Fatalf("returned trayIcon = %q", view.TrayIcon)
	}
	reloaded, err := openStore(st.Root)
	if err != nil {
		t.Fatal(err)
	}
	got, err := reloaded.Get(view.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if got.TrayIcon != "preset:yuemian" {
		t.Fatalf("persisted trayIcon = %q", got.TrayIcon)
	}
	if _, err := os.Stat(trayIconConfigPath(st.AgentDir(view.Slug))); !os.IsNotExist(err) {
		t.Fatalf("preset selection should not write a custom PNG, stat err=%v", err)
	}
}

func TestCreateAgentFromDraftPersistsCustomTrayIcon(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	draft := trayTestDraft(t)
	draft.TrayIcon = trayIconCustom
	draft.TrayIconData = trayTestDataURL(trayTestPNG(t, trayIconPixels, trayIconPixels))
	view, err := svc.CreateAgentFromDraft(draft, "# 我是谁\n我是 Nova。\n")
	if err != nil {
		t.Fatal(err)
	}
	if view.TrayIcon != trayIconCustom {
		t.Fatalf("returned trayIcon = %q", view.TrayIcon)
	}
	stored, err := os.ReadFile(trayIconConfigPath(st.AgentDir(view.Slug)))
	if err != nil {
		t.Fatal(err)
	}
	if len(stored) > trayIconMaxBytes {
		t.Fatalf("stored tray icon is %d bytes", len(stored))
	}
	if _, err := decodeTrayIconPNG(stored); err != nil {
		t.Fatalf("stored PNG invalid: %v", err)
	}
	if got := loadAgentTrayIcon(st.AgentDir(view.Slug), view.TrayIcon); !bytes.Equal(got, stored) {
		t.Fatal("runtime did not load the persisted custom tray icon")
	}
}

func TestCreateAgentRejectsBadTrayIconWithoutCreatingAgent(t *testing.T) {
	for name, mutate := range map[string]func(*CreateDraft){
		"unknown preset": func(d *CreateDraft) { d.TrayIcon = "preset:nope" },
		"custom without PNG": func(d *CreateDraft) {
			d.TrayIcon = trayIconCustom
			d.TrayIconData = "data:image/png;base64,AAAA"
		},
		"wrong dimensions": func(d *CreateDraft) {
			d.TrayIcon = trayIconCustom
			d.TrayIconData = trayTestDataURL(trayTestPNG(t, 32, 32))
		},
	} {
		t.Run(name, func(t *testing.T) {
			st, err := openStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			svc := &AppService{store: st, mode: "selector"}
			draft := trayTestDraft(t)
			mutate(&draft)
			if _, err := svc.CreateAgentFromDraft(draft, "# 我是谁\n我是 Nova。\n"); err == nil {
				t.Fatal("bad tray icon should reject creation")
			}
			agents, err := st.Agents()
			if err != nil {
				t.Fatal(err)
			}
			if len(agents) != 0 {
				t.Fatalf("bad tray icon still created an agent: %+v", agents)
			}
		})
	}
}

func TestLoadAgentTrayIconFallsBackOnMissingOrCorruptCustomFile(t *testing.T) {
	dir := t.TempDir()
	defaultRaw := defaultTrayIconPNG()
	if got := loadAgentTrayIcon(dir, trayIconCustom); !bytes.Equal(got, defaultRaw) {
		t.Fatal("missing custom file should fall back to the default fish")
	}
	if err := os.MkdirAll(filepath.Dir(trayIconConfigPath(dir)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(trayIconConfigPath(dir), []byte("broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := loadAgentTrayIcon(dir, trayIconCustom); !bytes.Equal(got, defaultRaw) {
		t.Fatal("corrupt custom file should fall back to the default fish")
	}
	if err := os.WriteFile(trayIconConfigPath(dir), trayTestPNG(t, 32, 32), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := loadAgentTrayIcon(dir, trayIconCustom); !bytes.Equal(got, defaultRaw) {
		t.Fatal("wrong-size custom file should fall back to the default fish")
	}
	if got := loadAgentTrayIcon(dir, "preset:not-there"); !bytes.Equal(got, defaultRaw) {
		t.Fatal("unknown preset should fall back to the default fish")
	}
}

func TestCustomTrayIconSurvivesArchiveRoundtrip(t *testing.T) {
	t.Setenv("BAB_ARCHIVE_DIR", t.TempDir())
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	draft := trayTestDraft(t)
	draft.TrayIcon = trayIconCustom
	draft.TrayIconData = trayTestDataURL(trayTestPNG(t, trayIconPixels, trayIconPixels))
	view, err := svc.CreateAgentFromDraft(draft, "# 我是谁\n我是 Nova。\n")
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile(trayIconConfigPath(st.AgentDir(view.Slug)))
	if err != nil {
		t.Fatal(err)
	}
	path, err := svc.ExportAgentArchive(view.Slug, true)
	if err != nil {
		t.Fatal(err)
	}
	dst, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	imported, err := dst.ImportAgentArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	if imported.TrayIcon != trayIconCustom {
		t.Fatalf("imported trayIcon = %q", imported.TrayIcon)
	}
	got, err := os.ReadFile(trayIconConfigPath(dst.AgentDir(imported.Slug)))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatal("custom tray icon bytes changed across archive roundtrip")
	}
}
