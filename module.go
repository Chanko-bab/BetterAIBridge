package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
)

// ModuleManifest is the small contract between the launcher and a module. The
// module owns its binding mode; the launcher only reads it and enforces it.
type ModuleManifest struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Version string `json:"version"`
	// Protocol 是模组协议版本；2 = 桥模型（固定功能 + 来源 + 身份绑定）。
	// 未声明按旧运行时注册模型处理，避免改动存量开发中的样例包。
	Protocol    int    `json:"protocol,omitempty"`
	App         string `json:"app,omitempty"` // 需要的BAB版本；必须与 appVersion 严格相等
	Description string `json:"description,omitempty"`
	// AgentPrompt 是面向智能体的模组级简介，只在回复本模组功能时注入。
	AgentPrompt string `json:"agentPrompt,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Entry       string `json:"entry,omitempty"`
	Port        int    `json:"port,omitempty"`
	Binding     struct {
		Mode string `json:"mode,omitempty"`
	} `json:"binding,omitempty"`
	BindingMode string          `json:"bindingMode,omitempty"` // compatibility with early drafts
	Requires    *ModuleRequires `json:"requires,omitempty"`
	Bridge      *BridgeBlock    `json:"bridge,omitempty"`
	// Author 是第 1 栏的信息来源；缺省由前端显示「未知」。
	Author ModuleAuthor `json:"author,omitempty"`
	// Registration 决定实例注册要不要审批：auto / approval（缺省 approval）。
	Registration string `json:"registration,omitempty"`
	// HotReload 表示改设置不需要重启进程；缺省 false（改完提示重启）。
	HotReload bool `json:"hotReload,omitempty"`
	// Page 是模组页除第 1 栏外的栏型与顺序；空 = 默认 [functions, config, log]。
	Page []PageSlot `json:"page,omitempty"`
	// Views 是作者申请的自定义展示栏；只有出现在 Page 里才渲染。
	Views []ModuleViewSlot `json:"views,omitempty"`
	// Functions 是模组对外声明的“功能表”：一个功能一行，菜单二级项与运行入口都按它生成。
	// 老包没有这个字段时按“只有概览”处理，不算错。
	Functions []ModuleFunction `json:"functions,omitempty"`
	// Sources 是动态功能的出处。出处出现新条目时，宿主自动登记为待批准功能。
	Sources []ModuleSource `json:"sources,omitempty"`
	// Framework 是四类判别与派生声明（绑定/共用/共处/非绑定）。
	// 缺省时按绑定类处理，见 module_framework.go。
	Framework *ModuleFramework `json:"framework,omitempty"`
	// Gates 是门模组声明要占的门（只能占BAB清单里已有的门）。
	Gates []GateClaim `json:"gates,omitempty"`
	// Deps 是模组安装时需要的下载依赖；只做下载+校验+落盘，不执行安装脚本。
	Deps []ModuleDep `json:"deps,omitempty"`
}

// ModuleFunction 声明一个可被 BAB调用的功能。endpoint 是相对模组 HTTP 根路径的
// 固定动词之一：detail（读详情）/ run（跑一次）/ append（追加事件）/ execute（执行指令）。
type ModuleFunction struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Endpoint    string `json:"endpoint,omitempty"`
	// AgentPrompt 是给智能体的提示词；用户向说明仍是 Description，二者分开。
	AgentPrompt string `json:"agentPrompt,omitempty"`
	// Capabilities 声明这个类型能做什么：callable / replyable / hint_only。
	Capabilities []string `json:"capabilities,omitempty"`
	// Aggregate 是该类型默认的聚合参数（实例可覆盖）。
	Aggregate *AggregatePolicy `json:"aggregate,omitempty"`
	// Objects 是该功能下的初始对象（可运行时再补）：稳定 id、显示名、类型/角色、
	// 宿主身份映射与模组自定义属性。门模组不声明功能，因此也不声明对象。
	Objects []ModuleObject `json:"objects,omitempty"`
}

// AggregatePolicy 是聚合窗口的默认值：静默窗口 + 单批上限。
type AggregatePolicy struct {
	WindowMs int `json:"windowMs,omitempty"`
	MaxBatch int `json:"maxBatch,omitempty"`
}

// ModuleSource 是一处动态功能来源。桥只负责观察并把当前条目同步给宿主；
// 哪些条目新增、移除、对象如何变化由宿主按稳定 id 对齐。
type ModuleSource struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	AgentPrompt string `json:"agentPrompt,omitempty"`
}

// ModuleAuthor 是清单里的作者信息；头像用包内相对路径。
type ModuleAuthor struct {
	Name   string `json:"name,omitempty"`
	Avatar string `json:"avatar,omitempty"`
}

// PageSlot 决定模组页除第 1 栏之外的栏型与顺序；顺序由作者定。
type PageSlot struct {
	Slot   string `json:"slot"`
	Key    string `json:"key,omitempty"`
	Hidden bool   `json:"hidden,omitempty"`
}

// defaultPageSlots 是内置栏的固定默认顺序；第 1 栏 identity 不在此列，由 BAB渲染。
var defaultPageSlots = []string{"binding", "functions", "context", "config", "log", "conversations", "actions", "audit", "rpc"}

// pageSlotKnown 判断 slot 是否是内置栏；view-* 由视图声明单独判断。
func pageSlotKnown(slot string) bool {
	for _, s := range defaultPageSlots {
		if s == slot {
			return true
		}
	}
	return false
}

// resolvedPageSlots 返回模组页实际的栏顺序：声明顺序去重，缺的默认栏按默认顺序补在后面；
// identity 永远不进列表（第 1 栏由 BAB渲染）。view 栏归一成 view-<key>。
func resolvedPageSlots(m ModuleManifest) []string {
	if len(m.Page) == 0 {
		out := make([]string, len(defaultPageSlots))
		copy(out, defaultPageSlots)
		return out
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(defaultPageSlots)+len(m.Page))
	for _, p := range m.Page {
		id := pageSlotID(p)
		if id == "" || id == "identity" || seen[id] {
			continue
		}
		seen[id] = true
		if p.Hidden {
			continue // 声明了但不上页：占位不渲染，也不让默认顺序补回来
		}
		out = append(out, id)
	}
	for _, slot := range defaultPageSlots {
		if !seen[slot] {
			out = append(out, slot)
		}
	}
	return out
}

// pageSlotID 把 page 声明归一成前端用的栏 id：view 栏 → view-<key>。
func pageSlotID(p PageSlot) string {
	slot := strings.ToLower(strings.TrimSpace(p.Slot))
	if slot == "view" {
		key := strings.TrimSpace(p.Key)
		if key == "" {
			return ""
		}
		return "view-" + key
	}
	return slot
}

// validateModulePage 校验作者声明的 page：栏数、重复、非法栏、identity、未知视图。
func validateModulePage(m ModuleManifest) []BridgeIssue {
	issues := []BridgeIssue{}
	add := func(field, msg string) {
		issues = append(issues, BridgeIssue{Module: m.ID, Field: field, Message: msg})
	}
	if len(m.Page) > 20 {
		add("page", "栏数超过 20（第 1 栏固定，不计入）")
	}
	views := map[string]bool{}
	for _, v := range m.Views {
		views[strings.TrimSpace(v.Key)] = true
	}
	seenSlot := map[string]bool{}
	seenView := map[string]bool{}
	for i, p := range m.Page {
		field := fmt.Sprintf("page[%d]", i)
		slot := strings.ToLower(strings.TrimSpace(p.Slot))
		switch {
		case slot == "":
			add(field, "slot 为空")
			continue
		case slot == "identity":
			add(field, "第 1 栏（identity）由 BAB固定，不能声明或隐藏")
			continue
		case slot == "view":
			key := strings.TrimSpace(p.Key)
			if key == "" {
				add(field, "view 栏缺 key")
				continue
			}
			if !views[key] {
				add(field, "view 栏引用未知 key："+key)
				continue
			}
			if seenView[key] {
				add(field, "视图 "+key+" 重复声明")
				continue
			}
			seenView[key] = true
			continue
		case strings.HasPrefix(slot, "view-"):
			key := strings.TrimSpace(p.Key)
			if key == "" {
				key = strings.TrimPrefix(slot, "view-")
			}
			if !views[key] {
				add(field, "view 栏引用未知 key："+key)
				continue
			}
			if seenView[key] {
				add(field, "视图 "+key+" 重复声明")
				continue
			}
			seenView[key] = true
			continue
		case !pageSlotKnown(slot):
			add(field, "未知栏 "+slot+"（可用："+strings.Join(defaultPageSlots, "/")+" 或 view+key）")
			continue
		}
		if strings.TrimSpace(p.Key) != "" {
			add(field, "栏 "+slot+" 不接受 key")
			continue
		}
		if seenSlot[slot] {
			add(field, "栏 "+slot+" 重复声明")
			continue
		}
		seenSlot[slot] = true
	}
	return issues
}

// ModuleViewSlot 是作者申请的自定义展示栏。
type ModuleViewSlot struct {
	Key    string `json:"key"`
	Title  string `json:"title"`
	Kind   string `json:"kind,omitempty"`
	Height string `json:"height,omitempty"` // compact（默认）/ tall / fill
}

func (m ModuleManifest) Mode() string {
	mode := strings.TrimSpace(m.Binding.Mode)
	if mode == "" {
		mode = strings.TrimSpace(m.BindingMode)
	}
	switch mode {
	case "shared", "service", "exclusive":
		return mode
	default:
		return "exclusive"
	}
}

type ModuleView struct {
	ModuleManifest
	Mode  string `json:"mode"`
	Class string `json:"class"`
	// IsGate 表示这个包声明了门（gates/provides）；普通 unbound 不算门。
	IsGate bool `json:"isGate,omitempty"`
	// GateUse 表示当前智能体“使用该门模组”：single+system 看 adopters，
	// placeholder/multi 同样按选中的使用者；仅门模组且已启用时由 AppService 计算。
	GateUse bool `json:"gateUse,omitempty"`
	// GateViews 仅门模组填充：门名/类型/占用/使用者，模组页第一栏展示。
	GateViews   []GateView `json:"gateViews,omitempty"`
	Dir         string     `json:"dir"`
	BoundTo     string     `json:"boundTo,omitempty"`
	BoundName   string     `json:"boundName,omitempty"`
	BoundToMe   bool       `json:"boundToMe,omitempty"`
	Enabled     bool       `json:"enabled,omitempty"`
	Members     []string   `json:"members,omitempty"`
	Presence    []string   `json:"presence,omitempty"`
	Running     bool       `json:"running"`
	PID         int        `json:"pid,omitempty"`
	AppRequired string     `json:"appRequired,omitempty"`
	AppOK       bool       `json:"appOk"`
	// AuthorAvatarData 是宿主读出的作者头像 data URL，只用于固定第一栏。
	AuthorAvatarData string `json:"authorAvatarData,omitempty"`
	// LastEventAt 是该模组最近一条信息统筹事件的时间（RFC3339），没有就是空。
	// 菜单栏用它决定状态点亮不亮：运行中且 10 分钟内有事件才算“亮”。
	LastEventAt string `json:"lastEventAt,omitempty"`
}

type moduleRunning struct {
	PID     int    `json:"pid"`
	Agent   string `json:"agent"`
	Started string `json:"started"`
	// CreatedAt 是 PID 对应的进程创建时刻，防 PID 复用误认/误杀；旧记录可为 0。
	CreatedAt int64 `json:"createdAt,omitempty"`
	// Port 是这次运行实际用的端口。进程重启后模组还在跑（独占/服务模组），
	// 靠它把端口找回来，否则 health/测试调用会报“没声明 port”。
	Port int `json:"port,omitempty"`
}

func (s *Store) modulesRoot() string { return filepath.Join(s.Root, "modules") }
func (s *Store) ModuleDir(id string) string {
	return filepath.Join(s.modulesRoot(), id)
}
func (s *Store) bindingsPath() string { return filepath.Join(s.Root, "bindings.json") }
func (s *Store) moduleRunningPath(id string) string {
	return filepath.Join(s.Root, "module_running", id+".json")
}

func readManifest(dir string) (ModuleManifest, error) {
	b, err := os.ReadFile(filepath.Join(dir, "module.json"))
	if err != nil {
		return ModuleManifest{}, fmt.Errorf("读 module.json: %w", err)
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var m ModuleManifest
	if err := json.Unmarshal(b, &m); err != nil {
		return ModuleManifest{}, fmt.Errorf("module.json 格式: %w", err)
	}
	m.ID = strings.TrimSpace(m.ID)
	if m.ID == "" {
		return ModuleManifest{}, errors.New("module.json 缺少 id")
	}
	if strings.ContainsAny(m.ID, `/\`) || strings.HasPrefix(m.ID, ".") {
		return ModuleManifest{}, errors.New("module id 不合法")
	}
	// 功能表：key 必填且唯一，endpoint 只认四个固定动词（空 = 只展示，不调用）。
	seen := map[string]bool{}
	for i := range m.Functions {
		f := &m.Functions[i]
		f.Key = strings.TrimSpace(f.Key)
		f.Name = strings.TrimSpace(f.Name)
		f.Endpoint = strings.ToLower(strings.TrimSpace(f.Endpoint))
		if f.Key == "" || f.Name == "" {
			return ModuleManifest{}, errors.New("functions 里有条目缺 key 或 name")
		}
		if seen[f.Key] {
			return ModuleManifest{}, fmt.Errorf("functions 里 key 重复：%s", f.Key)
		}
		seen[f.Key] = true
		switch f.Endpoint {
		case "", "detail", "run", "append", "execute":
		default:
			return ModuleManifest{}, fmt.Errorf("function %s 的 endpoint 不认识：%s", f.Key, f.Endpoint)
		}
		if len(f.Capabilities) == 0 {
			f.Capabilities = []string{"replyable"}
		}
		for j, c := range f.Capabilities {
			c = strings.ToLower(strings.TrimSpace(c))
			switch c {
			case "callable", "replyable", "hint_only":
				f.Capabilities[j] = c
			default:
				return ModuleManifest{}, fmt.Errorf("function %s 的 capability 不认识：%s", f.Key, c)
			}
		}
		if f.Aggregate != nil && (f.Aggregate.WindowMs < 0 || f.Aggregate.MaxBatch < 0) {
			return ModuleManifest{}, fmt.Errorf("function %s 的 aggregate 不能为负", f.Key)
		}
	}
	// 来源 key 是宿主内的稳定引用，必须短且唯一；名称供页面展示。
	seenSources := map[string]bool{}
	for i := range m.Sources {
		src := &m.Sources[i]
		src.Key = strings.TrimSpace(src.Key)
		src.Name = strings.TrimSpace(src.Name)
		if !localKeyRe.MatchString(src.Key) {
			return ModuleManifest{}, fmt.Errorf("sources 里有不合法的 key：%q", src.Key)
		}
		if src.Name == "" {
			return ModuleManifest{}, fmt.Errorf("source %s 缺少 name", src.Key)
		}
		if seenSources[src.Key] {
			return ModuleManifest{}, fmt.Errorf("sources 里 key 重复：%s", src.Key)
		}
		seenSources[src.Key] = true
	}
	for _, f := range m.Functions {
		if seenSources[f.Key] {
			return ModuleManifest{}, fmt.Errorf("source key 不能与固定功能 key 相同：%s", f.Key)
		}
	}
	if m.Protocol != 0 && m.Protocol != 1 && m.Protocol != 2 {
		return ModuleManifest{}, fmt.Errorf("不支持的 protocol：%d", m.Protocol)
	}
	// 注册策略：缺省 approval（最小权限）。
	m.Registration = strings.ToLower(strings.TrimSpace(m.Registration))
	switch m.Registration {
	case "":
		m.Registration = "approval"
	case "auto", "approval":
	default:
		return ModuleManifest{}, fmt.Errorf("registration 只认 auto/approval：%s", m.Registration)
	}
	// 栏位与视图：只认四种栏型；view 必须能在 views 里找到 key。
	viewKeys := map[string]bool{}
	for i := range m.Views {
		v := &m.Views[i]
		v.Key = strings.TrimSpace(v.Key)
		v.Kind = strings.ToLower(strings.TrimSpace(v.Kind))
		v.Height = strings.ToLower(strings.TrimSpace(v.Height))
		if v.Key == "" {
			return ModuleManifest{}, errors.New("views 里有条目缺 key")
		}
		switch v.Kind {
		case "", "text", "list", "table", "link", "html", "iframe":
		default:
			return ModuleManifest{}, fmt.Errorf("view %s 的 kind 不认识：%s", v.Key, v.Kind)
		}
		switch v.Height {
		case "", "compact", "tall", "fill":
		default:
			return ModuleManifest{}, fmt.Errorf("view %s 的 height 不认识：%s（只认 compact/tall/fill）", v.Key, v.Height)
		}
		viewKeys[v.Key] = true
	}
	if issues := validateModulePage(m); len(issues) > 0 {
		return ModuleManifest{}, fmt.Errorf("%s：%s", issues[0].Field, issues[0].Message)
	}
	if issue := m.FrameworkIssue(); issue != "" {
		return ModuleManifest{}, errors.New(issue)
	}
	return m, nil
}

// loadBindings 读绑定表。v1 是 {id: slug}，v2 是 {id: {agent,enabled,permissions}}；
// 旧格式按 {agent: slug} 迁移，不重写磁盘（下次保存时自然升级）。
func (s *Store) loadBindings() map[string]ModuleBinding {
	out := map[string]ModuleBinding{}
	b, err := os.ReadFile(s.bindingsPath())
	if err != nil {
		return out
	}
	// 用户可能用记事本/编辑器改过这个文件，UTF-8 BOM 会让 json 直接失败。
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	raw := map[string]json.RawMessage{}
	if json.Unmarshal(bytes.TrimSpace(b), &raw) != nil {
		return out
	}
	for id, v := range raw {
		var legacy string
		if json.Unmarshal(v, &legacy) == nil {
			out[id] = ModuleBinding{Agent: strings.TrimSpace(legacy)}
			continue
		}
		var mb ModuleBinding
		if json.Unmarshal(v, &mb) == nil {
			mb.Agent = strings.TrimSpace(mb.Agent)
			out[id] = mb
		}
	}
	return out
}

func (s *Store) saveBindings(bindings map[string]ModuleBinding) error {
	b, err := json.MarshalIndent(bindings, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(s.bindingsPath(), append(b, '\n'), 0o644)
}

// ListModules returns every installed module plus its binding/runtime state.
func (s *Store) ListModules() ([]ModuleView, error) {
	entries, err := os.ReadDir(s.modulesRoot())
	if os.IsNotExist(err) {
		return []ModuleView{}, nil
	}
	if err != nil {
		return nil, err
	}
	bindings := s.loadBindings()
	out := make([]ModuleView, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		dir := filepath.Join(s.modulesRoot(), entry.Name())
		m, err := readManifest(dir)
		if err != nil {
			continue
		}
		view := ModuleView{ModuleManifest: m, Mode: m.Mode(), Class: string(m.Class()), Dir: dir, BoundTo: bindings[m.ID].Agent, Enabled: bindings[m.ID].Enabled, Members: bindings[m.ID].Members}
		view.IsGate = len(gateClaimsOf(m)) > 0
		if m.Class() == ClassSharedCoexist {
			view.Presence = s.readPresence(m.ID, bindings[m.ID].Members)
		}
		view.AppRequired = strings.TrimSpace(m.App)
		view.AppOK = view.AppRequired == appVersion
		if pid, ok := s.moduleRunningPID(m.ID); ok {
			view.Running = true
			view.PID = pid
			// iframe 视图需要实际端口；动态分配的端口只存在运行记录/本次缓存里，
			// 不补上就会永远显示“还没跑起来”或指向 0 端口。
			if port := s.ports.get(m.ID); port > 0 {
				view.Port = port
			}
		}
		out = append(out, view)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// moduleDataDir 决定模组运行数据放哪：绑定/非绑定是模组一份；
// 共用是池 + 每人分片；共处是房间 + 每人分片。
// 配置（config.json）不在这里，仍然是模组级设置。
// VisibleFunctionView 是菜单里的一行：一个「功能层」（functions[].key）。
// P5-1：菜单单位是功能层，不是模组；未启用、非绑定类、不属于该智能体的都不出现。
type VisibleFunctionView struct {
	ModuleID    string `json:"moduleId"`
	ModuleName  string `json:"moduleName"`
	Path        string `json:"path"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Class       string `json:"class"`
	Slot        string `json:"slot"`
	Running     bool   `json:"running"`
	LastEventAt string `json:"lastEventAt,omitempty"`
}

