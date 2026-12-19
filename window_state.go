package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// 控制面板窗口的尺寸与位置跟着智能体走：同一个用户开不同智能体，
// 各自记住自己上次拖到多大、放在哪。窗口本来是锁死 1180×780 的，
// 现在允许缩放，就必须把状态落到 agent 目录里，否则重启即回默认。
const (
	defaultWindowWidth  = 1180
	defaultWindowHeight = 780
	minWindowWidth      = 960
	minWindowHeight     = 620
	windowConfigName    = "window.json"
)

type windowState struct {
	Width  int `json:"width"`
	Height int `json:"height"`
	X      int `json:"x"`
	Y      int `json:"y"`
}

func windowStatePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", windowConfigName)
}

// loadWindowState 读不到、读坏了、或数值不合理时都退回默认尺寸。
// 位置只在两个坐标都非零时才生效，避免把窗口放到屏幕左上角。
func loadWindowState(agentDir string) windowState {
	st := windowState{Width: defaultWindowWidth, Height: defaultWindowHeight}
	data, err := os.ReadFile(windowStatePath(agentDir))
	if err != nil {
		return st
	}
	var saved windowState
	if err := json.Unmarshal(data, &saved); err != nil {
		return st
	}
	if saved.Width >= minWindowWidth {
		st.Width = saved.Width
	}
	if saved.Height >= minWindowHeight {
		st.Height = saved.Height
	}
	if saved.X != 0 || saved.Y != 0 {
		st.X, st.Y = saved.X, saved.Y
	}
	return st
}

func saveWindowState(agentDir string, st windowState) error {
	if st.Width < minWindowWidth {
		st.Width = minWindowWidth
	}
	if st.Height < minWindowHeight {
		st.Height = minWindowHeight
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(windowStatePath(agentDir), append(data, '\n'), 0o644)
}
