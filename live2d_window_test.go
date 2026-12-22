package main

import (
	"os"
	"path/filepath"
	"testing"
)

func primaryArea() live2DWorkArea {
	return live2DWorkArea{X: 0, Y: 0, Width: 1920, Height: 1040}
}

func TestLive2DWindowStateDefaults(t *testing.T) {
	dir := t.TempDir()
	st := loadLive2DWindowState(dir)
	if st.Width != defaultLive2DWindowWidth || st.Height != defaultLive2DWindowHeight {
		t.Fatalf("默认尺寸不对：%+v", st)
	}
	if st.X != 0 || st.Y != 0 {
		t.Fatalf("没记过位置时不该伪造位置：%+v", st)
	}
}

func TestLive2DWindowStateRoundTripAndClamp(t *testing.T) {
	dir := t.TempDir()
	want := live2DWindowState{Width: 420, Height: 600, X: 120, Y: 64}
	if err := saveLive2DWindowState(dir, want); err != nil {
		t.Fatalf("save: %v", err)
	}
	if got := loadLive2DWindowState(dir); got != want {
		t.Fatalf("roundtrip: want %+v got %+v", want, got)
	}
	if _, err := os.Stat(live2DWindowStatePath(dir)); err != nil {
		t.Fatalf("state file should live at entity/config/live2d_window.json: %v", err)
	}
	// 过小/过大的尺寸都被夹回合法区间。
	if err := saveLive2DWindowState(dir, live2DWindowState{Width: 10, Height: 99999}); err != nil {
		t.Fatalf("save clamped: %v", err)
	}
	got := loadLive2DWindowState(dir)
	if got.Width != minLive2DWindowWidth || got.Height != maxLive2DWindowHeight {
		t.Fatalf("clamp size: %+v", got)
	}
}

