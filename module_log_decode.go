package main

import (
	"syscall"
	"unicode/utf8"
	"unsafe"
)

var (
	logKernel32        = syscall.NewLazyDLL("kernel32.dll")
	logMultiByteToWide = logKernel32.NewProc("MultiByteToWideChar")
)

// decodeLogText decodes a chunk of module output. Modules print UTF-8 by
// convention, but cmd.exe and Python-without-PYTHONIOENCODING still emit the
// system ANSI code page (936 on this machine), so a GBK fallback keeps the
// log readable instead of turning every Chinese line into boxes.
func decodeLogText(b []byte) string {
	if len(b) == 0 {
		return ""
	}
	if utf8.Valid(b) {
		return string(b)
	}
	wide, _, _ := logMultiByteToWide.Call(
		936, 0,
		uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)),
		0, 0,
	)
	if wide == 0 {
		return string(b)
	}
	buf := make([]uint16, int(wide))
	got, _, _ := logMultiByteToWide.Call(
		936, 0,
		uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)),
		uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)),
	)
	if got == 0 {
		return string(b)
	}
	return syscall.UTF16ToString(buf[:got])
}
