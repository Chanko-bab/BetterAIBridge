package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"syscall"
	"time"
)

// appVersion 由构建注入（工具/build.ps1 从 VERSION 读，-X main.appVersion）；本地 go run 显示 dev。
var appVersion = "dev"

// RuntimeInfo is the small amount of process state the control panel may show
// without pretending that the kernel is already connected.
type RuntimeInfo struct {
	PID       int    `json:"pid"`
	Mode      string `json:"mode"`
	DataRoot  string `json:"dataRoot"`
	AgentRoot string `json:"agentRoot,omitempty"`
	Version   string `json:"version"`
	GoVersion string `json:"goVersion"`
	// Kernel fields are zero/empty until the agent process has started its Go
	// kernel. The selector has no kernel and leaves them at the zero value.
	KernelPort   int    `json:"kernelPort,omitempty"`
	KernelState  string `json:"kernelState,omitempty"`
	KernelModel  string `json:"kernelModel,omitempty"`
	KernelHasKey bool   `json:"kernelHasKey,omitempty"`
}

// AppService is the single Go-side surface exposed to both windows. The mode
// decides which subset makes sense; all methods are harmless in the other mode.
type AppService struct {
	store       *Store
	mode        string
	slug        string
	quit        func()
	openCreate  func() error
	closeCreate func() error
	openImport  func(path string) error
	closeImport func() error
	openDetail  func(slug string) error
	closeDetail func() error
	openPacks   func() error
	openNanny   func() error
	// 独立立绘窗口（O-09）：透明小窗、按智能体存大小/位置；只由立绘页驱动。
	openLive2D           func() error
	closeLive2D          func() error
	live2DWindowInfo     func() map[string]any
	setLive2DWindowSize  func(width, height int) error
	saveLive2DWindowRect func(x, y int) error
	resetLive2DWindowPos func() error
	// openSystemSettings opens the BAB-wide settings window (not an agent's).
	openSystemSettings func() error
	// emitNanny pushes warn/bad facts to the open panel; nil in windows that
	// have no panel (the selector) or before the app is wired.
	emitNanny func([]NannyFact)
	// emitLive2DState 把细节开关的有效状态推给已打开的立绘页；nil 时只落盘。
	emitLive2DState func(map[string]string)
	pickModule      func() (string, error)
	// pickFolderFiles 给「文件夹」页挑要导入的文件（可多选）。
	pickFolderFiles func() ([]string, error)
	pickArchive     func() (string, error)
	pickZip         func() (string, error)
	// pickPackFolder 让用户选一个已经解压好的离线包文件夹。
	pickPackFolder func() (string, error)
	kernel         *Kernel
	// setTitle 只在面板窗口上设置：改场景后标题要立刻跟着变。
	setTitle func(string)
	// onLaunched is only set by the selector window: after the user picks an
	// agent the selector steps aside instead of staying behind the new panel.
	onLaunched func()
	// onFocusSelector is set by the selector; the create window calls it after
	// a successful creation so the picker comes back to the front.
	onFocusSelector func()
	// onPresenceChanged keeps the tray tooltip and the status radio in sync
	// when the panel buttons flip presence.
	onPresenceChanged func(state string)
	// 独立立绘窗的宿主中转（O-09 修复）：保留最新最终参数帧、广播并写诊断日志。
	// 只在 runAgent 初始化；其它窗口/测试里为 nil 时是安全空操作。
	live2DMirror *live2DMirrorRelay
	// spawnAgent starts a detached agent process. Tests replace it so the
	// auto-start pass can be checked without opening real windows.
	spawnAgent func(slug string) error
}

// OpenCreateWindow opens the standalone "new agent" window. The selector
// stays alive underneath; the create window is a sibling, not a modal.
func (s *AppService) OpenCreateWindow() error {
	if s.openCreate == nil {
		return fmt.Errorf("当前窗口不能新建智能体")
	}
	return s.openCreate()
}

func (s *AppService) CloseCreateWindow() error {
	if s.closeCreate == nil {
		return nil
	}
	err := s.closeCreate()
	if s.onFocusSelector != nil {
		s.onFocusSelector()
	}
	return err
}

// OpenImportWindow opens the paper-style archive import wizard as a sibling of
// the selector (same window dimensions as create). The selector stays alive.
func (s *AppService) OpenImportWindow(path string) error {
	if s.openImport == nil {
		return fmt.Errorf("当前窗口不能导入存档")
	}
	return s.openImport(strings.TrimSpace(path))
}

func (s *AppService) CloseImportWindow() error {
	if s.closeImport == nil {
		return nil
	}
	err := s.closeImport()
	if s.onFocusSelector != nil {
		s.onFocusSelector()
	}
	return err
}

// OpenDetailWindow opens the read-only agent details as a sibling of the
// selector, so the selector stays usable behind it.
func (s *AppService) OpenDetailWindow(slug string) error {
	if s.openDetail == nil {
		return fmt.Errorf("当前窗口不能打开详情")
	}
	return s.openDetail(slug)
}

// OpenDownloadsWindow opens the one downloader window. Downloads themselves are
// started by features that need a pack (EnsurePack); this window only watches.
func (s *AppService) OpenDownloadsWindow() error {
	if s.openPacks == nil {
		return fmt.Errorf("当前窗口不能打开下载器")
	}
	return s.openPacks()
}

// OpenNannyWindow 打开保姆本体的小窗。只有聊天里整行输入 /wake up bab_nanny
// 才会走到这里；它不需要模型，也不改任何东西。
func (s *AppService) OpenNannyWindow() error {
	if s.openNanny == nil {
		return fmt.Errorf("当前窗口不能打开保姆")
	}
	return s.openNanny()
}

