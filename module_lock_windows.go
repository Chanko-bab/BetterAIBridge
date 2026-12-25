//go:build windows

package main

import (
	"os"
	"time"

	"golang.org/x/sys/windows"
)

// tryLockLifecycleFile 在 deadline 前轮询非阻塞独占文件锁；成功返回解锁函数。
func tryLockLifecycleFile(path string, deadline time.Time) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	h := windows.Handle(f.Fd())
	for {
		ol := new(windows.Overlapped)
		err = windows.LockFileEx(h, windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, ol)
		if err == nil {
			return func() {
				unlock := new(windows.Overlapped)
				_ = windows.UnlockFileEx(h, 0, 1, 0, unlock)
				_ = f.Close()
			}, nil
		}
		if !time.Now().Before(deadline) {
			_ = f.Close()
			return nil, errModuleLifecycleBusy
		}
		time.Sleep(50 * time.Millisecond)
	}
}
