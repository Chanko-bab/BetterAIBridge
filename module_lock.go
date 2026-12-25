package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// module_lock.go：同一数据根跨 Store / 跨 BAB 进程串行化 PBAB 生命周期操作。
// 进程内用按归一化数据根共享的互斥；跨进程用操作系统文件锁（见 module_lock_windows.go）。

var errModuleLifecycleBusy = errors.New("另一个 BAB 进程正在操作 PBAB，请稍后重试")

// 可被测试缩短。
var moduleLifecycleLockWait = 5 * time.Second

var moduleRootLifecycleLocks sync.Map // map[string]*sync.Mutex

func moduleLifecycleRootKey(root string) string {
	abs, err := filepath.Abs(root)
	if err != nil {
		abs = root
	}
	// Windows 路径大小写不敏感，同一目录不同大小写必须落到同一把进程内锁。
	return strings.ToLower(filepath.Clean(abs))
}

func (s *Store) moduleLifecycleLockPath() string {
	return filepath.Join(s.Root, "locks", "module_lifecycle.lock")
}

// lockLifecycle 返回一个幂等释放函数；超时未获锁返回 errModuleLifecycleBusy。
func (s *Store) lockLifecycle() (func(), error) {
	return s.lockLifecycleWait(moduleLifecycleLockWait)
}

func (s *Store) lockLifecycleWait(wait time.Duration) (func(), error) {
	if wait <= 0 {
		wait = moduleLifecycleLockWait
	}
	key := moduleLifecycleRootKey(s.Root)
	raw, _ := moduleRootLifecycleLocks.LoadOrStore(key, &sync.Mutex{})
	mu := raw.(*sync.Mutex)
	deadline := time.Now().Add(wait)
	for !mu.TryLock() {
		if !time.Now().Before(deadline) {
			return nil, errModuleLifecycleBusy
		}
		time.Sleep(25 * time.Millisecond)
	}
	// 拿到进程内锁后再拿 OS 文件锁；文件锁覆盖其他 BAB 进程。
	if err := os.MkdirAll(filepath.Dir(s.moduleLifecycleLockPath()), 0o755); err != nil {
		mu.Unlock()
		return nil, err
	}
	releaseFile, err := tryLockLifecycleFile(s.moduleLifecycleLockPath(), deadline)
	if err != nil {
		mu.Unlock()
		return nil, err
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			releaseFile()
			mu.Unlock()
		})
	}, nil
}
