package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Proactive speech: nobody is talking, and something inside her is still
// moving — an emotion crossed a band, an unfinished thought, a drive. She may
// open her mouth once. This is not a notification system and there is no daily
// quota: the brakes are the eight-minute global gap, per-source cooldowns, a
// few deterministic silences (typing, recording, unfocused), a probability of
// swallowing the line, and the "two to four unanswered lines and she stops"
// rule. The user's presence is a soft hint and is never a gate here.
const (
	proactiveTick      = 30 * time.Second
	proactiveTimeout   = 60 * time.Second
	proactiveGap       = 8 * time.Minute
	proactiveIdle      = 25 * time.Minute
	proactivePresence  = 10 * time.Minute
	proactiveTurnUrge  = 0.75
	proactiveInterrupt = 30 * time.Minute
	proactiveSilentMax = 3
	proactiveDecline   = "。"

	proactiveSourceEmotion    = "emotion"
	proactiveSourceUnresolved = "unresolved"
)

// ProactiveConfig is hand-editable at entity/config/proactive.json. It ships
// off and dry: the first day only records what she would have said.
type ProactiveConfig struct {
	Enabled        bool    `json:"enabled"`
	DryRun         bool    `json:"dry_run"`
	MinOnline      float64 `json:"min_online"` // base urge threshold, same for every state
	MinAway        float64 `json:"min_away"`   // legacy, kept for config compatibility; no longer used as a state threshold
	GapSec         int     `json:"gap_sec"`
	IdleSec        int     `json:"idle_sec"`
	MaxConsecutive int     `json:"max_consecutive"` // 0 = random 2..4
}

func defaultProactiveConfig() ProactiveConfig {
	return ProactiveConfig{
		Enabled:   false,
		DryRun:    true,
		MinOnline: 0.55,
		MinAway:   0.75,
		GapSec:    int(proactiveGap / time.Second),
		IdleSec:   int(proactiveIdle / time.Second),
	}
}

func loadProactiveConfig(agentDir string) ProactiveConfig {
	cfg := defaultProactiveConfig()
	raw, err := os.ReadFile(filepath.Join(agentDir, "entity", "config", "proactive.json"))
	if err != nil {
		return cfg
	}
	var loaded ProactiveConfig
	if json.Unmarshal(raw, &loaded) == nil {
		if loaded.MinOnline > 0 {
			cfg.MinOnline = loaded.MinOnline
		}
		if loaded.MinAway > 0 {
			cfg.MinAway = loaded.MinAway
		}
		if loaded.GapSec > 0 {
			cfg.GapSec = loaded.GapSec
		}
		if loaded.IdleSec > 0 {
			cfg.IdleSec = loaded.IdleSec
		}
		cfg.Enabled = loaded.Enabled
		cfg.DryRun = loaded.DryRun
		cfg.MaxConsecutive = loaded.MaxConsecutive
	}
	return cfg
}

// proactiveState is persisted so silence survives a restart: a swallowed line
// must not be forgotten just because the app was closed.
type proactiveState struct {
	LastTS          int64            `json:"last_ts"`
	LastSource      string           `json:"last_source"`
	PendingUrge     float64          `json:"pending_urge"`
	SilentCount     int              `json:"silent_count"`
	Consecutive     int              `json:"consecutive"`
	StreakLimit     int              `json:"streak_limit"`
	LastInterruptTS int64            `json:"last_interrupt_ts"`
	LastUserTS      int64            `json:"last_user_ts"`
	AwayNoticeTS    int64            `json:"away_notice_ts"`
	LastBySource    map[string]int64 `json:"last_by_source,omitempty"`
}

func proactiveStatePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "proactive.json")
}

func loadProactiveState(agentDir string) proactiveState {
	var st proactiveState
	raw, err := os.ReadFile(proactiveStatePath(agentDir))
	if err == nil {
		_ = json.Unmarshal(raw, &st)
	}
	if st.LastBySource == nil {
		st.LastBySource = map[string]int64{}
	}
	return st
}

func saveProactiveState(agentDir string, st proactiveState) {
	raw, err := json.Marshal(st)
	if err != nil {
		return
	}
	path := proactiveStatePath(agentDir)
	_ = os.MkdirAll(filepath.Dir(path), 0o755)
	_ = writeFileAtomic(path, raw, 0o644)
}

