//go:build windows

package main

import (
	"errors"
	"fmt"

	"golang.org/x/sys/windows/registry"
)

// windowsStartupRegistry writes the per-user Run value that Windows executes
// after the current user logs in. It only touches HKCU, so no elevation is
// needed and other users on the machine are unaffected. The zero value uses
// the real Run key; tests point it at a disposable key under HKCU instead.
type windowsStartupRegistry struct {
	keyPath   string
	valueName string
}

func newPlatformStartupRegistry() startupRegistry { return windowsStartupRegistry{} }

func (windowsStartupRegistry) Supported() bool { return true }

func (r windowsStartupRegistry) path() string {
	if r.keyPath != "" {
		return r.keyPath
	}
	return babStartupRunKey
}

func (r windowsStartupRegistry) name() string {
	if r.valueName != "" {
		return r.valueName
	}
	return babStartupValueName
}

func (r windowsStartupRegistry) Read() (string, bool, error) {
	k, err := registry.OpenKey(registry.CURRENT_USER, r.path(), registry.QUERY_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("读取当前用户启动项失败: %w", err)
	}
	defer k.Close()
	value, _, err := k.GetStringValue(r.name())
	if errors.Is(err, registry.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("读取当前用户启动项失败: %w", err)
	}
	return value, true, nil
}

func (r windowsStartupRegistry) Write(command string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, r.path(), registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("打开当前用户启动项失败: %w", err)
	}
	defer k.Close()
	if err := k.SetStringValue(r.name(), command); err != nil {
		return fmt.Errorf("写入当前用户启动项失败: %w", err)
	}
	return nil
}

func (r windowsStartupRegistry) Delete() error {
	k, err := registry.OpenKey(registry.CURRENT_USER, r.path(), registry.SET_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("打开当前用户启动项失败: %w", err)
	}
	defer k.Close()
	err = k.DeleteValue(r.name())
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("移除当前用户启动项失败: %w", err)
	}
	return nil
}