func (s *Store) moduleDataDir(m ModuleManifest, slug string) string {
	// 协议 2：共享类也是同一模块进程，数据根不能随启动者变化；
	// pool/room 与 members/<slug>/ 都由 initModuleStateDir 预先建好。
	if m.Protocol >= 2 {
		return filepath.Join(s.ModuleStateDir(m.ID), "data")
	}
	base := filepath.Join(s.ModuleDir(m.ID), "data")
	switch m.Class() {
	case ClassSharedCommon:
		if slug == "" {
			return filepath.Join(base, "pool")
		}
		return filepath.Join(base, "members", slug)
	case ClassSharedCoexist:
		if slug == "" {
			return filepath.Join(base, "room")
		}
		return filepath.Join(base, "members", slug)
	}
	return base
}

func (s *Store) moduleRunningPID(id string) (int, bool) {
	b, err := os.ReadFile(s.moduleRunningPath(id))
	if err != nil {
		return 0, false
	}
	var r moduleRunning
	if json.Unmarshal(trimBOM(b), &r) != nil || r.PID <= 0 || !sameProcess(r.PID, r.CreatedAt) {
		_ = os.Remove(s.moduleRunningPath(id))
		return 0, false
	}
	if r.Port > 0 {
		// 已经收养过同一端口：不再每次列表都探活。
		if s.ports.get(id) == r.Port {
			return r.PID, true
		}
		// 进程活着但端口不可达 = 半启动/卡死，按崩溃残留清理，置未运行。
		if !s.modulePortReachable(r.Port) {
			_ = os.Remove(s.moduleRunningPath(id))
			return 0, false
		}
		s.ports.set(id, r.Port)
		return r.PID, true
	}
	// 升级前的旧记录没有端口：保持原行为，不能探活只能先认。
	s.adoptRunningPort(id, r.Port)
	return r.PID, true
}

