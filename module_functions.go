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
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Local string `json:"local"`
	Name  string `json:"name"`
	// Origin：fixed（清单固定功能）、source（动态来源）、runtime（旧式运行时注册）。
	Origin string `json:"origin,omitempty"`
	Source string `json:"source,omitempty"`
	// Description/AgentPrompt 允许具体来源条目覆盖来源模板。
	Description string `json:"description,omitempty"`
	AgentPrompt string `json:"agentPrompt,omitempty"`
	// Decision 记住用户对动态功能的审批决定：active / rejected。
	// 来源条目移出后以 removed 保留历史，再出现时沿用决定。
	Decision string `json:"decision,omitempty"`
	// Objects 是注册在这个功能实例下的对象；初始可来自清单/注册，之后可增删改。
	Objects      []ModuleObject `json:"objects,omitempty"`
	Status       string         `json:"status"`
	RegisteredAt string         `json:"registeredAt,omitempty"`
	UpdatedAt    string         `json:"updatedAt,omitempty"`
	Reason       string         `json:"reason,omitempty"`
	// RejectCount 是连续被拒次数（P6 三振）：批准或手动重置会清零。
	RejectCount int `json:"rejectCount,omitempty"`
	// RetryAfter 是冷却截止时间（RFC3339）；老数据为空时回落 UpdatedAt+冷却。
	RetryAfter string `json:"retryAfter,omitempty"`
}

type functionFile struct {
	Instances []FunctionInstance `json:"instances"`
}

// runtimeFunctionFile 保存运行时后补的功能类型声明（不改写 module.json）。
// 与清单 functions[] 合并后，清单仍是初始声明，运行时可以新增/更新功能类型。
type runtimeFunctionFile struct {
	Declarations []ModuleFunction `json:"declarations"`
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
	Enabled    bool                 `json:"enabled"`
	Instances  []ModuleFunctionView `json:"instances"`
	Identities []ModuleIdentityView `json:"identities,omitempty"`
}

func (s *Store) functionsPath(id string) string {
	return filepath.Join(s.moduleStateBase(id), "functions.json")
}

func (s *Store) runtimeFunctionsPath(id string) string {
	return filepath.Join(s.moduleStateBase(id), "functions_runtime.json")
}

func (s *Store) loadRuntimeFunctions(id string) []ModuleFunction {
	b, err := os.ReadFile(s.runtimeFunctionsPath(id))
	if err != nil {
		return nil
	}
	var ff runtimeFunctionFile
	if err := json.Unmarshal(trimBOM(b), &ff); err != nil {
		return nil
	}
	return ff.Declarations
}

func (s *Store) saveRuntimeFunctions(id string, list []ModuleFunction) error {
	b, err := json.MarshalIndent(runtimeFunctionFile{Declarations: list}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.runtimeFunctionsPath(id), append(b, '\n'), 0o644)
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
	return writeFileAtomic(s.functionsPath(id), append(b, '\n'), 0o644)
}