// OpenSystemSettingsWindow opens the BAB-wide settings page as a sibling of
// the selector. It belongs to the launcher, not to any one agent.
func (s *AppService) OpenSystemSettingsWindow() error {
	if s.openSystemSettings == nil {
		return fmt.Errorf("当前窗口不能打开 BAB 设置")
	}
	return s.openSystemSettings()
}

// OpenLive2DWindow 打开独立透明立绘小窗（同一时间只开一个；已开则提到前面）。
// 小窗只是主立绘页唯一运行时的显示镜像，不新建 BodyRuntime。
func (s *AppService) OpenLive2DWindow() error {
	if s.openLive2D == nil {
		return fmt.Errorf("当前窗口不能打开独立立绘窗口")
	}
	return s.openLive2D()
}

// CloseLive2DWindow 只关独立小窗；主程序、主控制面板和立绘页都不受影响。
func (s *AppService) CloseLive2DWindow() error {
	if s.closeLive2D == nil {
		return nil
	}
	return s.closeLive2D()
}

// Live2DWindowState 返回独立小窗当前状态（是否打开、保存/生效中的大小与位置）。
func (s *AppService) Live2DWindowState() map[string]any {
	if s.live2DWindowInfo == nil {
		st := live2DWindowState{Width: defaultLive2DWindowWidth, Height: defaultLive2DWindowHeight}
		return live2DWindowStateMap(false, st)
	}
	return s.live2DWindowInfo()
}

// SetLive2DWindowSize 调整独立小窗尺寸（与立绘「大小/左右/上下」模型缩放无关）并持久化。
func (s *AppService) SetLive2DWindowSize(width, height int) error {
	if s.setLive2DWindowSize == nil {
		return fmt.Errorf("当前窗口不能调整独立立绘窗口")
	}
	return s.setLive2DWindowSize(width, height)
}

// SaveLive2DWindowRect 在独立窗 Alt+拖动结束时保存位置（后端会再次夹到屏幕工作区内）。
func (s *AppService) SaveLive2DWindowRect(x, y int) error {
	if s.saveLive2DWindowRect == nil {
		return nil
	}
	return s.saveLive2DWindowRect(x, y)
}

// ResetLive2DWindowPosition 把独立小窗放回主屏右下角默认位置。
func (s *AppService) ResetLive2DWindowPosition() error {
	if s.resetLive2DWindowPos == nil {
		return fmt.Errorf("当前窗口不能调整独立立绘窗口")
	}
	return s.resetLive2DWindowPos()
}

func (s *AppService) CloseDetailWindow() error {
	if s.closeDetail == nil {
		return nil
	}
	return s.closeDetail()
}

func (s *AppService) agentView(a Agent) AgentView {
	fields, mandatory := s.store.SetupState(a.Slug)
	running := s.store.Running(a.Slug)
	persona, _ := os.ReadFile(filepath.Join(s.store.AgentDir(a.Slug), "entity", "persona", "persona.md"))
	presence := ""
	if running {
		presence = loadPresence(s.store.AgentDir(a.Slug)).State
	}
	return AgentView{
		Agent:       a,
		Running:     running,
		DataRoot:    s.store.Root,
		AvatarData:  s.store.AvatarDataURL(a),
		Persona:     strings.TrimSpace(string(persona)),
		Presence:    presence,
		NeedsSetup:  len(fields) > 0,
		SetupFields: fields,
		Mandatory:   mandatory,
	}
}

func (s *AppService) ListAgents() ([]AgentView, error) {
	agents, err := s.store.Agents()
	if err != nil {
		return nil, err
	}
	out := make([]AgentView, 0, len(agents))
	for _, a := range agents {
		out = append(out, s.agentView(a))
	}
	return out, nil
}

