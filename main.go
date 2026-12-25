package main

import (
	"context"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	var (
		dataRoot = flag.String("data", "", "data root (default: %LOCALAPPDATA%\\BetterAIBridgeNext)")
		agent    = flag.String("agent", "", "run the control panel for one agent slug")
		selector = flag.Bool("selector", true, "open the agent selector")
		// Set when the selector is called back by an exiting panel: returning to
		// the picker is not a fresh "open BAB", so do not re-launch agents the
		// user just quit from the tray.
		noAgentAutoStart = flag.Bool("no-agent-autostart", false, "do not launch agents with the 自启 switch when the selector starts")
		demo             = flag.Bool("demo", false, "seed three demo agents if the index is empty")
		migrate          = flag.String("migrate-emotion", "", "migrate one agent dir's old act1000 emotion state")
		printPrm         = flag.String("print-prompt", "", "print the assembled system prompt for one agent slug and exit")
		migMem           = flag.String("migrate-memory", "", "merge an old memory tree into one agent slug (needs --from)")
		fromDir          = flag.String("from", "", "old entity directory that contains memory/ (used by --migrate-memory)")
		applyMem         = flag.Bool("apply", false, "write during --migrate-memory; without it the run is a dry run")
		migBrain         = flag.String("migrate-brain", "", "copy the six old flybrain modulators into one agent slug (needs --from)")
		digest           = flag.String("digest-memory", "", "run one small-brain digest for one agent slug and exit")
		hubStats         = flag.String("hub-stats", "", "print the hub event counts for one agent slug and exit")
		hubDays          = flag.Int("days", 7, "how many days --hub-stats looks back")
		// A selector spawned by an exiting control panel gets the panel's PID:
		// WebView2 will not create a second controller on a user-data folder that
		// a live process still holds, so wait for the parent to exit first.
		waitPID = flag.Int("wait-pid", 0, "wait for this PID to exit before opening windows")

		simStyle  = flag.String("emotion-sim", "", "run the offline emotion simulator for one style and exit")
		simScript = flag.String("script", "被骂", "simulator script: 被夸/被骂/被冷落/被吓/亲密/道歉")
		simHours  = flag.Float64("hours", 6, "simulator length in hours")
	)
	flag.Parse()

	if *simStyle != "" {
		rep, err := runEmotionSim(*simStyle, *simScript, *simHours)
		if err != nil {
			log.Fatal(err)
		}
		raw, _ := json.MarshalIndent(rep, "", "  ")
		fmt.Println(string(raw))
		return
	}

	if *selector && *waitPID > 0 {
		deadline := time.Now().Add(20 * time.Second)
		for pidAlive(*waitPID) && time.Now().Before(deadline) {
			time.Sleep(100 * time.Millisecond)
		}
	}

	if *migrate != "" {
		if err := MigrateEmotionAgentDir(*migrate); err != nil {
			log.Fatal(err)
		}
		fmt.Println("emotion migrated:", *migrate)
		return
	}

	st, err := openStore(*dataRoot)
	if err != nil {
		log.Fatal(err)
	}
	if *demo {
		if err := st.EnsureDemo(); err != nil {
			log.Fatal(err)
		}
	}
	if *printPrm != "" {
		k, err := NewKernel(st, *printPrm)
		if err != nil {
			log.Fatal(err)
		}
		fmt.Print(k.PromptPreview().Markdown(k.name + "（" + *printPrm + "）"))
		return
	}
	if *migMem != "" {
		if strings.TrimSpace(*fromDir) == "" {
			log.Fatal("--migrate-memory 需要 --from <旧 entity 目录>")
		}
		src := *fromDir
		// Accept either the entity directory or its memory/ subdirectory.
		if info, err := os.Stat(filepath.Join(src, "memory")); err == nil && info.IsDir() {
			src = filepath.Join(src, "memory")
		}
		res, err := NewMemStore(st.AgentDir(*migMem)).Migrate(src, *applyMem)
		if err != nil {
			log.Fatal(err)
		}
		out, _ := json.MarshalIndent(res, "", "  ")
		fmt.Println(string(out))
		if !*applyMem {
			fmt.Println("dry run：没有写入任何文件，确认无误后加 --apply")
		}
		return
	}
	if *migBrain != "" {
		if strings.TrimSpace(*fromDir) == "" {
			log.Fatal("--migrate-brain 需要 --from <旧 entity 目录>")
		}
		res, err := MigrateBrain(st.AgentDir(*migBrain), *fromDir, *applyMem)
		if err != nil {
			log.Fatal(err)
		}
		out, _ := json.MarshalIndent(res, "", "  ")
		fmt.Println(string(out))
		if !*applyMem {
			fmt.Println("dry run：没有写入任何文件，确认无误后加 --apply")
		}
		return
	}
	if *digest != "" {
		k, err := NewKernel(st, *digest)
		if err != nil {
			log.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		res, err := k.DigestMemory(ctx)
		if err != nil {
			log.Fatal(err)
		}
		out, _ := json.MarshalIndent(res, "", "  ")
		fmt.Println(string(out))
		return
	}
	if *hubStats != "" {
		hub := NewHub(st.AgentDir(*hubStats))
		since := time.Now().AddDate(0, 0, -*hubDays)
		out, _ := json.MarshalIndent(map[string]any{
			"agent": *hubStats,
			"since": since.Format("2006-01-02 15:04"),
			"rows":  hub.Stats(since),
		}, "", "  ")
		fmt.Println(string(out))
		return
	}
	if *agent != "" {
		if err := runAgent(st, *agent); err != nil {
			log.Fatal(err)
		}
		return
	}
	if !*selector {
		return
	}
	if !acquireSelectorMutex() {
		focusExistingSelector(st.Root)
		return
	}
	autoAgents := !agentAutoStartSuppressed(*dataRoot, *demo, *noAgentAutoStart, *waitPID)
	if err := runSelector(st, autoAgents); err != nil {
		log.Fatal(err)
	}
}

func newApplication(svc *AppService, webviewDir string) *application.App {
	windows := application.WindowsOptions{
		DisableQuitOnLastWindowClosed: true,
	}
	// 每个数据根各用一个 WebView2 用户目录：开发版与安装版（或两套数据）
	// 同时开窗口时不会互相抢同一个 profile，抢的结果是 0x8007139F 建窗失败。
	if webviewDir != "" {
		windows.WebviewUserDataPath = webviewDir
	}
	// Dev-only WebView2 CDP hook: BAB_CDP_PORT=9222 exposes the page for UI smoke tests.
	// It is opt-in so a normal build never opens a debugging port.
	// O-09：主窗口隐藏/最小化/被遮挡时独立立绘窗仍要靠主窗口里唯一运行时喂帧，
	// 所以不要让 Chromium 把后台定时器/渲染进程节流掉（定时器兜底推进依赖它）。
	windows.AdditionalBrowserArgs = []string{
		"--disable-background-timer-throttling",
		"--disable-backgrounding-occluded-windows",
		"--disable-renderer-backgrounding",
	}
	if port := os.Getenv("BAB_CDP_PORT"); port != "" {
		windows.AdditionalBrowserArgs = append(windows.AdditionalBrowserArgs, "--remote-debugging-port="+port)
	}
	return application.New(application.Options{
		Name:        "BetterAIBridge",
		Description: "BetterAIBridge next launcher",
		Services: []application.Service{
			application.NewService(svc),
		},
		Assets: application.AssetOptions{
			Handler: live2DAwareAssets(svc),
		},
		// The selector owns short-lived sibling windows (create/detail).
		// Closing one of them must not terminate the selector process.
		Windows: windows,
	})
}

// live2DAwareAssets 在静态资源服务器前拦一层 /live2d/ 与 /stage-bg/：
// 立绘模型与「舞台背景」图册在数据根（不在 embed 里），只能由这层从磁盘读。
func live2DAwareAssets(svc *AppService) http.Handler {
	inner := application.AssetFileServerFS(assets)
	files := serveLive2DFiles(svc.store.Root)
	stageBg := serveStageBackgroundFiles(svc.store.Root)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/live2d/") {
			files.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, stageBgRoute) {
			stageBg.ServeHTTP(w, r)
			return
		}
		inner.ServeHTTP(w, r)
	})
}

