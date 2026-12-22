package main

import (
	"sync"
	"syscall"
)

// 独立立绘窗不是普通应用窗口：它要永远置顶、完全透明无边框，而且普通点击不能
// 激活/选中它（只有 Alt+左键才允许激活；Alt+滚轮和 Alt+左键拖动仍由页面处理）。
// Wails 默认的 frameless 窗口会保留 Win11 圆角/Aero 阴影，并在激活时出现灰边；
// 这里用原生窗口样式与 WM_MOUSEACTIVATE 把叠层语义补完整。
const (
	overlayGWLWndProc    = ^uintptr(3) // GWLP_WNDPROC = -4
	overlayWMMouseAct    = 0x0021
	overlayWMLButtonDown = 0x0201
	overlayMANoActivate  = 3
	overlayVKMenu        = 0x12
	overlaySWPNoSize     = 0x0001
	overlaySWPNoMove     = 0x0002
	overlaySWPNoAct      = 0x0010
	overlaySWPNoOwnerZ   = 0x0200
	overlayHWNDTopmost   = ^uintptr(0)
)

var (
	overlayUser32      = syscall.NewLazyDLL("user32.dll")
	overlaySetLong     = overlayUser32.NewProc("SetWindowLongPtrW")
	overlayCallProc    = overlayUser32.NewProc("CallWindowProcW")
	overlaySetPos      = overlayUser32.NewProc("SetWindowPos")
	overlayGetKeyState = overlayUser32.NewProc("GetKeyState")

	overlayProcMu   sync.Mutex
	overlayPrevProc = map[uintptr]uintptr{}

	overlayWndProc = syscall.NewCallback(func(hwnd, msg, wparam, lparam uintptr) uintptr {
		if msg == overlayWMMouseAct {
			// lparam 高字是触发的鼠标消息；只有 Alt + 左键才允许默认激活。
			mouseMsg := (lparam >> 16) & 0xffff
			if mouseMsg != overlayWMLButtonDown || !overlayAltDown() {
				return overlayMANoActivate
			}
		}
		overlayProcMu.Lock()
		prev := overlayPrevProc[hwnd]
		overlayProcMu.Unlock()
		if prev == 0 {
			return 0
		}
		r, _, _ := overlayCallProc.Call(prev, hwnd, msg, wparam, lparam)
		return r
	})
)

func overlayAltDown() bool {
	v, _, _ := overlayGetKeyState.Call(overlayVKMenu)
	return v&0x8000 != 0
}

// installLive2DOverlayWindow installs the Alt+left-only WM_MOUSEACTIVATE guard,
// then reasserts topmost. Plain left/right/middle clicks do not activate the
// overlay; Alt+left is allowed to select it. Must run on the UI thread;
// callers use application.InvokeSync. Idempotent per HWND.
func installLive2DOverlayWindow(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	overlayProcMu.Lock()
	_, installed := overlayPrevProc[hwnd]
	overlayProcMu.Unlock()
	if installed {
		keepLive2DWindowTopmost(hwnd)
		return
	}
	old, _, _ := overlaySetLong.Call(hwnd, overlayGWLWndProc, overlayWndProc)
	if old != 0 {
		overlayProcMu.Lock()
		overlayPrevProc[hwnd] = old
		overlayProcMu.Unlock()
	}
	keepLive2DWindowTopmost(hwnd)
}

func uninstallLive2DOverlayWindow(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	overlayProcMu.Lock()
	old := overlayPrevProc[hwnd]
	delete(overlayPrevProc, hwnd)
	overlayProcMu.Unlock()
	if old != 0 {
		_, _, _ = overlaySetLong.Call(hwnd, overlayGWLWndProc, old)
	}
}

// keepLive2DWindowTopmost puts the window at the top of the topmost band
// without activating it or moving/resizing it. Called periodically because a
// newly shown topmost window (or Win+D/Alt+Tab) may otherwise cover it.
func keepLive2DWindowTopmost(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	_, _, _ = overlaySetPos.Call(hwnd, overlayHWNDTopmost, 0, 0, 0, 0,
		overlaySWPNoMove|overlaySWPNoSize|overlaySWPNoAct|overlaySWPNoOwnerZ)
}