// launchSelectorProcess starts a fresh selector window. If one is already
// alive the new process focuses it and exits on its own, so calling this on
// every panel exit is safe.
func launchSelectorProcess(root string) {
	// BAB主页进程启动后不会退出：启动智能体时它只是 Hide，所以这里先试着
	// 把它叫回来。叫得回来就省掉一次冷启动（WebView2 初始化最贵）。
	if focusExistingSelector(root) {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	// 控制面板退出后叫回BAB主页不算「重新打开 BAB」：不要把用户刚从托盘
	// 退出的自启智能体又拉起来。
	cmd := exec.Command(exe, "--selector", "--no-agent-autostart")
	cmd.Env = append(os.Environ(), "BAB_DATA_ROOT="+root)
	// 这里绝不能带 HideWindow：它把 STARTUPINFO.wShowWindow 设成 SW_HIDE，
	// Wails 的BAB主页窗口会以 Visible=False 建出来，进程攥着单实例互斥量却不显示，
	// 之后双击快捷方式也只会聚焦到这扇看不见的窗。
	if err := cmd.Start(); err != nil {
		return
	}
	_ = cmd.Process.Release()
}

func (s *AppService) LaunchAgent(slug string) (string, error) {
	return s.launchAgent(slug, true)
}

// launchAgent is the single launch path shared by a manual card click
// (notify=true: the selector steps aside) and the startup pass (notify=false:
// the selector stays visible while agents come up).
func (s *AppService) launchAgent(slug string, notify bool) (string, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return "", fmt.Errorf("slug 为空")
	}
	if _, err := s.store.Get(slug); err != nil {
		return "", err
	}
	if s.store.Running(slug) {
		if err := s.store.RequestShow(slug); err != nil {
			return "", err
		}
		if notify {
			s.afterLaunch()
		}
		return "focused", nil
	}
	if err := s.store.Touch(slug); err != nil {
		return "", err
	}
	if s.spawnAgent != nil {
		if err := s.spawnAgent(slug); err != nil {
			return "", err
		}
		if notify {
			s.afterLaunch()
		}
		return "started", nil
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	cmd := exec.Command(exe, "--agent", slug)
	cmd.Env = append(os.Environ(), "BAB_DATA_ROOT="+s.store.Root)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if err := cmd.Start(); err != nil {
		return "", fmt.Errorf("启动智能体进程失败: %w", err)
	}
	_ = cmd.Process.Release()
	if notify {
		s.afterLaunch()
	}
	return "started", nil
}

// afterLaunch runs the selector-only hook that closes the picker once an agent
// has been chosen. Agent windows never set the hook, so this is a no-op there.
func (s *AppService) afterLaunch() {
	if s.onLaunched != nil {
		s.onLaunched()
	}
}

func (s *AppService) CreateAgent(name, personality, relation, age, height, weight string) (AgentView, error) {
	a, err := s.store.Create(name)
	if err != nil {
		return AgentView{}, err
	}
	if strings.TrimSpace(personality) != "" || strings.TrimSpace(relation) != "" ||
		strings.TrimSpace(age) != "" || strings.TrimSpace(height) != "" || strings.TrimSpace(weight) != "" {
		a, err = s.store.UpdateProfile(a.Slug, a.Name, personality, relation, age, height, weight)
		if err != nil {
			return AgentView{}, err
		}
	}
	return s.agentView(a), nil
}

func (s *AppService) SetAvatar(slug, dataURL string) (AgentView, error) {
	a, err := s.store.SetAvatar(strings.TrimSpace(slug), dataURL)
	if err != nil {
		return AgentView{}, err
	}
	return s.agentView(a), nil
}

// SetAgentAutoStart flips one agent's settings "自启" switch and returns the
// fresh view so the caller can echo the persisted value.
func (s *AppService) SetAgentAutoStart(slug string, enabled bool) (AgentView, error) {
	a, err := s.store.SetAutoStart(strings.TrimSpace(slug), enabled)
	if err != nil {
		return AgentView{}, err
	}
	return s.agentView(a), nil
}

func (s *AppService) GetAgent() (AgentView, error) {
	return s.GetAgentBySlug(s.slug)
}

func (s *AppService) GetAgentBySlug(slug string) (AgentView, error) {
	a, err := s.store.Get(strings.TrimSpace(slug))
	if err != nil {
		return AgentView{}, err
	}
	return s.agentView(a), nil
}

func (s *AppService) DeleteAgent(slug string) error {
	return s.store.DeleteAgent(strings.TrimSpace(slug))
}

func (s *AppService) RuntimeInfo() RuntimeInfo {
	info := RuntimeInfo{
		PID:       os.Getpid(),
		Mode:      s.mode,
		DataRoot:  s.store.Root,
		Version:   appVersion,
		GoVersion: runtime.Version(),
	}
	if s.slug != "" {
		info.AgentRoot = s.store.AgentDir(s.slug)
	}
	if s.kernel != nil {
		status := s.kernel.Status()
		info.KernelPort = status.Port
		info.KernelState = status.State
		info.KernelModel = status.Model
		info.KernelHasKey = status.HasKey
	}
	return info
}

// EmotionState exposes the hidden modulation values for diagnostics. It
// deliberately contains no prompt text and no model-facing reason line.
func (s *AppService) EmotionState() map[string]any {
	if s.kernel == nil {
		return map[string]any{"started": false}
	}
	return s.kernel.EmotionState()
}

// EmotionDebug is the dev-only view: current parameters plus the in-memory
// history ring (one point per minute, last 4 hours). It is read-only and never
// feeds a prompt.
func (s *AppService) EmotionDebug() emotionDebug {
	if s.kernel == nil {
		return emotionDebug{}
	}
	return s.kernel.EmotionDebug()
}

// BrainState exposes the six substrate levels (ach/glu/gaba/da/5ht/oa) for the
// details panel. Like EmotionState it is diagnostics only: none of it is ever
// rendered into a prompt.
func (s *AppService) BrainState() map[string]any {
	if s.kernel == nil {
		return map[string]any{"started": false}
	}
	return s.kernel.BrainState()
}

// DrivesState is the read-only "现在想干什么" view. The selector window has no
// kernel, so it answers with an empty snapshot instead of an error.
func (s *AppService) DrivesState() DriveSnapshot {
	if s.kernel == nil {
		return DriveSnapshot{Values: []DriveValue{}}
	}
	return s.kernel.DrivesState()
}

// TakeProactive drains sentences she said on her own. The chat page polls this;
// each message is also already in the history file, so a missed poll loses the
// bubble but not the line.
func (s *AppService) TakeProactive() []ChatMessage {
	if s.kernel == nil {
		return nil
	}
	return s.kernel.TakeProactive()
}

// SetChatActivity reports what the person is doing right now (typing,
// recording, focus lost, speaking). Proactive speech reads these as hard
// silences, so it never talks over them.
func (s *AppService) SetChatActivity(kind string, active bool) {
	if s.kernel == nil {
		return
	}
	s.kernel.SetActivity(kind, active)
}

// SetReplying marks whether a reply is being generated or spoken; the chat
// page sets it around SendChat and around playback.
func (s *AppService) SetReplying(active bool) {
	if s.kernel == nil {
		return
	}
	s.kernel.SetActivity("replying", active)
}

// NoteInterrupted lets the chat page tell the kernel that the person pressed
// stop, so proactive speech keeps quiet for a while afterwards.
func (s *AppService) NoteInterrupted() {
	if s.kernel == nil {
		return
	}
	s.kernel.proactiveOnInterrupt(time.Now())
}

// ExportMineMarkdown 把 [我的记忆] 导出成 Markdown，落在存档目录里。
// 文件名用当前智能体名：<名>的记忆-<时间>.md；正文标题同样带名（见 Kernel.MineMarkdown）。
func (s *AppService) ExportMineMarkdown() (string, error) {
	if s.kernel == nil {
		return "", fmt.Errorf("内核还没启动")
	}
	body := s.kernel.MineMarkdown()
	dir := s.store.archiveDir()
	name := memoryExportFileName(s.kernel.name, time.Now())
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// MemoryStats is the read-only memory view: how many days/bytes/lines the
// agent remembers, where the files live, and the newest summary preview.
func (s *AppService) MemoryStats() map[string]any {
	if s.kernel == nil {
		return map[string]any{"started": false}
	}
	dir := s.store.AgentDir(s.slug)
	stats := MemStats{}
	digest := ""
	if tl := s.kernel.memTimeline; tl != nil {
		stats = tl.MemStats()
		digest = tl.PromptBlock(time.Now())
	}
	return map[string]any{
		"started": true,
		"dir":     filepath.Join(dir, "entity", "memory"),
		"stats":   stats,
		"digest":  digest,
		"layers":  s.kernel.MemoryLayers(),
	}
}

// Scene 是当前场景（默认 BAB）与历史段。设置页与窗口标题都读它。
func (s *AppService) Scene() SceneState {
	return s.store.Scene(s.slug)
}

// SetScene 追加一段新场景；改为同名等于没改。改完刷新窗口标题，并让内核
// 记一条系统事件（内核没起时只落文件，下次启动照常读）。slug 为空时用本窗口的。
func (s *AppService) SetScene(slug, name string) (SceneState, error) {
	if strings.TrimSpace(slug) == "" {
		slug = s.slug
	}
	prev := s.store.Scene(slug).Current
	st, err := s.store.SetScene(slug, name)
	if err != nil {
		return st, err
	}
	if st.Current != prev {
		if s.setTitle != nil {
			s.setTitle(sceneTitle(st.Current))
		}
		if s.kernel != nil {
			s.kernel.NoteSceneChange(prev, st.Current)
		}
	}
	return st, nil
}

// MemoryDigest is just the newest summary; Settings shows it without pulling
// the whole memory dir into the page.
func (s *AppService) MemoryDigest() string {
	if s.kernel == nil || s.kernel.memTimeline == nil {
		return ""
	}
	return s.kernel.memTimeline.PromptBlock(time.Now())
}

// DigestMemoryNow runs the small brain once, on demand. It calls the model, so
// the page must show progress; a missing key comes back as a plain error.
func (s *AppService) DigestMemoryNow() (SmallBrainResult, error) {
	if s.kernel == nil {
		return SmallBrainResult{}, fmt.Errorf("内核还没启动")
	}
	n, err := s.kernel.FoldMemoryNow()
	if err != nil {
		return SmallBrainResult{}, err
	}
	if n == 0 {
		return SmallBrainResult{Skipped: true, Reason: "还没有新的流水"}, nil
	}
	return SmallBrainResult{Digest: fmt.Sprintf("已处理 %d 条", n), Bytes: int64(n), Files: []string{"timeline"}}, nil
}

// ReloadKernel re-reads llm.json and persona.md so edits made outside the panel
// take effect without restarting the agent process.
func (s *AppService) ReloadKernel() (LLMConfigView, error) {
	if s.kernel == nil {
		return LLMConfigView{}, fmt.Errorf("内核还没启动")
	}
	s.wireKernelKeyObserver()
	v, err := s.kernel.ReloadConfig()
	// 重载可能换了 Key / 修好了配置：让保姆栏的「未配置/失效」提示跟着刷新。
	s.NotifyNanny()
	return v, err
}

// OpenMemoryDir opens <agent>/entity/memory in Explorer.
func (s *AppService) OpenMemoryDir() error {
	dir := filepath.Join(s.store.AgentDir(s.slug), "entity", "memory")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return exec.Command("explorer.exe", dir).Start()
}

// HubEvents is the read-only event stream shown on the logs page. It never
// mutates the hub and never feeds the prompt: it exists so a human can see what
// the agent noticed without opening message_hub.jsonl.
// HubLog is the log page's read path: a window of the event log (last `days`
// days, at most `limit` lines), canonical fields plus the raw metadata used by
// the hover tooltip. The log itself stays a log: no grouping, no derived labels.
func (s *AppService) HubLog(limit, days int) []map[string]any {
	if limit <= 0 {
		limit = 1000
	}
	if days <= 0 {
		days = 3
	}
	cutoff := time.Now().AddDate(0, 0, -days)
	// 选择者模式（BAB首页）s.slug 是空的：这时把每个智能体的 hub 合成一条时间线，
	// 否则BAB 里的「信息统筹」日志永远是空的。agent 模式仍然只看自己。
	if strings.TrimSpace(s.slug) == "" {
		return s.hubLogAll(limit, cutoff)
	}
	events := NewHub(s.store.AgentDir(s.slug)).RecentSince(limit, cutoff)
	// The log is read by people and, later, by the agent itself: show names,
	// keep the role word in `role` for debugging and filtering.
	who, _ := s.store.Get(s.slug)
	out := make([]map[string]any, 0, len(events))
	for _, e := range events {
		if isCorruptSelfExcite(e) {
			continue
		}
		out = append(out, hubLogItem(who, e))
	}
	return out
}

// hubLogAll 把全部智能体的 hub 事件按时间合并（选择者模式的日志页用）。
func (s *AppService) hubLogAll(limit int, cutoff time.Time) []map[string]any {
	agents, err := s.store.Agents()
	if err != nil || len(agents) == 0 {
		return []map[string]any{}
	}
	type row struct {
		at   string
		item map[string]any
	}
	rows := make([]row, 0, limit)
	for _, who := range agents {
		events := NewHub(s.store.AgentDir(who.Slug)).RecentSince(limit, cutoff)
		for _, e := range events {
			if isCorruptSelfExcite(e) {
				continue
			}
			rows = append(rows, row{at: e.At, item: hubLogItem(who, e)})
		}
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].at < rows[j].at })
	if len(rows) > limit {
		rows = rows[len(rows)-limit:]
	}
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		out = append(out, r.item)
	}
	return out
}

