//go:build !windows

package main

// 非 Windows 平台没有这条检查；返回 0 表示「不知道」，调用方不会拦下载。

func diskFreeBytes(path string) (int64, error) {
	return 0, nil
}