func debugLog(st *Store, format string, args ...any) {
	path := filepath.Join(st.Root, "debug.log")
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s %s\n", time.Now().Format("15:04:05.000"), fmt.Sprintf(format, args...))
}

// 创建窗口是纵向“纸面”的固定窗：默认 620×900，内部是一张同尺寸的纵向纸。
// 屏幕工作区放不下时只按屏幕让出边距（仍不可缩放），避免整窗跑到屏幕外。
const (
	createWindowWidth     = 620
	createWindowHeight    = 900
	createWindowMinWidth  = 480
	createWindowMinHeight = 560
	createWindowMargin    = 24
)

// createWindowSize 把创建窗口限制在主屏工作区内。workWidth/workHeight 为 0
// 表示拿不到屏幕信息，此时用默认尺寸。纯函数，便于测试。
func createWindowSize(workWidth, workHeight int) (int, int) {
	w, h := createWindowWidth, createWindowHeight
	if workWidth > 0 {
		if maxW := workWidth - createWindowMargin; w > maxW {
			w = maxW
		}
	}
	if workHeight > 0 {
		if maxH := workHeight - createWindowMargin; h > maxH {
			h = maxH
		}
	}
	if w < createWindowMinWidth {
		w = createWindowMinWidth
	}
	if h < createWindowMinHeight {
		h = createWindowMinHeight
	}
	return w, h
}

// openAgentArchiveWindow opens the read-only 「智能体档案」 confirmation page
// (the same paper layout as creation step 3) for an existing agent. Both the
// selector and an agent's own tray use it, so the 详情 menu is identical.
func openAgentArchiveWindow(app *application.App, st *Store, slug string, hold **application.WebviewWindow) error {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return fmt.Errorf("slug 为空")
	}
	if _, err := st.Get(slug); err != nil {
		return err
	}
	if *hold != nil {
		old := *hold
		*hold = nil
		old.Close()
	}
	workW, workH := 0, 0
	if scr := app.Screen.GetPrimary(); scr != nil {
		workW, workH = scr.WorkArea.Width, scr.WorkArea.Height
	}
	winW, winH := createWindowSize(workW, workH)
	w := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "智能体档案",
		Width:            winW,
		Height:           winH,
		Frameless:        true,
		DisableResize:    true,
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGBA(0, 0, 0, 0),
		URL:              "/?mode=detail&slug=" + url.QueryEscape(slug),
	})
	*hold = w
	w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
		debugLog(st, "archive detail window: closing hook")
		*hold = nil
	})
	return nil
}