func hubLogItem(who Agent, e HubEvent) map[string]any {
	return map[string]any{
		"id":         e.ID,
		"seq":        e.Seq,
		"at":         e.At,
		"project":    e.Project,
		"function":   e.Function,
		"actor":      slotLabel(who, e.Actor),
		"role":       e.Actor,
		"line":       e.LineWith(who),
		"text":       e.Text,
		"summary":    e.Summary,
		"intent":     e.Intent,
		"references": e.References,
		"knowledge":  e.Knowledge,
		"importance": e.Importance,
		"visibility": e.Visibility,
		"memory":     e.Memory,
		"source":     e.Source,
	}
}

func (s *AppService) HubEvents(limit int) []map[string]any {
	events := NewHub(s.store.AgentDir(s.slug)).Recent(limit)
	out := make([]map[string]any, 0, len(events))
	for _, e := range events {
		if isCorruptSelfExcite(e) {
			continue
		}
		out = append(out, map[string]any{
			"seq":        e.Seq,
			"at":         e.At,
			"project":    e.Project,
			"function":   e.Function,
			"actor":      e.Actor,
			"text":       e.Text,
			"intent":     e.Intent,
			"references": e.References,
			"knowledge":  e.Knowledge,
			"importance": e.Importance,
			"visibility": e.Visibility,
			"memory":     e.Memory,
			"source":     e.Source,
		})
	}
	return out
}

