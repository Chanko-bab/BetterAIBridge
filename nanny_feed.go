package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// NannyFact 是保姆栏的一行事实。
//
// 保姆栏只负责「把启动器看得见的状态摆出来」，不生成任何情绪或小脑的句子；
// 情绪数值在详情面板里看，这里只报与运行相关的事。
type NannyFact struct {
	ID    string `json:"id"`
	Level string `json:"level"` // ok | warn | bad
	Title string `json:"title"`
	Note  string `json:"note,omitempty"`
}

type nannyFeedState struct {
	mu   sync.Mutex
	at   time.Time
	info UpdateInfo
	ok   bool
	busy bool
	last map[string]string
}

var nannyFeed = &nannyFeedState{last: map[string]string{}}

// NannyFacts 汇总启动器这一侧的事实：内核、模型、记忆、语音、模组、桥、下载、更新。
// 不调用模型；更新检查走 30 分钟缓存，缺缓存时后台补一次，不阻塞面板。
func (s *AppService) NannyFacts() []NannyFact {
	facts := []NannyFact{
		s.nannyKernelFact(),
		s.nannyModelFact(),
		s.nannyMemoryFact(),
		s.nannyVoiceFact(),
		s.nannyModuleFact(),
		s.nannyBridgeFact(),
		s.nannyPackFact(),
		s.nannyUpdateFact(),
	}
	s.writeNannyFeed(facts)
	return facts
}

func (s *AppService) nannyKernelFact() NannyFact {
	rt := s.RuntimeInfo()
	if s.kernel == nil || rt.KernelPort == 0 {
		return NannyFact{ID: "kernel", Level: "bad", Title: "内核没起来", Note: "面板进程在，内核端口还没分配。"}
	}
	note := fmt.Sprintf("端口 %d", rt.KernelPort)
	if rt.KernelModel != "" {
		note += " · " + rt.KernelModel
	}
	if !rt.KernelHasKey {
		return NannyFact{ID: "kernel", Level: "warn", Title: "内核在线，但没有 Key", Note: note}
	}
	return NannyFact{ID: "kernel", Level: "ok", Title: "内核在线", Note: note}
}

func (s *AppService) nannyModelFact() NannyFact {
	cfg, err := s.GetLLMConfig()
	if err != nil {
		return NannyFact{ID: "model", Level: "bad", Title: "模型配置读不出来", Note: err.Error()}
	}
	if !cfg.HasKey {
		return NannyFact{ID: "model", Level: "warn", Title: "模型还没 Key", Note: cfg.Model + " · " + shortURL(cfg.BaseURL)}
	}
	if strings.TrimSpace(cfg.Model) == "" || strings.TrimSpace(cfg.BaseURL) == "" {
		return NannyFact{ID: "model", Level: "warn", Title: "模型没配全", Note: "Base URL 或模型名空着。"}
	}
	return NannyFact{ID: "model", Level: "ok", Title: "模型已配置", Note: cfg.Model + " · " + shortURL(cfg.BaseURL)}
}

func (s *AppService) nannyMemoryFact() NannyFact {
	stats := s.MemoryStats()
	if started, _ := stats["started"].(bool); !started {
		return NannyFact{ID: "memory", Level: "ok", Title: "还没有记忆", Note: "内核起来后才会记账。"}
	}
	st, _ := stats["stats"].(MemStats)
	if st.Files == 0 {
		return NannyFact{ID: "memory", Level: "ok", Title: "还没有记忆", Note: "聊过的话会按天写进记忆。"}
	}
	note := fmt.Sprintf("%d 天 · %d 行 · %s", st.Files, st.Lines, archiveHumanBytes(st.Bytes))
	if st.NewestDay != "" {
		note += " · " + st.NewestDay
	}
	return NannyFact{ID: "memory", Level: "ok", Title: "记忆在账上", Note: note}
}

func (s *AppService) nannyVoiceFact() NannyFact {
	v := s.VoiceConfig()
	enabled, _ := v["enabled"].(bool)
	ready, _ := v["ttsReady"].(bool)
	note, _ := v["ttsNote"].(string)
	if !enabled {
		return NannyFact{ID: "voice", Level: "ok", Title: "语音关着", Note: "不会打扰。"}
	}
	if !ready {
		if note == "" {
			note = "引擎不齐，先看设置页的语音卡。"
		}
		return NannyFact{ID: "voice", Level: "warn", Title: "语音开着，但还不能读", Note: note}
	}
	return NannyFact{ID: "voice", Level: "ok", Title: "语音就绪", Note: "识别与朗读都接上了。"}
}

