package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// babStartupRunKey is the per-user Windows login command list. HKCU needs no
// administrator rights, and every Windows user gets their own BAB entry.
const (
	babStartupRunKey    = `Software\Microsoft\Windows\CurrentVersion\Run`
	babStartupValueName = "BetterAIBridge"
)

// BabStartupStatus answers "will BAB open when this user logs in?". It is read
// from the real system entry every time; BAB keeps no shadow copy in its data
// root, so the switch can never drift from what Windows will actually run.
type BabStartupStatus struct {
	Supported bool `json:"supported"`
	Enabled   bool `json:"enabled"`
	// Stale means an entry exists under our value name but launches something
	// other than this executable (old path, extra args). Enabling rewrites it;
	// reporting it as enabled would be a lie.
	Stale      bool   `json:"stale,omitempty"`
	Command    string `json:"command,omitempty"`    // Run entry as currently stored
	Expected   string `json:"expected,omitempty"`   // quoted command for this exe
	Executable string `json:"executable,omitempty"` // this exe, unquoted, for display
	ValueName  string `json:"valueName,omitempty"`
	Detail     string `json:"detail,omitempty"`
}

// startupRegistry is the small OS-specific part, and the seam tests replace so
// they never touch the real login entry.
type startupRegistry interface {
	Supported() bool
	Read() (command string, exists bool, err error)
	Write(command string) error
	Delete() error
}

// babStartupRegistry is a variable only so tests can inject a fake.
var babStartupRegistry startupRegistry = newPlatformStartupRegistry()

// GetBabStartup reports the current user's login-startup entry for BAB.
func (s *AppService) GetBabStartup() (BabStartupStatus, error) {
	exe, err := os.Executable()
	if err != nil {
		return BabStartupStatus{}, fmt.Errorf("找不到当前程序路径: %w", err)
	}
	return babStartupStatusFor(exe, babStartupRegistry)
}

// SetBabStartup turns the current user's login-startup entry on or off.
// Enabling rewrites a stale entry at most once; disabling removes only our own
// value name and leaves every other Run entry alone.
func (s *AppService) SetBabStartup(enabled bool) (BabStartupStatus, error) {
	exe, err := os.Executable()
	if err != nil {
		return BabStartupStatus{}, fmt.Errorf("找不到当前程序路径: %w", err)
	}
	return setBabStartupFor(exe, babStartupRegistry, enabled)
}

func babStartupStatusFor(exe string, reg startupRegistry) (BabStartupStatus, error) {
	exe = strings.TrimSpace(exe)
	st := BabStartupStatus{
		Supported:  reg != nil && reg.Supported(),
		ValueName:  babStartupValueName,
		Executable: exe,
	}
	if exe != "" {
		st.Expected = babStartupCommand(exe)
	}
	if !st.Supported {
		st.Detail = "当前系统不支持开机自启设置。"
		return st, nil
	}
	command, exists, err := reg.Read()
	if err != nil {
		st.Detail = "读取开机自启状态失败。"
		return st, err
	}
	if !exists {
		st.Detail = "未开启：登录 Windows 后不会自动打开 BAB。"
		return st, nil
	}
	st.Command = command
	if exe != "" && startupCommandTargets(command, exe) {
		st.Enabled = true
		st.Detail = "已开启：登录 Windows 后会自动打开 BAB。"
		return st, nil
	}
	st.Stale = true
	st.Detail = "启动项已存在，但指向的不是当前程序（或带了额外参数）。重新开启会把它改写为当前程序。"
	return st, nil
}

func setBabStartupFor(exe string, reg startupRegistry, enabled bool) (BabStartupStatus, error) {
	exe = strings.TrimSpace(exe)
	if reg == nil || !reg.Supported() {
		st, _ := babStartupStatusFor(exe, reg)
		return st, errors.New("当前系统不支持开机自启设置")
	}
	if exe == "" {
		return BabStartupStatus{Supported: true, ValueName: babStartupValueName}, errors.New("找不到当前程序路径")
	}
	command, exists, err := reg.Read()
	if err != nil {
		st, _ := babStartupStatusFor(exe, reg)
		return st, err
	}
	if enabled {
		// Already running from this exact exe: do not rewrite the Run value.
		if !exists || !startupCommandTargets(command, exe) {
			if err := reg.Write(babStartupCommand(exe)); err != nil {
				st, _ := babStartupStatusFor(exe, reg)
				return st, err
			}
		}
	} else if exists {
		if err := reg.Delete(); err != nil {
			st, _ := babStartupStatusFor(exe, reg)
			return st, err
		}
	}
	return babStartupStatusFor(exe, reg)
}

// removeBabStartupForInstalled drops the Run entry during uninstall, but only
// when it still launches exe: with two installs sharing the value name, the
// other one's autostart must survive. Best effort by design; uninstall must
// not be blocked by an unavailable registry.
func removeBabStartupForInstalled(exe string, reg startupRegistry) {
	if reg == nil || !reg.Supported() {
		return
	}
	command, exists, err := reg.Read()
	if err != nil || !exists || !startupCommandTargets(command, exe) {
		return
	}
	_ = reg.Delete()
}

// babStartupCommand quotes the executable path the way CreateProcess expects.
// No arguments are added: launching BAB with no flags opens the selector.
func babStartupCommand(exe string) string {
	exe = strings.TrimSpace(exe)
	if exe == "" {
		return ""
	}
	return quoteWindowsArg(exe)
}

// quoteWindowsArg applies the CommandLineToArgvW quoting rules to one argument,
// so spaces, literal quotes and trailing backslashes stay inside the path.
func quoteWindowsArg(arg string) string {
	var b strings.Builder
	b.WriteByte('"')
	slashes := 0
	for _, r := range arg {
		switch r {
		case '\\':
			slashes++
			continue
		case '"':
			b.WriteString(strings.Repeat(`\`, slashes*2+1))
			b.WriteRune(r)
		default:
			b.WriteString(strings.Repeat(`\`, slashes))
			b.WriteRune(r)
		}
		slashes = 0
	}
	b.WriteString(strings.Repeat(`\`, slashes*2))
	b.WriteByte('"')
	return b.String()
}

// startupCommandTargets says whether a Run-key value launches exactly exe with
// no arguments. Windows paths compare case-insensitively.
func startupCommandTargets(command, exe string) bool {
	target, args, ok := splitStartupCommand(command)
	if !ok || strings.TrimSpace(args) != "" {
		return false
	}
	want := strings.TrimSpace(exe)
	if want == "" || target == "" {
		return false
	}
	return strings.EqualFold(filepath.Clean(target), filepath.Clean(want))
}

// splitStartupCommand pulls the executable out of a Run-key command. It accepts
// the quoted form BAB writes and a bare path (with or without arguments).
func splitStartupCommand(raw string) (target, args string, ok bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", "", false
	}
	if s[0] == '"' {
		// A real Windows file name cannot contain a double quote, so the first
		// closing quote always ends the executable path.
		end := strings.IndexByte(s[1:], '"')
		if end < 0 {
			return "", "", false
		}
		target = s[1 : 1+end]
		args = strings.TrimSpace(s[2+end:])
		return target, args, target != ""
	}
	// An unquoted value that names an existing file is all path, spaces included.
	if info, err := os.Stat(s); err == nil && !info.IsDir() {
		return s, "", true
	}
	if i := strings.IndexAny(s, " \t"); i >= 0 {
		return s[:i], strings.TrimSpace(s[i+1:]), s[:i] != ""
	}
	return s, "", true
}
