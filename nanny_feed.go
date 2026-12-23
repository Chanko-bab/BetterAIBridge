package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// NannyFact 是保姆栏的一行。
//
// 保姆栏不是体检表：它只该出现「要用户动手的事」和「已经出问题的事」。
// 正常状态一律不进来，空栏就是正常的表达。
type NannyFact struct {
	ID    string `json:"id"`
	Level string `json:"level"` // warn | bad
	Title string `json:"title"`
	Note  string `json:"note,omitempty"`
	// sticky 表示「必须让用户看见」的常驻问题：清空保姆栏不会把它藏起来，
	// 只有根因修好（Key 保存/校验成功）才消失。不序列化给前端。
	sticky bool
}

type nannyFeedState struct {
	mu    sync.Mutex
	at    time.Time
	info  UpdateInfo
	ok    bool
	busy  bool
	last  map[string]string
	shown string
}

var nannyFeed = &nannyFeedState{last: map[string]string{}}

// nannyFactSig 是「清空」记住的东西：只认级别与标题。
// 备注里常带会变的数字（端口、行数、版本号），一旦进签名，状态没变也会被当成新事实。
func nannyFactSig(f NannyFact) string { return f.Level + "|" + f.Title }

func nannyDismissedPath(root string) string {
	return filepath.Join(root, "state", "nanny_dismissed.json")
}

