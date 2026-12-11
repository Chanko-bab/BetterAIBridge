package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// Live2DView 是用户对某个立绘的显示覆盖层，独立于派生的 actions/expressions。
const live2DViewVersion = 2

type Live2DView struct {
	Version    int     `json:"version,omitempty"`
	Scale      float64 `json:"scale"`
	OffsetX    float64 `json:"offsetX"`
	OffsetY    float64 `json:"offsetY"`
	ExprWeight float64 `json:"exprWeight"`
	AmpScale   float64 `json:"ampScale"`
	// IdleMotion 是「微动」开关：呼吸式的位置漂移与随机眨眼、视线。
	IdleMotion *bool `json:"idleMotion,omitempty"`
	// 背景图层（按智能体存，与模型无关）：Bg 是 live2d/<slug>/bg/ 下的文件名。
	Bg        string  `json:"bg,omitempty"`
	BgType    string  `json:"bgType,omitempty"`    // image | video（缺省 image）
	BgFit     string  `json:"bgFit,omitempty"`     // cover | contain
	BgOpacity float64 `json:"bgOpacity,omitempty"` // 0..1
	BgEnabled *bool   `json:"bgEnabled,omitempty"`
}

const live2DViewFile = "view.json"

func defaultLive2DView() Live2DView {
	// 1.28 让模型大约铺满舞台宽度，上下由舞台滚动查看。
	on := true
	return Live2DView{Version: live2DViewVersion, Scale: 1, OffsetX: 0, OffsetY: 0, ExprWeight: 1, AmpScale: 1, IdleMotion: &on}
}

func (v Live2DView) normalized() Live2DView {
	out := v
	out.Version = live2DViewVersion
	// 与前端标尺一致：越界只夹回区间，不整项丢弃（否则用户把滑杆拖到头会被重置）。
	out.Scale = clampViewFloat(out.Scale, 0.2, 1.6)
	out.OffsetX = clampViewFloat(out.OffsetX, -100, 100)
	out.OffsetY = clampViewFloat(out.OffsetY, -100, 100)
	out.ExprWeight = clampViewFloat(out.ExprWeight, 0.3, 1)
	out.AmpScale = clampViewFloat(out.AmpScale, 0.2, 2)
	if out.IdleMotion == nil {
		on := true
		out.IdleMotion = &on
	}
	// 背景：有图才谈贴合/不透明度；缺省 cover、不透明度 1。
	if out.Bg != "" {
		if out.BgType != "video" {
			out.BgType = "image"
		}
		if out.BgFit != "contain" {
			out.BgFit = "cover"
		}
		if out.BgOpacity <= 0 || out.BgOpacity > 1 {
			out.BgOpacity = clampViewFloat(out.BgOpacity, 0.05, 1)
		}
		if out.BgEnabled == nil {
			on := true
			out.BgEnabled = &on
		}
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
	var parsed Live2DView
	if err := json.Unmarshal(stripBOM(raw), &parsed); err != nil {
		return defaultLive2DView()
	}
	// 旧版 view.json 没有 version：那时 scale 的 1.6 是绝对值，
	// 现在 1.0 才等于原来 1.6 的观感，所以旧文件统一迁到 1.0。
	if parsed.Version < live2DViewVersion {
		parsed.Scale = 1
	}
	return parsed.normalized()
}

// Live2DView 返回当前智能体的显示参数（文件不存在时给默认值）。
func (s *AppService) Live2DView(slug string) Live2DView {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return defaultLive2DView()
	}
	v := readLive2DView(s.store.Root, target)
	// 旧版 view.json 没有 idleMotion 字段：那时 scale 的 1.6 是绝对值，
	// 现在 1.0 才等于原来 1.6 的观感，所以旧文件统一迁到 1.0。
	if v.IdleMotion == nil {
		v.Scale = 1
	}
	return v.normalized()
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
	out.Scale = clampViewFloat(out.Scale, 0.2, 1.6)
	out.OffsetX = clampViewFloat(out.OffsetX, -100, 100)
	out.OffsetY = clampViewFloat(out.OffsetY, -100, 100)
	out.ExprWeight = clampViewFloat(out.ExprWeight, 0.3, 1)
	out.AmpScale = clampViewFloat(out.AmpScale, 0.2, 2)
	if out.IdleMotion == nil {
		on := true
		out.IdleMotion = &on
	}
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