func (s *AppService) nannyModuleFact() NannyFact {
	mods, err := s.ListModules()
	if err != nil {
		return NannyFact{ID: "modules", Level: "bad", Title: "模组列表读不出来", Note: err.Error()}
	}
	running := 0
	for _, m := range mods {
		if m.Running {
			running++
		}
	}
	if running > 0 {
		return NannyFact{ID: "modules", Level: "ok", Title: fmt.Sprintf("%d 个模组在跑", running), Note: fmt.Sprintf("装着 %d 个", len(mods))}
	}
	return NannyFact{ID: "modules", Level: "ok", Title: "没有模组在跑", Note: "装了的一律在休息。"}
}

func (s *AppService) nannyBridgeFact() NannyFact {
	b := s.BridgeCatalog()
	issues, _ := b["issues"].([]BridgeIssue)
	mods, _ := b["modules"].([]ModuleRegistration)
	if len(issues) > 0 {
		return NannyFact{ID: "bridge", Level: "warn", Title: fmt.Sprintf("桥登记有 %d 条问题", len(issues)), Note: issues[0].Message}
	}
	if len(mods) == 0 {
		return NannyFact{ID: "bridge", Level: "ok", Title: "还没有模组声明桥", Note: "桥本体接上后这里会有登记。"}
	}
	return NannyFact{ID: "bridge", Level: "ok", Title: "桥登记正常", Note: fmt.Sprintf("%d 个模组登记", len(mods))}
}

func (s *AppService) nannyPackFact() NannyFact {
	packs := s.Packs()
	downloading, installed := 0, 0
	for _, p := range packs {
		switch p["status"] {
		case "downloading":
			downloading++
		case "installed":
			installed++
		}
	}
	if downloading > 0 {
		return NannyFact{ID: "pack", Level: "ok", Title: fmt.Sprintf("%d 个离线包在下", downloading), Note: "关掉下载器不会中断。"}
	}
	if installed > 0 {
		return NannyFact{ID: "pack", Level: "ok", Title: fmt.Sprintf("%d 个离线包已装", installed), Note: "在设置页的语音卡里用。"}
	}
	return NannyFact{ID: "pack", Level: "ok", Title: "离线包都没装", Note: "要离线朗读时再下。"}
}

func (s *AppService) nannyUpdateFact() NannyFact {
	nannyFeed.mu.Lock()
	info, ok, busy := nannyFeed.info, nannyFeed.ok, nannyFeed.busy
	checked := nannyFeed.at
	nannyFeed.mu.Unlock()

	if !ok && !busy && time.Since(checked) > 30*time.Minute {
		nannyFeed.mu.Lock()
		nannyFeed.busy = true
		nannyFeed.at = time.Now()
		nannyFeed.mu.Unlock()
		go func() {
			info, err := CheckUpdate()
			nannyFeed.mu.Lock()
			defer nannyFeed.mu.Unlock()
			nannyFeed.busy = false
			if err == nil {
				nannyFeed.info = info
				nannyFeed.ok = true
			}
		}()
		return NannyFact{ID: "update", Level: "ok", Title: "在查新版本", Note: "查完会自己更新这行。"}
	}
	if !ok {
		return NannyFact{ID: "update", Level: "ok", Title: "版本没查过", Note: "点「关于」里的检查更新也行。"}
	}
	if info.Available {
		return NannyFact{ID: "update", Level: "warn", Title: "有新版本 " + info.Latest, Note: "当前 " + info.Current + " · 在「关于」里更新。"}
	}
	return NannyFact{ID: "update", Level: "ok", Title: "已是最新版本", Note: info.Current}
}

// writeNannyFeed 把「发生变化」的事实追加到 <数据根>/state/nanny_feed.jsonl。
// 保姆被唤起时读这份日志；面板每 5 秒调一次 NannyFacts 也不会刷屏。
func (s *AppService) writeNannyFeed(facts []NannyFact) {
	dir := filepath.Join(s.store.Root, "state")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	path := filepath.Join(dir, "nanny_feed.jsonl")

	nannyFeed.mu.Lock()
	changed := make([]NannyFact, 0, len(facts))
	for _, f := range facts {
		sig := f.Level + "|" + f.Title + "|" + f.Note
		if nannyFeed.last[f.ID] == sig {
			continue
		}
		nannyFeed.last[f.ID] = sig
		changed = append(changed, f)
	}
	nannyFeed.mu.Unlock()
	if len(changed) == 0 {
		return
	}

	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	now := time.Now().Format("2006-01-02 15:04:05")
	for _, c := range changed {
		fmt.Fprintf(f, "{\"at\":%q,\"id\":%q,\"level\":%q,\"text\":%q}\n", now, c.ID, c.Level, c.Title)
	}
}

func shortURL(raw string) string {
	u := strings.TrimSpace(raw)
	u = strings.TrimPrefix(u, "https://")
	u = strings.TrimPrefix(u, "http://")
	u = strings.TrimSuffix(u, "/")
	if len(u) > 42 {
		u = u[:42] + "…"
	}
	return u
}
