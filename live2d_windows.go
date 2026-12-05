package main

import (
	"unicode/utf8"

	"golang.org/x/sys/windows"
)

// decodeArchiveName 处理 Windows 自带压缩产生的 GBK 文件名。
// archive/zip 在 UTF-8 标志位没置时会原样返回字节，中文就变成非法 UTF-8；
// 这里先看它是不是合法 UTF-8，不是就按代码页 936 解一次。
func decodeArchiveName(name string) string {
	if name == "" || utf8.ValidString(name) {
		return name
	}
	raw := []byte(name)
	n, err := windows.MultiByteToWideChar(936, 0, &raw[0], int32(len(raw)), nil, 0)
	if err != nil || n <= 0 {
		return name
	}
	buf := make([]uint16, n)
	if _, err := windows.MultiByteToWideChar(936, 0, &raw[0], int32(len(raw)), &buf[0], n); err != nil {
		return name
	}
	if l := len(buf); l > 0 && buf[l-1] == 0 {
		buf = buf[:l-1]
	}
	return windows.UTF16ToString(buf)
}
