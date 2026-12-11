package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// 功能实例状态：pending 等审批 → active 生效 → removed 失活；
// rejected 只能在用户拒绝后出现，可冷却后重试。
const (
	FunctionPending  = "pending"
	FunctionActive   = "active"
	FunctionRejected = "rejected"
	FunctionRemoved  = "removed"
	// functionRetryCooldown 是被拒后再次申请的最小间隔（按实例）。
	functionRetryCooldown = 10 * time.Minute
)

var localKeyRe = regexp.MustCompile(`^[0-9A-Za-z_.\-]{1,64}$`)

// FunctionPermission 是三个权力开关，默认全关。
type FunctionPermission struct {
	Context bool `json:"context"`
	Memory  bool `json:"memory"`
	Emotion bool `json:"emotion"`
}

// FunctionInstance 是一个已注册（或待审批）的功能实例。
type FunctionInstance struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	Local        string `json:"local"`
	Name         string `json:"name"`
	Status       string `json:"status"`
	RegisteredAt string `json:"registeredAt,omitempty"`
	UpdatedAt    string `json:"updatedAt,omitempty"`
	Reason       string `json:"reason,omitempty"`
}

type functionFile struct {
	Instances []FunctionInstance `json:"instances"`
}

// ModuleBinding 是绑定态 v2：归属智能体 + 启用开关 + 每实例三权限。
type ModuleBinding struct {
	Agent       string                        `json:"agent,omitempty"`
	Enabled     bool                          `json:"enabled,omitempty"`
	Permissions map[string]FunctionPermission `json:"permissions,omitempty"`
}

// ModuleFunctionView 是给前端的实例行：实例 + 当前权限 + 类型声明（名称/说明/提示词/能力）。
type ModuleFunctionView struct {
	FunctionInstance
	Permissions FunctionPermission `json:"permissions"`
	Declared    ModuleFunction     `json:"declared"`
}

type ModuleFunctionsView struct {
	Enabled   bool                 `json:"enabled"`
	Instances []ModuleFunctionView `json:"instances"`
}

func (s *Store) functionsPath(id string) string {
	return filepath.Join(s.ModuleDir(id), "functions.json")
}

func (s *Store) loadFunctionInstances(id string) ([]FunctionInstance, error) {
	b, err := os.ReadFile(s.functionsPath(id))
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var ff functionFile
	if err := json.Unmarshal(b, &ff); err != nil {
		return nil, fmt.Errorf("functions.json 格式: %w", err)
	}
	return ff.Instances, nil
}

func (s *Store) saveFunctionInstances(id string, list []FunctionInstance) error {
	b, err := json.MarshalIndent(functionFile{Instances: list}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.functionsPath(id), append(b, '\n'), 0o644)
}

func (s *Store) declaredKind(m ModuleManifest, kind string) (ModuleFunction, bool) {
	for _, f := range m.Functions {
		if f.Key == kind {
			return f, true
		}
	}
	return ModuleFunction{}, false
}

