package main

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	moduleLogMaxBytes  = 2 << 20
	moduleLogTailLines = 400
	moduleLogTailBytes = 96 << 10
)

// ModuleLogView is what the launcher shows for a module's own output. It is a
// read-only window: the launcher never parses these lines, it only displays
// them so a module that refuses to start can explain itself.
type ModuleLogView struct {
	ModuleID  string    `json:"moduleId"`
	Path      string    `json:"path"`
	Exists    bool      `json:"exists"`
	Size      int64     `json:"size"`
	UpdatedAt time.Time `json:"updatedAt,omitempty"`
	Lines     []string  `json:"lines"`
	Truncated bool      `json:"truncated"`
}

func validModuleID(id string) bool {
	id = strings.TrimSpace(id)
	if id == "" || id == "." || id == ".." {
		return false
	}
	if strings.ContainsAny(id, `/\`) || strings.Contains(id, "..") {
		return false
	}
	return true
}

func (s *Store) moduleLogDir(id string) string {
	return filepath.Join(s.moduleStateBase(id), "logs")
}

func (s *Store) moduleLogPath(id string) string {
	return filepath.Join(s.moduleLogDir(id), "module.log")
}

// openModuleLog returns an append handle for the module's log, rotating a file
// that grew past moduleLogMaxBytes. The child process inherits the handle as
// its stdout/stderr, so output keeps landing here even after we close our copy.
func (s *Store) openModuleLog(id string) (*os.File, error) {
	if !validModuleID(id) {
		return nil, fmt.Errorf("非法的模组 id")
	}
	if err := os.MkdirAll(s.moduleLogDir(id), 0o755); err != nil {
		return nil, err
	}
	path := s.moduleLogPath(id)
	if st, err := os.Stat(path); err == nil && st.Size() > moduleLogMaxBytes {
		_ = os.Remove(path + ".1")
		_ = os.Rename(path, path+".1")
	}
	return os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
}

// ModuleLog reads the tail of the module log. It deliberately caps both the
// number of lines and the bytes read, so a runaway module cannot make the
// launcher allocate unbounded memory.
func (s *Store) ModuleLog(id string) (ModuleLogView, error) {
	if !validModuleID(id) {
		return ModuleLogView{}, fmt.Errorf("非法的模组 id")
	}
	m, err := s.getModule(id)
	if err != nil {
		return ModuleLogView{}, fmt.Errorf("模组没有安装: %s", id)
	}
	view := ModuleLogView{ModuleID: m.ID, Path: s.moduleLogPath(id)}
	st, err := os.Stat(view.Path)
	if err != nil {
		if os.IsNotExist(err) {
			return view, nil
		}
		return view, err
	}
	view.Exists = true
	view.Size = st.Size()
	view.UpdatedAt = st.ModTime()
	lines, truncated, err := readTailLines(view.Path, moduleLogTailLines, moduleLogTailBytes)
	if err != nil {
		return view, err
	}
	view.Lines = lines
	view.Truncated = truncated
	return view, nil
}

// readTailLines 读文件尾巴：最多 maxLines 行、最多 maxBytes 字节。
// 文件读完尾部窗口后若丢掉整行或整段，第二个返回值表示「有截断」。
func readTailLines(path string, maxLines int, maxBytes int64) ([]string, bool, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, false, err
	}
	size := st.Size()
	offset := int64(0)
	truncated := false
	if size > maxBytes {
		offset = size - maxBytes
		truncated = true
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return nil, false, err
	}
	buf := make([]byte, maxBytes)
	n, err := f.Read(buf)
	if err != nil && n == 0 && err != io.EOF {
		return nil, false, err
	}
	raw := buf[:n]
	if offset > 0 {
		// 窗口可能从一行（甚至一个多字节字符）中间开始，先丢掉这半行。
		if idx := bytes.IndexByte(raw, '\n'); idx >= 0 {
			raw = raw[idx+1:]
		} else {
			return nil, true, nil
		}
	}
	text := strings.TrimRight(decodeLogText(raw), "\r\n")
	if text == "" {
		return nil, truncated, nil
	}
	lines := strings.Split(text, "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
		truncated = true
	}
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], "\r")
	}
	return lines, truncated, nil
}

// appendRotated 追加一行；文件超过 maxBytes 后把整份旧内容挪到 .1，重新开始。
// 用于 module_rpc.log：审计行是长期记录，但也不能无限长。
func appendRotated(path, line string, maxBytes int64) {
	if st, err := os.Stat(path); err == nil && st.Size() > maxBytes {
		_ = os.Remove(path + ".1")
		_ = os.Rename(path, path+".1")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	_, _ = f.WriteString(line)
	_ = f.Close()
	if st, err := os.Stat(path); err == nil && st.Size() > maxBytes {
		_ = os.Remove(path + ".1")
		_ = os.Rename(path, path+".1")
	}
}

// ClearModuleLog truncates the log. A running module may hold the handle with
// a non-zero offset; further writes then continue after a sparse gap, which is
// why the UI warns before clearing while the module is running.
func (s *Store) ClearModuleLog(id string) error {
	if !validModuleID(id) {
		return fmt.Errorf("非法的模组 id")
	}
	if _, err := s.getModule(id); err != nil {
		return fmt.Errorf("模组没有安装: %s", id)
	}
	f, err := os.OpenFile(s.moduleLogPath(id), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return fmt.Errorf("清空失败，模组可能正占用日志文件: %w", err)
	}
	return f.Close()
}