func TestLive2DWindowStateIgnoresBrokenJSON(t *testing.T) {
	dir := t.TempDir()
	path := live2DWindowStatePath(dir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := loadLive2DWindowState(dir)
	if got.Width != defaultLive2DWindowWidth || got.Height != defaultLive2DWindowHeight {
		t.Fatalf("坏文件应退回默认：%+v", got)
	}
	// 旧/半截文件里 width=0 不能把窗口夹成最小尺寸。
	if err := os.WriteFile(path, []byte(`{"x":100,"y":200}`), 0o644); err != nil {
		t.Fatal(err)
	}
	got = loadLive2DWindowState(dir)
	if got.Width != defaultLive2DWindowWidth || got.Height != defaultLive2DWindowHeight || got.X != 100 || got.Y != 200 {
		t.Fatalf("缺尺寸字段应保留默认尺寸：%+v", got)
	}
}

func TestLive2DWindowAllowsOverhangButKeepsGrabStrip(t *testing.T) {
	areas := []live2DWorkArea{primaryArea()}
	cases := []struct {
		x, y, w, h int
		wantX      int
		wantY      int
	}{
		// 越界不再整窗夹回：至少留 48 DIP 可抓，其余可自由悬出桌面。
		{-500, -500, 360, 520, -360 + live2DWindowKeepVisible, -520 + live2DWindowKeepVisible},
		{99999, 99999, 360, 520, 1920 - live2DWindowKeepVisible, 1040 - live2DWindowKeepVisible},
		{1800, 900, 360, 520, 1800, 900},
		{100, 80, 360, 520, 100, 80},
		// 比工作区还大时可在“仍有 48 DIP 可见”的范围内任意摆，不再钉在左上角。
		{500, 500, 3000, 3000, 500, 500},
		{99999, 99999, 3000, 3000, 1920 - live2DWindowKeepVisible, 1040 - live2DWindowKeepVisible},
	}
	for _, c := range cases {
		x, y := clampLive2DWindowRect(c.x, c.y, c.w, c.h, areas)
		if x != c.wantX || y != c.wantY {
			t.Fatalf("clamp(%d,%d,%d,%d) = %d,%d want %d,%d", c.x, c.y, c.w, c.h, x, y, c.wantX, c.wantY)
		}
	}
	// 没有屏幕信息时不乱改。
	if x, y := clampLive2DWindowRect(12, 34, 200, 300, nil); x != 12 || y != 34 {
		t.Fatalf("no areas should pass through: %d,%d", x, y)
	}
}

func TestLive2DWindowDefaultAndOffscreenRecovery(t *testing.T) {
	areas := []live2DWorkArea{primaryArea()}
	x, y := defaultLive2DWindowRect(defaultLive2DWindowWidth, defaultLive2DWindowHeight, areas)
	wantX := 1920 - defaultLive2DWindowWidth - live2DWindowMargin
	wantY := 1040 - defaultLive2DWindowHeight - live2DWindowMargin
	if x != wantX || y != wantY {
		t.Fatalf("default rect = %d,%d want %d,%d", x, y, wantX, wantY)
	}
	// 没存位置 → 默认位；存到屏幕外（拔掉副屏/改分辨率）→ 拉回到仍留可抓段，而不是强制整窗进屏。
	eff := effectiveLive2DWindowRect(live2DWindowState{Width: 360, Height: 520}, areas)
	if eff.X != wantX || eff.Y != wantY {
		t.Fatalf("unset position should use default: %+v", eff)
	}
	eff = effectiveLive2DWindowRect(live2DWindowState{Width: 360, Height: 520, X: -4000, Y: 5000}, areas)
	if eff.X != -360+live2DWindowKeepVisible || eff.Y != 1040-live2DWindowKeepVisible {
		t.Fatalf("offscreen position should keep a grab strip: %+v", eff)
	}
	// 用户主动拖出的部分悬空位置要原样保留。
	eff = effectiveLive2DWindowRect(live2DWindowState{Width: 360, Height: 520, X: 1800, Y: 900}, areas)
	if eff.X != 1800 || eff.Y != 900 {
		t.Fatalf("saved overhang should be respected: %+v", eff)
	}
}

func TestLive2DWindowClampMultiScreen(t *testing.T) {
	// 副屏在主屏左侧（负坐标），模拟拖动跨屏。
	areas := []live2DWorkArea{
		{X: 0, Y: 0, Width: 1920, Height: 1040},
		{X: -1920, Y: 0, Width: 1920, Height: 1040},
	}
	if x, y := clampLive2DWindowRect(-900, 100, 360, 520, areas); x != -900 || y != 100 {
		t.Fatalf("left screen position should be kept: %d,%d", x, y)
	}
	// 跨到左屏边缘/外侧：仍允许悬出，只在会完全丢抓点时拉回。
	if x, y := clampLive2DWindowRect(-2100, 100, 360, 520, areas); x != -2100 || y != 100 {
		t.Fatalf("-2100 should stay as partial overhang: %d,%d", x, y)
	}
	if x, y := clampLive2DWindowRect(-99999, 100, 360, 520, areas); x != -1920-360+live2DWindowKeepVisible || y != 100 {
		t.Fatalf("far left should keep grab strip on left screen: %d,%d", x, y)
	}
	// 跨在中间：允许已悬在右屏左缘之外，不强行推回 x=0。
	if x, _ := clampLive2DWindowRect(-100, 100, 360, 520, areas); x != -100 {
		t.Fatalf("overhanging across screen seam = %d want -100", x)
	}
	// 完全在屏幕外 → 归到最近的工作区并保留可抓段。
	if x, y := clampLive2DWindowRect(5000, 5000, 360, 520, areas); x != 1920-live2DWindowKeepVisible || y != 1040-live2DWindowKeepVisible {
		t.Fatalf("far offscreen should land in nearest area with grab strip: %d,%d", x, y)
	}
}

func TestLive2DWindowMinimumIsRelaxedAndMaxKept(t *testing.T) {
	if minLive2DWindowWidth != 140 || minLive2DWindowHeight != 140 {
		t.Fatalf("min size changed unexpectedly: %dx%d", minLive2DWindowWidth, minLive2DWindowHeight)
	}
	if maxLive2DWindowWidth != 900 || maxLive2DWindowHeight != 1400 {
		t.Fatalf("max size should stay 900x1400: %dx%d", maxLive2DWindowWidth, maxLive2DWindowHeight)
	}
	w, h := clampLive2DWindowSize(20, 30)
	if w != 140 || h != 140 {
		t.Fatalf("tiny request should clamp to relaxed min: %dx%d", w, h)
	}
}

func TestLive2DWindowStateMap(t *testing.T) {
	st := live2DWindowState{Width: 380, Height: 560, X: 20, Y: 30}
	m := live2DWindowStateMap(true, st)
	if m["open"] != true || m["width"] != 380 || m["height"] != 560 || m["x"] != 20 || m["y"] != 30 {
		t.Fatalf("unexpected map: %+v", m)
	}
	if m["minWidth"] != minLive2DWindowWidth || m["maxHeight"] != maxLive2DWindowHeight ||
		m["defaultWidth"] != defaultLive2DWindowWidth || m["defaultHeight"] != defaultLive2DWindowHeight {
		t.Fatalf("limits/defaults missing: %+v", m)
	}
}
