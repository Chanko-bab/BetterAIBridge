package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// This file holds the two operations the module page needed first: a
// pre-install check (so a broken pack never lands in modules/) and an
// uninstall that stops the process, keeps a copy of the module's own config and
// then removes the directory.
//
// Design choices worth remembering:
//   - A missing `name`/`version` is a warning, not an error. Old packs install
//     fine; only structural problems block.
//   - A declared `entry` must exist. An empty entry is allowed and simply means
//     "installable, not startable".
//   - A `bridge` block is validated with the same rules the bridge shell uses.
//   - Uninstall keeps <data>/module_backups/<id>-<stamp>/ so a reinstall can
//     restore config.json/settings.json by hand. Module data/ is not copied.

// ModuleCheck is the result of scanning a module directory before installing it.
type ModuleCheck struct {
	ID           string              `json:"id,omitempty"`
	Name         string              `json:"name,omitempty"`
	Version      string              `json:"version,omitempty"`
	Mode         string              `json:"mode,omitempty"`
	Class        string              `json:"class,omitempty"`
	OK           bool                `json:"ok"`
	Issues       []BridgeIssue       `json:"issues,omitempty"`
	Warnings     []string            `json:"warnings,omitempty"`
	Requirements []ModuleRequirement `json:"requirements,omitempty"`
	// Deps 是安装期下载依赖的检查结果（已缓存 / 需下载）；下载发生在真正安装时。
	Deps []ModuleDepStatus `json:"deps,omitempty"`
	// GateConflicts 是「本包声明的门已被谁占着」；安装不拦（v1 语义），启用才拦。
	GateConflicts []GateConflict `json:"gateConflicts,omitempty"`
	// Installed/InstalledVersion 让安装面板把同 id 的包显示为“升级”。
	Installed        bool   `json:"installed,omitempty"`
	InstalledVersion string `json:"installedVersion,omitempty"`
}

// ModuleUninstallResult records what was removed and where the backup went.
type ModuleUninstallResult struct {
	ID      string `json:"id"`
	Name    string `json:"name,omitempty"`
	Backup  string `json:"backup,omitempty"`
	Files   int    `json:"files"`
	Class   string `json:"class,omitempty"`
	DataDir string `json:"dataDir,omitempty"`
}

func (c ModuleCheck) summary() string {
	parts := make([]string, 0, len(c.Issues))
	for _, issue := range c.Issues {
		field := strings.TrimSpace(issue.Field)
		if field == "" {
			parts = append(parts, issue.Message)
			continue
		}
		parts = append(parts, field+"："+issue.Message)
	}
	if len(parts) == 0 {
		return "未知原因"
	}
	return strings.Join(parts, "；")
}

