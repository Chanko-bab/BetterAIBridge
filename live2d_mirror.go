package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"unicode"
)

const (
	live2DFrameEvent       = "live2d:frame"
	live2DMirrorMaxParams  = 4096
	live2DMirrorMaxPayload = 1 << 20
)

// live2DMirrorRelay 是主立绘页到独立窗的宿主中转。
//
// 主页面只把最终显示参数帧交给 Go；这里校验并保留最新一帧，再通过 Wails 应用事件
// 广播给所有窗口，独立窗按自己当前的模型校验参数数量后原样写入。它不跑
// BodyRuntime、不采样时间，只缓存与转发；独立窗漏事件或刚载入时回读最新帧。
// 宿主中转不依赖 BroadcastChannel；真机跨 WebView 收帧走 Wails 事件与最新帧回读。
type live2DMirrorRelay struct {
	mu       sync.Mutex
	slug     string
	emit     func(payload string)
	logf     func(message string)
	frame    string
	seq      uint64
	received uint64
	firstLog bool
}

func newLive2DMirrorRelay(
	slug string,
	emit func(payload string),
	logf func(message string),
) *live2DMirrorRelay {
	return &live2DMirrorRelay{slug: slug, emit: emit, logf: logf}
}

func mirrorFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

type mirrorFrameProbe struct {
	Type   string    `json:"type"`
	Slug   string    `json:"slug"`
	Seq    uint64    `json:"seq"`
	Params []float64 `json:"params"`
	View   struct {
		Scale   *float64 `json:"scale"`
		OffsetX *float64 `json:"offsetX"`
		OffsetY *float64 `json:"offsetY"`
	} `json:"view"`
}

// publish 校验主页面交来的 JSON 帧后转存/广播。校验在这里再做一遍，坏数据不广播。
func (r *live2DMirrorRelay) publish(payload string) error {
	if r == nil {
		return errors.New("当前窗口没有独立立绘中转")
	}
	if payload == "" || len(payload) > live2DMirrorMaxPayload {
		return errors.New("镜像帧为空或过大")
	}
	var frame mirrorFrameProbe
	if err := json.Unmarshal([]byte(payload), &frame); err != nil {
		return fmt.Errorf("镜像帧 JSON 不合法: %w", err)
	}
	if frame.Type != "frame" || frame.Slug != r.slug {
		return errors.New("镜像帧类型或智能体不匹配")
	}
	if frame.Seq == 0 || len(frame.Params) == 0 || len(frame.Params) > live2DMirrorMaxParams {
		return errors.New("镜像帧序号或参数数量不合法")
	}
	for _, v := range frame.Params {
		if !mirrorFinite(v) {
			return errors.New("镜像帧含非有限参数")
		}
	}
	if frame.View.Scale == nil || frame.View.OffsetX == nil || frame.View.OffsetY == nil ||
		!mirrorFinite(*frame.View.Scale) || !mirrorFinite(*frame.View.OffsetX) || !mirrorFinite(*frame.View.OffsetY) {
		return errors.New("镜像帧含非有限显示设置")
	}
	r.mu.Lock()
	r.frame = payload
	r.seq = frame.Seq
	r.received++
	received := r.received
	first := !r.firstLog
	r.firstLog = true
	r.mu.Unlock()
	if r.logf != nil && (first || received%300 == 0) {
		r.logf(fmt.Sprintf("relay seq=%d params=%d received=%d", frame.Seq, len(frame.Params), received))
	}
	if r.emit != nil {
		r.emit(payload)
	}
	return nil
}

// latest 返回给独立窗拉取的最新帧 JSON；没有帧时返回空串。
func (r *live2DMirrorRelay) latest(slug string) string {
	if r == nil {
		return ""
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if slug != "" && slug != r.slug {
		return ""
	}
	return r.frame
}

// clear 清掉最后一帧，避免下次开窗先显示上次关窗前的旧姿态；seq 保留用于日志。
func (r *live2DMirrorRelay) clear() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.frame = ""
	r.mu.Unlock()
}

func mirrorLogText(raw string, max int) string {
	raw = strings.TrimSpace(raw)
	raw = strings.Map(func(ch rune) rune {
		if ch == '\n' || ch == '\r' || ch == '\t' {
			return ' '
		}
		if unicode.IsControl(ch) {
			return -1
		}
		return ch
	}, raw)
	runes := []rune(raw)
	if len(runes) > max {
		return string(runes[:max])
	}
	return raw
}

func (r *live2DMirrorRelay) report(status string) {
	if r == nil || r.logf == nil {
		return
	}
	status = mirrorLogText(status, 300)
	if status == "" {
		status = "event"
	}
	r.logf("page: " + status)
}

func (s *AppService) mirrorSlugOK(slug string) bool {
	slug = strings.TrimSpace(slug)
	return s.slug != "" && s.live2DMirror != nil && slug == s.slug
}

// PublishLive2DFrame 是主立绘页交帧的唯一入口。它只转发最终参数，
// 不参与/不创建任何角色运行时。成功后把原始帧广播给独立窗。
func (s *AppService) PublishLive2DFrame(slug, payload string) error {
	if !s.mirrorSlugOK(slug) {
		return errors.New("当前窗口不能发布该智能体的立绘帧")
	}
	return s.live2DMirror.publish(payload)
}

// LatestLive2DFrame 返回宿主缓存的最新最终参数帧，供独立窗载入后/兜底轮询。
func (s *AppService) LatestLive2DFrame(slug string) string {
	if !s.mirrorSlugOK(slug) {
		return ""
	}
	return s.live2DMirror.latest(slug)
}

// ReportLive2DMirror 让独立窗把加载/首帧/超时等里程碑写入BAB debug.log。
func (s *AppService) ReportLive2DMirror(slug, status string) {
	if !s.mirrorSlugOK(slug) {
		return
	}
	s.live2DMirror.report(status)
}
