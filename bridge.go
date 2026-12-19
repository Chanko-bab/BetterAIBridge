package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// The bridge shell is deliberately small: it defines the registration shape
// from docs/bridge-shell.md, validates it, and lets the launcher *see* what a
// module would declare. No HTTP, no tokens, no module process is started here.
//
// Modules stay last on the roadmap (m03625): this file only makes the shape
// concrete so the info hub can display it.

// BridgeBlock is the optional `bridge` object inside module.json.
type BridgeBlock struct {
	ProjectID    string         `json:"project_id,omitempty"`
	DisplayName  string         `json:"display_name,omitempty"`
	Introduction string         `json:"introduction,omitempty"`
	Prompt       string         `json:"prompt,omitempty"`
	Permissions  []string       `json:"permissions,omitempty"`
	Functions    []FunctionSpec `json:"functions,omitempty"`
}

// ModuleRegistration is one validated module declaration.
type ModuleRegistration struct {
	ModuleID     string         `json:"moduleId"`
	ProjectID    string         `json:"projectId"`
	DisplayName  string         `json:"displayName"`
	Introduction string         `json:"introduction,omitempty"`
	Version      string         `json:"version,omitempty"`
	Permissions  []string       `json:"permissions,omitempty"`
	Functions    []FunctionSpec `json:"functions,omitempty"`
}

// BridgeIssue is a validation problem worth showing in the launcher.
type BridgeIssue struct {
	Module  string `json:"module"`
	Field   string `json:"field"`
	Message string `json:"message"`
}

// bridgeRegistry collects registrations in memory; nothing is persisted yet.
type bridgeRegistry struct {
	modules map[string]ModuleRegistration
	issues  []BridgeIssue
}

// Register validates and stores one module. Re-registering the same module id
// replaces the previous declaration (module.json is the source of truth).
func (r *bridgeRegistry) Register(m ModuleRegistration) []BridgeIssue {
	if r.modules == nil {
		r.modules = map[string]ModuleRegistration{}
	}
	issues := validateRegistration(m, r.modules)
	if len(issues) > 0 {
		r.issues = append(r.issues, issues...)
		return issues
	}
	r.modules[m.ModuleID] = m
	return nil
}

// List returns every registered module sorted by id.
func (r *bridgeRegistry) List() []ModuleRegistration {
	out := make([]ModuleRegistration, 0, len(r.modules))
	for _, m := range r.modules {
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ModuleID < out[j].ModuleID })
	return out
}

// validateRegistration enforces the shell rules: a project id, at least one
// function, unique ids, known capabilities and a valid intent per function.
func validateRegistration(m ModuleRegistration, existing map[string]ModuleRegistration) []BridgeIssue {
	var issues []BridgeIssue
	add := func(field, msg string) {
		issues = append(issues, BridgeIssue{Module: m.ModuleID, Field: field, Message: msg})
	}
	if strings.TrimSpace(m.ModuleID) == "" {
		add("moduleId", "缺少模块 id")
	}
	project := strings.TrimSpace(m.ProjectID)
	if project == "" {
		add("project_id", "缺少 project_id（[项目] 名称）")
	} else if len([]rune(project)) > 32 || strings.ContainsAny(project, " \t[]") {
		add("project_id", "project_id 不能带空格或方括号，且不超过 32 字")
	}
	if strings.TrimSpace(m.DisplayName) == "" {
		add("display_name", "缺少显示名")
	}
	if len(m.Functions) == 0 {
		add("functions", "至少要注册一个功能")
	}
	seen := map[string]bool{}
	for i, fn := range m.Functions {
		prefix := fmt.Sprintf("functions[%d]", i)
		id := strings.TrimSpace(fn.ID)
		if id == "" {
			add(prefix+".id", "功能缺少 function_id")
			continue
		}
		if seen[id] {
			add(prefix+".id", "功能 id 重复："+id)
		}
		seen[id] = true
		if len(fn.Capabilities) == 0 {
			add(prefix+".capabilities", "至少要声明一种能力")
		}
		for _, c := range fn.Capabilities {
			if !validCapability(c) {
				add(prefix+".capabilities", "未知能力："+c)
			}
		}
		if !validIntent(fn.DefaultIntent) {
			add(prefix+".defaultIntent", "default_intent 必须是 call/reply/hint")
		}
		switch fn.Memory {
		case "", MemoryWrite, MemoryDigest, MemorySkip:
		default:
			add(prefix+".memory", "memory 必须是 write/digest/skip")
		}
		if fn.MaxBatch < 0 || fn.MaxBatch > 200 {
			add(prefix+".maxBatch", "max_batch 超出范围 0–200")
		}
		if fn.AggregateMS < 0 || fn.AggregateMS > 60000 {
			add(prefix+".aggregateMs", "aggregate_ms 超出范围 0–60000")
		}
	}
	for _, other := range existing {
		if other.ModuleID == m.ModuleID {
			continue
		}
		if other.ProjectID == project {
			add("project_id", "project_id 已被模块 "+other.ModuleID+" 占用")
		}
	}
	return issues
}

// LoadBridgeRegistrations scans <modulesRoot>/<module>/module.json and reads
// the optional bridge block. Missing modules root is not an error: it just
// means nothing is installed yet.
func LoadBridgeRegistrations(modulesRoot string) ([]ModuleRegistration, []BridgeIssue) {
	reg := &bridgeRegistry{}
	entries, err := os.ReadDir(modulesRoot)
	if err != nil {
		return nil, nil
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		path := filepath.Join(modulesRoot, entry.Name(), "module.json")
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var manifest ModuleManifest
		if err := json.Unmarshal(trimBOM(b), &manifest); err != nil {
			reg.issues = append(reg.issues, BridgeIssue{Module: entry.Name(), Field: "module.json", Message: "解析失败：" + err.Error()})
			continue
		}
		if manifest.Bridge == nil {
			continue
		}
		block := manifest.Bridge
		m := ModuleRegistration{
			ModuleID:     manifest.ID,
			ProjectID:    block.ProjectID,
			DisplayName:  fallback(block.DisplayName, manifest.Name),
			Introduction: block.Introduction,
			Version:      manifest.Version,
			Permissions:  block.Permissions,
			Functions:    block.Functions,
		}
		if m.ModuleID == "" {
			m.ModuleID = entry.Name()
		}
		reg.Register(m)
	}
	return reg.List(), reg.issues
}

// BridgeCatalog is what the launcher shows in the "功能与桥（壳）" card.
func (s *AppService) BridgeCatalog() map[string]any {
	modules, issues := LoadBridgeRegistrations(filepath.Join(s.store.Root, "modules"))
	if modules == nil {
		modules = []ModuleRegistration{}
	}
	if issues == nil {
		issues = []BridgeIssue{}
	}
	return map[string]any{
		"builtin": BuiltinFunctions(),
		"modules": modules,
		"issues":  issues,
		"note":    "只做注册与校验，不启动模组、不联网、不发令牌。",
	}
}
