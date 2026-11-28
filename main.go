package main

import (
	"context"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"log"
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

//go:embed assets/tray.png
var trayIcon []byte

func main() {
	var (
		dataRoot = flag.String("data", "", "data root (default: %LOCALAPPDATA%\\BetterAIBridgeNext)")
		agent    = flag.String("agent", "", "run the control panel for one agent slug")
		selector = flag.Bool("selector", true, "open the agent selector")
		demo     = flag.Bool("demo", false, "seed three demo agents if the index is empty")
		migrate  = flag.String("migrate-emotion", "", "migrate one agent dir's old act1000 emotion state")
		printPrm = flag.String("print-prompt", "", "print the assembled system prompt for one agent slug and exit")
		migMem   = flag.String("migrate-memory", "", "merge an old memory tree into one agent slug (needs --from)")
		fromDir  = flag.String("from", "", "old entity directory that contains memory/ (used by --migrate-memory)")
		applyMem = flag.Bool("apply", false, "write during --migrate-memory; without it the run is a dry run")
		migBrain = flag.String("migrate-brain", "", "copy the six old flybrain modulators into one agent slug (needs --from)")
		digest   = flag.String("digest-memory", "", "run one small-brain digest for one agent slug and exit")
		hubStats = flag.String("hub-stats", "", "print the hub event counts for one agent slug and exit")
		hubDays  = flag.Int("days", 7, "how many days --hub-stats looks back")
	)
	flag.Parse()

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
	if err := runSelector(st); err != nil {
		log.Fatal(err)
	}
}

func newApplication(svc *AppService) *application.App {
	windows := application.WindowsOptions{
		DisableQuitOnLastWindowClosed: true,
	}
	// Dev-only WebView2 CDP hook: BAB_CDP_PORT=9222 exposes the page for UI smoke tests.
	// It is opt-in so a normal build never opens a debugging port.
	if port := os.Getenv("BAB_CDP_PORT"); port != "" {
		windows.AdditionalBrowserArgs = []string{"--remote-debugging-port=" + port}
	}
	return application.New(application.Options{
		Name:        "BetterAIBridge",
		Description: "BetterAIBridge next launcher",
		Services: []application.Service{
			application.NewService(svc),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		// The selector owns short-lived sibling windows (create/detail).
		// Closing one of them must not terminate the selector process.
		Windows: windows,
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

func runSelector(st *Store) error {
	debugLog(st, "selector: start pid=%d", os.Getpid())
	writeSelectorPID(st.Root)
	defer removeSelectorPID(st.Root)
	svc := &AppService{store: st, mode: "selector"}
	app := newApplication(svc)
	svc.quit = app.Quit
	// The picker is a launcher, not a hub: once an agent is picked it steps
	// aside. The short delay lets the agent window come up first so the screen
	// never sits empty between the two processes.
	svc.onLaunched = func() {
		time.AfterFunc(500*time.Millisecond, func() {
			debugLog(st, "selector: agent picked, closing picker")
			app.Quit()
		})
	}

	var createWin *application.WebviewWindow
	svc.openCreate = func() error {
		debugLog(st, "openCreate: enter existing=%v", createWin != nil)
		if createWin != nil {
			createWin.Show().Focus()
			return nil
		}
		w := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:            "新建智能体",
			Width:            720,
			Height:           660,
			MinWidth:         620,
			MinHeight:        560,
			Frameless:        true,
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
	svc.pickArchive = func() (string, error) {
		return app.Dialog.OpenFile().
			AddFilter("BAB 智能体存档", "*.zip").
			SetTitle("选择智能体存档").
			PromptForSingleSelection()
	}

	var detailWin *application.WebviewWindow
	svc.openDetail = func(slug string) error {
		slug = strings.TrimSpace(slug)
		if slug == "" {
			return fmt.Errorf("slug 为空")
		}
		if _, err := st.Get(slug); err != nil {
			return err
		}
		if detailWin != nil {
			old := detailWin
			detailWin = nil
			old.Close()
		}
		w := app.Window.NewWithOptions(application.WebviewWindowOptions{
			Title:            "智能体详情",
			Width:            480,
			Height:           420,
			MinWidth:         420,
			MinHeight:        360,
			Frameless:        true,
			BackgroundType:   application.BackgroundTypeTransparent,
			BackgroundColour: application.NewRGBA(0, 0, 0, 0),
			URL:              "/?mode=detail&slug=" + url.QueryEscape(slug),
		})
		detailWin = w
		w.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
			debugLog(st, "detail window: closing hook")
			detailWin = nil
		})
		return nil
	}
	svc.closeDetail = func() error {
		if detailWin != nil {
			w := detailWin
			detailWin = nil
			w.Close()
		}
		return nil
	}

	selectorWin := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "BetterAIBridge",
		Width:            760,
		Height:           560,
		MinWidth:         620,
		MinHeight:        460,
		Frameless:        true,
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGBA(0, 0, 0, 0),
		URL:              "/?mode=selector",
	})
	selectorWin.RegisterHook(events.Common.WindowClosing, func(*application.WindowEvent) {
		// Closing the selector is the user's "I'm done" action, even though
		// sibling windows disable the global last-window auto quit.
		debugLog(st, "selector window: closing hook")
		app.Quit()
	})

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

	kernel, err := NewKernel(st, slug)
	if err != nil {
		return fmt.Errorf("初始化内核: %w", err)
	}
	if err := kernel.Start(); err != nil {
		return fmt.Errorf("启动内核: %w", err)
	}
	defer kernel.Stop()

	var quitting atomic.Bool
	agentDir := st.AgentDir(slug)
	// A fresh process means the user just opened this panel: online. The hide
	// hook below flips it to busy when the window goes to the tray.
	_ = savePresence(agentDir, PresenceOnline, "boot", time.Now())

	svc := &AppService{store: st, mode: "agent", slug: slug, kernel: kernel}
	app := newApplication(svc)
	svc.pickModule = func() (string, error) {
		return app.Dialog.OpenFile().
			AddFilter("BAB 模组", "*.pbab;*.zip").
			SetTitle("选择模组包").
			PromptForSingleSelection()
	}

	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "BetterAIBridge · " + agent.Name,
		Width:            1180,
		Height:           780,
		MinWidth:         900,
		MinHeight:        620,
		Frameless:        true,
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGBA(0, 0, 0, 0),
		URL:              "/?mode=agent&slug=" + url.QueryEscape(agent.Slug) + "&name=" + url.QueryEscape(agent.Name) + startPageQuery(),
	})

	// hideToTray is wired after the tray exists; the closing hook only needs
	// the indirection so it can also refresh the tray tooltip.
	var hideToTray func()
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if quitting.Load() {
			return
		}
		e.Cancel()
		if hideToTray != nil {
			hideToTray()
		} else {
			win.Hide()
		}
	})

	svc.quit = func() {
		if quitting.CompareAndSwap(false, true) {
			// Record the shutdown moment for "距离上一次关闭启动器已经…", and mark
			// the user away: the next session is what brings them back.
			writeShutdown(agentDir, time.Now())
			_ = savePresence(agentDir, PresenceAway, "quit", time.Now())
			// Closing the panel should bring the picker back, so the user is
			// not left with an empty desktop and a stray tray icon.
			launchSelectorProcess(st.Root)
			app.Quit()
		}
	}

	tray := app.SystemTray.New()
	tray.SetIcon(trayIcon)

	// 保姆窗口：一个常驻的小面板，只报启动器看得见的事实。
	var nannyWin *application.WebviewWindow
	showNanny := func() {
		if nannyWin == nil {
			w := app.Window.NewWithOptions(application.WebviewWindowOptions{
				Title:            "保姆 · " + agent.Name,
				Width:            560,
				Height:           620,
				MinWidth:         420,
				MinHeight:        420,
				Frameless:        true,
				BackgroundType:   application.BackgroundTypeTransparent,
				BackgroundColour: application.NewRGBA(0, 0, 0, 0),
				URL:              "/?mode=nanny&slug=" + url.QueryEscape(agent.Slug) + "&name=" + url.QueryEscape(agent.Name),
			})
			w.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
				if quitting.Load() {
					return
				}
				e.Cancel()
				w.Hide()
			})
			nannyWin = w
		}
		nannyWin.Show().Focus()
	}
	svc.onNannyWindow = showNanny

	// 托盘是窗口的「总开关」：左键显示、右键菜单、状态三态、保姆、数据目录。
	var presenceMu sync.Mutex
	presence := PresenceOnline
	var onlineItem, busyItem, awayItem *application.MenuItem
	updateTray := func() {
		presenceMu.Lock()
		state := presence
		presenceMu.Unlock()
		tray.SetTooltip("BetterAIBridge · " + agent.Name + " · " + presenceLabelCN(state))
		if onlineItem != nil {
			_ = onlineItem.SetChecked(state == PresenceOnline)
			_ = busyItem.SetChecked(state == PresenceBusy)
			_ = awayItem.SetChecked(state == PresenceAway)
		}
	}
	setPresence := func(state, source string, show bool) {
		_ = savePresence(agentDir, state, source, time.Now())
		presenceMu.Lock()
		presence = state
		presenceMu.Unlock()
		updateTray()
		if show {
			win.Show().Focus()
		}
	}
	hideToTray = func() {
		setPresence(PresenceBusy, "hide", false)
		win.Hide()
	}

	menu := app.NewMenu()
	menu.AddSectionHeader(agent.Name)
	if port := kernel.Port(); port > 0 {
		model := kernel.ConfigView().Model
		menu.AddSectionHeader(fmt.Sprintf("内核 %d · %s", port, model))
	}
	menu.Add("打开控制面板").OnClick(func(*application.Context) {
		setPresence(PresenceOnline, "tray", true)
	})
	menu.Add("保姆").OnClick(func(*application.Context) { showNanny() })
	menu.AddSeparator()
	status := menu.AddSubmenu("状态")
	onlineItem = status.AddRadio("在线", true)
	busyItem = status.AddRadio("忙碌", false)
	awayItem = status.AddRadio("离开", false)
	onlineItem.OnClick(func(*application.Context) { setPresence(PresenceOnline, "tray", false) })
	busyItem.OnClick(func(*application.Context) { setPresence(PresenceBusy, "tray", false) })
	awayItem.OnClick(func(*application.Context) { setPresence(PresenceAway, "tray", false) })
	menu.AddSeparator()
	menu.Add("打开数据目录").OnClick(func(*application.Context) {
		_ = exec.Command("explorer.exe", st.AgentDir(agent.Slug)).Start()
	})
	menu.AddSeparator()
	menu.Add("退出「" + agent.Name + "」").OnClick(func(*application.Context) {
		svc.quit()
	})
	tray.SetMenu(menu)
	tray.AttachWindow(win)
	// 左键点图标：显示面板并回到「在线」。
	tray.OnClick(func() { setPresence(PresenceOnline, "tray", true) })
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
				_ = savePresence(agentDir, PresenceOnline, "show", time.Now())
				win.Show().Focus()
			}
		}
	}()

	if err := app.Run(); err != nil {
		return fmt.Errorf("agent %s: %w", slug, err)
	}
	return nil
}
