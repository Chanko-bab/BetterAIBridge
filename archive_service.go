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
// asTemplate=true 时导出可分发模板：名字/昵称/称呼/关系留白，Key 一律剥离。
func (s *AppService) ExportAgentArchive(slug string, includeKey bool, asTemplate bool, groups []string) (string, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return "", fmt.Errorf("没有指定智能体")
	}
	opts := ArchiveExportOptions{IncludeKey: includeKey && !asTemplate, AsTemplate: asTemplate, Groups: groups}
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

// PickArchiveBatch 让用户一次选多个存档并逐个预检；取消时返回空切片。
func (s *AppService) PickArchiveBatch() ([]ArchiveInfo, error) {
	if s.pickArchives == nil {
		return nil, nil
	}
	paths, err := s.pickArchives()
	if err != nil {
		return nil, err
	}
	out := make([]ArchiveInfo, 0, len(paths))
	for _, path := range paths {
		if strings.TrimSpace(path) == "" {
			continue
		}
		info, ierr := s.store.InspectArchive(path)
		if ierr != nil {
			return nil, ierr
		}
		out = append(out, info)
	}
	return out, nil
}

// ImportArchives 顺序导入一批存档；返回每个包的结果，遇错即停并带上已完成部分。
func (s *AppService) ImportArchives(paths []string) ([]ImportResult, error) {
	out := make([]ImportResult, 0, len(paths))
	for _, path := range paths {
		setArchiveProgress(ArchiveProgress{Phase: "start", Total: 1})
		a, report, err := s.store.ImportArchiveFile(path, ArchiveImportOptions{}, setArchiveProgress)
		if err != nil {
			setArchiveProgress(ArchiveProgress{Phase: "error"})
			return out, err
		}
		out = append(out, ImportResult{Agent: s.agentView(a), Report: report})
	}
	return out, nil
}

// CompleteArchiveSetup 补全导入时留白的字段（名字/昵称/称呼/关系/Key）。
func (s *AppService) CompleteArchiveSetup(slug string, patch ArchiveProfilePatch) (AgentView, error) {
	a, err := s.store.CompleteImportedAgent(slug, patch)
	if err != nil {
		return AgentView{}, err
	}
	return s.agentView(a), nil
}