// proactiveSignals is everything the decision needs. It is a plain struct so
// the whole rule set can be tested without a kernel, a model or a file.
type proactiveSignals struct {
	Now         time.Time
	Trigger     string // turn / presence / idle
	Urge        float64
	Source      string
	HasKey      bool
	KeyInvalid  bool    // 最近一次请求被 401/403 拒绝（持久化的 Key 失效）
	Hide        float64 // fear 带来的"不想开口"
	Interrupted bool
	Typing      bool
	Recording   bool
	Focused     bool
	Replying    bool
	Speaking    bool
	Rand        float64 // 0..1，测试里注入
}

// decideProactive is pure. speak=true 时才调用模型；reason 只用于日志。
func decideProactive(cfg ProactiveConfig, st proactiveState, s proactiveSignals) (bool, string) {
	if !cfg.Enabled {
		return false, "disabled"
	}
	if cfg.DryRun {
		return false, "dry-run"
	}
	if !s.HasKey {
		return false, "no-key"
	}
	if s.KeyInvalid {
		return false, "key-invalid"
	}
	threshold := cfg.MinOnline
	urge := s.Urge
	if st.PendingUrge > urge {
		urge = st.PendingUrge
	}
	if urge < threshold {
		return false, "urge-low"
	}
	if st.StreakLimit > 0 && st.Consecutive >= st.StreakLimit {
		return false, "streak-cap"
	}
	now := s.Now
	if st.LastTS > 0 && now.Sub(time.Unix(st.LastTS, 0)) < time.Duration(cfg.GapSec)*time.Second {
		return false, "gap"
	}
	if st.LastInterruptTS > 0 && now.Sub(time.Unix(st.LastInterruptTS, 0)) < proactiveInterrupt {
		return false, "interrupted"
	}
	if st.SilentCount >= proactiveSilentMax {
		return false, "silent-cap"
	}
	switch s.Trigger {
	case "turn":
		if urge < proactiveTurnUrge {
			return false, "turn-urge-low"
		}
	case "presence":
		if st.LastUserTS > 0 && now.Sub(time.Unix(st.LastUserTS, 0)) < proactivePresence {
			return false, "presence-gap"
		}
	default:
		if st.LastUserTS > 0 && now.Sub(time.Unix(st.LastUserTS, 0)) < time.Duration(cfg.IdleSec)*time.Second {
			return false, "idle"
		}
	}
	if s.Typing || s.Recording || !s.Focused || s.Replying || s.Speaking {
		return false, "silent-gate"
	}
	// Probability of swallowing the line. Fear pushes it down: the more
	// afraid she is, the less likely she speaks up.
	p := 0.55 - urge*0.5 + (s.Hide-1)*0.4
	if p < 0.15 {
		p = 0.15
	}
	if p > 0.75 {
		p = 0.75
	}
	if s.Rand < p {
		return false, "probability"
	}
	return true, s.Source
}

// urgeForTurn turns signals into one number. 情绪跨档 > 未解决的情绪 > 驱动。
func proactiveUrge(rises []emotionBandRise, bands map[string]int, snap DriveSnapshot, driveSource string, driveUrge float64) (float64, string) {
	best := 0.0
	source := ""
	if len(rises) > 0 {
		u := 0.6 + 0.15*float64(len(rises)-1)
		if u > 0.9 {
			u = 0.9
		}
		if u > best {
			best = u
			source = proactiveSourceEmotion + ":" + rises[len(rises)-1].Key
		}
	}
	for _, key := range []string{"confusion", "shame", "guilt"} {
		if band := bands[key]; band > 0 {
			u := 0.55 + 0.1*float64(band-1)
			if u > 0.8 {
				u = 0.8
			}
			if u > best {
				best = u
				source = proactiveSourceUnresolved + ":" + key
			}
		}
	}
	if driveUrge > best {
		best = driveUrge
		source = driveSource
	}
	return best, source
}

// proactiveLoop runs on a slow ticker. A missed window just means she says
// nothing this time; failures are silent and never reach the chat page.
func (k *Kernel) proactiveLoop() {
	ticker := time.NewTicker(proactiveTick)
	defer ticker.Stop()
	for range ticker.C {
		k.tryProactive("idle")
	}
}