func runSelector(st *Store, autoAgents bool) error {
	debugLog(st, "selector: start pid=%d version=%s", os.Getpid(), appVersion)
	writeSelectorPID(st.Root)
	defer removeSelectorPID(st.Root)
	svc := &AppService{store: st, mode: "selector"}
	packsSetRoot(st.Root)
	app := newApplication(svc, filepath.Join(st.Root, "webview", "selector"))
	svc.quit = app.Quit
	// The picker is a launcher, not a hub: once an agent is picked it steps
	// aside. 这里不再 app.Quit()：BAB主页进程留在后台（最小化），退出控制面板
	// 时直接叫回同一个进程，省掉一次 WebView2 冷启动。
	// 注意不能用 Hide()：WebView2 在隐藏窗上会停止绘制，之后 ShowWindow
	// 只回来一个空框（透明矩形）；最小化则保留合成表面，恢复时能正常重绘。
	var selectorWin *application.WebviewWindow
	// Set when the user closes the picker: a startup pass that has not fired
	// yet must not open agents after the launcher is already gone.
	var selectorClosed atomic.Bool
	svc.onLaunched = func() {
		time.AfterFunc(500*time.Millisecond, func() {
			debugLog(st, "selector: agent picked, minimising picker")
			if selectorWin != nil {
				selectorWin.Minimise()
			}
		})
	}

	var createWin *application.WebviewWindow
	svc.openCreate = func() error {
		debugLog(st, "openCreate: enter existing=%v", createWin != nil)
		if createWin != nil {
			createWin.Show().Focus()
			return nil
		}
		workW, workH := 0, 0
		if scr := app.Screen.GetPrimary(); scr != nil {
			workW, workH = scr.WorkArea.Width, scr.WorkArea.Height
		}
		winW, winH := createWindowSize(workW, workH)
		debugLog(st, "openCreate: window %dx%d (work area %dx%d)", winW, winH, workW, workH)
		w := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:            "新建智能体",
			Width:            winW,
			Height:           winH,
			Frameless:        true,
			DisableResize:    true,
			BackgroundType:   application.BackgroundTypeTransparent,
			BackgroundColour: application.NewRGBA(0, 0, 0, 0),
			URL:              "/?mode=create",
		})
		createWin = w
		debugLog(st, "openCreate: created %p", w)
		w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
			debugLog(st, "create window: closing hook")
			createWin = nil
		})
		return nil
	}
	svc.closeCreate = func() error {
		debugLog(st, "closeCreate: enter existing=%v", createWin != nil)
		if createWin != nil {
			w := createWin
			createWin = nil
			w.Close()
		}
		return nil
	}

	var importWin *application.WebviewWindow
	svc.openImport = func(path string) error {
		path = strings.TrimSpace(path)
		if path == "" {
			return fmt.Errorf("没有选择存档")
		}
		debugLog(st, "openImport: enter existing=%v", importWin != nil)
		if importWin != nil {
			importWin.Show().Focus()
			return nil
		}
		workW, workH := 0, 0
		if scr := app.Screen.GetPrimary(); scr != nil {
			workW, workH = scr.WorkArea.Width, scr.WorkArea.Height
		}
		winW, winH := createWindowSize(workW, workH)
		w := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:            "导入存档",
			Width:            winW,
			Height:           winH,
			Frameless:        true,
			DisableResize:    true,
			BackgroundType:   application.BackgroundTypeTransparent,
			BackgroundColour: application.NewRGBA(0, 0, 0, 0),
			URL:              "/?mode=import&path=" + url.QueryEscape(path),
		})
		importWin = w
		debugLog(st, "openImport: created %p", w)
		w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
			debugLog(st, "import window: closing hook")
			importWin = nil
		})
		return nil
	}
	svc.closeImport = func() error {
		if importWin != nil {
			w := importWin
			importWin = nil
			w.Close()
		}
		return nil
	}
	svc.pickZip = func() (string, error) {
		return app.Dialog.OpenFile().
			AddFilter("Live2D 模型包", "*.zip").
			SetTitle("选择 Live2D 模型压缩包").
			PromptForSingleSelection()
	}
	svc.pickArchive = func() (string, error) {
		return app.Dialog.OpenFile().
			AddFilter("BAB 智能体存档", "*.babpak;*.zip").
			SetTitle("选择智能体存档").
			SetDirectory(st.archiveDir()).
			PromptForSingleSelection()
	}
	svc.pickPackFolder = func() (string, error) {
		return app.Dialog.OpenFile().
			CanChooseFiles(false).
			CanChooseDirectories(true).
			SetTitle("选择已解压的离线包文件夹").
			PromptForSingleSelection()
	}

	var detailWin *application.WebviewWindow
	svc.openDetail = func(slug string) error {
		return openAgentArchiveWindow(app, st, slug, &detailWin)
	}
	svc.closeDetail = func() error {
		if detailWin != nil {
			w := detailWin
			detailWin = nil
			w.Close()
		}
		return nil
	}

	var systemSettingsWin *application.WebviewWindow
	svc.openSystemSettings = func() error {
		if systemSettingsWin != nil {
			systemSettingsWin.Show().Focus()
			return nil
		}
		w := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:            "BAB 设置",
			Width:            560,
			Height:           400,
			Frameless:        true,
			DisableResize:    true,
			BackgroundType:   application.BackgroundTypeTransparent,
			BackgroundColour: application.NewRGBA(0, 0, 0, 0),
			URL:              "/?mode=system-settings",
		})
		systemSettingsWin = w
		w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
			debugLog(st, "system settings window: closing hook")
			systemSettingsWin = nil
		})
		return nil
	}

	selectorWin = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "BetterAIBridge",
		Width:            720,
		Height:           440,
		Frameless:        true,
		DisableResize:    true,
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGBA(0, 0, 0, 0),
		URL:              "/?mode=selector",
	})
	selectorWin.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
		// Closing the selector is the user's "I'm done" action, even though
		// sibling windows disable the global last-window auto quit.
		debugLog(st, "selector window: closing hook")
		selectorClosed.Store(true)
		app.Quit()
	})
	// 显式 Show 一次：如果父进程用 SW_HIDE 之类的启动信息拉起我们，
	// 框架的默认显示会被它盖掉，BAB主页就成了「活着但看不见」的窗。
	selectorWin.Show()
	// 隐藏久了 WebView2 会停止绘制，重新 Show 时只剩一层空窗。
	// 在进程内盯着窗口可见性，醒来后按需重载并探测内容。
	go watchSelectorVisibility(selectorWin)
	// After the create window finishes it asks the selector to come back to
	// the front, so the user sees the new card immediately.
	svc.onFocusSelector = func() {
		time.AfterFunc(120*time.Millisecond, func() {
			selectorWin.Show().Focus()
		})
	}
	if autoAgents {
		// Let the picker paint first, then bring up agents whose settings
		// "自启" switch is on. This reuses the normal launch path but never
		// triggers the afterLaunch hook, so the selector stays visible.
		go func() {
			time.Sleep(700 * time.Millisecond)
			if selectorClosed.Load() {
				return
			}
			outcomes, err := svc.autoStartAgents()
			if err != nil {
				debugLog(st, "autostart: read agents: %v", err)
				return
			}
			for _, outcome := range outcomes {
				if outcome.Err != nil {
					debugLog(st, "autostart: %s failed: %v", outcome.Slug, outcome.Err)
					continue
				}
				debugLog(st, "autostart: %s %s", outcome.Slug, outcome.Result)
			}
		}()
	}

	debugLog(st, "selector: app.Run")
	err := app.Run()
	debugLog(st, "selector: app.Run returned %v", err)
	if err != nil {
		return fmt.Errorf("selector: %w", err)
	}
	return nil
}

