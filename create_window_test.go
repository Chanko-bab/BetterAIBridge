package main

import "testing"

func TestCreateWindowSizeFitsScreenWorkArea(t *testing.T) {
	cases := []struct {
		name         string
		workW, workH int
		wantW, wantH int
	}{
		{"1080p 100% 工作区按默认纵向纸", 1920, 1040, 620, 900},
		{"1080p 125%：高度让出边距", 1536, 816, 620, 792},
		{"1366×768：高度再收一点", 1366, 728, 620, 704},
		{"拿不到屏幕信息时用默认", 0, 0, 620, 900},
		{"很窄的工作区不把窗压到不可用", 500, 500, 480, 560},
	}
	for _, tc := range cases {
		w, h := createWindowSize(tc.workW, tc.workH)
		if w != tc.wantW || h != tc.wantH {
			t.Fatalf("%s：createWindowSize(%d,%d) = %dx%d，想要 %dx%d",
				tc.name, tc.workW, tc.workH, w, h, tc.wantW, tc.wantH)
		}
		if w > 620 || h > 900 {
			t.Fatalf("%s：默认尺寸不该被放大：%dx%d", tc.name, w, h)
		}
	}
	// 工作区充足时始终是纵向比例（620×900），不随页面变化。
	if w, h := createWindowSize(2560, 1400); w*10 >= h*7 {
		t.Fatalf("默认创建窗应保持纵向：%dx%d", w, h)
	}
}
