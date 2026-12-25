package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// module_upgrade.go：同 id 安装按升级处理。先完整校验新包，再停旧进程、保留状态、
// 交换程序目录；新版本起不来时恢复旧程序与旧绑定并重启旧版本。

func copyRuntimeEntries(oldDir, newDir string) error {
	names := []string{
		"data", "logs", "config.json", "settings.json", "functions.json",
		"functions_runtime.json", "conversations.json", "page.json",
		"identities.json", "deps.json",
	}
	entries, _ := os.ReadDir(oldDir)
	for _, e := range entries {
		n := e.Name()
		if strings.HasPrefix(n, "metrics") && strings.HasSuffix(n, ".json") {
			names = append(names, n)
		}
	}
	seen := map[string]bool{}
	for _, name := range names {
		if seen[name] {
			continue
		}
		seen[name] = true
		src := filepath.Join(oldDir, name)
		if _, err := os.Stat(src); err != nil {
			continue
		}
		dst := filepath.Join(newDir, name)
		if err := copyTree(src, dst); err != nil {
			return fmt.Errorf("保留 %s: %w", name, err)
		}
	}
	return nil
}

func restoreFile(path string, data []byte, existed bool) {
	if existed {
		_ = os.WriteFile(path, data, 0o644)
	} else {
		_ = os.Remove(path)
	}
}

func upgradeStartSlug(m ModuleManifest, b ModuleBinding) string {
	switch m.Class() {
	case ClassBound:
		return strings.TrimSpace(b.Agent)
	case ClassSharedCommon, ClassSharedCoexist:
		if len(b.Members) > 0 {
			return b.Members[0]
		}
	}
	return ""
}