// InfoContextSettings lists the builtin functions' 信息统筹上下文 include/max
// settings. Module functions are configured on their module pages (same logic),
// not in the logs page.
func (s *AppService) InfoContextSettings() []InfoContextSetting {
	if s.kernel == nil || s.kernel.info == nil {
		return nil
	}
	return s.kernel.info.Settings()
}

// SetInfoContext updates one builtin function's 是否进入上下文 / 最多几条.
func (s *AppService) SetInfoContext(function string, include bool, max int) error {
	if s.kernel == nil || s.kernel.info == nil {
		return fmt.Errorf("内核还没启动")
	}
	return s.kernel.info.SetLocalRule(function, include, max)
}

// moduleContextKey 返回某功能实例在 InfoStore 里用的功能键。模块事件的
// [功能] 槽是窗口名（moduleWindowLabel），context 规则按 模组名|窗口名 存；
// 模组名取清单 Name（与 kernel 写入的 Project 一致）。
func moduleContextKey(inst FunctionInstance) string {
	return displayFunction(fallback(moduleWindowLabel(inst), inst.Kind))
}

// ModuleInfoContextSettings lists one module's registered function instances as
// 信息统筹上下文 rows for the current agent — same include/max shape and logic
// as the builtin rows on the logs page, but scoped to this module's windows.
func (s *AppService) ModuleInfoContextSettings(id string) ([]InfoContextSetting, error) {
	if s.kernel == nil || s.kernel.info == nil {
		return nil, fmt.Errorf("内核还没启动")
	}
	m, err := s.store.getModule(id)
	if err != nil {
		return nil, err
	}
	list, err := s.store.loadFunctionInstances(id)
	if err != nil {
		return nil, err
	}
	scope := infoModuleName(m.Name)
	out := make([]InfoContextSetting, 0, len(list))
	for _, inst := range list {
		if inst.Status == FunctionRemoved {
			continue
		}
		key := moduleContextKey(inst)
		rule := s.kernel.info.ruleLocked(scope, key)
		out = append(out, InfoContextSetting{Function: key, DisplayName: moduleWindowLabel(inst), Include: rule.Include, Max: rule.Max})
	}
	return out, nil
}

// SetModuleInfoContext writes one module window's include/max via the same
// InfoStore.SetRule path as builtin context settings: persist, apply now, gray
// overflow, never revive old gray rows. The function key must belong to this
// module's registered function instances.
func (s *AppService) SetModuleInfoContext(id, function string, include bool, max int) error {
	if s.kernel == nil || s.kernel.info == nil {
		return fmt.Errorf("内核还没启动")
	}
	m, err := s.store.getModule(id)
	if err != nil {
		return err
	}
	list, err := s.store.loadFunctionInstances(id)
	if err != nil {
		return err
	}
	want := strings.TrimSpace(function)
	allowed := false
	for _, inst := range list {
		if inst.Status == FunctionRemoved {
			continue
		}
		if moduleContextKey(inst) == want {
			allowed = true
			break
		}
	}
	if !allowed {
		return fmt.Errorf("这个模组没有注册该功能窗口：%s", want)
	}
	return s.kernel.info.SetRule(infoModuleName(m.Name), want, ContextRule{Include: include, Max: max})
}

// InfoGrayLog returns the gray entries (with rendered lines) in gray order.
// Every entry is already classified as 写入记忆 / 不写记忆 and by 模组 → 功能.
func (s *AppService) InfoGrayLog() []InfoGrayEntry {
	if s.kernel == nil || s.kernel.info == nil || s.store == nil {
		return nil
	}
	who, _ := s.store.Get(s.slug)
	return s.kernel.info.GrayEntries(who)
}

// InfoGrayTree groups the gray log as 写入记忆/不写记忆 → 模组 → 功能.
func (s *AppService) InfoGrayTree() InfoLogTree {
	if s.kernel == nil || s.kernel.info == nil || s.store == nil {
		return InfoLogTree{}
	}
	who, _ := s.store.Get(s.slug)
	return s.kernel.info.GrayTree(who)
}

// SendChat is the one method the chat page needs from the Go kernel.
func (s *AppService) SendChat(text string) (ChatReply, error) {
	if s.kernel == nil {
		return ChatReply{}, fmt.Errorf("内核还没启动")
	}
	// 鉴权失败时内核会回调这里推保姆栏；首次发消息前也能懒接上。
	s.wireKernelKeyObserver()
	ctx, cancel := context.WithTimeout(context.Background(), 70*time.Second)
	defer cancel()
	return s.kernel.Chat(ctx, text)
}

