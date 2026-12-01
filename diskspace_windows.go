//go:build windows

package main

// diskspace_windows.go —— 只做一件小事：问 Windows 某个路径所在卷还剩多少字节。
// 下载离线包前用它做磁盘检查；查不到就当作「不知道」，不拦下载。

import (
	"syscall"
	"unsafe"
)

var (
	kernel32Mod            = syscall.NewLazyDLL("kernel32.dll")
	procGetDiskFreeSpaceEx = kernel32Mod.NewProc("GetDiskFreeSpaceExW")
)

func diskFreeBytes(path string) (int64, error) {
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	var freeToCaller, total, totalFree uint64
	r, _, callErr := procGetDiskFreeSpaceEx.Call(
		uintptr(unsafe.Pointer(p)),
		uintptr(unsafe.Pointer(&freeToCaller)),
		uintptr(unsafe.Pointer(&total)),
		uintptr(unsafe.Pointer(&totalFree)),
	)
	if r == 0 {
		return 0, callErr
	}
	return int64(freeToCaller), nil
}
