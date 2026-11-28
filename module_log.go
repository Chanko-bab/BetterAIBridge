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
	return filepath.Join(s.ModuleDir(id), "logs")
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

	offset := int64(0)
	if view.Size > moduleLogTailBytes {
		offset = view.Size - moduleLogTailBytes
		view.Truncated = true
	}
	f, err := os.Open(view.Path)
	if err != nil {
		return view, err
	}
	defer f.Close()
	if _, err := f.Seek(offset, 0); err != nil {
		return view, err
	}
	buf := make([]byte, moduleLogTailBytes)
	n, err := f.Read(buf)
	if err != nil && n == 0 && err != io.EOF {
		return view, err
	}
	raw := buf[:n]
	if offset > 0 {
		// The window may start in the middle of a line (or a multibyte rune);
		// drop that fragment before decoding.
		if idx := bytes.IndexByte(raw, '\n'); idx >= 0 {
			raw = raw[idx+1:]
		} else {
			raw = nil
		}
	}
	text := decodeLogText(raw)
	text = strings.TrimRight(text, "\r\n")
	if text == "" {
		return view, nil
	}
	lines := strings.Split(text, "\n")
	if len(lines) > moduleLogTailLines {
		lines = lines[len(lines)-moduleLogTailLines:]
		view.Truncated = true
	}
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], "\r")
	}
	view.Lines = lines
	return view, nil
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