// AckReplySegment 由前端在"这一段已经显示出来"时调用。助手行要等到
// 全部显示完（或被"打断"收尾）才写进历史：没发出去的话不该出现。
func (s *AppService) AckReplySegment(id string, index int) error {
	if s.kernel == nil {
		return fmt.Errorf("内核还没启动")
	}
	return s.kernel.AckSegment(id, index)
}

// FinishReply 收尾一条回复；interrupted 表示用户在她说完之前说话了。
func (s *AppService) FinishReply(id string, sentCount int, interrupted bool) error {
	if s.kernel == nil {
		return fmt.Errorf("内核还没启动")
	}
	return s.kernel.FinishReply(id, sentCount, interrupted)
}

// AbortChat 取消还在生成中的回复（用户没等第一段出来就说话了）。
func (s *AppService) AbortChat() {
	if s.kernel != nil {
		s.kernel.AbortChat()
	}
}

// ChatHistory returns persisted turns so reopening a control panel restores
// the conversation instead of starting from a blank page.
func (s *AppService) ChatHistory() ([]ChatMessage, error) {
	if s.kernel == nil {
		return []ChatMessage{}, nil
	}
	hist := s.kernel.History()
	// P2：读聊天也留痕（以前只记写）。面板每次拉历史写一行到 debug.log，
	// 日志页能看到「谁在什么时候读了多少轮」。
	if len(hist) > 0 {
		debugLog(s.store, "audit chat-read slug=%s turns=%d", s.slug, len(hist))
	}
	return hist, nil
}

// GetLLMConfig returns the current model settings without the secret.
func (s *AppService) GetLLMConfig() (LLMConfigView, error) {
	if s.kernel == nil {
		return LLMConfigView{}, fmt.Errorf("内核还没启动")
	}
	return s.kernel.ConfigView(), nil
}

// SaveLLMConfig stores settings in this agent's llm.json and applies them
// without restarting the control panel. An empty key keeps the old key.
func (s *AppService) SaveLLMConfig(apiKey, baseURL, model, visionModel string) (LLMConfigView, error) {
	if s.kernel == nil {
		return LLMConfigView{}, fmt.Errorf("内核还没启动")
	}
	s.wireKernelKeyObserver()
	v, err := s.kernel.SaveConfig(apiKey, baseURL, model, visionModel)
	s.NotifyNanny()
	return v, err
}

// ReadLog returns the tail of the control-plane debug log. It is intentionally
// the same log for selector and agent processes; per-agent logs arrive with the
// kernel/module layer.
func (s *AppService) ReadLog(limit int) ([]string, error) {
	if limit <= 0 {
		limit = 200
	}
	if limit > 1000 {
		limit = 1000
	}
	b, err := os.ReadFile(filepath.Join(s.store.Root, "debug.log"))
	if os.IsNotExist(err) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	text := strings.TrimRight(string(b), "\r\n")
	if text == "" {
		return []string{}, nil
	}
	lines := strings.Split(text, "\n")
	if len(lines) > limit {
		lines = lines[len(lines)-limit:]
	}
	return lines, nil
}

type AboutInfo struct {
	Version     string   `json:"version"`
	DataRoot    string   `json:"dataRoot"`
	InstallDir  string   `json:"installDir"`
	Uninstaller string   `json:"uninstaller,omitempty"`
	Installed   bool     `json:"installed"`
	Running     []string `json:"running,omitempty"`
}

func (s *AppService) About() AboutInfo {
	info := AboutInfo{Version: appVersion, DataRoot: s.store.Root}
	exe, err := os.Executable()
	if err == nil {
		info.InstallDir = filepath.Dir(exe)
		candidate := filepath.Join(info.InstallDir, "unins000.exe")
		if _, statErr := os.Stat(candidate); statErr == nil {
			info.Uninstaller = candidate
			info.Installed = true
		}
	}
	agents, _ := s.store.Agents()
	for _, a := range agents {
		if s.store.Running(a.Slug) {
			info.Running = append(info.Running, a.Name)
		}
	}
	return info
}

func (s *AppService) OpenRootDir() error {
	return exec.Command("explorer.exe", s.store.Root).Start()
}

// OpenURL hands a link to the system browser. The selector uses it for the
// single "关于" entry; no page is embedded in the app any more.
func (s *AppService) OpenURL(raw string) error {
	raw = strings.TrimSpace(raw)
	if !strings.HasPrefix(raw, "https://") && !strings.HasPrefix(raw, "http://") {
		return fmt.Errorf("只允许打开 http/https 链接")
	}
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", raw).Start()
}

// KernelBaseURL is the absolute origin of this agent's kernel. The renderer
// needs it for served assets (gallery thumbnails), because a relative path
// would hit the Wails asset server instead of the kernel.
func (s *AppService) KernelBaseURL() string {
	if s.kernel == nil || s.kernel.Port() <= 0 {
		return ""
	}
	return fmt.Sprintf("http://127.0.0.1:%d", s.kernel.Port())
}

func (s *AppService) Uninstall() error {
	info := s.About()
	if len(info.Running) > 0 {
		return fmt.Errorf("还有智能体在运行：%s；先退出它们再卸载", strings.Join(info.Running, "、"))
	}
	if !info.Installed || info.Uninstaller == "" {
		return fmt.Errorf("这是解压版，没有安装器可卸载；可以直接删除程序目录")
	}
	// The uninstaller removes the program directory; also drop this install's
	// per-user login entry so Windows does not try to launch a missing exe.
	if exe, err := os.Executable(); err == nil {
		removeBabStartupForInstalled(exe, babStartupRegistry)
	}
	if err := exec.Command(info.Uninstaller).Start(); err != nil {
		return fmt.Errorf("启动卸载器失败: %w", err)
	}
	if s.quit != nil {
		time.AfterFunc(300*time.Millisecond, s.quit)
	}
	return nil
}