func (k *Kernel) tryProactive(trigger string) {
	now := time.Now()
	cfg := loadProactiveConfig(k.agentDir)
	st := loadProactiveState(k.agentDir)
	// Only used for AwayNoticeTS (the nanny away fact) after a line is spoken;
	// it is never an input to decideProactive or the drives.
	presence := loadPresence(k.agentDir)
	lastSeen := lastSeenAt(k.agentDir)

	emo, sub := k.emotion.DriveInputs(now)
	snap := k.drives.Snapshot(now, emo, sub, lastSeen)
	driveUrge := 0.0
	driveSource := ""
	for _, v := range snap.Values {
		if v.Urgency > driveUrge {
			driveUrge = v.Urgency
			driveSource = v.ID
		}
	}
	rises := k.emotion.TakeBandRises()
	urge, source := proactiveUrge(rises, k.emotion.BandSnapshot(), snap, driveSource, driveUrge)

	cfgSnapshot, system, live := k.snapshotForProactive(now)
	hasKey := strings.TrimSpace(cfgSnapshot.APIKey) != ""
	// Key 被接口判失效时不再主动开口：不消耗请求，也不让「失败」变成一句
	// 主动发言；提示只在保姆栏。保存/重载配置或某次调用成功后状态会清掉。
	keyInvalid := hasKey && k.KeyProblem().Kind == keyProblemInvalid
	act := k.activitySnapshot()

	sig := proactiveSignals{
		Now: now, Trigger: trigger, Urge: urge, Source: source,
		HasKey: hasKey, KeyInvalid: keyInvalid, Hide: 1 + math.Max(0, emo["fear"]-0.35)*0.9,
		Interrupted: now.Sub(time.Unix(st.LastInterruptTS, 0)) < proactiveInterrupt && st.LastInterruptTS > 0,
		Typing:      act["typing"],
		Recording:   act["recording"],
		Focused:     !act["unfocused"],
		Replying:    act["replying"],
		Speaking:    act["speaking"],
		Rand:        rand.Float64(),
	}
	speak, reason := decideProactive(cfg, st, sig)
	if !speak {
		if reason == "probability" || reason == "silent-cap" {
			k.noteProactiveSilence(urge)
		}
		if cfg.DryRun || !cfg.Enabled {
			k.noteProactiveWouldHave(urge, source, reason, cfg.DryRun)
		}
		return
	}

	// 情绪与未解决没有可冷却的驱动；驱动的满足在说出口之后记。
	text, err := k.generateProactive(cfgSnapshot, system, live, urge, source)
	if err != nil || text == "" || text == proactiveDecline {
		return
	}
	if len([]rune(text)) > 60 {
		text = string([]rune(text)[:60])
	}
	if p := k.drives.Snapshot(now, emo, sub, lastSeen); p.CurrentID != "" {
		k.drives.Satisfy(p.CurrentID, now)
	}
	st = loadProactiveState(k.agentDir)
	if st.StreakLimit == 0 {
		st.StreakLimit = 2 + rand.Intn(3) // 2..4
	}
	st.Consecutive++
	st.LastTS = now.Unix()
	st.LastSource = source
	st.PendingUrge = 0
	st.SilentCount = 0
	if presence.State == PresenceAway {
		st.AwayNoticeTS = now.Unix()
	}
	if st.LastBySource == nil {
		st.LastBySource = map[string]int64{}
	}
	st.LastBySource[source] = now.Unix()
	saveProactiveState(k.agentDir, st)
	k.appendProactive(text)
}

// generateProactive asks for one short line. It never explains itself. The
// model sees the resident system, the information-hub active context and the
// "nobody is talking" instruction; user-side chat history (k.history /
// chat.jsonl) is never sent as messages.
func (k *Kernel) generateProactive(cfg KernelConfig, system, live string, urge float64, source string) (string, error) {
	line := fmt.Sprintf("我心里动了动（来自 %s）。", source)
	if strings.TrimSpace(live) != "" {
		system = strings.TrimSpace(system) + "\n\n# 你的感知\n" + strings.TrimSpace(live)
	}
	system = system + "\n\n# 现在没人在说话\n没有人刚跟你说话。" + line +
		"\n如果此刻有想说的话，就主动说一句，一到两句、二十五字以内；不想说就只回一个句号。" +
		"\n不要解释你为什么开口，不要说『我想说』。"
	ctx, cancel := context.WithTimeout(context.Background(), proactiveTimeout)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg, system, []ChatMessage{{Role: "user", Content: proactiveUserTrigger, At: time.Now().Format(time.RFC3339)}})
	if err != nil {
		return "", err
	}
	reply = strings.TrimSpace(reply)
	reply = strings.Trim(reply, "「」\"'")
	return reply, nil
}