// upgradeModuleFromSource 执行一次带恢复点的事务式升级。
func (s *Store) upgradeModuleFromSource(source string) (ModuleView, error) {
	st, err := os.Stat(source)
	if err != nil {
		return ModuleView{}, err
	}
	staging, err := os.MkdirTemp(s.Root, "upgrade-*")
	if err != nil {
		return ModuleView{}, err
	}
	defer os.RemoveAll(staging)
	root := staging
	if st.IsDir() {
		root = filepath.Join(staging, "module")
		if err := copyTree(source, root); err != nil {
			return ModuleView{}, err
		}
	} else if err := unzipSafe(source, staging); err != nil {
		return ModuleView{}, err
	}
	manifestPath, err := findManifest(root)
	if err != nil {
		return ModuleView{}, err
	}
	newRoot := filepath.Dir(manifestPath)
	m, err := readManifest(newRoot)
	if err != nil {
		return ModuleView{}, err
	}
	if check := checkModuleDir(newRoot); !check.OK {
		return ModuleView{}, fmt.Errorf("模组校验未通过：%s", check.summary())
	}
	if err := validateGateClaims(m); err != nil {
		return ModuleView{}, err
	}
	deps, err := parseDeps(m.Deps)
	if err != nil {
		return ModuleView{}, fmt.Errorf("依赖声明有误：%v", err)
	}
	if len(deps) > 0 {
		if err := applyDeps(newRoot, deps, s.FetchDep); err != nil {
			return ModuleView{}, err
		}
	}
	oldM, err := s.getModule(m.ID)
	if err != nil {
		return ModuleView{}, err
	}
	if oldM.Class() != m.Class() {
		return ModuleView{}, fmt.Errorf("升级不能直接把「%s」从 %s 改成 %s：请先卸载再安装，或保持框架类型不变", m.Name, oldM.Class(), m.Class())
	}
	bindings := s.loadBindings()
	oldB, hadB := bindings[m.ID]
	wasEnabled := oldB.Enabled
	if wasEnabled {
		validStart := m.Class() == ClassUnbound && len(m.Gates) > 0 || upgradeStartSlug(m, oldB) != ""
		if !validStart {
			wasEnabled = false
			oldB.Enabled = false
			bindings[m.ID] = oldB
			if err := s.saveBindings(bindings); err != nil {
				return ModuleView{}, err
			}
		}
	}
	target := s.ModuleDir(m.ID)
	if err := s.StopModule(m.ID); err != nil {
		return ModuleView{}, fmt.Errorf("停止旧版本: %w", err)
	}
	txDir := filepath.Join(s.Root, "module_tx", m.ID+"-"+time.Now().Format("20060102-150405.000000000"))
	if err := os.MkdirAll(txDir, 0o755); err != nil {
		return ModuleView{}, err
	}
	oldDir := filepath.Join(txDir, "old")
	if err := os.Rename(target, oldDir); err != nil {
		return ModuleView{}, fmt.Errorf("备份旧版本: %w", err)
	}
	committed := false
	stateJustCreated := false
	stateDir := s.ModuleStateDir(m.ID)
	_, stateErrBefore := os.Stat(stateDir)
	funcsPath := s.functionsPath(m.ID)
	oldFuncs, funcsReadErr := os.ReadFile(funcsPath)
	restoreRuntime := func() {
		_ = s.StopModule(m.ID)
		_ = os.RemoveAll(target)
		_ = os.Rename(oldDir, target)
		if m.Protocol >= 2 {
			restoreFile(filepath.Join(stateDir, "functions.json"), oldFuncs, funcsReadErr == nil)
			if stateJustCreated {
				_ = os.RemoveAll(stateDir)
			}
		}
		if hadB {
			cur := s.loadBindings()
			cur[m.ID] = oldB
			_ = s.saveBindings(cur)
		} else {
			cur := s.loadBindings()
			delete(cur, m.ID)
			_ = s.saveBindings(cur)
		}
		if wasEnabled {
			_, _ = s.StartModule(m.ID, upgradeStartSlug(oldM, oldB))
		}
	}
	if err := os.Rename(newRoot, target); err != nil {
		restoreRuntime()
		return ModuleView{}, fmt.Errorf("替换新版本: %w", err)
	}
	rollback := func(cause error) (ModuleView, error) {
		restoreRuntime()
		return ModuleView{}, cause
	}
	if m.Protocol >= 2 {
		if os.IsNotExist(stateErrBefore) {
			stateJustCreated = true
		}
		if err := s.initModuleStateDir(m); err != nil {
			return rollback(fmt.Errorf("建立状态目录: %w", err))
		}
		if oldM.Protocol < 2 {
			if err := copyRuntimeEntries(oldDir, stateDir); err != nil {
				return rollback(err)
			}
		}
		if err := s.seedFixedFunctions(m); err != nil {
			return rollback(fmt.Errorf("建立固定功能: %w", err))
		}
	} else if err := copyRuntimeEntries(oldDir, target); err != nil {
		return rollback(err)
	}
	if len(deps) > 0 {
		_ = writeDepsManifest(target, deps, s)
	}
	if wasEnabled {
		if _, err := s.StartModule(m.ID, upgradeStartSlug(m, oldB)); err != nil {
			return rollback(fmt.Errorf("新版本启动失败，已回滚旧版本：%w", err))
		}
	}
	committed = true
	if committed {
		_ = os.RemoveAll(txDir)
	}
	return ModuleView{ModuleManifest: m, Mode: m.Mode(), Class: string(m.Class()), Dir: target, BoundTo: oldB.Agent, Enabled: oldB.Enabled, Running: wasEnabled}, nil
}

// InstallModulePackage 是新面板入口：没装就安装（装完未启用）；同 id 已装就升级，
// 保留状态、绑定、权限，并按需重启新版本。
func (s *Store) InstallModulePackage(source string) (ModuleView, error) {
	source = strings.TrimSpace(source)
	if source == "" {
		return ModuleView{}, errors.New("路径为空")
	}
	st, err := os.Stat(source)
	if err != nil {
		return ModuleView{}, err
	}
	// 先只读探测清单 id，决定是安装还是升级；真正校验仍在两条路径里各做一次。
	tmp, err := os.MkdirTemp(s.Root, "probe-*")
	if err != nil {
		return ModuleView{}, err
	}
	defer os.RemoveAll(tmp)
	root := tmp
	if st.IsDir() {
		root = filepath.Join(tmp, "module")
		if err := copyTree(source, root); err != nil {
			return ModuleView{}, err
		}
	} else if err := unzipSafe(source, tmp); err != nil {
		return ModuleView{}, err
	}
	mp, err := findManifest(root)
	if err != nil {
		return ModuleView{}, err
	}
	m, err := readManifest(filepath.Dir(mp))
	if err != nil {
		return ModuleView{}, err
	}
	if _, err := os.Stat(s.ModuleDir(m.ID)); err == nil {
		return s.upgradeModuleFromSource(source)
	}
	return s.InstallModuleWith(source, false, "", nil)
}

func (s *AppService) InstallModulePackage(path string) (ModuleView, error) {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return ModuleView{}, err
	}
	defer unlock()
	return s.store.InstallModulePackage(path)
}
