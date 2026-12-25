//go:build windows

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/w32"
)

// The Windows tray path is Wails' CreateSmallHIconFromImage. Exercise that real
// conversion for every embedded preset and a canonical custom PNG, so a bad
// encoding cannot silently fall back to the executable icon at runtime.
func TestTrayIconBytesConvertToNativeWindowsIcons(t *testing.T) {
	presets := (&AppService{}).TrayIconPresets()
	icons := make([][]byte, 0, len(presets)+1)
	for _, preset := range presets {
		raw, err := trayIconPresetPNG(preset.ID)
		if err != nil {
			t.Fatal(err)
		}
		icons = append(icons, raw)
	}
	icons = append(icons, trayTestPNG(t, trayIconPixels, trayIconPixels))
	for i, raw := range icons {
		handle, err := w32.CreateSmallHIconFromImage(raw)
		if err != nil {
			t.Fatalf("icon %d: CreateSmallHIconFromImage: %v", i, err)
		}
		if handle == 0 {
			t.Fatalf("icon %d: CreateSmallHIconFromImage returned a null handle", i)
		}
		w32.DestroyIcon(handle)
	}
}

func TestTrayIconCorruptFileDoesNotPanicWhenResolving(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(trayIconConfigPath(dir)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(trayIconConfigPath(dir), []byte("not a png"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := loadAgentTrayIcon(dir, trayIconCustom); len(got) == 0 {
		t.Fatal("corrupt custom tray icon must still resolve to a usable default")
	}
}