// RegisterFunction 注册一个功能实例。registration=auto 直接生效，否则 pending 等审批。
// 同一事实（kind+local）重复注册是幂等的；removed 会恢复原实例；rejected 过了冷却期可重试。
func (s *Store) RegisterFunction(id, kind, local, name string) (FunctionInstance, error) {
	m, err := s.getModule(id)
	if err != nil {
		return FunctionInstance{}, err
	}
	kind = strings.TrimSpace(kind)
	local = strings.TrimSpace(local)
	declared, ok := s.declaredKind(m, kind)
	if !ok {
		return FunctionInstance{}, fmt.Errorf("模块没有声明功能类型：%s", kind)
	}
	if !localKeyRe.MatchString(local) {
		return FunctionInstance{}, fmt.Errorf("实例键不合法：%q", local)
	}
	instanceID := kind + ":" + local
	list, err := s.loadFunctionInstances(id)
	if err != nil {
		return FunctionInstance{}, err
	}
	now := time.Now().Format(time.RFC3339)
	if name = strings.TrimSpace(name); name == "" {
		name = strings.TrimSpace(declared.Name) + " " + local
	}
	for i := range list {
		it := &list[i]
		if it.ID != instanceID {
			continue
		}
		switch it.Status {
		case FunctionActive, FunctionPending:
			return *it, nil // 幂等：已在体系里
		case FunctionRejected:
			if t, perr := time.Parse(time.RFC3339, it.UpdatedAt); perr == nil && time.Since(t) < functionRetryCooldown {
				return FunctionInstance{}, fmt.Errorf("「%s」刚被拒绝，%d 分钟后再试", it.Name, int(functionRetryCooldown.Minutes()))
			}
			it.Status = s.initialStatus(m)
		case FunctionRemoved:
			it.Status = s.initialStatus(m)
		default:
			return FunctionInstance{}, fmt.Errorf("实例状态未知：%s", it.Status)
		}
		it.Name = name
		it.Reason = ""
		it.UpdatedAt = now
		if it.RegisteredAt == "" {
			it.RegisteredAt = now
		}
		if err := s.saveFunctionInstances(id, list); err != nil {
			return FunctionInstance{}, err
		}
		return *it, nil
	}
	it := FunctionInstance{ID: instanceID, Kind: kind, Local: local, Name: name, Status: s.initialStatus(m), RegisteredAt: now, UpdatedAt: now}
	list = append(list, it)
	if err := s.saveFunctionInstances(id, list); err != nil {
		return FunctionInstance{}, err
	}
	return it, nil
}

func (s *Store) initialStatus(m ModuleManifest) string {
	if m.Registration == "auto" {
		return FunctionActive
	}
	return FunctionPending
}

// ApproveFunction 处理待审批实例：批准 → active，拒绝 → rejected（带原因）。
func (s *Store) ApproveFunction(id, instanceID string, approve bool, reason string) error {
	list, err := s.loadFunctionInstances(id)
	if err != nil {
		return err
	}
	now := time.Now().Format(time.RFC3339)
	for i := range list {
		it := &list[i]
		if it.ID != instanceID {
			continue
		}
		if it.Status != FunctionPending {
			return fmt.Errorf("「%s」不在待审批状态（当前 %s）", it.Name, it.Status)
		}
		if approve {
			it.Status = FunctionActive
			it.Reason = ""
		} else {
			it.Status = FunctionRejected
			it.Reason = strings.TrimSpace(reason)
			if it.Reason == "" {
				it.Reason = "用户拒绝"
			}
		}
		it.UpdatedAt = now
		return s.saveFunctionInstances(id, list)
	}
	return fmt.Errorf("找不到实例：%s", instanceID)
}

// UnregisterFunction 让实例失活：历史保留，权限一并失效。
func (s *Store) UnregisterFunction(id, instanceID, reason string) error {
	list, err := s.loadFunctionInstances(id)
	if err != nil {
		return err
	}
	now := time.Now().Format(time.RFC3339)
	for i := range list {
		it := &list[i]
		if it.ID != instanceID {
			continue
		}
		if it.Status == FunctionRemoved {
			return nil
		}
		it.Status = FunctionRemoved
		it.Reason = strings.TrimSpace(reason)
		it.UpdatedAt = now
		if err := s.saveFunctionInstances(id, list); err != nil {
			return err
		}
		// 权限失效
		bindings := s.loadBindings()
		b := bindings[id]
		if b.Permissions != nil {
			delete(b.Permissions, instanceID)
			bindings[id] = b
			return s.saveBindings(bindings)
		}
		return nil
	}
	return fmt.Errorf("找不到实例：%s", instanceID)
}