// checkModuleDir validates an unpacked module directory. It never writes.
func checkModuleDir(dir string) ModuleCheck {
	check := ModuleCheck{}
	m, err := readManifest(dir)
	if err != nil {
		check.Issues = append(check.Issues, BridgeIssue{Module: filepath.Base(dir), Field: "module.json", Message: err.Error()})
		return check
	}
	check.ID = m.ID
	check.Name = m.Name
	check.Version = m.Version
	check.Mode = m.Mode()
	check.Class = string(m.Class())
	check.Warnings = append(check.Warnings, m.FrameworkWarnings()...)

	if strings.TrimSpace(m.Name) == "" {
		check.Warnings = append(check.Warnings, "module.json 没有 name，列表里会显示 id")
	}
	if strings.TrimSpace(m.Version) == "" {
		check.Warnings = append(check.Warnings, "module.json 没有 version")
	}

	// 模组必须声明它对应的BAB版本，且严格相等：不同步的模组一律拒绝。
	switch app := strings.TrimSpace(m.App); {
	case app == "":
		check.Issues = append(check.Issues, BridgeIssue{Module: m.ID, Field: "app", Message: "module.json 缺少 app（需要BAB " + appVersion + "）"})
	case app != appVersion:
		check.Issues = append(check.Issues, BridgeIssue{Module: m.ID, Field: "app", Message: "版本不匹配：模组要求 " + app + "，当前BAB " + appVersion})
	}

	entry := strings.TrimSpace(m.Entry)
	switch {
	case entry == "":
		check.Warnings = append(check.Warnings, "没有 entry，只能安装、不能启动")
	default:
		target := filepath.Join(dir, filepath.FromSlash(entry))
		baseAbs, absErr := filepath.Abs(dir)
		targetAbs, targetErr := filepath.Abs(target)
		if absErr != nil || targetErr != nil || !strings.HasPrefix(targetAbs, baseAbs+string(os.PathSeparator)) {
			check.Issues = append(check.Issues, BridgeIssue{Module: m.ID, Field: "entry", Message: "入口路径越出模组目录：" + entry})
			break
		}
		st, statErr := os.Stat(target)
		if statErr != nil || st.IsDir() {
			check.Issues = append(check.Issues, BridgeIssue{Module: m.ID, Field: "entry", Message: "找不到入口 " + entry})
		}
	}

	if m.Bridge != nil {
		reg := ModuleRegistration{
			ModuleID:     m.ID,
			ProjectID:    m.Bridge.ProjectID,
			DisplayName:  fallback(m.Bridge.DisplayName, m.Name),
			Introduction: m.Bridge.Introduction,
			Version:      m.Version,
			Permissions:  m.Bridge.Permissions,
			Functions:    m.Bridge.Functions,
		}
		// A broken bridge block does not block the install: the pack may still
		// be useful (and old packs predate the shell). It is reported here and
		// again in the bridge card, so nothing is silently swallowed.
		for _, issue := range validateRegistration(reg, nil) {
			check.Warnings = append(check.Warnings, "桥注册未通过："+issue.Field+"："+issue.Message)
		}
	}

	// Runtime dependencies are checked before the pack reaches modules/. A
	// missing interpreter or executable blocks the install; a busy port or a
	// runtime file is only a warning, because the module may create it itself.
	req := checkModuleRequires(dir, m)
	check.Requirements = req.Items
	for _, item := range req.Items {
		if item.OK || item.Message == "" {
			continue
		}
		if item.Blocking {
			check.Issues = append(check.Issues, BridgeIssue{Module: m.ID, Field: "requires." + item.Kind, Message: item.Message})
		} else {
			check.Warnings = append(check.Warnings, item.Message)
		}
	}

	// Install-time deps: 声明错误阻断安装；缓存/下载状态由 CheckModuleSource
	// 补上（需要数据根），供安装对话框展示。
	if len(m.Deps) > 0 {
		if _, err := parseDeps(m.Deps); err != nil {
			check.Issues = append(check.Issues, BridgeIssue{Module: m.ID, Field: "deps", Message: err.Error()})
		}
	}

	// 模组页声明：栏型/顺序/隐藏；错误阻断安装，避免前端拿到渲染不了的页面。
	for _, issue := range validateModulePage(m) {
		check.Issues = append(check.Issues, issue)
	}

	check.OK = len(check.Issues) == 0
	return check
}

// CheckModuleSource unpacks a .pbab/zip (or copies a directory) into a temp
// directory and validates it without touching modules/.
func (s *Store) CheckModuleSource(source string) (ModuleCheck, error) {
	source = strings.TrimSpace(source)
	if source == "" {
		return ModuleCheck{}, errors.New("路径为空")
	}
	st, err := os.Stat(source)
	if err != nil {
		return ModuleCheck{}, err
	}
	staging, err := os.MkdirTemp(s.Root, "check-*")
	if err != nil {
		return ModuleCheck{}, err
	}
	defer os.RemoveAll(staging)

	root := staging
	if st.IsDir() {
		root = filepath.Join(staging, "module")
		if err := copyTree(source, root); err != nil {
			return ModuleCheck{}, err
		}
	} else if err := unzipSafe(source, staging); err != nil {
		return ModuleCheck{}, err
	}
	manifestPath, err := findManifest(root)
	if err != nil {
		return ModuleCheck{}, err
	}
	moduleDir := filepath.Dir(manifestPath)
	check := checkModuleDir(moduleDir)
	if m, err := readManifest(moduleDir); err == nil {
		if old, oldErr := s.getModule(m.ID); oldErr == nil {
			check.Installed = true
			check.InstalledVersion = old.Version
		}
		if len(m.Deps) > 0 {
			if deps, err := parseDeps(m.Deps); err == nil {
				check.Deps = s.depStatuses(deps)
			}
		}
		if len(m.Gates) > 0 {
			if conflicts, err := s.GateConflicts(m); err == nil {
				check.GateConflicts = conflicts
			}
		}
	}
	return check, nil
}

