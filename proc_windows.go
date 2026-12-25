//go:build windows

package main

import (
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func pidAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	_ = windows.CloseHandle(h)
	return true
}

// pidIsOurs guards against a stale lock whose PID was reused by an unrelated
// process. On Windows PIDs are reused quickly after a crash.
func pidIsOurs(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, windows.MAX_PATH)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &size); err != nil {
		return false
	}
	image := windows.UTF16ToString(buf[:size])
	self, err := os.Executable()
	if err != nil {
		return false
	}
	return strings.EqualFold(filepath.Base(image), filepath.Base(self))
}

// processStartStamp 取进程创建时刻（Windows FILETIME ticks）；与 PID 一起可避免
// PID 被系统复用后把新进程误认成原模组进程。
func processStartStamp(pid int) (int64, bool) {
	if pid <= 0 {
		return 0, false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return 0, false
	}
	defer windows.CloseHandle(h)
	var creation, exit, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &creation, &exit, &kernel, &user); err != nil {
		return 0, false
	}
	return int64(uint64(creation.HighDateTime)<<32 | uint64(creation.LowDateTime)), true
}

func sameProcess(pid int, createdAt int64) bool {
	if !pidAlive(pid) {
		return false
	}
	if createdAt <= 0 {
		return true // 旧运行记录没有创建时刻：沿用 pidAlive 兼容。
	}
	got, ok := processStartStamp(pid)
	return ok && got == createdAt
}