// modulePortReachable 用 /health 探活，只认 200。
func (s *Store) modulePortReachable(port int) bool {
	if port <= 0 {
		return false
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/health", port)
	client := &http.Client{Timeout: 800 * time.Millisecond}
	for i := 0; i < 2; i++ {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err == nil {
			req.Header.Set(moduleGatewayHeader, ModuleToken())
			resp, err := client.Do(req)
			if err == nil {
				resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					return true
				}
			}
		}
		time.Sleep(150 * time.Millisecond)
	}
	return false
}

// adoptRunningPort 在进程重启后把还活着的模组的端口接回来。
// 没写端口的旧记录（升级前的 module_running/*.json）什么也不做。
func (s *Store) adoptRunningPort(id string, port int) {
	if port <= 0 || s.ports.get(id) > 0 {
		return
	}
	s.ports.set(id, port)
}

// BindModule applies the module's own binding policy. Only bound-class modules
// take an exclusive owner; shared classes are selected per agent on the PBAB page.
func (s *Store) BindModule(id, slug string) error {
	m, err := s.getModule(id)
	if err != nil {
		return err
	}
	if slug == "" {
		return errors.New("智能体为空")
	}
	if m.Class() != ClassBound {
		return errors.New("只有绑定类可以绑定；共用/共处类请在 PBAB 页「选中」里勾选智能体")
	}
	bindings := s.loadBindings()
	b := bindings[id]
	if b.Agent != "" && b.Agent != slug {
		return fmt.Errorf("「%s」已绑定到 %s", m.Name, b.Agent)
	}
	b.Agent = slug
	bindings[id] = b
	return s.saveBindings(bindings)
}

