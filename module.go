package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	App         string `json:"app,omitempty"` // 需要的启动器版本；必须与 appVersion 严格相等
	Description string `json:"description,omitempty"`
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
	// Page 是模组页除第 1 栏外的栏型与顺序；空 = 默认 [functions, config, log]。
	Page []PageSlot `json:"page,omitempty"`
	// Views 是作者申请的自定义展示栏；只有出现在 Page 里才渲染。
	Views []ModuleViewSlot `json:"views,omitempty"`
	// Functions 是模组对外声明的“功能表”：一个功能一行，菜单二级项与运行入口都按它生成。
	// 老包没有这个字段时按“只有概览”处理，不算错。
	Functions []ModuleFunction `json:"functions,omitempty"`
}

// ModuleFunction 声明一个可被启动器调用的功能。endpoint 是相对模组 HTTP 根路径的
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
}

// AggregatePolicy 是聚合窗口的默认值：静默窗口 + 单批上限。
type AggregatePolicy struct {
	WindowMs int `json:"windowMs,omitempty"`
	MaxBatch int `json:"maxBatch,omitempty"`
}

// ModuleAuthor 是清单里的作者信息；头像用包内相对路径。
type ModuleAuthor struct {
	Name   string `json:"name,omitempty"`
	Avatar string `json:"avatar,omitempty"`
}

// PageSlot 决定模组页除第 1 栏之外的栏型与顺序；顺序由作者定。
type PageSlot struct {
	Slot string `json:"slot"`
	Key  string `json:"key,omitempty"`
}

// ModuleViewSlot 是作者申请的自定义展示栏。
type ModuleViewSlot struct {
	Key   string `json:"key"`
	Title string `json:"title"`
	Kind  string `json:"kind,omitempty"`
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
	Mode        string `json:"mode"`
	Dir         string `json:"dir"`
	BoundTo     string `json:"boundTo,omitempty"`
	BoundName   string `json:"boundName,omitempty"`
	BoundToMe   bool   `json:"boundToMe,omitempty"`
	Enabled     bool   `json:"enabled,omitempty"`
	Running     bool   `json:"running"`
	PID         int    `json:"pid,omitempty"`
	AppRequired string `json:"appRequired,omitempty"`
	AppOK       bool   `json:"appOk"`
	// LastEventAt 是该模组最近一条信息统筹事件的时间（RFC3339），没有就是空。
	// 菜单栏用它决定状态点亮不亮：运行中且 10 分钟内有事件才算“亮”。
	LastEventAt string `json:"lastEventAt,omitempty"`
}

