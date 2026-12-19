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

// FunctionPermission 是权力开关，默认全关。
type FunctionPermission struct {
	Context bool `json:"context"`
	Memory  bool `json:"memory"`
	Emotion bool `json:"emotion"`
	// Actions 是「主动动作」：允许该实例走 <<act:…>>、计划任务与群聊 turn/respond。
	Actions bool `json:"actions"`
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
	// RejectCount 是连续被拒次数（P6 三振）：批准或手动重置会清零。
	RejectCount int `json:"rejectCount,omitempty"`
	// RetryAfter 是冷却截止时间（RFC3339）；老数据为空时回落 UpdatedAt+冷却。
	RetryAfter string `json:"retryAfter,omitempty"`
}

type functionFile struct {
	Instances []FunctionInstance `json:"instances"`
}

// ModuleBinding 是绑定态 v2：归属智能体 + 启用开关 + 每实例三权限。
type ModuleBinding struct {
	Agent       string                        `json:"agent,omitempty"`
	Members     []string                      `json:"members,omitempty"`
	Enabled     bool                          `json:"enabled,omitempty"`
	Permissions map[string]FunctionPermission `json:"permissions,omitempty"`
}

// ModuleFunctionView 是给前端的实例行：实例 + 当前权限 + 类型声明（名称/说明/提示词/能力）。
type ModuleFunctionView struct {
	FunctionInstance
	Permissions FunctionPermission `json:"permissions"`
	Declared    ModuleFunction     `json:"declared"`
}

// instancePermissions 读 bindings.json 里某实例的三项权限；没有绑定/实例时返回全关。
// P7 B1：网关用它把 memory/emotion 带进内核事件。
func (s *Store) instancePermissions(moduleID, instanceID string) FunctionPermission {
	b, ok := s.loadBindings()[moduleID]
	if !ok || b.Permissions == nil {
		return FunctionPermission{}
	}
	return b.Permissions[instanceID]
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
	if err := json.Unmarshal(trimBOM(b), &ff); err != nil {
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
			if it.RejectCount >= 3 {
				return FunctionInstance{}, fmt.Errorf("「%s」已被连续拒绝 3 次，需要在功能栏手动重置后再申请", it.Name)
			}
			if retryAt, ok := functionRetryAt(*it); ok && time.Now().Before(retryAt) {
				left := int(time.Until(retryAt).Minutes())
				if left < 1 {
					left = 1
				}
				return FunctionInstance{}, fmt.Errorf("「%s」刚被拒绝，%d 分钟后再试", it.Name, left)
			}
			it.Status = s.initialStatus(m)
			// 连续被拒次数不在这里清零：连续三次后要用户手动重置（P6 三振）。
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
			it.RejectCount = 0
			it.RetryAfter = ""
		} else {
			it.Status = FunctionRejected
			it.RejectCount++
			it.RetryAfter = time.Now().Add(functionRetryCooldown).Format(time.RFC3339)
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

// functionRetryAt 返回实例的冷却截止时间：优先 retryAfter，老数据回落 updatedAt+冷却。
func functionRetryAt(it FunctionInstance) (time.Time, bool) {
	if t, err := time.Parse(time.RFC3339, it.RetryAfter); err == nil {
		return t, true
	}
	if t, err := time.Parse(time.RFC3339, it.UpdatedAt); err == nil {
		return t.Add(functionRetryCooldown), true
	}
	return time.Time{}, false
}

// ResetFunctionRejection 清掉连续拒绝计数并放回待审批，让用户重新决定。
func (s *Store) ResetFunctionRejection(id, instanceID string) error {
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
		if it.Status != FunctionRejected {
			return fmt.Errorf("「%s」不在已拒绝状态（当前 %s）", it.Name, it.Status)
		}
		it.Status = FunctionPending
		it.RejectCount = 0
		it.RetryAfter = ""
		it.Reason = "用户重置了拒绝记录"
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

// SetModuleEnabled 是“启用”单开关：只改 enabled 位，不代拉进程。
// 启用前按四类检查绑定是否齐（bound 要主人，common/coexist 要成员，unbound 只要登记）；
// 停用会先停进程（幂等），但保留数据与绑定。
func (s *Store) SetModuleEnabled(id string, on bool, agent string) error {
	m, err := s.getModule(id)
	if err != nil {
		return err
	}
	bindings := s.loadBindings()
	b := bindings[id]
	if on {
		if m.Class() != ClassUnbound {
			if err := ensureBindingReady(m, &b, agent); err != nil {
				return err
			}
		}
		if b.Enabled {
			return nil // 幂等：已经启用就不重复写、不重复起进程
		}
		if err := validateGateClaims(m); err != nil {
			return err
		}
		if err := s.occupyGateClaims(m); err != nil {
			return err
		}
		b.Enabled = true
		bindings[id] = b
		if err := s.saveBindings(bindings); err != nil {
			s.releaseGateClaims(id)
			return err
		}
		return nil
	}
	_ = s.StopModule(id) // 停用 = 先停进程；重复停用不报错
	if !b.Enabled {
		return nil
	}
	b.Enabled = false
	bindings[id] = b
	return s.saveBindings(bindings)
}

// ensureBindingReady 按类检查启用所需的绑定，并顺手补上可以补的那部分。
func ensureBindingReady(m ModuleManifest, b *ModuleBinding, agent string) error {
	agent = strings.TrimSpace(agent)
	switch m.Class() {
	case ClassBound:
		if strings.TrimSpace(b.Agent) == "" && agent != "" {
			b.Agent = agent
		}
		if strings.TrimSpace(b.Agent) == "" {
			return errors.New("绑定类要先选一个智能体再启用")
		}
	case ClassSharedCommon, ClassSharedCoexist:
		if len(b.Members) == 0 {
			return errors.New("共享类要先选成员再启用")
		}
	}
	return nil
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
	case "actions":
		p.Actions = on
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

// SetModuleEnabled 是第 1 栏的启用开关。门/非绑定类没有模组页，启用即顺带把它跑起来。
func (s *AppService) SetModuleEnabled(id string, on bool) error {
	if err := s.store.SetModuleEnabled(id, on, s.slug); err != nil {
		return err
	}
	if !on {
		return nil
	}
	s.NotifyNanny()
	if m, err := s.store.getModule(id); err == nil && m.Class() == ClassUnbound {
		// 门模组必须真跑起来才能接门调用；进程起不来只记日志，不回滚启用（安装时已校验）。
		if _, err := s.store.StartModule(id, s.slug); err != nil {
			debugLog(s.store, "module %s: 启用后启动失败：%v", id, err)
		}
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

// ResetModuleFunction 清掉一个实例的连续拒绝记录（三振后手动重置用）。
func (s *AppService) ResetModuleFunction(id, instance string) error {
	return s.store.ResetFunctionRejection(id, instance)
}
