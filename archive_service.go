package main

// archive_service.go — 存档相关的 AppService 方法：导出（带进度）、预检、导入。
// 进度用轮询读取，不依赖 Wails 事件：导出一个 GB 级包时前端每 300ms 读一次。

import (
	"fmt"
	"strings"
	"sync"
)

// ImportResult 是给前端的导入结果：新智能体 + 报告。
type ImportResult struct {
	Agent  AgentView    `json:"agent"`
	Report ImportReport `json:"report"`
}

var archiveProgressState = struct {
	sync.Mutex
	p ArchiveProgress
}{}

func setArchiveProgress(p ArchiveProgress) {
	archiveProgressState.Lock()
	archiveProgressState.p = p
	archiveProgressState.Unlock()
}

// ArchiveProgress 返回当前导出/导入进度，前端轮询用。
func (s *AppService) ArchiveProgress() ArchiveProgress {
	archiveProgressState.Lock()
	defer archiveProgressState.Unlock()
	return archiveProgressState.p
}

// ExportAgentArchive 打包并返回 .babpak 路径。includeKey=false 是默认口径。
func (s *AppService) ExportAgentArchive(slug string, includeKey bool) (string, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return "", fmt.Errorf("没有指定智能体")
	}
	opts := ArchiveExportOptions{IncludeKey: includeKey, IncludeModules: true}
	setArchiveProgress(ArchiveProgress{Phase: "start", Total: 1})
	path, _, err := s.store.ExportAgentArchive(slug, opts, setArchiveProgress)
	if err != nil {
		setArchiveProgress(ArchiveProgress{Phase: "error"})
		return "", err
	}
	return path, nil
}

// PickArchive 让用户选一个存档并立刻预检。取消选择时返回 nil, nil。
func (s *AppService) PickArchive() (*ArchiveInfo, error) {
	if s.pickArchive == nil {
		return nil, fmt.Errorf("当前窗口不能导入存档")
	}
	path, err := s.pickArchive()
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(path) == "" {
		return nil, nil
	}
	info, err := s.store.InspectArchive(path)
	if err != nil {
		return nil, err
	}
	return &info, nil
}

// InspectArchivePath 给已经拿到路径的调用方（测试/命令行）用。
func (s *AppService) InspectArchivePath(path string) (ArchiveInfo, error) {
	return s.store.InspectArchive(path)
}

// ImportArchive 导入预检过的存档；返回新智能体与报告。
func (s *AppService) ImportArchive(path string) (ImportResult, error) {
	setArchiveProgress(ArchiveProgress{Phase: "start", Total: 1})
	a, report, err := s.store.ImportArchiveFile(path, ArchiveImportOptions{}, setArchiveProgress)
	if err != nil {
		setArchiveProgress(ArchiveProgress{Phase: "error"})
		return ImportResult{}, err
	}
	return ImportResult{Agent: s.agentView(a), Report: report}, nil
}
