package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// 独立立绘窗口（O-09）的状态：大小与位置按智能体保存。
//
// 和主控制面板的 window.json 分开存（entity/config/live2d_window.json），
// 因为两份状态由不同的窗口更新（主面板拖边 / 独立窗 Alt 拖动或窗口设置），
// 共用一份文件会互相覆盖。模型缩放「大小/左右/上下」仍存在 view.json，不在这里。
const (
	defaultLive2DWindowWidth  = 360
	defaultLive2DWindowHeight = 520
	minLive2DWindowWidth      = 220
	minLive2DWindowHeight     = 280
	maxLive2DWindowWidth      = 900
	maxLive2DWindowHeight     = 1400
	live2DWindowConfigName    = "live2d_window.json"
	live2DWindowMargin        = 24
)

type live2DWindowState struct {
	Width  int `json:"width"`
	Height int `json:"height"`
	X      int `json:"x"`
	Y      int `json:"y"`
}

// live2DWorkArea 是屏幕可用区域（DIP 坐标，和 Wails Position/SetPosition 一致）。
type live2DWorkArea struct {
	X      int
	Y      int
	Width  int
	Height int
}

func live2DWindowStatePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", live2DWindowConfigName)
}

func clampLive2DWindowSize(width, height int) (int, int) {
	if width < minLive2DWindowWidth {
		width = minLive2DWindowWidth
	}
	if width > maxLive2DWindowWidth {
		width = maxLive2DWindowWidth
	}
	if height < minLive2DWindowHeight {
		height = minLive2DWindowHeight
	}
	if height > maxLive2DWindowHeight {
		height = maxLive2DWindowHeight
	}
	return width, height
}

// loadLive2DWindowState 读不到/坏文件时退回默认尺寸；位置只有记过（非 0,0）才恢复。
func loadLive2DWindowState(agentDir string) live2DWindowState {
	st := live2DWindowState{Width: defaultLive2DWindowWidth, Height: defaultLive2DWindowHeight}
	data, err := os.ReadFile(live2DWindowStatePath(agentDir))
	if err != nil {
		return st
	}
	var saved live2DWindowState
	if err := json.Unmarshal(data, &saved); err != nil {
		return st
	}
	if saved.Width > 0 {
		st.Width = saved.Width
	}
	if saved.Height > 0 {
		st.Height = saved.Height
	}
	st.Width, st.Height = clampLive2DWindowSize(st.Width, st.Height)
	if saved.X != 0 || saved.Y != 0 {
		st.X, st.Y = saved.X, saved.Y
	}
	return st
}

func saveLive2DWindowState(agentDir string, st live2DWindowState) error {
	st.Width, st.Height = clampLive2DWindowSize(st.Width, st.Height)
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(live2DWindowStatePath(agentDir), append(data, '\n'), 0o644)
}

func rectOverlapArea(ax, ay, aw, ah, bx, by, bw, bh int) int {
	left := ax
	if bx > left {
		left = bx
	}
	top := ay
	if by > top {
		top = by
	}
	right := ax + aw
	if bx+bw < right {
		right = bx + bw
	}
	bottom := ay + ah
	if by+bh < bottom {
		bottom = by + bh
	}
	if right <= left || bottom <= top {
		return 0
	}
	return (right - left) * (bottom - top)
}

// clampLive2DWindowRect 把窗口框夹进它重叠最多的那块屏幕工作区（都不会被拖出屏幕外）。
// 优先选与窗口重叠面积最大的工作区；完全不重叠时选离窗口中心最近的那块。
// 某块工作区比窗口还小时，贴住该工作区左上角（仍保证窗口左/上边可抓）。
func clampLive2DWindowRect(x, y, width, height int, areas []live2DWorkArea) (int, int) {
	if len(areas) == 0 {
		return x, y
	}
	best := 0
	bestScore := -1
	for i, a := range areas {
		score := rectOverlapArea(x, y, width, height, a.X, a.Y, a.Width, a.Height)
		if score > bestScore {
			best = i
			bestScore = score
		}
	}
	if bestScore <= 0 {
		cx, cy := x+width/2, y+height/2
		bestDist := int64(-1)
		for i, a := range areas {
			dx := int64(cx - (a.X + a.Width/2))
			dy := int64(cy - (a.Y + a.Height/2))
			dist := dx*dx + dy*dy
			if bestDist < 0 || dist < bestDist {
				best = i
				bestDist = dist
			}
		}
	}
	a := areas[best]
	maxX := a.X
	if a.Width > width {
		maxX = a.X + a.Width - width
	}
	maxY := a.Y
	if a.Height > height {
		maxY = a.Y + a.Height - height
	}
	if x < a.X {
		x = a.X
	}
	if x > maxX {
		x = maxX
	}
	if y < a.Y {
		y = a.Y
	}
	if y > maxY {
		y = maxY
	}
	return x, y
}

// defaultLive2DWindowRect 默认放在主屏工作区右下角（留 24px 边距）；areas[0] 约定为主屏。
func defaultLive2DWindowRect(width, height int, areas []live2DWorkArea) (int, int) {
	if len(areas) == 0 {
		return 0, 0
	}
	a := areas[0]
	x := a.X + a.Width - width - live2DWindowMargin
	y := a.Y + a.Height - height - live2DWindowMargin
	return clampLive2DWindowRect(x, y, width, height, areas)
}

// effectiveLive2DWindowRect 返回“真正使用的窗口框”：没存过位置时落默认位，并始终夹在屏幕工作区内。
func effectiveLive2DWindowRect(st live2DWindowState, areas []live2DWorkArea) live2DWindowState {
	st.Width, st.Height = clampLive2DWindowSize(st.Width, st.Height)
	if st.X == 0 && st.Y == 0 {
		st.X, st.Y = defaultLive2DWindowRect(st.Width, st.Height, areas)
		return st
	}
	st.X, st.Y = clampLive2DWindowRect(st.X, st.Y, st.Width, st.Height, areas)
	return st
}

// live2DWindowStateMap 是给前端（主页面窗口设置 / 事件）的统一状态形状。
func live2DWindowStateMap(open bool, st live2DWindowState) map[string]any {
	return map[string]any{
		"open":          open,
		"width":         st.Width,
		"height":        st.Height,
		"x":             st.X,
		"y":             st.Y,
		"minWidth":      minLive2DWindowWidth,
		"minHeight":     minLive2DWindowHeight,
		"maxWidth":      maxLive2DWindowWidth,
		"maxHeight":     maxLive2DWindowHeight,
		"defaultWidth":  defaultLive2DWindowWidth,
		"defaultHeight": defaultLive2DWindowHeight,
	}
}