func (s *AppService) OpenDataDir(slug string) error {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		slug = s.slug
	}
	if slug == "" {
		return fmt.Errorf("没有指定智能体")
	}
	dir := s.store.AgentDir(slug)
	if _, err := os.Stat(dir); err != nil {
		return err
	}
	// 别给 explorer 带 HideWindow：SW_HIDE 会被 explorer 拿去建窗口，
	// 用户点了「打开目录」却看不到任何东西。
	return exec.Command("explorer.exe", dir).Start()
}

// OpenModulesDir 打开这个智能体的模组目录（模组页那颗「打开目录」）。
// 之前它打开的是智能体根目录，看着像点错了地方。
func (s *AppService) OpenModulesDir(slug string) error {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		slug = s.slug
	}
	if slug == "" {
		return fmt.Errorf("没有指定智能体")
	}
	dir := filepath.Join(s.store.AgentDir(slug), "modules")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return exec.Command("explorer.exe", dir).Start()
}

// VisibleFunctions 返回某个智能体菜单里应出现的「功能层」行。
// 规则：只算已启用的模组；框架包（没有 functions）不进菜单；按类判可见性。
func (s *AppService) VisibleFunctions(slug string) ([]VisibleFunctionView, error) {
	agent := strings.TrimSpace(slug)
	if agent == "" {
		agent = s.slug
	}
	out := []VisibleFunctionView{}
	if agent == "" {
		return out, nil
	}
	mods, err := s.ListModules()
	if err != nil {
		return nil, err
	}
	for _, v := range mods {
		if !v.Enabled || len(v.Functions) == 0 {
			continue
		}
		b := ModuleBinding{Agent: v.BoundTo, Members: v.Members}
		if !v.ModuleManifest.CanSeeMenu(b, agent) {
			continue
		}
		for _, f := range v.Functions {
			key := strings.TrimSpace(f.Key)
			if key == "" {
				continue
			}
			out = append(out, VisibleFunctionView{
				ModuleID:    v.ID,
				ModuleName:  v.Name,
				Path:        key,
				Name:        f.Name,
				Description: f.Description,
				Class:       v.Class,
				Slot:        v.MenuSlot(),
				Running:     v.Running,
				LastEventAt: v.LastEventAt,
			})
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].ModuleName != out[j].ModuleName {
			return out[i].ModuleName < out[j].ModuleName
		}
		return out[i].Path < out[j].Path
	})
	return out, nil
}

func (s *AppService) ListModules() ([]ModuleView, error) {
	mods, err := s.store.ListModules()
	if err != nil {
		return nil, err
	}
	for i := range mods {
		if mods[i].AuthorAvatarData == "" && strings.TrimSpace(mods[i].Author.Avatar) != "" {
			mods[i].AuthorAvatarData = moduleAuthorAvatarData(mods[i].Dir, mods[i].Author.Avatar)
		}
		bound := strings.TrimSpace(mods[i].BoundTo)
		if bound == "" {
			continue
		}
		mods[i].BoundToMe = bound == s.slug
		if a, err := s.store.Get(bound); err == nil && strings.TrimSpace(a.Name) != "" {
			mods[i].BoundName = a.Name
		} else {
			mods[i].BoundName = bound
		}
	}
	// 门模组：当前智能体是否“使用该门”，供中菜单/模组页访问判定；
	// 同时把门详情放进模组页第一栏。普通 unbound 不参与。
	for i := range mods {
		if !mods[i].IsGate {
			continue
		}
		if views, err := s.gateViews(mods[i].ID); err == nil {
			mods[i].GateViews = views
		}
		if s.slug != "" {
			for _, name := range gateClaimsOf(mods[i].ModuleManifest) {
				if gateAdopted(s.store.GateAdopters(name), s.slug) {
					mods[i].GateUse = true
					break
				}
			}
		}
	}
	// 最近一条事件时间：菜单栏状态点用（运行中 + 10 分钟内有过事件 = 亮）。
	if s.kernel != nil && s.kernel.hub != nil {
		seen := map[string]bool{}
		for _, e := range s.kernel.hub.Recent(300) {
			if e.Project == "" || seen[e.Project] {
				continue
			}
			for i := range mods {
				if mods[i].ID == e.Project {
					mods[i].LastEventAt = e.At
					break
				}
			}
			seen[e.Project] = true
		}
	}
	return mods, nil
}

func (s *AppService) InstallModule(path string) (ModuleView, error) {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return ModuleView{}, err
	}
	defer unlock()
	return s.store.InstallModule(path, false)
}

// InstallModuleDialog opens the native picker and installs the chosen .pbab.
func (s *AppService) InstallModuleDialog() (ModuleView, error) {
	if s.pickModule == nil {
		return ModuleView{}, fmt.Errorf("当前窗口不能选择模组文件")
	}
	path, err := s.pickModule()
	if err != nil {
		return ModuleView{}, err
	}
	if path == "" {
		return ModuleView{}, fmt.Errorf("没有选择文件")
	}
	unlock, lockErr := s.store.lockLifecycle()
	if lockErr != nil {
		return ModuleView{}, lockErr
	}
	defer unlock()
	return s.store.InstallModule(path, false)
}

// PickModuleFile opens the native picker and returns the chosen .pbab path.
// An empty path means the user cancelled; nothing is installed yet.
func (s *AppService) PickModuleFile() (string, error) {
	if s.pickModule == nil {
		return "", fmt.Errorf("当前窗口不能选择模组文件")
	}
	return s.pickModule()
}

// CheckModuleFile scans a .pbab without installing it, so the UI can show what
// the pack needs (python/node/executables/ports/files) before anything lands in
// modules/.
func (s *AppService) CheckModuleFile(path string) (ModuleCheck, error) {
	return s.store.CheckModuleSource(path)
}

