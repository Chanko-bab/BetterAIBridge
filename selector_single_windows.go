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
	procIsWindowVisible          = user32.NewProc("IsWindowVisible")
	procGetWindowTextW           = user32.NewProc("GetWindowTextW")
	procGetWindowThreadProcessID = user32.NewProc("GetWindowThreadProcessId")
)

var selectorMutex windows.Handle

// acquireSelectorMutex makes the selector single-instance. The mutex is
// released by the OS when the process exits, so a crash cannot leave the
// launcher permanently "already running".
func acquireSelectorMutex() bool {
	name, err := windows.UTF16PtrFromString(selectorMutexName)
	if err != nil {
		return true
	}
	procSetLastError.Call(0)
	h, err := windows.CreateMutex(nil, false, name)
	if err != nil && err != windows.ERROR_ALREADY_EXISTS {
		return true
	}
	if err == windows.ERROR_ALREADY_EXISTS || windows.GetLastError() == windows.ERROR_ALREADY_EXISTS {
		windows.CloseHandle(h)
		return false
	}
	selectorMutex = h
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
	// 选择器在启动智能体后只是 Hide，不退出；从别的进程恢复时先 SW_SHOW
	// 再 SW_RESTORE，才能把隐藏窗重新画出来。
	procShowWindow.Call(hwnd, swShow)
	procShowWindow.Call(hwnd, swRestore)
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

// watchSelectorVisibility repairs the picker after a long nap. WebView2 stops
// painting while the window is hidden, so restoring it with ShowWindow can
// bring back the frame but not the page: a transparent empty rectangle.
// Every hidden -> visible transition reloads the page when the nap was long
// enough, then probes once for content and reloads again if the page is blank.
func watchSelectorVisibility(w *application.WebviewWindow) {
	hwnd := selectorWindowByPID(uint32(os.Getpid()))
	if hwnd == 0 {
		return
	}
	const (
		interval = 600 * time.Millisecond
		napLimit = 90 * time.Second
	)
	visible := selectorVisible(hwnd)
	var hiddenAt time.Time
	for {
		time.Sleep(interval)
		now := selectorVisible(hwnd)
		if now == visible {
			continue
		}
		visible = now
		if !now {
			hiddenAt = time.Now()
			continue
		}
		if !hiddenAt.IsZero() && time.Since(hiddenAt) > napLimit {
			// 选择器没有本地状态，重载是最省心的修复。
			w.Reload()
			time.Sleep(500 * time.Millisecond)
		}
		hiddenAt = time.Time{}
		time.AfterFunc(1200*time.Millisecond, func() {
			w.ExecJS(`(function(){try{var n=document.querySelectorAll('.agent-card').length;var about=document.querySelector('.selector-heading');if(n===0&&!about){location.reload();}}catch(e){}})()`)
		})
	}
}
