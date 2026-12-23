package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
)

const selectorMutexName = `Local\BetterAIBridgeSelector`

var (
	user32                       = windows.NewLazySystemDLL("user32.dll")
	kernel32                     = windows.NewLazySystemDLL("kernel32.dll")
	procFindWindowW              = user32.NewProc("FindWindowW")
	procShowWindow               = user32.NewProc("ShowWindow")
	procSetForegroundWin         = user32.NewProc("SetForegroundWindow")
	procSetLastError             = kernel32.NewProc("SetLastError")
	procAllowSetForegroundWindow = user32.NewProc("AllowSetForegroundWindow")
	procBringWindowToTop         = user32.NewProc("BringWindowToTop")
	procSetWindowPos             = user32.NewProc("SetWindowPos")
	procEnumWindows              = user32.NewProc("EnumWindows")
	procCreateMutexW             = kernel32.NewProc("CreateMutexW")
	procIsWindowVisible          = user32.NewProc("IsWindowVisible")
	procGetWindowTextW           = user32.NewProc("GetWindowTextW")
	procGetWindowThreadProcessID = user32.NewProc("GetWindowThreadProcessId")
)

var selectorMutex windows.Handle

// acquireSelectorMutex makes the selector single-instance. The mutex is
// released by the OS when the process exits, so a crash cannot leave the
// launcher permanently "already running".
func acquireSelectorMutex() bool {
	// 同进程内第二次直接判失败：CreateMutex 的 ERROR_ALREADY_EXISTS 要靠
	// GetLastError 读，而 Go 运行时的其他 goroutine 随时可能压掉 last-error，
	// 这里改成直接调 procCreateMutexW，用 SyscallN 当场返回的 errno 判定。
	if selectorMutex != 0 {
		return false
	}
	name, err := windows.UTF16PtrFromString(selectorMutexName)
	if err != nil {
		return true
	}
	r, _, e := procCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(name)))
	if r == 0 {
		// 名字已被别的实例以受限 DACL 占住时 CreateMutex 会给 ACCESS_DENIED：
		// 同样说明「已经有一个BAB主页在跑」，按占用处理，交给调用方去置前。
		if e == windows.ERROR_ACCESS_DENIED {
			return false
		}
		return true
	}
	if e == windows.ERROR_ALREADY_EXISTS {
		windows.CloseHandle(windows.Handle(r))
		return false
	}
	selectorMutex = windows.Handle(r)
	return true
}

func selectorPIDPath(root string) string {
	return filepath.Join(root, "selector.pid")
}

// writeSelectorPID records "this process owns the picker" so a second launch
// can find the right window by pid instead of guessing from a title.
func writeSelectorPID(root string) {
	if root == "" {
		return
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return
	}
	_ = os.WriteFile(selectorPIDPath(root), []byte(strconv.Itoa(os.Getpid())), 0o644)
}

func removeSelectorPID(root string) {
	if root == "" {
		return
	}
	_ = os.Remove(selectorPIDPath(root))
}

func readSelectorPID(root string) uint32 {
	raw, err := os.ReadFile(selectorPIDPath(root))
	if err != nil {
		return 0
	}
	pid, err := strconv.ParseUint(strings.TrimSpace(string(raw)), 10, 32)
	if err != nil {
		return 0
	}
	return uint32(pid)
}

func windowTitle(hwnd uintptr) string {
	buf := make([]uint16, 160)
	n, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if n == 0 {
		return ""
	}
	return windows.UTF16ToString(buf[:n])
}

// selectorWindowByPID walks the top-level windows and returns the one owned by
// pid that still carries the picker title. The picker hides itself (instead of
// quitting) once an agent is picked, so a hidden window still counts: focus asks
// it to show again. A recycled pid therefore cannot steal focus from an
// unrelated program because the title prefix is checked too.
func selectorWindowByPID(pid uint32) uintptr {
	if pid == 0 {
		return 0
	}
	var found uintptr
	cb := syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
		var owner uint32
		procGetWindowThreadProcessID.Call(hwnd, uintptr(unsafe.Pointer(&owner)))
		if owner != pid {
			return 1
		}
		if !strings.HasPrefix(windowTitle(hwnd), "BetterAIBridge") {
			return 1
		}
		found = hwnd
		return 0
	})
	procEnumWindows.Call(cb, 0)
	return found
}

// focusExistingSelector brings the already-running picker forward. Windows
// blocks plain SetForegroundWindow when the caller is not the foreground app,
// so this restores the window, raises it through a short topmost round-trip
// and only then asks for focus. It reports whether a picker window was found:
// the agent process uses that to skip spawning a second process.
func focusExistingSelector(root string) bool {
	hwnd := selectorWindowByPID(readSelectorPID(root))
	if hwnd == 0 {
		title, err := windows.UTF16PtrFromString("BetterAIBridge")
		if err != nil {
			return false
		}
		hwnd, _, _ = procFindWindowW.Call(0, uintptr(unsafe.Pointer(title)))
	}
	if hwnd == 0 {
		return false
	}
	const (
		swShow         = 5
		swRestore      = 9
		asfwAny        = ^uintptr(0) // (DWORD)-1
		hwndTopmost    = ^uintptr(0) // (HWND)-1
		hwndNotTopmost = ^uintptr(1) // (HWND)-2
		swpNoSize      = 0x0001
		swpNoMove      = 0x0002
		swpNoActivate  = 0x0010
	)
	flags := uintptr(swpNoSize | swpNoMove | swpNoActivate)
	procAllowSetForegroundWindow.Call(asfwAny)
	// BAB主页在启动智能体后只是最小化，不退出。先 SW_RESTORE 把最小化/隐藏
	// 的窗口还原（顺序反过来对最小化窗无效），再 SW_SHOW 保证可见，然后才置前。
	procShowWindow.Call(hwnd, swRestore)
	procShowWindow.Call(hwnd, swShow)
	procBringWindowToTop.Call(hwnd)
	procSetWindowPos.Call(hwnd, hwndTopmost, 0, 0, 0, 0, flags)
	procSetWindowPos.Call(hwnd, hwndNotTopmost, 0, 0, 0, 0, flags)
	procSetForegroundWin.Call(hwnd)
	return true
}

func selectorVisible(hwnd uintptr) bool {
	if hwnd == 0 {
		return false
	}
	r, _, _ := procIsWindowVisible.Call(hwnd)
	return r != 0
}

// watchSelectorVisibility repairs the picker after a nap. WebView2 stops
// painting while the window is hidden, so restoring it with ShowWindow can
// bring back the frame but not the page: a transparent empty rectangle.
// The picker has no local state, so every hidden -> visible transition reloads
// it; a probe 1.5s later gives a second chance if the first reload landed
// before the compositor woke up.
func watchSelectorVisibility(w *application.WebviewWindow) {
	hwnd := selectorWindowByPID(uint32(os.Getpid()))
	if hwnd == 0 {
		return
	}
	const interval = 400 * time.Millisecond
	visible := selectorVisible(hwnd)
	for {
		time.Sleep(interval)
		now := selectorVisible(hwnd)
		if now == visible {
			continue
		}
		visible = now
		if !now {
			continue
		}
		// 每次重新显示都重载：BAB主页只是一张本地列表，没有需要保留的状态。
		w.Reload()
		time.AfterFunc(1500*time.Millisecond, func() {
			w.ExecJS(`(function(){try{var n=document.querySelectorAll('.agent-card').length;var about=document.querySelector('.selector-heading');if(n===0&&!about){location.reload();}}catch(e){}})()`)
		})
	}
}