func readNannyDismissed(root string) map[string]string {
	out := map[string]string{}
	raw, err := os.ReadFile(nannyDismissedPath(root))
	if err != nil {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	return out
}

func writeNannyDismissed(root string, m map[string]string) error {
	dir := filepath.Join(root, "state")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(nannyDismissedPath(root), raw, 0o644)
}

// NannyFacts 只返回 warn/bad，并跳过用户已经清空过的同一件事。
// 不调用模型；更新检查走 30 分钟缓存，缺缓存时后台补一次，不阻塞面板。
func (s *AppService) NannyFacts() []NannyFact {
	s.wireKernelKeyObserver()
	shown := s.nannyOpenFacts()
	s.publishNanny(shown)
	return shown
}

// DismissNannyFacts 把当前这些事记下来，关掉面板再打开也不会再冒。
// sticky 的常驻提示（如 API Key 未配置/失效）不记入清空列表，原样保留。
func (s *AppService) DismissNannyFacts() []NannyFact {
	all := s.nannyOpenFacts()
	m := map[string]string{}
	kept := make([]NannyFact, 0, len(all))
	for _, f := range all {
		if f.sticky {
			kept = append(kept, f)
			continue
		}
		m[f.ID] = nannyFactSig(f)
	}
	_ = writeNannyDismissed(s.store.Root, m)

	nannyFeed.mu.Lock()
	nannyFeed.shown = nannyListSig(kept)
	nannyFeed.mu.Unlock()
	if s.emitNanny != nil {
		s.emitNanny(kept)
	}
	return kept
}

// NotifyNanny 让外部事件（模组启停、保存配置、下载完成）立刻推一次。
func (s *AppService) NotifyNanny() {
	_ = s.NannyFacts()
}

// wireKernelKeyObserver 把内核的鉴权状态变化接到保姆栏推送。main.go 不感知
// 这条线：打开保姆栏（NannyFacts）或发消息（SendChat）时懒接上即可。
func (s *AppService) wireKernelKeyObserver() {
	if s.kernel == nil {
		return
	}
	s.kernel.setKeyObserver(func() { s.NotifyNanny() })
}

func (s *AppService) nannyOpenFacts() []NannyFact {
	all := []NannyFact{
		s.nannyKernelFact(),
		s.nannyModelFact(),
		s.nannyMemoryFact(),
		s.nannyVoiceFact(),
		s.nannyModuleFact(),
		s.nannyBridgeFact(),
		s.nannyPackFact(),
		s.nannyUpdateFact(),
		s.nannyAwayFact(),
	}
	// 「对方选择沉默」是可变的一次性提示：TTL 内才有，不 sticky，ID 按轮递增。
	if s.kernel != nil {
		if f, ok := s.kernel.replySilenceFact(); ok {
			all = append(all, f)
		}
		if f, ok := s.kernel.interruptFact(); ok {
			all = append(all, f)
		}
	}
	dismissed := readNannyDismissed(s.store.Root)
	out := make([]NannyFact, 0, len(all))
	for _, f := range all {
		if f.Level != "warn" && f.Level != "bad" {
			continue
		}
		if !f.sticky && dismissed[f.ID] == nannyFactSig(f) {
			continue
		}
		out = append(out, f)
	}
	return out
}

func (s *AppService) publishNanny(facts []NannyFact) {
	sign := nannyListSig(facts)
	nannyFeed.mu.Lock()
	changed := nannyFeed.shown != sign
	nannyFeed.shown = sign
	nannyFeed.mu.Unlock()
	if !changed {
		return
	}
	s.writeNannyFeed(facts)
	if s.emitNanny != nil {
		s.emitNanny(facts)
	}
}

func nannyListSig(facts []NannyFact) string {
	if len(facts) == 0 {
		return ""
	}
	parts := make([]string, 0, len(facts))
	for _, f := range facts {
		parts = append(parts, f.ID+":"+nannyFactSig(f))
	}
	return strings.Join(parts, ";")
}

func (s *AppService) nannyKernelFact() NannyFact {
	rt := s.RuntimeInfo()
	if s.kernel == nil || rt.KernelPort == 0 {
		return NannyFact{ID: "kernel", Level: "bad", Title: "内核没起来", Note: "关掉控制面板重开一次试试。"}
	}
	return NannyFact{ID: "kernel", Level: "ok", Title: "内核在线"}
}

func (s *AppService) nannyModelFact() NannyFact {
	cfg, err := s.GetLLMConfig()
	if err != nil {
		return NannyFact{ID: "model", Level: "bad", Title: "模型配置读不出来", Note: "去设置页重新填一次。"}
	}
	if !cfg.HasKey {
		// 没 Key 时智能体不会回复：只在保姆栏明确、持久地提示，直到填好 Key。
		return NannyFact{
			ID: "model", Level: "bad", Title: "API Key 未配置，智能体不会回复",
			Note: "到设置页填上 API Key 并保存；配好后这条提示会自动消失。", sticky: true,
		}
	}
	if s.kernel != nil {
		if p := s.kernel.KeyProblem(); p.Kind == keyProblemInvalid {
			note := "最近一次请求被接口以 401/403 拒绝。到设置页检查 API Key；保存或校验成功后提示会自动消失。"
			if p.Status > 0 {
				note = fmt.Sprintf("最近一次请求返回 HTTP %d。到设置页检查 API Key；保存或校验成功后提示会自动消失。", p.Status)
			}
			return NannyFact{
				ID: "model", Level: "bad", Title: "API Key 失效，智能体不会回复",
				Note: note, sticky: true,
			}
		}
	}
	if strings.TrimSpace(cfg.Model) == "" || strings.TrimSpace(cfg.BaseURL) == "" {
		return NannyFact{ID: "model", Level: "warn", Title: "模型没配全", Note: "Base URL 或模型名空着。"}
	}
	return NannyFact{ID: "model", Level: "ok", Title: "模型已配置"}
}

func (s *AppService) nannyMemoryFact() NannyFact {
	stats := s.MemoryStats()
	if started, _ := stats["started"].(bool); !started {
		return NannyFact{ID: "memory", Level: "ok", Title: "还没有记忆"}
	}
	st, _ := stats["stats"].(MemStats)
	// Files 只数非空时间线层；只有旧根层日志时 Entries > 0、Files 可能为 0，
	// 那种情况也算有记忆，不能再报「还没有记忆」。
	if st.Files == 0 && st.Entries == 0 {
		return NannyFact{ID: "memory", Level: "ok", Title: "还没有记忆"}
	}
	return NannyFact{ID: "memory", Level: "ok", Title: "记忆在账上"}
}

func (s *AppService) nannyVoiceFact() NannyFact {
	v := s.VoiceConfig()
	enabled, _ := v["enabled"].(bool)
	ready, _ := v["ttsReady"].(bool)
	if !enabled {
		return NannyFact{ID: "voice", Level: "ok", Title: "语音关着"}
	}
	if !ready {
		return NannyFact{ID: "voice", Level: "warn", Title: "语音开着，但还不能读", Note: "设置页的语音卡里选一个能用的引擎。"}
	}
	return NannyFact{ID: "voice", Level: "ok", Title: "语音就绪"}
}

func (s *AppService) nannyModuleFact() NannyFact {
	mods, err := s.ListModules()
	if err != nil {
		return NannyFact{ID: "modules", Level: "bad", Title: "模组列表读不出来", Note: "打开模组页刷新一次。"}
	}
	running := 0
	for _, m := range mods {
		if m.Running {
			running++
		}
	}
	if running > 0 {
		return NannyFact{ID: "modules", Level: "ok", Title: fmt.Sprintf("%d 个模组在跑", running)}
	}
	return NannyFact{ID: "modules", Level: "ok", Title: "没有模组在跑"}
}

func (s *AppService) nannyBridgeFact() NannyFact {
	b := s.BridgeCatalog()
	issues, _ := b["issues"].([]BridgeIssue)
	mods, _ := b["modules"].([]ModuleRegistration)
	if len(issues) > 0 {
		note := issues[0].Message
		if len(issues) > 1 {
			note = fmt.Sprintf("%s（还有 %d 条）", note, len(issues)-1)
		}
		return NannyFact{ID: "bridge", Level: "warn", Title: "桥登记有问题", Note: note}
	}
	if len(mods) == 0 {
		return NannyFact{ID: "bridge", Level: "ok", Title: "还没有模组声明桥"}
	}
	return NannyFact{ID: "bridge", Level: "ok", Title: "桥登记正常"}
}

func (s *AppService) nannyPackFact() NannyFact {
	packs := s.Packs()
	failed, downloading := 0, 0
	for _, p := range packs {
		switch p["status"] {
		case "failed":
			failed++
		case "downloading":
			downloading++
		}
	}
	if failed > 0 {
		return NannyFact{ID: "pack", Level: "warn", Title: "有离线包没下完", Note: "打开下载器点重试。"}
	}
	if downloading > 0 {
		return NannyFact{ID: "pack", Level: "ok", Title: "离线包在下"}
	}
	return NannyFact{ID: "pack", Level: "ok", Title: "离线包没装"}
}

func (s *AppService) nannyAwayFact() NannyFact {
	base := NannyFact{ID: "proactive-away", Level: "ok", Title: "没人在"}
	if s.kernel == nil {
		return base
	}
	if loadPresence(s.kernel.agentDir).State != PresenceAway {
		return base
	}
	st := loadProactiveState(s.kernel.agentDir)
	if st.AwayNoticeTS == 0 || time.Since(time.Unix(st.AwayNoticeTS, 0)) > 15*time.Minute {
		return base
	}
	return NannyFact{ID: "proactive-away", Level: "warn", Title: "对方主动找您", Note: "她刚才说了一句，等您回来看。"}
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
			nannyFeed.busy = false
			if err == nil {
				nannyFeed.info = info
				nannyFeed.ok = true
			}
			nannyFeed.mu.Unlock()
			if err == nil {
				s.NotifyNanny()
			}
		}()
		return NannyFact{ID: "update", Level: "ok", Title: "在查新版本"}
	}
	if !ok {
		return NannyFact{ID: "update", Level: "ok", Title: "版本没查过"}
	}
	if info.Available {
		return NannyFact{ID: "update", Level: "warn", Title: "有新版本", Note: "在「关于」里更新。"}
	}
	return NannyFact{ID: "update", Level: "ok", Title: "已是最新版本"}
}

// writeNannyFeed 把「发生变化」的提醒追加到 <数据根>/state/nanny_feed.jsonl。
// 保姆被唤起时读这份日志，所以它记的是用户真看见过的提醒。
func (s *AppService) writeNannyFeed(facts []NannyFact) {
	dir := filepath.Join(s.store.Root, "state")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	path := filepath.Join(dir, "nanny_feed.jsonl")

	nannyFeed.mu.Lock()
	changed := make([]NannyFact, 0, len(facts))
	for _, f := range facts {
		sig := nannyFactSig(f)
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
