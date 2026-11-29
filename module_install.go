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
	OK           bool                `json:"ok"`
	Issues       []BridgeIssue       `json:"issues,omitempty"`
	Warnings     []string            `json:"warnings,omitempty"`
	Requirements []ModuleRequirement `json:"requirements,omitempty"`
}

// ModuleUninstallResult records what was removed and where the backup went.
type ModuleUninstallResult struct {
	ID     string `json:"id"`
	Name   string `json:"name,omitempty"`
	Backup string `json:"backup,omitempty"`
	Files  int    `json:"files"`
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

	if strings.TrimSpace(m.Name) == "" {
		check.Warnings = append(check.Warnings, "module.json 没有 name，列表里会显示 id")
	}
	if strings.TrimSpace(m.Version) == "" {
		check.Warnings = append(check.Warnings, "module.json 没有 version")
	}

	// 模组必须声明它对应的启动器版本，且严格相等：不同步的模组一律拒绝。
	switch app := strings.TrimSpace(m.App); {
	case app == "":
		check.Issues = append(check.Issues, BridgeIssue{Module: m.ID, Field: "app", Message: "module.json 缺少 app（需要启动器 " + appVersion + "）"})
	case app != appVersion:
		check.Issues = append(check.Issues, BridgeIssue{Module: m.ID, Field: "app", Message: "版本不匹配：模组要求 " + app + "，当前启动器 " + appVersion})
	}

	entry := strings.TrimSpace(m.Entry)
	switch {
	case entry == "":
		check.Warnings = append(check.Warnings, "没有 entry，只能安装、不能启动")
	default:
		target := filepath.Join(dir, filepath.FromSlash(entry))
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
	return checkModuleDir(filepath.Dir(manifestPath)), nil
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

// UninstallModule stops the module, backs up its config, removes the directory
// and clears its binding/running records. It is safe to call for a module that
// is not running.
func (s *Store) UninstallModule(id string) (ModuleUninstallResult, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.ContainsAny(id, `/\`) || strings.HasPrefix(id, ".") {
		return ModuleUninstallResult{}, errors.New("module id 不合法")
	}
	m, err := s.getModule(id)
	if err != nil {
		return ModuleUninstallResult{}, err
	}
	if err := s.StopModule(id); err != nil {
		return ModuleUninstallResult{}, fmt.Errorf("停止模组: %w", err)
	}
	backup, files, backupErr := s.backupModuleState(id)
	if backupErr != nil {
		return ModuleUninstallResult{}, fmt.Errorf("备份配置: %w", backupErr)
	}
	if err := os.RemoveAll(s.ModuleDir(id)); err != nil {
		return ModuleUninstallResult{}, fmt.Errorf("删除模组目录: %w", err)
	}
	_ = os.Remove(s.moduleRunningPath(id))
	bindings := s.loadBindings()
	if _, ok := bindings[id]; ok {
		delete(bindings, id)
		if err := s.saveBindings(bindings); err != nil {
			return ModuleUninstallResult{}, fmt.Errorf("清理绑定: %w", err)
		}
	}
	return ModuleUninstallResult{ID: id, Name: m.Name, Backup: backup, Files: files}, nil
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
