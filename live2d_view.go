package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// Live2DView 是用户对某个立绘的显示覆盖层，独立于派生的 actions/expressions。
type Live2DView struct {
	Scale      float64 `json:"scale"`
	OffsetX    float64 `json:"offsetX"`
	OffsetY    float64 `json:"offsetY"`
	ExprWeight float64 `json:"exprWeight"`
	AmpScale   float64 `json:"ampScale"`
}

const live2DViewFile = "view.json"

func defaultLive2DView() Live2DView {
	// 1.28 让模型大约铺满舞台宽度，上下由舞台滚动查看。
	return Live2DView{Scale: 1, OffsetX: 0, OffsetY: 0, ExprWeight: 1, AmpScale: 1}
}

func (v Live2DView) normalized() Live2DView {
	out := v
	if out.Scale < 0.6 || out.Scale > 1.6 {
		out.Scale = 1
	}
	if out.OffsetX < -120 || out.OffsetX > 120 {
		out.OffsetX = 0
	}
	if out.OffsetY < -120 || out.OffsetY > 120 {
		out.OffsetY = 0
	}
	if out.ExprWeight < 0.3 || out.ExprWeight > 1 {
		out.ExprWeight = 1
	}
	if out.AmpScale < 0.6 || out.AmpScale > 1.5 {
		out.AmpScale = 1
	}
	return out
}

func readLive2DView(root, slug string) Live2DView {
	view := defaultLive2DView()
	if !live2DSlugPattern.MatchString(slug) {
		return view
	}
	raw, err := os.ReadFile(filepath.Join(root, "live2d", slug, live2DViewFile))
	if err != nil {
		return view
	}
	if err := json.Unmarshal(stripBOM(raw), &view); err != nil {
		return defaultLive2DView()
	}
	return view.normalized()
}

// Live2DView 返回当前智能体的显示参数（文件不存在时给默认值）。
func (s *AppService) Live2DView(slug string) Live2DView {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return defaultLive2DView()
	}
	return readLive2DView(s.store.Root, target)
}

// SaveLive2DView 写入显示参数；越界的值会被夹回允许区间而不是报错。
func (s *AppService) SaveLive2DView(slug string, view Live2DView) error {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return err
	}
	view = clampView(view)
	dir := filepath.Join(s.store.Root, "live2d", target)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create live2d dir: %w", err)
	}
	body, err := json.MarshalIndent(view, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(filepath.Join(dir, live2DViewFile), append(body, '\n'), 0o644); err != nil {
		return fmt.Errorf("write view.json: %w", err)
	}
	return nil
}

func clampView(v Live2DView) Live2DView {
	out := v
	out.Scale = clampViewFloat(out.Scale, 0.6, 1.6)
	out.OffsetX = clampViewFloat(out.OffsetX, -120, 120)
	out.OffsetY = clampViewFloat(out.OffsetY, -120, 120)
	out.ExprWeight = clampViewFloat(out.ExprWeight, 0.3, 1)
	out.AmpScale = clampViewFloat(out.AmpScale, 0.6, 1.5)
	return out
}

func clampViewFloat(v, low, high float64) float64 {
	if v < low {
		return low
	}
	if v > high {
		return high
	}
	return v
}
