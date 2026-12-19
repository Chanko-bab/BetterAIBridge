package main

import "testing"

// 标尺回归：这几条是 B 方案（抬高关键词增量）定下的验收线，
// 以后改 emotion_params.json 时如果把它们跑坏了，这里会先红。
func TestEmotionCalibrationTargets(t *testing.T) {
	cases := []struct {
		style, script string
		hours         float64
		wantEnter     int // -1 表示「至少 1 次」
		label         string
	}{
		{"傲娇", "被骂", 1, -1, "一句重话能攒出提示"},
		{"清冷理智", "被骂", 1, 0, "冷静型不该被三句话顶进提示"},
		{"温柔共情", "被夸", 2, 0, "日常夸赞不该进提示"},
		{"直率火爆", "被骂", 1, -1, "火爆型三句话内就该炸"},
	}
	for _, c := range cases {
		rep, err := runEmotionSim(c.style, c.script, c.hours)
		if err != nil {
			t.Fatalf("%s: %v", c.label, err)
		}
		switch {
		case c.wantEnter == -1 && rep.EnterCount < 1:
			t.Fatalf("%s：%s/%s 跨提示线 %d 次，期望至少 1 次", c.label, c.style, c.script, rep.EnterCount)
		case c.wantEnter == 0 && rep.EnterCount != 0:
			t.Fatalf("%s：%s/%s 跨提示线 %d 次，期望 0 次", c.label, c.style, c.script, rep.EnterCount)
		}
	}
}

// 单句重话的幅度：中心化显示轴（-50…0…50）下，愤怒峰值 +7.5…+20
// （太低等于没反应，太高等于一句话就满）。
func TestSingleInsultAmplitude(t *testing.T) {
	rep, err := runEmotionSim("傲娇", "一句重话", 1)
	if err != nil {
		t.Fatal(err)
	}
	var peak float64
	for _, e := range rep.Peaks {
		if e.Key == "anger" {
			peak = e.Peak
		}
	}
	off := peak
	if off < 7.5 || off > 20 {
		t.Fatalf("傲娇被骂一句的愤怒峰值 = %.1f，期望偏移 7.5–20", peak)
	}
}