func (s *Store) declaredKind(m ModuleManifest, kind string) (ModuleFunction, bool) {
	for _, f := range m.Functions {
		if f.Key == kind {
			return f, true
		}
	}
	for _, f := range s.loadRuntimeFunctions(m.ID) {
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

// RegisterFunctionDynamic 是运行时注册（本地接口 /v1/functions/register 用）：
// 清单可只声明初始功能；运行时可以补新的功能类型、也可对已有实例补/改对象。
// 已有实例重复注册时按对象 id 合并，不覆盖未提及的对象。
func (s *Store) RegisterFunctionDynamic(id string, decl ModuleFunction, local, name string, objects []ModuleObject) (FunctionInstance, error) {
	m, err := s.getModule(id)
	if err != nil {
		return FunctionInstance{}, err
	}
	decl.Key = strings.TrimSpace(decl.Key)
	kind := decl.Key
	local = strings.TrimSpace(local)
	if kind == "" {
		return FunctionInstance{}, fmt.Errorf("功能注册缺少 kind")
	}
	if !localKeyRe.MatchString(local) {
		return FunctionInstance{}, fmt.Errorf("实例键不合法：%q", local)
	}
	decl.Name = strings.TrimSpace(decl.Name)
	decl.Description = strings.TrimSpace(decl.Description)
	decl.AgentPrompt = strings.TrimSpace(decl.AgentPrompt)
	decl.Endpoint = strings.TrimSpace(decl.Endpoint)
	decl.Objects = normalizeModuleObjects(decl.Objects)
	hasDecl := decl.Name != "" || decl.Description != "" || decl.AgentPrompt != "" || decl.Endpoint != "" || len(decl.Capabilities) > 0 || decl.Aggregate != nil || len(decl.Objects) > 0
	declared, found := s.declaredKind(m, kind)
	inManifest := false
	for _, f := range m.Functions {
		if f.Key == kind {
			inManifest = true
			break
		}
	}
	if !found {
		if !hasDecl {
			return FunctionInstance{}, fmt.Errorf("模块没有声明功能类型：%s", kind)
		}
		if decl.Name == "" {
			decl.Name = kind
		}
		decl.Key = kind
		rt := s.loadRuntimeFunctions(id)
		updated := false
		for i := range rt {
			if rt[i].Key != kind {
				continue
			}
			// 合并：调用方给出的字段覆盖，未给出的沿用原值。
			if decl.Name != "" {
				rt[i].Name = decl.Name
			}
			if decl.Description != "" {
				rt[i].Description = decl.Description
			}
			if decl.AgentPrompt != "" {
				rt[i].AgentPrompt = decl.AgentPrompt
			}
			if decl.Endpoint != "" {
				rt[i].Endpoint = decl.Endpoint
			}
			if len(decl.Capabilities) > 0 {
				rt[i].Capabilities = decl.Capabilities
			}
			if decl.Aggregate != nil {
				rt[i].Aggregate = decl.Aggregate
			}
			rt[i].Objects = mergeModuleObjects(rt[i].Objects, decl.Objects)
			declared = rt[i]
			updated = true
			break
		}
		if !updated {
			rt = append(rt, decl)
			declared = decl
		}
		if err := s.saveRuntimeFunctions(id, rt); err != nil {
			return FunctionInstance{}, err
		}
	} else if !inManifest && hasDecl {
		// 运行时类型再次注册：补全字段并合并对象。
		rt := s.loadRuntimeFunctions(id)
		for i := range rt {
			if rt[i].Key != kind {
				continue
			}
			if decl.Name != "" {
				rt[i].Name = decl.Name
			}
			if decl.Description != "" {
				rt[i].Description = decl.Description
			}
			if decl.AgentPrompt != "" {
				rt[i].AgentPrompt = decl.AgentPrompt
			}
			if decl.Endpoint != "" {
				rt[i].Endpoint = decl.Endpoint
			}
			if len(decl.Capabilities) > 0 {
				rt[i].Capabilities = decl.Capabilities
			}
			if decl.Aggregate != nil {
				rt[i].Aggregate = decl.Aggregate
			}
			rt[i].Objects = mergeModuleObjects(rt[i].Objects, decl.Objects)
			declared = rt[i]
			break
		}
		if err := s.saveRuntimeFunctions(id, rt); err != nil {
			return FunctionInstance{}, err
		}
	}
	if name = strings.TrimSpace(name); name == "" {
		name = strings.TrimSpace(declared.Name) + " " + local
	}
	// 初始对象 = 声明里的对象 + 本次注册传入对象（按 id 合并）。
	objs := mergeModuleObjects(declared.Objects, objects)

	instanceID := kind + ":" + local
	list, err := s.loadFunctionInstances(id)
	if err != nil {
		return FunctionInstance{}, err
	}
	now := time.Now().Format(time.RFC3339)
	for i := range list {
		it := &list[i]
		if it.ID != instanceID {
			continue
		}
		switch it.Status {
		case FunctionActive, FunctionPending:
			it.Name = name
			it.Objects = mergeModuleObjects(it.Objects, objs)
			it.UpdatedAt = now
			if err := s.saveFunctionInstances(id, list); err != nil {
				return FunctionInstance{}, err
			}
			return *it, nil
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
			it.Reason = ""
		case FunctionRemoved:
			it.Status = s.initialStatus(m)
		default:
			return FunctionInstance{}, fmt.Errorf("实例状态未知：%s", it.Status)
		}
		it.Name = name
		it.Objects = mergeModuleObjects(it.Objects, objs)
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
	it := FunctionInstance{ID: instanceID, Kind: kind, Local: local, Name: name, Objects: objs, Status: s.initialStatus(m), RegisteredAt: now, UpdatedAt: now}
	list = append(list, it)
	if err := s.saveFunctionInstances(id, list); err != nil {
		return FunctionInstance{}, err
	}
	return it, nil
}

// UpdateFunctionObjects 对已注册功能实例做对象增量更新：
// add/update 按 id 合并，remove 按 id 删除；返回更新后的实例。
func (s *Store) UpdateFunctionObjects(id, instanceID string, add, update []ModuleObject, remove []string) (FunctionInstance, error) {
	list, err := s.loadFunctionInstances(id)
	if err != nil {
		return FunctionInstance{}, err
	}
	for i := range list {
		if list[i].ID != instanceID {
			continue
		}
		objs := mergeModuleObjects(list[i].Objects, add)
		objs = mergeModuleObjects(objs, update)
		objs = removeModuleObjects(objs, remove)
		list[i].Objects = objs
		list[i].UpdatedAt = time.Now().Format(time.RFC3339)
		if err := s.saveFunctionInstances(id, list); err != nil {
			return FunctionInstance{}, err
		}
		return list[i], nil
	}
	return FunctionInstance{}, fmt.Errorf("找不到实例：%s", instanceID)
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
			it.Decision = "active"
		} else {
			it.Status = FunctionRejected
			it.RejectCount++
			it.RetryAfter = time.Now().Add(functionRetryCooldown).Format(time.RFC3339)
			it.Reason = strings.TrimSpace(reason)
			if it.Reason == "" {
				it.Reason = "用户拒绝"
			}
			it.Decision = "rejected"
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
		it.Decision = ""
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
		declared := s.functionDeclForInstance(m, it)
		perm := FunctionPermission{}
		if b.Permissions != nil {
			if p, ok := b.Permissions[it.ID]; ok {
				perm = p
			}
		}
		out.Instances = append(out.Instances, ModuleFunctionView{FunctionInstance: it, Permissions: perm, Declared: declared})
	}
	out.Identities = s.moduleIdentitiesView(id)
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

// SetModuleEnabled 是模组页「启用/停用」的存储层开关：启用会写 enabled=true 并按类
// 校验绑定/选中/门使用者、占用门；它本身不拉进程，模组页启用后由前端再调 StartModule。
// 停用会先停进程并释放门占用（由调用方/存储层负责）；「绑定/选中」不等于启用。
func (s *AppService) SetModuleEnabled(id string, on bool) error {
	unlock, lockErr := s.store.lockLifecycle()
	if lockErr != nil {
		return lockErr
	}
	defer unlock()
	if err := s.store.SetModuleEnabled(id, on, s.slug); err != nil {
		return err
	}
	s.NotifyNanny()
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
