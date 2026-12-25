package main

import (
	"os"
	"path/filepath"
)

// module_state.go 把「程序包」与「长期状态」分开。
//
// 协议 2 的桥模组：代码在 modules/<id>/，配置、功能实例、身份、日志和 data/
// 都在 module_state/<id>/。升级只替换程序目录，状态不动。
// 早期开发样例仍把状态写在 modules/<id>/；用目录是否存在来判定，不改变其行为。

// ModuleStateDir 是协议 2 模组的固定状态目录（即使尚未创建）。
func (s *Store) ModuleStateDir(id string) string {
	return filepath.Join(s.Root, "module_state", id)
}

// moduleStateBase 返回当前模组实际承载可变状态的目录。
func (s *Store) moduleStateBase(id string) string {
	state := s.ModuleStateDir(id)
	if st, err := os.Stat(state); err == nil && st.IsDir() {
		return state
	}
	return s.ModuleDir(id)
}

// moduleUsesStateDir 判断该状态目录是否已经由协议 2 安装建立。
func (s *Store) moduleUsesStateDir(id string) bool {
	st, err := os.Stat(s.ModuleStateDir(id))
	return err == nil && st.IsDir()
}

// modulePersistentDir 供只拿到 root/id 的持久化函数使用（指标、会话）。
func modulePersistentDir(root, id string) string {
	state := filepath.Join(root, "module_state", id)
	if st, err := os.Stat(state); err == nil && st.IsDir() {
		return state
	}
	return filepath.Join(root, "modules", id)
}

// initModuleStateDir 为协议 2 新装/升级后的模组建立稳定状态根与按类的数据目录。
func (s *Store) initModuleStateDir(m ModuleManifest) error {
	if m.Protocol < 2 {
		return nil
	}
	base := filepath.Join(s.ModuleStateDir(m.ID), "data")
	if err := os.MkdirAll(base, 0o755); err != nil {
		return err
	}
	switch m.Class() {
	case ClassSharedCommon:
		return os.MkdirAll(filepath.Join(base, "pool"), 0o755)
	case ClassSharedCoexist:
		if err := os.MkdirAll(filepath.Join(base, "room"), 0o755); err != nil {
			return err
		}
	}
	return nil
}

// createModuleMemberDirs 为共享类成员建分片；不得改变进程使用的 BAB_MODULE_DATA。
func (s *Store) createModuleMemberDirs(m ModuleManifest, members []string) error {
	for _, slug := range members {
		if slug == "" {
			continue
		}
		var dir string
		if m.Protocol >= 2 {
			dir = filepath.Join(s.ModuleStateDir(m.ID), "data", "members", slug)
		} else {
			dir = s.moduleDataDir(m, slug)
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return nil
}
