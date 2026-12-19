package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// P6 审计视图：直接读 <模块>/logs/module_rpc.log 的尾部，给出「最近发生了什么」。
// 指标（module_metrics.go）是本次运行的计数，审计行是落盘的长期记录，两者互补。

const (
	moduleAuditTailLines = 200
	moduleAuditTailBytes = 256 << 10
	moduleAuditMaxLimit  = 500
)

type ModuleAuditView struct {
	ModuleID  string    `json:"moduleId"`
	Path      string    `json:"path"`
	Exists    bool      `json:"exists"`
	Size      int64     `json:"size"`
	UpdatedAt time.Time `json:"updatedAt,omitempty"`
	Lines     []string  `json:"lines"`
	OK        int       `json:"ok"`
	Reject    int       `json:"reject"`
	Fails     int       `json:"fails"`
	Truncated bool      `json:"truncated"`
}

func (s *Store) moduleRPCLogPath(id string) string {
	return filepath.Join(s.moduleLogDir(id), "module_rpc.log")
}

// ModuleAudit 读取审计日志尾部并分类计数：REJECT 行、ok/OK 行、失败/HTTP 行。
// limit<=0 用默认 200 行，最大 500 行；计数只统计实际返回的行。
func (s *Store) ModuleAudit(id string, limit int) (ModuleAuditView, error) {
	if !validModuleID(id) {
		return ModuleAuditView{}, fmt.Errorf("非法的模组 id")
	}
	m, err := s.getModule(id)
	if err != nil {
		return ModuleAuditView{}, fmt.Errorf("模组没有安装: %s", id)
	}
	if limit <= 0 {
		limit = moduleAuditTailLines
	}
	if limit > moduleAuditMaxLimit {
		limit = moduleAuditMaxLimit
	}
	view := ModuleAuditView{ModuleID: m.ID, Path: s.moduleRPCLogPath(id)}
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

	lines, truncated, err := readTailLines(view.Path, limit, moduleAuditTailBytes)
	if err != nil {
		return view, err
	}
	view.Lines = lines
	view.Truncated = truncated
	for _, line := range lines {
		switch {
		case strings.Contains(line, " REJECT "):
			view.Reject++
		case strings.Contains(line, " ok ") || strings.Contains(line, " OK "):
			view.OK++
		}
		if strings.Contains(line, " 失败 ") || strings.Contains(line, " HTTP ") {
			view.Fails++
		}
	}
	return view, nil
}

// ModuleAudit 供面板调用；limit 由前端给（默认 200）。
func (s *AppService) ModuleAudit(id string, limit int) (ModuleAuditView, error) {
	return s.store.ModuleAudit(id, limit)
}
