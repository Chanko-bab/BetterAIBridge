package main

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// TestLifecycleLockHelperProcess 只作为跨进程锁测试的子进程入口。
func TestLifecycleLockHelperProcess(t *testing.T) {
	if os.Getenv("PBAB_LOCK_HELPER") != "1" {
		return
	}
	root := os.Getenv("PBAB_LOCK_HELPER_ROOT")
	ready := os.Getenv("PBAB_LOCK_HELPER_READY")
	release := os.Getenv("PBAB_LOCK_HELPER_RELEASE")
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	unlock, err := st.lockLifecycle()
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	if err := os.WriteFile(ready, []byte("locked"), 0o644); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(release); err == nil {
			return
		}
		time.Sleep(30 * time.Millisecond)
	}
}

func TestLifecycleLockSerializesStoreInstancesSameRoot(t *testing.T) {
	root := t.TempDir()
	st1, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	st2, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	u1, err := st1.lockLifecycle()
	if err != nil {
		t.Fatal(err)
	}
	defer u1()
	if u2, err := st2.lockLifecycleWait(120 * time.Millisecond); err == nil {
		u2()
		t.Fatal("同一数据根的第二个 Store 不应在锁释放前进入")
	} else if !errors.Is(err, errModuleLifecycleBusy) {
		t.Fatalf("应返回明确的占用错误，实际 %v", err)
	}
}

func TestLifecycleLockAcrossBABProcesses(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows file-lock implementation")
	}
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	markerDir := t.TempDir()
	ready := filepath.Join(markerDir, "ready")
	release := filepath.Join(markerDir, "release")
	cmd := exec.Command(os.Args[0], "-test.run=^TestLifecycleLockHelperProcess$")
	cmd.Env = append(os.Environ(),
		"PBAB_LOCK_HELPER=1",
		"PBAB_LOCK_HELPER_ROOT="+root,
		"PBAB_LOCK_HELPER_READY="+ready,
		"PBAB_LOCK_HELPER_RELEASE="+release,
	)
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	var childErr error
	go func() {
		childErr = cmd.Wait()
		close(done)
	}()
	t.Cleanup(func() {
		_ = os.WriteFile(release, []byte("go"), 0o644)
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			_ = cmd.Process.Kill()
			<-done
		}
	})
	deadline := time.Now().Add(8 * time.Second)
	for {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("子进程没有拿到生命周期锁：%s", out.String())
		}
		time.Sleep(30 * time.Millisecond)
	}
	oldWait := moduleLifecycleLockWait
	moduleLifecycleLockWait = 300 * time.Millisecond
	defer func() { moduleLifecycleLockWait = oldWait }()
	if unlock, err := st.lockLifecycle(); err == nil {
		unlock()
		t.Fatal("另一个 BAB 进程持锁时，本进程不应获得生命周期锁")
	} else if !errors.Is(err, errModuleLifecycleBusy) {
		t.Fatalf("跨进程占用应返回 busy，实际 %v", err)
	}
	if err := os.WriteFile(release, []byte("go"), 0o644); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatalf("子进程未在释放后退出：%s", out.String())
	}
	if childErr != nil {
		t.Fatalf("子进程失败：%v\n%s", childErr, out.String())
	}
	unlock, err := st.lockLifecycle()
	if err != nil {
		t.Fatalf("子进程退出后应可重新获锁：%v", err)
	}
	unlock()
}