// snapshotForProactive copies what the model call needs so the network request
// never holds the kernel lock. It reads the information-hub active context,
// never the user-side chat history.
func (k *Kernel) snapshotForProactive(now time.Time) (KernelConfig, string, string) {
	k.mu.Lock()
	cfg, persona, agent := k.config, k.system, k.agent
	k.mu.Unlock()
	live := k.liveContext(agent, now)
	return cfg, agentSystemBase(persona), live
}

// appendProactive writes the sentence like any other reply, splits it into
// segments, and queues it for the chat page.
func (k *Kernel) appendProactive(text string) {
	now := time.Now()
	segments := splitReply(text)
	if len(segments) > 2 {
		segments = segments[:2]
	}
	if len(segments) == 0 {
		return
	}
	m := ChatMessage{Role: "assistant", Content: text, Segments: segments, At: now.Format(time.RFC3339)}
	k.recordAgentOutbound(HubEvent{
		Function: FuncChat,
		Text:     text, Knowledge: KnowledgeInteroception, Importance: 2,
		Memory: MemoryWrite, Source: "proactive", Cooldown: "proactive",
	}, now)
	k.mu.Lock()
	k.history = append(k.history, m)
	if len(k.history) > 40 {
		k.history = append([]ChatMessage(nil), k.history[len(k.history)-40:]...)
	}
	k.pending = append(k.pending, m)
	k.mu.Unlock()
	k.persistMessage(m)
}

// TakeProactive drains the queue. The renderer polls this.
func (k *Kernel) TakeProactive() []ChatMessage {
	k.mu.Lock()
	defer k.mu.Unlock()
	if len(k.pending) == 0 {
		return nil
	}
	out := k.pending
	k.pending = nil
	return out
}

func (k *Kernel) noteProactiveSilence(urge float64) {
	st := loadProactiveState(k.agentDir)
	if urge > st.PendingUrge {
		st.PendingUrge = math.Min(0.95, urge+0.03)
	} else {
		st.PendingUrge = math.Min(0.95, st.PendingUrge+0.03)
	}
	st.SilentCount++
	saveProactiveState(k.agentDir, st)
}

func (k *Kernel) noteProactiveWouldHave(urge float64, source, reason string, dryRun bool) {
	if !dryRun || urge < 0.5 {
		return
	}
	now := time.Now()
	k.record(HubEvent{
		At: now.Format("2006-01-02 15:04"), Function: FuncBrain, Actor: ActorAgent,
		Text:       fmt.Sprintf("本来想说点什么：%s，强度 %.2f，原因 %s", source, urge, reason),
		Visibility: VisibilityDebug, Memory: MemorySkip, Source: "proactive-dryrun",
	})
}

// proactiveOnUser 是用户说话时的复位：连着几条没被回应的计数清掉。
func (k *Kernel) proactiveOnUser(now time.Time) {
	st := loadProactiveState(k.agentDir)
	st.Consecutive = 0
	st.StreakLimit = 0
	st.PendingUrge = 0
	st.SilentCount = 0
	st.LastUserTS = now.Unix()
	saveProactiveState(k.agentDir, st)
}

// proactiveOnInterrupt 记一次用户按停。
func (k *Kernel) proactiveOnInterrupt(now time.Time) {
	st := loadProactiveState(k.agentDir)
	st.LastInterruptTS = now.Unix()
	saveProactiveState(k.agentDir, st)
}

// --- 前端活动信号（正在输入 / 录音 / 失焦 / 回复中 / 朗读中） -------------

func (k *Kernel) SetActivity(kind string, active bool) {
	if kind == "" {
		return
	}
	k.actMu.Lock()
	if k.activity == nil {
		k.activity = map[string]bool{}
	}
	k.activity[kind] = active
	k.actMu.Unlock()
}

func (k *Kernel) activitySnapshot() map[string]bool {
	k.actMu.Lock()
	defer k.actMu.Unlock()
	out := make(map[string]bool, len(k.activity))
	for k, v := range k.activity {
		out[k] = v
	}
	return out
}
