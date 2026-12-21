//go:build !windows

package main

import "errors"

// unsupportedStartupRegistry keeps non-Windows builds (and tests on those
// hosts) compiling; the system settings page then reports the feature as
// unavailable instead of pretending it works.
type unsupportedStartupRegistry struct{}

func newPlatformStartupRegistry() startupRegistry { return unsupportedStartupRegistry{} }

func (unsupportedStartupRegistry) Supported() bool { return false }

func (unsupportedStartupRegistry) Read() (string, bool, error) { return "", false, nil }

func (unsupportedStartupRegistry) Write(string) error {
	return errors.New("当前系统不支持开机自启设置")
}

func (unsupportedStartupRegistry) Delete() error {
	return errors.New("当前系统不支持开机自启设置")
}