// startPageQuery is a small deep-link used by tests and future shortcuts; it
// must not invent pages the panel does not have.
func startPageQuery() string {
	page := strings.TrimSpace(os.Getenv("BAB_START_PAGE"))
	switch page {
	case "chat", "services", "mods", "settings", "appearance", "logs":
		return "&page=" + page
	default:
		return ""
	}
}

func runAgent(st *Store, slug string) error {
	agent, err := st.Get(slug)
	if err != nil {
		return err
	}
	release, already, err := st.AcquireAgentLock(slug)
	if err != nil {
		return err
	}
	if already {
		// A second launch should bring the existing control panel forward.
		_ = st.RequestShow(slug)
		return nil
	}
	defer release()
	if err := st.MarkRunning(slug); err != nil {
		return err
	}
	defer st.ClearRunning(slug)
	st.ClearControl(slug)

	// 情绪参数：数据根下没有文件就用默认值；有就把提示写进 debug.log。
	if warns, e := LoadEmotionParams(filepath.Join(st.Root, "emotion_params.json")); e != nil {
		debugLog(st, "emotion_params: %v", e)
	} else {
		for _, w := range warns {
			debugLog(st, "%s", w)
		}
	}

	kernel, err := NewKernel(st, slug)
	if err != nil {
		return fmt.Errorf("初始化内核: %w", err)
	}
	// 小脑情绪裁判：真实进程打开评估；默认 shadow=false，判定结果会写入情绪。
	kernel.EnableBrainEval(true)
	// 每功能触发：状态/心情/查询结果/回忆结果等外部事件可以叫起模型；
	// 只开在真实运行入口，单测默认关闭、由触发测试显式打开。
	kernel.EnableAutoTriggers(true)
	if err := kernel.Start(); err != nil {
		return fmt.Errorf("启动内核: %w", err)
	}
	// P3：模组事件由 BAB网关转给内核写 hub，先把地址记到 Store 上。
	st.SetKernelURL(kernel.URL())
	// P4：同时记下内核属于谁，投递时据此判断"本机收件人"。
	st.SetKernelAgent(slug)
	// 共处房间要找到其他在线成员自己的内核；退出时只清自己的记录。
	if err := st.RegisterKernel(slug, kernel.URL()); err != nil {
		debugLog(st, "kernel registry: %v", err)
	}
	defer st.UnregisterKernel(slug)
	kernel.StartMemory()
	kernel.StartInfoExpiry()
	// 历史大块后台慢慢拆：每次启动最多 200 块，拆过的不再拆。
	go func() {
		if n, err := kernel.SplitMineMemory(200); err == nil && n > 0 {
			debugLog(st, "minesplit: split %d blocks", n)
		}
	}()
	defer kernel.Stop()
	defer func() {
		if err := kernel.LockEmotionOnLeave(); err != nil {
			debugLog(st, "emotion leave lock: %v", err)
		}
	}()

	var quitting atomic.Bool
	// 托盘「退出」是彻底退出：不应该再把 BAB主页叫回来。
	var quitFromTray atomic.Bool
	// 托盘「删除」先走同一套退出流程，进程收尾后再移入回收站。
	var deleteOnExit atomic.Bool
	// 反思：说完话两分钟没回音，小脑可以给自己留一句内心话。它只在进程里
	// 跑一个 20 秒的检查，没 Key、不在线或刚说过都不消耗额度。
	agentDir := st.AgentDir(slug)

	svc := &AppService{store: st, mode: "agent", slug: slug, kernel: kernel}
	// G1：回调网关的 /v1/gates/<name> 复用同一个门调用实现。
	st.SetGateCaller(svc.CallGateFrom)
	// P3：计划任务里的主动 run（entity/config/action_schedule.json），30 秒一轮。
	go svc.actionScheduleLoop()
	// 语音引擎可用性、下载器状态都靠这个全局数据根；启动时先定下来，
	// 否则 packInstalledGlobal 在第一次拉列表前永远返回 false。
	packsSetRoot(st.Root)
	// A fresh process means the user just opened this panel: online. The hide
	// hook below flips it to busy when the window goes to the tray.
	_ = svc.setPresence(PresenceOnline, "boot")
	app := newApplication(svc, filepath.Join(st.Root, "webview", "agent"))
	var archiveDetailWin *application.WebviewWindow
	svc.openDetail = func(target string) error {
		// Tray 「详情」 and selector 详情 share the same archive confirmation page.
		target = strings.TrimSpace(target)
		if target == "" {
			target = slug
		}
		return openAgentArchiveWindow(app, st, target, &archiveDetailWin)
	}
	svc.closeDetail = func() error {
		if archiveDetailWin != nil {
			w := archiveDetailWin
			archiveDetailWin = nil
			w.Close()
		}
		return nil
	}
	// 阶段 4：身体指令（神/形/脸/表情/动作）经 Wails 事件推给渲染器。
	kernel.SetBodyEmitter(func(cmd BodyCommand) {
		app.Event.Emit("body:command", cmd)
	})
	// 保姆栏改成推送：面板只负责听，不再每 5 秒问一次。
	svc.emitNanny = func(facts []NannyFact) {
		app.Event.Emit("nanny:facts", facts)
	}
	svc.emitLive2DState = func(state map[string]string) {
		app.Event.Emit("live2d:details", state)
	}
	svc.pickZip = func() (string, error) {
		return app.Dialog.OpenFile().
			AddFilter("Live2D 模型包", "*.zip").
			SetTitle("选择 Live2D 模型压缩包").
			PromptForSingleSelection()
	}
	svc.pickModule = func() (string, error) {
		return app.Dialog.OpenFile().
			AddFilter("BAB 模组", "*.pbab;*.zip").
			SetTitle("选择模组包").
			PromptForSingleSelection()
	}
	// 文件夹页的「导入文件」：允许多选，复制进 agent 自己的 files 目录。
	svc.pickFolderFiles = func() ([]string, error) {
		return app.Dialog.OpenFile().
			SetTitle("选择要放进文件夹的文件").
			PromptForMultipleSelection()
	}
	// 「导入解压好的离线包文件夹」也要在智能体窗口里能用，不能只挂在 BAB主页上。
	svc.pickPackFolder = func() (string, error) {
		return app.Dialog.OpenFile().
			CanChooseFiles(false).
			CanChooseDirectories(true).
			SetTitle("选择已解压的离线包文件夹").
			PromptForSingleSelection()
	}

	// 下载器：设置页头部那个「下载」按钮打开的独立窗口。同一时间只开一个，
	// 已开着就把它提到前面；下载本身由需要包的功能够触发。
	var packsWin *application.WebviewWindow
	svc.openPacks = func() error {
		if packsWin != nil {
			packsWin.Show().Focus()
			return nil
		}
		w := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:            "下载器",
			Width:            560,
			Height:           520,
			Frameless:        true,
			DisableResize:    true,
			BackgroundType:   application.BackgroundTypeTransparent,
			BackgroundColour: application.NewRGBA(0, 0, 0, 0),
			URL:              "/?mode=downloads",
		})
		packsWin = w
		w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
			debugLog(st, "packs window: closing hook")
			packsWin = nil
		})
		return nil
	}

	// 保姆本体：只认聊天里整行 `/wake up bab_nanny`。这一步只开窗、摆事实，
	// 不接模型回合，所以它不需要聊天上下文。
	var nannyWin *application.WebviewWindow
	svc.openNanny = func() error {
		if nannyWin != nil {
			nannyWin.Show().Focus()
			return nil
		}
		w := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:            "保姆",
			Width:            560,
			Height:           620,
			Frameless:        true,
			DisableResize:    true,
			BackgroundType:   application.BackgroundTypeTransparent,
			BackgroundColour: application.NewRGBA(0, 0, 0, 0),
			URL:              "/?mode=nanny",
		})
		nannyWin = w
		debugLog(st, "openNanny: created %p", w)
		w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
			debugLog(st, "nanny window: closing hook")
			nannyWin = nil
		})
		return nil
	}

	// ---- 独立透明立绘小窗（O-09）----
	// 唯一权威 BodyRuntime 仍在主立绘页；小窗只吃 Go 中转的最终参数帧并画出来
	// （AppService.PublishLive2DFrame → 事件 live2d:frame + 最新帧拉取；不再依赖 BroadcastChannel）。
	// 窗口无边框、整窗透明、禁用边缘缩放；大小/位置按智能体存 entity/config/live2d_window.json。
	svc.live2DMirror = newLive2DMirrorRelay(
		slug,
		func(payload string) { app.Event.Emit(live2DFrameEvent, payload) },
		func(message string) { debugLog(st, "live2d mirror: %s", message) },
	)
	var live2dWinMu sync.Mutex
	var live2dWin *application.WebviewWindow
	live2dAreas := func() []live2DWorkArea {
		areas := []live2DWorkArea{}
		add := func(s *application.Screen) {
			if s == nil || s.WorkArea.Width <= 0 || s.WorkArea.Height <= 0 {
				return
			}
			areas = append(areas, live2DWorkArea{X: s.WorkArea.X, Y: s.WorkArea.Y, Width: s.WorkArea.Width, Height: s.WorkArea.Height})
		}
		primary := app.Screen.GetPrimary()
		add(primary)
		for _, s := range app.Screen.GetAll() {
			if s == nil || (primary != nil && s.ID == primary.ID) {
				continue
			}
			add(s)
		}
		return areas
	}
	live2dState := func(open bool) map[string]any {
		return live2DWindowStateMap(open, effectiveLive2DWindowRect(loadLive2DWindowState(agentDir), live2dAreas()))
	}
	live2dOpen := func() bool {
		live2dWinMu.Lock()
		defer live2dWinMu.Unlock()
		return live2dWin != nil
	}
	emitLive2DWindow := func(open bool) {
		if quitting.Load() {
			return
		}
		app.Event.Emit("live2d:window", live2dState(open))
	}
	svc.live2DWindowInfo = func() map[string]any { return live2dState(live2dOpen()) }
	svc.openLive2D = func() error {
		if live2dOpen() {
			live2dWinMu.Lock()
			w := live2dWin
			live2dWinMu.Unlock()
			if w != nil {
				w.Show().Focus()
			}
			return nil
		}
		info, err := svc.Live2DStatus(slug)
		if err != nil {
			return err
		}
		if !info.Installed {
			return fmt.Errorf("先在立绘页导入模型，再打开独立窗口")
		}
		winState := effectiveLive2DWindowRect(loadLive2DWindowState(agentDir), live2dAreas())
		w := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:  "独立立绘 · " + agent.Name,
			Width:  winState.Width,
			Height: winState.Height,
			// Alt+滚轮会连续改尺寸到 140–900 × 140–1400；显式给 Win32 上下限，
			// 否则系统默认最大跟踪尺寸会偷偷把高于屏幕的窗口截短，中心锚点随之漂移。
			MinWidth:  minLive2DWindowWidth,
			MinHeight: minLive2DWindowHeight,
			MaxWidth:  maxLive2DWindowWidth,
			MaxHeight: maxLive2DWindowHeight,
			// InitialPosition+XY 才吃 X/Y；只在建窗后 SetPosition 会被系统初始摆放覆盖（真机复现）。
			InitialPosition: application.WindowXY,
			X:               winState.X,
			Y:               winState.Y,
			Frameless:       true,
			DisableResize:   true,
			AlwaysOnTop:     true,
			// 无边框默认会在获得焦点时画 Win11 圆角/Aero 阴影边（“点一下就变灰”）；
			// 独立窗要纯透明无边框，装饰全关。
			Windows: application.WindowsWindow{
				DisableFramelessWindowDecorations: true,
			},
			BackgroundType:   application.BackgroundTypeTransparent,
			BackgroundColour: application.NewRGBA(0, 0, 0, 0),
			URL:              "/?mode=live2d-mirror&slug=" + url.QueryEscape(slug),
		})
		w.SetPosition(winState.X, winState.Y)
		// 叠层窗口：只有 Alt+左键才允许激活/选中；其他点击不让窗口变灰。
		// 注意：Wails/WebView2 目前无法同时逐像素透明与整窗鼠标穿透
		// （启用 WS_EX_LAYERED+TRANSPARENT 会把透明背景变成不透明白底），
		// 所以这里保留透明合成，只做“不激活/不选中”，不做整窗穿透。
		// 同时周期性重申 topmost（普通置顶不接管 Win+D/其它 topmost 的遮挡）。
		var overlayHWND uintptr
		application.InvokeSync(func() {
			overlayHWND = uintptr(w.NativeWindow())
			installLive2DOverlayWindow(overlayHWND)
		})
		w.OnWindowEvent(events.Common.WindowShow, func(*application.WindowEvent) {
			application.InvokeSync(func() {
				if h := uintptr(w.NativeWindow()); h != 0 {
					overlayHWND = h
					installLive2DOverlayWindow(h)
				}
			})
		})
		topmostStop := make(chan struct{})
		var topmostStopOnce sync.Once
		go func() {
			topTicker := time.NewTicker(1200 * time.Millisecond)
			defer topTicker.Stop()
			for {
				select {
				case <-topmostStop:
					return
				case <-topTicker.C:
					if h := overlayHWND; h != 0 {
						keepLive2DWindowTopmost(h)
					}
				}
			}
		}()
		live2dWinMu.Lock()
		live2dWin = w
		live2dWinMu.Unlock()
		svc.live2DMirror.clear()
		_ = saveLive2DWindowState(agentDir, winState)
		debugLog(st, "live2d window: open %dx%d at %d,%d", winState.Width, winState.Height, winState.X, winState.Y)
		var saveTimer *time.Timer
		saveNow := func() {
			if !live2dOpen() {
				return
			}
			width, height := w.Size()
			x, y := w.Position()
			cur := loadLive2DWindowState(agentDir)
			if width > 0 && height > 0 {
				cur.Width, cur.Height = width, height
			}
			if x != 0 || y != 0 {
				cur.X, cur.Y = x, y
			}
			cur = effectiveLive2DWindowRect(cur, live2dAreas())
			_ = saveLive2DWindowState(agentDir, cur)
		}
		scheduleSave := func() {
			if saveTimer != nil {
				saveTimer.Stop()
			}
			saveTimer = time.AfterFunc(600*time.Millisecond, saveNow)
		}
		w.OnWindowEvent(events.Common.WindowDidMove, func(*application.WindowEvent) { scheduleSave() })
		w.OnWindowEvent(events.Common.WindowDidResize, func(*application.WindowEvent) { scheduleSave() })
		w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
			topmostStopOnce.Do(func() { close(topmostStop) })
			uninstallLive2DOverlayWindow(overlayHWND)
			if saveTimer != nil {
				saveTimer.Stop()
			}
			// 退出主程序（app.Quit 统一收窗）时不再去读正在销毁的窗口；移动/调尺寸时已存过。
			if !quitting.Load() {
				saveNow()
			}
			live2dWinMu.Lock()
			if live2dWin == w {
				live2dWin = nil
			}
			live2dWinMu.Unlock()
			svc.live2DMirror.clear()
			debugLog(st, "live2d window: closing hook")
			emitLive2DWindow(false)
		})
		emitLive2DWindow(true)
		return nil
	}
	svc.closeLive2D = func() error {
		live2dWinMu.Lock()
		w := live2dWin
		live2dWinMu.Unlock()
		if w != nil {
			w.Close()
		}
		return nil
	}
	svc.setLive2DWindowSize = func(width, height int) error {
		raw := loadLive2DWindowState(agentDir)
		raw.Width, raw.Height = clampLive2DWindowSize(width, height)
		winState := effectiveLive2DWindowRect(raw, live2dAreas())
		live2dWinMu.Lock()
		w := live2dWin
		live2dWinMu.Unlock()
		if w != nil {
			w.SetSize(winState.Width, winState.Height)
			w.SetPosition(winState.X, winState.Y)
		}
		_ = saveLive2DWindowState(agentDir, winState)
		emitLive2DWindow(w != nil)
		return nil
	}
	svc.saveLive2DWindowRect = func(x, y int) error {
		raw := loadLive2DWindowState(agentDir)
		live2dWinMu.Lock()
		w := live2dWin
		live2dWinMu.Unlock()
		if w != nil {
			if width, height := w.Size(); width > 0 && height > 0 {
				raw.Width, raw.Height = clampLive2DWindowSize(width, height)
			}
		}
		raw.X, raw.Y = clampLive2DWindowRect(x, y, raw.Width, raw.Height, live2dAreas())
		if w != nil {
			if curX, curY := w.Position(); curX != raw.X || curY != raw.Y {
				w.SetPosition(raw.X, raw.Y)
			}
		}
		_ = saveLive2DWindowState(agentDir, raw)
		emitLive2DWindow(w != nil)
		return nil
	}
	svc.resetLive2DWindowPos = func() error {
		raw := loadLive2DWindowState(agentDir)
		raw.X, raw.Y = defaultLive2DWindowRect(raw.Width, raw.Height, live2dAreas())
		live2dWinMu.Lock()
		w := live2dWin
		live2dWinMu.Unlock()
		if w != nil {
			w.SetPosition(raw.X, raw.Y)
		}
		_ = saveLive2DWindowState(agentDir, raw)
		emitLive2DWindow(w != nil)
		return nil
	}

	ws := loadWindowState(agentDir)
	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     sceneTitle(LoadScene(agentDir).Current),
		Width:     ws.Width,
		Height:    ws.Height,
		Frameless: true,
		// 面板按全屏 1920×1080 基准等比缩放；禁止拖边改窗口大小，仍可贴顶最大化。
		// 仅记录位置/最大化后的尺寸，不再提供自由拖动改尺寸。
		DisableResize:    true,
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGBA(0, 0, 0, 0),
		// 按住说话要用麦克风：直接允许，不弹 WebView2 的权限条。
		Permissions: map[application.PermissionType]application.Permission{
			application.PermissionMicrophone: application.PermissionAllow,
		},
		URL: "/?mode=agent&slug=" + url.QueryEscape(agent.Slug) + "&name=" + url.QueryEscape(agent.Name) + startPageQuery(),
	})

	// 位置只在上次真的记过时才恢复，否则交给系统摆放。
	if ws.X != 0 || ws.Y != 0 {
		win.SetPosition(ws.X, ws.Y)
	}

	// resize / move 事件很密，抖一下再写盘；关窗时再补一次，防止最后一步没等到计时器。
	var windowSaveTimer *time.Timer
	saveWindowRect := func() {
		if win == nil {
			return
		}
		// 最大化/全屏时系统尺寸覆盖整屏，不是用户选择的窗口大小；保留上一次
		// 非全屏尺寸，窗口化与应用重启才能回到标准或用户上次选择。
		if win.IsMaximised() || win.IsFullscreen() {
			return
		}
		w, h := win.Size()
		x, y := win.Position()
		_ = saveWindowState(agentDir, windowState{Width: w, Height: h, X: x, Y: y})
	}
	scheduleWindowSave := func() {
		if windowSaveTimer != nil {
			windowSaveTimer.Stop()
		}
		windowSaveTimer = time.AfterFunc(600*time.Millisecond, saveWindowRect)
	}
	win.OnWindowEvent(events.Common.WindowDidResize, func(*application.WindowEvent) { scheduleWindowSave() })
	win.OnWindowEvent(events.Common.WindowDidMove, func(*application.WindowEvent) { scheduleWindowSave() })

	// 改场景后标题立刻跟着变；BAB 是产品名，其余场景显示场景名。
	svc.setTitle = func(t string) { win.SetTitle(t) }

	// hideToTray is wired after the tray exists; the closing hook only needs
	// the indirection so it can also refresh the tray tooltip.
	var hideToTray func()
	// 面板关到托盘走 Hide()。WebView2 在隐藏窗上会停止合成，重新 Show 只回来一个空框
	// （只剩页面背景）；因此记录“曾隐藏”，下次显示时 Reload 一次重建页面。
	var panelHidden atomic.Bool
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if quitting.Load() {
			return
		}
		e.Cancel()
		// 隐藏/收托盘前先记下当前窗口框，免得这 600ms 的防抖还没触发。
		if windowSaveTimer != nil {
			windowSaveTimer.Stop()
		}
		saveWindowRect()
		if hideToTray != nil {
			hideToTray()
		} else {
			panelHidden.Store(true)
			win.Hide()
		}
	})

	svc.quit = func() {
		if quitting.CompareAndSwap(false, true) {
			// Record the shutdown moment for "距离上一次关闭BAB已经…", and mark
			// the user away: the next session is what brings them back.
			writeShutdown(agentDir, time.Now())
			_ = svc.setPresence(PresenceAway, "quit")
			// 只有「退出控制面板」才把 BAB主页叫回来；从托盘退出是彻底退出，
			// 再弹一个BAB主页会显得程序没关干净。
			if !quitFromTray.Load() {
				// 子进程先等我们退出（--wait-pid）再建 WebView2：同一个
				// user-data 目录不允许两个活动控制器。
				launchSelectorProcess(st.Root)
			}
			app.Quit()
		}
	}

	tray := app.SystemTray.New()
	tray.SetIcon(loadAgentTrayIcon(agentDir, agent.TrayIcon))

	// 托盘是窗口的「总开关」：左键显示、右键菜单、状态两态（离线由退出写入；
	// 强制在线/离线时以当前生效状态显示，托盘手动切换不会覆盖强制选择）。
	var presenceMu sync.Mutex
	presence := loadPresence(agentDir).State
	// prevPresence remembers what the user was doing before minimising or
	// closing to the tray, so restoring brings back that state rather than a
	// blanket "online".
	prevPresence := ""
	var onlineItem, busyItem *application.MenuItem
	updateTray := func() {
		presenceMu.Lock()
		state := presence
		presenceMu.Unlock()
		tray.SetTooltip("BetterAIBridge · " + agent.Name + " · " + presenceLabelCN(state))
		if onlineItem != nil {
			_ = onlineItem.SetChecked(state == PresenceOnline)
			_ = busyItem.SetChecked(state == PresenceBusy)
		}
	}
	// setPresence goes through the shared AppService path so the file, the
	// [状态] event and the tray hook all see the same write.
	setPresence := func(state, source string, show bool) {
		_ = svc.setPresence(state, source)
		if show {
			wasHidden := panelHidden.Swap(false)
			win.Show().Focus()
			if wasHidden {
				debugLog(st, "panel: hidden->visible reload")
				win.Reload()
			}
		}
	}
	rememberPrev := func() {
		presenceMu.Lock()
		if presence != PresenceBusy {
			prevPresence = presence
		}
		presenceMu.Unlock()
	}
	restorePrev := func() string {
		presenceMu.Lock()
		state := prevPresence
		prevPresence = ""
		presenceMu.Unlock()
		if state == "" {
			return PresenceOnline
		}
		return state
	}
	showPanel := func() {
		setPresence(restorePrev(), "show", true)
		// 每次面板真正被打开都问一次时间感：沉默够久就补一条事件，
		// 同一次沉默只补一次（由 time_sense.json 记录）。
		kernel.NotePanelOpen(time.Now())
	}
	hideToTray = func() {
		rememberPrev()
		setPresence(PresenceBusy, "hide", false)
		panelHidden.Store(true)
		win.Hide()
	}
	// 最小化 = 忙碌；从最小化还原 = 回到最小化前的状态。
	win.OnWindowEvent(events.Common.WindowMinimise, func(*application.WindowEvent) {
		if quitting.Load() {
			return
		}
		rememberPrev()
		setPresence(PresenceBusy, "minimise", false)
	})
	restoreWindow := func() {
		if quitting.Load() {
			return
		}
		presenceMu.Lock()
		hasPrev := prevPresence != ""
		presenceMu.Unlock()
		if hasPrev {
			setPresence(restorePrev(), "restore", true)
			kernel.NotePanelOpen(time.Now())
			return
		}
		win.Show().Focus()
		kernel.NotePanelOpen(time.Now())
	}
	win.OnWindowEvent(events.Common.WindowRestore, func(*application.WindowEvent) { restoreWindow() })
	win.OnWindowEvent(events.Common.WindowUnMinimise, func(*application.WindowEvent) { restoreWindow() })

	menu := app.NewMenu()
	menu.AddSectionHeader(agent.Name)
	if port := kernel.Port(); port > 0 {
		model := kernel.ConfigView().Model
		menu.AddSectionHeader(fmt.Sprintf("内核 %d · %s", port, model))
	}
	menu.Add("详情").OnClick(func(*application.Context) {
		if svc.openDetail != nil {
			_ = svc.openDetail(slug)
		}
	})
	menu.Add("打开控制面板").OnClick(func(*application.Context) { showPanel() })
	menu.AddSeparator()
	status := menu.AddSubmenu("状态")
	onlineItem = status.AddRadio("在线", true)
	busyItem = status.AddRadio("忙碌", false)
	// Tray radios are user-initiated (source "tray"). Only clear the pending
	// restore target when the switch really happened; a forced mode rejects the
	// click and setPresence resyncs the menu to the pinned state.
	trayPresence := func(state string) {
		if err := svc.setPresence(state, "tray"); err != nil {
			updateTray()
			return
		}
		presenceMu.Lock()
		prevPresence = ""
		presenceMu.Unlock()
	}
	onlineItem.OnClick(func(*application.Context) {
		trayPresence(PresenceOnline)
	})
	busyItem.OnClick(func(*application.Context) {
		trayPresence(PresenceBusy)
	})
	menu.AddSeparator()
	menu.Add("打开数据目录").OnClick(func(*application.Context) {
		_ = exec.Command("explorer.exe", st.AgentDir(agent.Slug)).Start()
	})
	menu.Add("删除「" + agent.Name + "」").OnClick(func(*application.Context) {
		q := app.Dialog.Question().
			SetTitle("删除智能体").
			SetMessage("删除「" + agent.Name + "」？\n文件会移到回收站，数据不再出现在 BAB 里。")
		cancel := q.AddButton("取消").SetAsCancel()
		del := q.AddButton("删除")
		del.OnClick(func() {
			deleteOnExit.Store(true)
			quitFromTray.Store(true)
			svc.quit()
		})
		q.SetDefaultButton(cancel)
		q.Show()
	})
	menu.AddSeparator()
	menu.Add("退出「" + agent.Name + "」").OnClick(func(*application.Context) {
		quitFromTray.Store(true)
		svc.quit()
	})
	tray.SetMenu(menu)
	tray.AttachWindow(win)
	// 左键点图标：显示面板，并回到隐藏前的状态。
	tray.OnClick(func() { showPanel() })
	// 前端改状态时，托盘跟着变。
	svc.onPresenceChanged = func(state string) {
		presenceMu.Lock()
		presence = state
		presenceMu.Unlock()
		updateTray()
	}
	updateTray()

	// Make sure the panel is visible after the first paint; tray-attached
	// windows can otherwise come up minimized on Windows.
	go func() {
		time.Sleep(350 * time.Millisecond)
		setPresence(PresenceOnline, "show", true)
		kernel.NotePanelOpen(time.Now())
	}()

	// Heartbeat: proves the panel is alive without pretending a conversation
	// happened. touchSeen is only called by real chat turns.
	go func() {
		ticker := time.NewTicker(timeSenseHeartbeat)
		defer ticker.Stop()
		for range ticker.C {
			if quitting.Load() {
				return
			}
			touchHeartbeat(agentDir, time.Now())
		}
	}()

	// Cross-process "show" signal. The selector writes a request file; this
	// process consumes it and brings itself forward without a socket server.
	go func() {
		ticker := time.NewTicker(300 * time.Millisecond)
		defer ticker.Stop()
		for range ticker.C {
			if quitting.Load() {
				return
			}
			if st.ConsumeShow(slug) {
				showPanel()
			}
			if state, ok := st.TakeControl(slug, "presence"); ok {
				if state == PresenceOnline || state == PresenceBusy {
					trayPresence(state)
				}
			}
			if _, ok := st.TakeControl(slug, "quit"); ok {
				quitFromTray.Store(true)
				svc.quit()
				return
			}
		}
	}()

	runErr := app.Run()
	if deleteOnExit.Load() {
		st.ClearRunning(slug)
		if derr := st.DeleteAgent(slug); derr != nil {
			debugLog(st, "tray delete: %v", derr)
		}
	}
	if runErr != nil {
		return fmt.Errorf("agent %s: %w", slug, runErr)
	}
	return nil
}