// InstallModuleFile installs an already checked path.
func (s *AppService) InstallModuleFile(path string) (ModuleView, error) {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return ModuleView{}, err
	}
	defer unlock()
	return s.store.InstallModule(path, false)
}

// InstallModuleFileWith 按四类带绑定输入安装：bound 给 agent，common/coexist 给 members。
func (s *AppService) InstallModuleFileWith(path, agent string, members []string) (ModuleView, error) {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return ModuleView{}, err
	}
	defer unlock()
	return s.store.InstallModuleWith(path, false, agent, members)
}

func (s *AppService) BindModule(id string) error {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return err
	}
	defer unlock()
	if s.slug == "" {
		return fmt.Errorf("当前没有智能体")
	}
	return s.store.BindModule(id, s.slug)
}

// UnbindModule 解除独占模组的绑定（共享/服务模组本来就没有绑定项）。
func (s *AppService) UnbindModule(id string) error {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return err
	}
	defer unlock()
	return s.store.UnbindModule(id)
}

// SetModuleMembers 给共用/共处类选成员（只认已存在的智能体）。
func (s *AppService) SetModuleMembers(id string, members []string) error {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return err
	}
	defer unlock()
	return s.store.SetModuleMembers(id, members)
}

// ModulePresence 返回在场名单：共处读房间，共用就是成员。
func (s *AppService) ModulePresence(id string) ([]string, error) {
	return s.store.ModulePresence(id)
}

// JoinModule / LeaveModule：当前智能体进入或离开共处类的房间。
func (s *AppService) JoinModule(id string) error {
	if s.slug == "" {
		return fmt.Errorf("当前没有智能体")
	}
	return s.store.JoinModule(id, s.slug)
}

func (s *AppService) LeaveModule(id string) error {
	if s.slug == "" {
		return fmt.Errorf("当前没有智能体")
	}
	return s.store.LeaveModule(id, s.slug)
}

func (s *AppService) StartModule(id string) (ModuleView, error) {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return ModuleView{}, err
	}
	defer unlock()
	// 门模组是 BAB级能力：BAB选择页（没有当前智能体）也能单独“启动”已启用的门模组。
	allowNoAgent := false
	if m, err := s.store.getModule(id); err == nil && m.Class() == ClassUnbound && len(m.Gates) > 0 {
		allowNoAgent = true
	}
	target := s.startSlugFor(id)
	if target == "" && !allowNoAgent {
		return ModuleView{}, fmt.Errorf("当前没有智能体")
	}
	v, err := s.store.StartModule(id, target)
	s.NotifyNanny()
	return v, err
}

// startSlugFor 决定传给 Store.StartModule 的归属/成员 slug：
// 绑定类用 owner，共享类用当前成员（当前智能体不是成员时取第一个成员），
// 这样 PBAB 页也可以替绑定给别的智能体/成员的已启用模块点「启动」。
func (s *AppService) startSlugFor(id string) string {
	target := s.slug
	m, err := s.store.getModule(id)
	if err != nil {
		return target
	}
	b := s.store.loadBindings()[id]
	switch m.Class() {
	case ClassBound:
		if strings.TrimSpace(b.Agent) != "" {
			target = b.Agent
		}
	case ClassSharedCommon, ClassSharedCoexist:
		if !containsSlug(b.Members, target) && len(b.Members) > 0 {
			target = b.Members[0]
		}
	}
	return target
}

// RestartModule 是设置保存后「重启才生效」的落点：先停（没在跑也当成功）再启。
func (s *AppService) RestartModule(id string) (ModuleView, error) {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return ModuleView{}, err
	}
	defer unlock()
	target := s.startSlugFor(id)
	if target == "" {
		return ModuleView{}, fmt.Errorf("当前没有智能体")
	}
	_ = s.store.StopModule(id)
	v, err := s.store.StartModule(id, target)
	if err == nil {
		s.NotifyNanny()
	}
	return v, err
}

func (s *AppService) StopModule(id string) error {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return err
	}
	defer unlock()
	err = s.store.StopModule(id)
	s.NotifyNanny()
	return err
}

// UninstallModule removes a module after stopping it; its config is backed up
// under <data>/module_backups/.
func (s *AppService) UninstallModule(id string) (ModuleUninstallResult, error) {
	unlock, err := s.store.lockLifecycle()
	if err != nil {
		return ModuleUninstallResult{}, err
	}
	defer unlock()
	return s.store.UninstallModule(id)
}

// ModuleSettings reads the module's schema and current config.
func (s *AppService) ModuleSettings(id string) (ModuleSettingsView, error) {
	return s.store.ModuleSettings(id)
}

// SaveModuleSettings validates and writes the module's config.json.
func (s *AppService) SaveModuleSettings(id string, values map[string]any) (ModuleSettingsView, error) {
	return s.store.SaveModuleSettings(id, values)
}

// ModuleLog reads the tail of the module's own stdout/stderr.
func (s *AppService) ModuleLog(id string) (ModuleLogView, error) {
	return s.store.ModuleLog(id)
}

// ClearModuleLog empties the module log file.
func (s *AppService) ClearModuleLog(id string) error {
	return s.store.ClearModuleLog(id)
}

// OpenModuleLogDir opens the folder holding the module log.
func (s *AppService) OpenModuleLogDir(id string) error {
	if !validModuleID(id) {
		return fmt.Errorf("非法的模组 id")
	}
	if _, err := s.store.getModule(id); err != nil {
		return fmt.Errorf("模组没有安装: %s", id)
	}
	dir := s.store.moduleLogDir(id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return exec.Command("explorer.exe", dir).Start()
}

func (s *AppService) QuitControl() error {
	if s.mode != "agent" {
		return fmt.Errorf("当前不是控制面板进程")
	}
	if s.quit != nil {
		s.quit()
	}
	return nil
}

func (s *AppService) Ping() string { return "pong" }