// backupModuleState copies the module's own config files next to modules/. It
// deliberately skips data/ (could be gigabytes) and returns the backup dir.
func (s *Store) backupModuleState(id string) (string, int, error) {
	src := s.ModuleDir(id)
	names := []string{"config.json", "settings.json", "module.json"}
	exist := make([]string, 0, len(names))
	for _, name := range names {
		if info, err := os.Stat(filepath.Join(src, name)); err == nil && !info.IsDir() {
			exist = append(exist, name)
		}
	}
	if len(exist) == 0 {
		return "", 0, nil
	}
	dir := filepath.Join(s.Root, "module_backups", id+"-"+time.Now().Format("20060102-150405"))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", 0, err
	}
	copied := 0
	for _, name := range exist {
		if err := copyFile(filepath.Join(src, name), filepath.Join(dir, name)); err != nil {
			return dir, copied, err
		}
		copied++
	}
	return dir, copied, nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// uninstallSaveBindings 可被测试替换，用来验证最后的绑定保存失败时能完整回滚。
var uninstallSaveBindings = (*Store).saveBindings

// UninstallModule stops the module, backs up its config/data, moves the program
// out of modules/ and clears the binding. Program removal is finalized only
// after the binding save succeeds; a failed save restores program, state and
// the original bindings file.
func (s *Store) UninstallModule(id string) (ModuleUninstallResult, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.ContainsAny(id, `/\`) || strings.HasPrefix(id, ".") {
		return ModuleUninstallResult{}, errors.New("module id 不合法")
	}
	m, err := s.getModule(id)
	if err != nil {
		return ModuleUninstallResult{}, err
	}
	_, wasRunning := s.moduleRunningPID(id)
	bindingsRaw, bindingsReadErr := os.ReadFile(s.bindingsPath())
	bindingsExisted := bindingsReadErr == nil
	externalState := s.moduleUsesStateDir(id)
	if err := s.StopModule(id); err != nil {
		return ModuleUninstallResult{}, fmt.Errorf("停止模组: %w", err)
	}
	bindings := s.loadBindings()
	bound := bindings[id]
	class := m.Class()
	backup, files, backupErr := s.backupModuleState(id)
	if backupErr != nil {
		return ModuleUninstallResult{}, fmt.Errorf("备份配置: %w", backupErr)
	}
	dataDir, err := s.preserveModuleData(id, backup)
	if err != nil {
		return ModuleUninstallResult{}, fmt.Errorf("保留数据: %w", err)
	}
	if backup == "" && dataDir != "" {
		backup = filepath.Dir(dataDir)
	}
	if backup == "" {
		backup = filepath.Join(s.Root, "module_backups", id+"-"+time.Now().Format("20060102-150405"))
		if err := os.MkdirAll(backup, 0o755); err != nil {
			return ModuleUninstallResult{}, err
		}
	}
	pkgBackup := filepath.Join(backup, "package")
	if err := os.Rename(s.ModuleDir(id), pkgBackup); err != nil {
		s.restorePreservedData(id, dataDir, externalState)
		return ModuleUninstallResult{}, fmt.Errorf("移出模组程序: %w", err)
	}
	_ = os.Remove(s.moduleRunningPath(id))
	if class == ClassSharedCoexist && len(bound.Members) > 0 {
		// 共处类卸载：把"位置已注销"写进备份目录，供以后的关系网标记用（不删对象卡）。
		_ = s.writeRemovalMark(backup, id, class, bound.Members)
	}
	delete(bindings, id)
	rollback := func(cause error) (ModuleUninstallResult, error) {
		_ = os.RemoveAll(s.ModuleDir(id))
		if _, statErr := os.Stat(pkgBackup); statErr == nil {
			if err := os.Rename(pkgBackup, s.ModuleDir(id)); err != nil {
				_ = copyTree(pkgBackup, s.ModuleDir(id))
			}
		}
		s.restorePreservedData(id, dataDir, externalState)
		if bindingsExisted {
			_ = writeFileAtomic(s.bindingsPath(), bindingsRaw, 0o644)
		} else {
			_ = os.Remove(s.bindingsPath())
		}
		_ = os.Remove(filepath.Join(backup, "removed.json"))
		if bound.Enabled {
			_ = s.occupyGateClaims(m)
			if wasRunning {
				_, _ = s.StartModule(id, upgradeStartSlug(m, bound))
			}
		}
		return ModuleUninstallResult{}, cause
	}
	if err := uninstallSaveBindings(s, bindings); err != nil {
		return rollback(fmt.Errorf("清理绑定: %w", err))
	}
	// 提交成功后才清掉门使用者与备份里的程序文件；配置/业务数据/状态继续留在 backup。
	for _, name := range gateClaimsOf(m) {
		s.ReleaseGate(name, id)
		s.clearGateAdopters(name)
	}
	_ = os.RemoveAll(pkgBackup)
	return ModuleUninstallResult{ID: id, Name: m.Name, Backup: backup, Files: files, Class: string(class), DataDir: dataDir}, nil
}

// restorePreservedData 把 preserveModuleData 移走的目录放回原位（卸载回滚）。
func (s *Store) restorePreservedData(id, dataDir string, externalState bool) {
	if strings.TrimSpace(dataDir) == "" {
		return
	}
	if _, err := os.Stat(dataDir); err != nil {
		return
	}
	var target string
	if externalState {
		target = s.ModuleStateDir(id)
	} else {
		target = filepath.Join(s.ModuleDir(id), "data")
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return
	}
	if err := os.Rename(dataDir, target); err != nil {
		_ = copyTree(dataDir, target)
	}
}

// preserveModuleData 把模组的 data/ 移到备份目录，卸载不丢运行数据。
// 返回保留后的目录（空表示这个模组没有 data/）。
func (s *Store) preserveModuleData(id, backup string) (string, error) {
	// 协议 2：整份 module_state 是用户状态（配置、功能、身份、日志、data），
	// 卸载时一起归档，程序目录直接删除也不会丢。
	if s.moduleUsesStateDir(id) {
		src := s.ModuleStateDir(id)
		if backup == "" {
			backup = filepath.Join(s.Root, "module_backups", id+"-"+time.Now().Format("20060102-150405"))
		}
		if err := os.MkdirAll(backup, 0o755); err != nil {
			return "", err
		}
		dst := filepath.Join(backup, "state")
		if err := os.Rename(src, dst); err != nil {
			if err := copyTree(src, dst); err != nil {
				return "", err
			}
			_ = os.RemoveAll(src)
		}
		return dst, nil
	}
	src := filepath.Join(s.ModuleDir(id), "data")
	if info, err := os.Stat(src); err != nil || !info.IsDir() {
		return "", nil
	}
	if backup == "" {
		backup = filepath.Join(s.Root, "module_backups", id+"-"+time.Now().Format("20060102-150405"))
	}
	if err := os.MkdirAll(backup, 0o755); err != nil {
		return "", err
	}
	dst := filepath.Join(backup, "data")
	if err := os.Rename(src, dst); err != nil {
		if err := copyTree(src, dst); err != nil {
			return "", err
		}
		_ = os.RemoveAll(src)
	}
	return dst, nil
}

// writeRemovalMark 记录共处类模组卸载时的成员，方便后续关系网把对象标成"位置已注销"。
func (s *Store) writeRemovalMark(backup, id string, class ModuleClass, members []string) error {
	if backup == "" {
		return nil
	}
	body, err := json.MarshalIndent(map[string]any{
		"id":      id,
		"class":   class,
		"members": members,
		"at":      time.Now().Format(time.RFC3339),
	}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(backup, "removed.json"), body, 0o644)
}

// ValidateInstalled re-runs the pre-install check against an installed module.
func (s *Store) ValidateInstalled(id string) (ModuleCheck, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.ContainsAny(id, `/\`) {
		return ModuleCheck{}, errors.New("module id 不合法")
	}
	if _, err := os.Stat(s.ModuleDir(id)); err != nil {
		return ModuleCheck{}, fmt.Errorf("模组未安装: %w", err)
	}
	return checkModuleDir(s.ModuleDir(id)), nil
}

// moduleCheckJSON is a small helper for the CLI and tests.
func moduleCheckJSON(check ModuleCheck) string {
	b, _ := json.MarshalIndent(check, "", "  ")
	return string(b)
}