// ModuleFunctionsViewFor 组装模组页功能栏需要的一屏数据。
func (s *Store) ModuleFunctionsViewFor(id, agent string) (ModuleFunctionsView, error) {
	m, err := s.getModule(id)
	if err != nil {
		return ModuleFunctionsView{}, err
	}
	list, err := s.loadFunctionInstances(id)
	if err != nil {
		return ModuleFunctionsView{}, err
	}
	b := s.loadBindings()[id]
	out := ModuleFunctionsView{Enabled: b.Enabled, Instances: make([]ModuleFunctionView, 0, len(list))}
	for _, it := range list {
		declared, _ := s.declaredKind(m, it.Kind)
		perm := FunctionPermission{}
		if b.Permissions != nil {
			if p, ok := b.Permissions[it.ID]; ok {
				perm = p
			}
		}
		out.Instances = append(out.Instances, ModuleFunctionView{FunctionInstance: it, Permissions: perm, Declared: declared})
	}
	return out, nil
}

// SetModuleEnabled 是“启用”单开关：开启时进程未跑会尝试拉起。
func (s *Store) SetModuleEnabled(id string, on bool, agent string) error {
	if on {
		if agent == "" {
			return errors.New("当前没有智能体")
		}
		if _, err := s.StartModule(id, agent); err != nil {
			return err
		}
	} else {
		// 关掉 = 退出参与并停止进程（与“停止”同义，不再单独留一个“暂停”态）。
		_ = s.StopModule(id)
	}
	bindings := s.loadBindings()
	b := bindings[id]
	b.Enabled = on
	if on && b.Agent == "" {
		b.Agent = agent // 共享/服务模组不写归属，但启用需要知道是谁开的
	}
	bindings[id] = b
	return s.saveBindings(bindings)
}

// SetFunctionPermission 切一个开关；实例必须在体系里（active/pending 之外不允许授权）。
func (s *Store) SetFunctionPermission(id, instanceID, perm string, on bool) error {
	list, err := s.loadFunctionInstances(id)
	if err != nil {
		return err
	}
	found := false
	for _, it := range list {
		if it.ID == instanceID {
			found = true
			if it.Status == FunctionRemoved {
				return fmt.Errorf("「%s」已失活，不能授权", it.Name)
			}
			break
		}
	}
	if !found {
		return fmt.Errorf("找不到实例：%s", instanceID)
	}
	bindings := s.loadBindings()
	b := bindings[id]
	if b.Permissions == nil {
		b.Permissions = map[string]FunctionPermission{}
	}
	p := b.Permissions[instanceID]
	switch strings.ToLower(strings.TrimSpace(perm)) {
	case "context":
		p.Context = on
	case "memory":
		p.Memory = on
	case "emotion":
		p.Emotion = on
	default:
		return fmt.Errorf("未知权限：%s", perm)
	}
	b.Permissions[instanceID] = p
	bindings[id] = b
	return s.saveBindings(bindings)
}

// ---- AppService 表面 ----

// ModuleFunctions 返回模组页功能栏的数据（实例 + 权限 + 类型声明）。
func (s *AppService) ModuleFunctions(id string) (ModuleFunctionsView, error) {
	return s.store.ModuleFunctionsViewFor(id, s.slug)
}

// SetModuleEnabled 是第 1 栏的启用开关。
func (s *AppService) SetModuleEnabled(id string, on bool) error {
	if err := s.store.SetModuleEnabled(id, on, s.slug); err != nil {
		return err
	}
	if on {
		s.NotifyNanny()
	}
	return nil
}

// SetModuleFunctionPermission 切一个功能实例的权力开关。
func (s *AppService) SetModuleFunctionPermission(id, instance, perm string, on bool) error {
	return s.store.SetFunctionPermission(id, instance, perm, on)
}

// ApproveModuleFunction 批准/拒绝一个待审批实例。
func (s *AppService) ApproveModuleFunction(id, instance string, approve bool, reason string) error {
	return s.store.ApproveFunction(id, instance, approve, reason)
}

// RegisterModuleFunction 注册实例（当前由面板/测试调用；后续 HTTP 入口复用同一实现）。
func (s *AppService) RegisterModuleFunction(id, kind, local, name string) (FunctionInstance, error) {
	return s.store.RegisterFunction(id, kind, local, name)
}

// UnregisterModuleFunction 让实例失活。
func (s *AppService) UnregisterModuleFunction(id, instance, reason string) error {
	return s.store.UnregisterFunction(id, instance, reason)
}