type moduleRunning struct {
	PID     int    `json:"pid"`
	Agent   string `json:"agent"`
	Started string `json:"started"`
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
	for _, v := range m.Views {
		v.Key = strings.TrimSpace(v.Key)
		if v.Key == "" {
			return ModuleManifest{}, errors.New("views 里有条目缺 key")
		}
		switch strings.ToLower(strings.TrimSpace(v.Kind)) {
		case "", "text", "list", "table", "link":
		default:
			return ModuleManifest{}, fmt.Errorf("view %s 的 kind 不认识：%s", v.Key, v.Kind)
		}
		viewKeys[v.Key] = true
	}
	for _, p := range m.Page {
		slot := strings.ToLower(strings.TrimSpace(p.Slot))
		switch slot {
		case "functions", "config", "log":
			if strings.TrimSpace(p.Key) != "" {
				return ModuleManifest{}, fmt.Errorf("栏位 %s 不接受 key", slot)
			}
		case "view":
			key := strings.TrimSpace(p.Key)
			if key == "" || !viewKeys[key] {
				return ModuleManifest{}, fmt.Errorf("page 里的 view 栏引用未知 key：%q", p.Key)
			}
		default:
			return ModuleManifest{}, fmt.Errorf("page 里的栏型不认识：%s", slot)
		}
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
	return os.WriteFile(s.bindingsPath(), append(b, '\n'), 0o644)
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
		view := ModuleView{ModuleManifest: m, Mode: m.Mode(), Dir: dir, BoundTo: bindings[m.ID].Agent, Enabled: bindings[m.ID].Enabled}
		view.AppRequired = strings.TrimSpace(m.App)
		view.AppOK = view.AppRequired == appVersion
		if pid, ok := s.moduleRunningPID(m.ID); ok {
			view.Running = true
			view.PID = pid
		}
		out = append(out, view)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// moduleDataDir 决定模组运行数据放哪：独占跟模组走，共享按智能体分目录，
// 服务模组是全局一份。配置（config.json）不在这里，仍然是模组级设置。
func (s *Store) moduleDataDir(m ModuleManifest, slug string) string {
	base := filepath.Join(s.ModuleDir(m.ID), "data")
	if m.Mode() == "shared" && slug != "" {
		return filepath.Join(base, slug)
	}
	return base
}

func (s *Store) moduleRunningPID(id string) (int, bool) {
	b, err := os.ReadFile(s.moduleRunningPath(id))
	if err != nil {
		return 0, false
	}
	var r moduleRunning
	if json.Unmarshal(b, &r) != nil || r.PID <= 0 || !pidAlive(r.PID) {
		_ = os.Remove(s.moduleRunningPath(id))
		return 0, false
	}
	return r.PID, true
}

// BindModule applies the module's own binding policy. Exclusive modules can be
// held by one agent; shared/service modules are never exclusively locked.
func (s *Store) BindModule(id, slug string) error {
	m, err := s.getModule(id)
	if err != nil {
		return err
	}
	if slug == "" {
		return errors.New("智能体为空")
	}
	bindings := s.loadBindings()
	b := bindings[id]
	if b.Agent != "" && b.Agent != slug && m.Mode() == "exclusive" {
		return fmt.Errorf("「%s」已绑定到 %s", m.Name, b.Agent)
	}
	if m.Mode() == "exclusive" {
		b.Agent = slug
	} else {
		// 共享/服务模组不做独占绑定；启用与权限仍按模块粒度记在这一份状态里。
		b.Agent = ""
	}
	bindings[id] = b
	return s.saveBindings(bindings)
}

func (s *Store) UnbindModule(id string) error {
	bindings := s.loadBindings()
	b := bindings[id]
	b.Agent = ""
	b.Enabled = false
	b.Permissions = nil
	bindings[id] = b
	return s.saveBindings(bindings)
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
func (s *Store) InstallModule(source string, force bool) (ModuleView, error) {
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
	return ModuleView{ModuleManifest: m, Mode: m.Mode(), Dir: target, BoundTo: s.loadBindings()[m.ID].Agent, Enabled: s.loadBindings()[m.ID].Enabled}, nil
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

// StartModule launches the module entry for an agent. It refuses to cross an
// exclusive binding and records the PID for the module page.
func (s *Store) StartModule(id, slug string) (ModuleView, error) {
	if err := s.BindModule(id, slug); err != nil {
		return ModuleView{}, err
	}
	m, err := s.getModule(id)
	if err != nil {
		return ModuleView{}, err
	}
	if pid, ok := s.moduleRunningPID(m.ID); ok {
		return ModuleView{ModuleManifest: m, Mode: m.Mode(), Dir: s.ModuleDir(id), BoundTo: s.loadBindings()[id].Agent, Enabled: s.loadBindings()[id].Enabled, Running: true, PID: pid}, nil
	}
	if check := checkModuleDir(s.ModuleDir(m.ID)); !check.OK {
		return ModuleView{}, fmt.Errorf("模组不能启动：%s", check.summary())
	}
	if strings.TrimSpace(m.App) != appVersion {
		return ModuleView{}, fmt.Errorf("模组版本不匹配：需要启动器 %s，当前 %s", strings.TrimSpace(m.App), appVersion)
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
	// P2：端口由清单声明；没写就由启动器分配并通过 BAB_MODULE_PORT 告知。
	port := m.Port
	if port == 0 {
		if p, err := pickFreePort(); err == nil {
			port = p
		}
	}
	gwURL, _ := s.ensureGateway()
	env := append(os.Environ(),
		"BAB_DATA_ROOT="+s.Root,
		"BAB_AGENT_ROOT="+s.AgentDir(slug),
		"BAB_ENTITY="+filepath.Join(s.AgentDir(slug), "entity"),
		"BAB_MODULE_ID="+m.ID,
		"BAB_MODULE_DATA="+dataDir,
		"BAB_MODULE_TOKEN="+ModuleToken(),
	)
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
	rec := moduleRunning{PID: cmd.Process.Pid, Agent: slug, Started: time.Now().Format(time.RFC3339)}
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
	return ModuleView{ModuleManifest: m, Mode: m.Mode(), Dir: s.ModuleDir(id), BoundTo: s.loadBindings()[id].Agent, Enabled: s.loadBindings()[id].Enabled, Running: true, PID: rec.PID}, nil
}

func (s *Store) StopModule(id string) error {
	pid, ok := s.moduleRunningPID(id)
	if !ok {
		s.ports.drop(id)
		return nil
	}
	cmd := exec.Command("taskkill", "/PID", fmt.Sprint(pid), "/T", "/F")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = cmd.Run()
	_ = os.Remove(s.moduleRunningPath(id))
	s.ports.drop(id)
	return nil
}