// UnbindModule 只解除绑定类的归属；共享类的成员改选走 SetModuleMembers。
func (s *Store) UnbindModule(id string) error {
	m, err := s.getModule(id)
	if err != nil {
		return err
	}
	if m.Class() != ClassBound {
		return errors.New("只有绑定类可以解绑；共用/共处类请在 PBAB 页「选中」里改成员")
	}
	// 先停稳再解绑：否则旧进程还在跑，接下来绑给另一位智能体时 StartModule
	// 会把旧归属的进程当成“已经运行”直接接回。
	_ = s.StopModule(id)
	bindings := s.loadBindings()
	b := bindings[id]
	b.Agent = ""
	b.Enabled = false
	b.Permissions = nil
	bindings[id] = b
	if err := s.saveBindings(bindings); err != nil {
		return err
	}
	s.pruneModuleIdentities(id, nil)
	return nil
}

func (s *Store) getModule(id string) (ModuleManifest, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.ContainsAny(id, `/\`) {
		return ModuleManifest{}, errors.New("module id 不合法")
	}
	return readManifest(s.ModuleDir(id))
}

// InstallModule installs a directory or .pbab/.zip into <data>/modules/<id>.
// Existing modules are kept unless force is set.
// InstallModule 是旧入口：不带绑定输入，交给 InstallModuleWith 按类默认处理。
func (s *Store) InstallModule(source string, force bool) (ModuleView, error) {
	return s.InstallModuleWith(source, force, "", nil)
}

// InstallModuleWith 安装并按四类写入初始绑定：
// bound 要 agent；common/coexist 要 members；unbound 不收绑定输入。
// 写入的绑定一律 enabled=false，装完提示“已安装未启用”。
func (s *Store) InstallModuleWith(source string, force bool, agent string, members []string) (ModuleView, error) {
	source = strings.TrimSpace(source)
	if source == "" {
		return ModuleView{}, errors.New("路径为空")
	}
	st, err := os.Stat(source)
	if err != nil {
		return ModuleView{}, err
	}
	staging, err := os.MkdirTemp(s.Root, "install-*")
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
	} else {
		if err := unzipSafe(source, staging); err != nil {
			return ModuleView{}, err
		}
	}
	manifestPath, err := findManifest(root)
	if err != nil {
		return ModuleView{}, err
	}
	moduleRoot := filepath.Dir(manifestPath)
	m, err := readManifest(moduleRoot)
	if err != nil {
		return ModuleView{}, err
	}
	if check := checkModuleDir(moduleRoot); !check.OK {
		return ModuleView{}, fmt.Errorf("模组校验未通过：%s", check.summary())
	}
	class := m.Class()
	if err := validateGateClaims(m); err != nil {
		return ModuleView{}, err
	}
	agent, members, err = s.normalizeInstallBinding(m, class, agent, members)
	if err != nil {
		return ModuleView{}, err
	}
	// deps 在进入 modules/ 之前落盘：失败时 staging 随 defer 清掉，不会留下半装目录。
	deps, err := parseDeps(m.Deps)
	if err != nil {
		return ModuleView{}, fmt.Errorf("依赖声明有误：%v", err)
	}
	if len(deps) > 0 {
		if err := applyDeps(moduleRoot, deps, s.FetchDep); err != nil {
			return ModuleView{}, err
		}
	}
	target := s.ModuleDir(m.ID)
	if _, err := os.Stat(target); err == nil && !force {
		return ModuleView{}, fmt.Errorf("「%s」已经安装", m.Name)
	}
	if force {
		_ = os.RemoveAll(target)
	}
	if err := os.MkdirAll(s.modulesRoot(), 0o755); err != nil {
		return ModuleView{}, err
	}
	if err := os.Rename(moduleRoot, target); err != nil {
		if err := copyTree(moduleRoot, target); err != nil {
			return ModuleView{}, err
		}
	}
	if err := s.initModuleStateDir(m); err != nil {
		_ = os.RemoveAll(target)
		return ModuleView{}, fmt.Errorf("建模组状态目录: %w", err)
	}
	if err := s.seedFixedFunctions(m); err != nil {
		_ = os.RemoveAll(target)
		_ = os.RemoveAll(s.ModuleStateDir(m.ID))
		return ModuleView{}, fmt.Errorf("建立固定功能: %w", err)
	}
	if len(deps) > 0 {
		_ = writeDepsManifest(target, deps, s)
	}
	bindings := s.loadBindings()
	b := bindings[m.ID]
	b.Agent = agent
	b.Members = members
	b.Enabled = false
	bindings[m.ID] = b
	if err := s.saveBindings(bindings); err != nil {
		return ModuleView{}, err
	}
	if err := os.MkdirAll(s.moduleDataDir(m, ""), 0o755); err != nil {
		return ModuleView{}, err
	}
	if err := s.createModuleMemberDirs(m, members); err != nil {
		return ModuleView{}, err
	}
	return ModuleView{ModuleManifest: m, Mode: m.Mode(), Class: string(class), Dir: target, BoundTo: agent, Enabled: false}, nil
}

// normalizeInstallBinding 校验并规整四类安装输入。
func (s *Store) normalizeInstallBinding(m ModuleManifest, class ModuleClass, agent string, members []string) (string, []string, error) {
	agent = strings.TrimSpace(agent)
	agents, err := s.Agents()
	if err != nil {
		return "", nil, err
	}
	known := map[string]bool{}
	for _, a := range agents {
		known[a.Slug] = true
	}
	switch class {
	case ClassBound:
		// 装 pbab 时不选使用者：空 agent 合法，绑定回 PBAB 页做；给了就校验存在。
		if agent == "" {
			return "", nil, nil
		}
		if !known[agent] {
			return "", nil, fmt.Errorf("智能体不存在：%s", agent)
		}
		return agent, nil, nil
	case ClassSharedCommon, ClassSharedCoexist:
		out := make([]string, 0, len(members))
		seen := map[string]bool{}
		for _, raw := range members {
			slug := strings.TrimSpace(raw)
			if slug == "" || seen[slug] {
				continue
			}
			if !known[slug] {
				return "", nil, fmt.Errorf("智能体不存在：%s", slug)
			}
			seen[slug] = true
			out = append(out, slug)
		}
		// 装 pbab 时不收成员：装完是“已安装未选中”，成员回 PBAB 页「选中」里勾。
		if agent != "" {
			return "", nil, errors.New("共享类不接受单个使用者，请用成员列表")
		}
		return "", out, nil
	default: // unbound
		if agent != "" || len(members) > 0 {
			return "", nil, errors.New("非绑定类不接受绑定输入")
		}
		return "", nil, nil
	}
}

func findManifest(root string) (string, error) {
	var found string
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() {
			if path != root && strings.HasPrefix(info.Name(), ".") {
				return filepath.SkipDir
			}
			return nil
		}
		if info.Name() == "module.json" && found == "" {
			found = path
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	if found == "" {
		return "", errors.New("包里找不到 module.json")
	}
	return found, nil
}

func copyTree(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, info.Mode().Perm())
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, info.Mode().Perm())
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(out, in)
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	})
}

func unzipSafe(path, dst string) error {
	zr, err := zip.OpenReader(path)
	if err != nil {
		return err
	}
	defer zr.Close()
	if len(zr.File) > 5000 {
		return fmt.Errorf("压缩包条目过多（%d，最多 5000）", len(zr.File))
	}
	var total uint64
	for _, f := range zr.File {
		total += f.UncompressedSize64
		if total > 2<<30 {
			return fmt.Errorf("压缩包解压后超过 2 GiB 上限")
		}
	}
	base, err := filepath.Abs(dst)
	if err != nil {
		return err
	}
	for _, f := range zr.File {
		name := filepath.Clean(f.Name)
		if strings.Contains(name, "..") || filepath.IsAbs(name) {
			return fmt.Errorf("压缩包路径不安全: %s", f.Name)
		}
		target := filepath.Join(base, name)
		if !strings.HasPrefix(target, base+string(os.PathSeparator)) && target != base {
			return fmt.Errorf("压缩包路径越界: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, f.Mode().Perm())
		if err != nil {
			rc.Close()
			return err
		}
		_, copyErr := io.Copy(out, rc)
		rc.Close()
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}

// StartModule launches the module entry for an agent. Bound modules record their
// owner; shared modules only start for an already-selected member.
func (s *Store) StartModule(id, slug string) (ModuleView, error) {
	m, err := s.getModule(id)
	if err != nil {
		return ModuleView{}, err
	}
	bind := s.loadBindings()[id]
	if !bind.Enabled {
		return ModuleView{}, errors.New("模组还没启用：先在模组页启用，再启动")
	}
	switch m.Class() {
	case ClassBound:
		if strings.TrimSpace(bind.Agent) == "" {
			return ModuleView{}, errors.New("绑定类要先在 PBAB 页绑定一个智能体，再启动")
		}
		if strings.TrimSpace(slug) != "" && bind.Agent != slug {
			return ModuleView{}, fmt.Errorf("「%s」绑定给 %s，不能在 %s 下启动；绑定请在 PBAB 页改", m.Name, bind.Agent, slug)
		}
	case ClassSharedCommon, ClassSharedCoexist:
		if slug == "" {
			return ModuleView{}, errors.New("共享类要由被选中的成员启动；先在 PBAB 页选中智能体")
		}
		members := bind.Members
		if !containsSlug(members, slug) {
			return ModuleView{}, fmt.Errorf("「%s」没被选中给 %s，先在 PBAB 页勾选再启动", m.Name, slug)
		}
	case ClassUnbound:
		// 声明了门的非绑定类（门模组）必须能跑；纯登记类仍不启动。
		if len(m.Gates) == 0 {
			return ModuleView{}, errors.New("非绑定类不启动进程，只登记到能力页")
		}
	}
	if pid, ok := s.moduleRunningPID(m.ID); ok {
		return ModuleView{ModuleManifest: m, Mode: m.Mode(), Dir: s.ModuleDir(id), BoundTo: bind.Agent, Enabled: bind.Enabled, Running: true, PID: pid}, nil
	}
	if check := checkModuleDir(s.ModuleDir(m.ID)); !check.OK {
		return ModuleView{}, fmt.Errorf("模组不能启动：%s", check.summary())
	}
	if strings.TrimSpace(m.App) != appVersion {
		return ModuleView{}, fmt.Errorf("模组版本不匹配：需要BAB %s，当前 %s", strings.TrimSpace(m.App), appVersion)
	}
	if m.Entry == "" {
		return ModuleView{}, errors.New("module.json 没有 entry，无法启动")
	}
	entry := filepath.Join(s.ModuleDir(m.ID), filepath.FromSlash(m.Entry))
	if st, err := os.Stat(entry); err != nil || st.IsDir() {
		return ModuleView{}, fmt.Errorf("找不到模组入口: %s", m.Entry)
	}
	var cmd *exec.Cmd
	ext := strings.ToLower(filepath.Ext(entry))
	if ext == ".cmd" || ext == ".bat" {
		cmd = exec.Command("cmd.exe", "/c", entry)
	} else {
		cmd = exec.Command(entry)
	}
	cmd.Dir = s.ModuleDir(m.ID)
	dataDir := s.moduleDataDir(m, slug)
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return ModuleView{}, fmt.Errorf("建模组数据目录失败：%w", err)
	}
	// P2：端口由清单声明；没写就由 BAB分配并通过 BAB_MODULE_PORT 告知。
	port := m.Port
	if port == 0 {
		if p, err := pickFreePort(); err == nil {
			port = p
		}
	}
	gwURL, _ := s.ensureGateway()
	env := append(os.Environ(),
		"BAB_DATA_ROOT="+s.Root,
		"BAB_MODULE_ID="+m.ID,
		"BAB_MODULE_DATA="+dataDir,
		"BAB_MODULE_TOKEN="+ModuleToken(),
		"BAB_MODULE_CONFIG="+filepath.Join(s.moduleStateBase(m.ID), "config.json"),
	)
	// 旧协议保留原来的成员环境；协议 2 的桥不继承任何成员私有目录，
	// 身份资料只能经宿主接口获取，防止绕过关系网/记事本红线。
	if m.Protocol < 2 {
		env = append(env,
			"BAB_AGENT_ROOT="+s.AgentDir(slug),
			"BAB_ENTITY="+filepath.Join(s.AgentDir(slug), "entity"),
		)
	}
	if port > 0 {
		env = append(env, fmt.Sprintf("BAB_MODULE_PORT=%d", port))
		s.ports.set(m.ID, port)
	}
	if gwURL != "" {
		env = append(env, "BAB_LAUNCHER_URL="+gwURL)
	}
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	logFile, logErr := s.openModuleLog(m.ID)
	if logErr == nil {
		cmd.Stdout = logFile
		cmd.Stderr = logFile
	}
	if err := cmd.Start(); err != nil {
		if logFile != nil {
			_ = logFile.Close()
		}
		return ModuleView{}, err
	}
	if logFile != nil {
		// The child inherited the handle; our copy can go.
		_ = logFile.Close()
	}
	createdAt, _ := processStartStamp(cmd.Process.Pid)
	rec := moduleRunning{PID: cmd.Process.Pid, Agent: slug, Started: time.Now().Format(time.RFC3339), Port: port, CreatedAt: createdAt}
	b, _ := json.Marshal(rec)
	if err := os.MkdirAll(filepath.Dir(s.moduleRunningPath(m.ID)), 0o755); err != nil {
		_ = cmd.Process.Kill()
		return ModuleView{}, err
	}
	if err := os.WriteFile(s.moduleRunningPath(m.ID), b, 0o644); err != nil {
		_ = cmd.Process.Kill()
		return ModuleView{}, err
	}
	_ = cmd.Process.Release()
	if m.Protocol >= 2 {
		if err := s.waitModuleReady(m.ID, moduleReadyTimeout); err != nil {
			_ = s.StopModule(id)
			return ModuleView{}, err
		}
	}
	// 门模组：进程起来后占门；占不到就回滚（停进程），不留半占状态。
	if err := s.occupyGateClaims(m); err != nil {
		_ = s.StopModule(id)
		return ModuleView{}, err
	}
	return ModuleView{ModuleManifest: m, Mode: m.Mode(), Dir: s.ModuleDir(id), BoundTo: s.loadBindings()[id].Agent, Enabled: s.loadBindings()[id].Enabled, Running: true, PID: rec.PID}, nil
}

func (s *Store) StopModule(id string) error {
	// 停止/卸载/停用：取消该模组尚未完成的房间等待，避免停机后仍回调旧结果。
	s.cancelRoomRoundsForModule(id)
	pid, ok := s.moduleRunningPID(id)
	if !ok {
		s.ports.drop(id)
		s.releaseGateClaims(id)
		return nil
	}
	var createdAt int64
	if b, err := os.ReadFile(s.moduleRunningPath(id)); err == nil {
		var r moduleRunning
		if json.Unmarshal(trimBOM(b), &r) == nil {
			createdAt = r.CreatedAt
		}
	}
	killErr := stopModuleProcessTree(pid)
	deadline := time.Now().Add(3 * time.Second)
	for sameProcess(pid, createdAt) && time.Now().Before(deadline) {
		time.Sleep(80 * time.Millisecond)
	}
	if sameProcess(pid, createdAt) {
		if killErr != nil {
			return fmt.Errorf("停止模组失败：进程 %d 仍在运行（%v）", pid, killErr)
		}
		return fmt.Errorf("停止模组失败：进程 %d 仍在运行", pid)
	}
	_ = os.Remove(s.moduleRunningPath(id))
	s.ports.drop(id)
	s.releaseGateClaims(id)
	return nil
}
