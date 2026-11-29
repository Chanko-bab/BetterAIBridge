//go:build windows

package main

import (
	"golang.org/x/sys/windows"
)

// archiveFreeBytes 返回目录所在卷的可用字节数。取不到时返回 0 和错误，
// 调用方会跳过空间检查，而不是把导入/导出直接判死。
func archiveFreeBytes(dir string) (uint64, error) {
	p, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return 0, err
	}
	var free, total, totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(p, &free, &total, &totalFree); err != nil {
		return 0, err
	}
	return free, nil
}
