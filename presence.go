package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Presence is the launcher's view of the user: online, busy or away. It is
// written by the panel (buttons, window show/hide, quit) and by the user's
// self-set rules in Settings → 状态. Presence is a soft prompt only: it never
// gates prompts, drive urgency, proactive speech or reflection. The model must
// not be able to change it.
//
// State has two layers:
//   - Base/raw states follow the automatic lifecycle (boot/show/restore=online,
//     hide/minimise=busy, quit=away) plus manual panel/tray choices while the
//     mode is "follow".
//   - State is the effective state shown to everyone. In "force_online" /
//     "force_offline" modes it is pinned regardless of automatic lifecycle
//     changes. Quit is special: the process is gone, so the stored state is
//     always away; the forced rule only applies again on the next run.
//
// Only user-initiated changes (chat-page buttons, tray radios, or changing the
// force mode in Settings) may write the objective fact sentence to the
// information hub. Automatic lifecycle changes never impersonate the user.
const (
	PresenceOnline = "online"
	PresenceBusy   = "busy"
	PresenceAway   = "away"
)

const (
	PresenceModeFollow       = "follow"
	PresenceModeForceOnline  = "force_online"
	PresenceModeForceOffline = "force_offline"
)

const (
	presenceSourcePanel    = "panel"
	presenceSourceTray     = "tray"
	presenceSourceSettings = "settings"
)

type Presence struct {
	State string `json:"state"`
	// Base is the state without the force override. It lets "跟随自动" resume
	// from the latest real lifecycle state when a forced mode is turned off.
	// Old presence.json files have no base_state; loadPresence then treats
	// State as Base.
	Base   string `json:"base_state,omitempty"`
	At     string `json:"at,omitempty"`
	Source string `json:"source,omitempty"`
}

// PresenceRules is the per-agent self-set status policy stored in
// entity/config/presence_rules.json. Missing file / invalid values mean:
// follow automatic, never suppress a fact sentence.
type PresenceRules struct {
	Mode        string `json:"mode"` // follow | force_online | force_offline
	QuietEnter  bool   `json:"quiet_enter,omitempty"`
	QuietLeave  bool   `json:"quiet_leave,omitempty"`
	QuietSwitch bool   `json:"quiet_switch,omitempty"`
}

func defaultPresenceRules() PresenceRules {
	return PresenceRules{Mode: PresenceModeFollow}
}

func presencePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "presence.json")
}

func presenceRulesPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", "presence_rules.json")
}

func validPresence(state string) bool {
	switch state {
	case PresenceOnline, PresenceBusy, PresenceAway:
		return true
	}
	return false
}

func validPresenceMode(mode string) bool {
	switch mode {
	case PresenceModeFollow, PresenceModeForceOnline, PresenceModeForceOffline:
		return true
	}
	return false
}

func normalizePresenceRules(r PresenceRules) PresenceRules {
	if !validPresenceMode(r.Mode) {
		r.Mode = PresenceModeFollow
	}
	return r
}

func loadPresenceRules(agentDir string) PresenceRules {
	r := defaultPresenceRules()
	data, err := os.ReadFile(presenceRulesPath(agentDir))
	if err != nil {
		return r
	}
	var loaded PresenceRules
	if err := json.Unmarshal(data, &loaded); err != nil {
		return r
	}
	return normalizePresenceRules(loaded)
}

func savePresenceRules(agentDir string, r PresenceRules) error {
	if !validPresenceMode(r.Mode) {
		return fmt.Errorf("未知状态模式：%s", r.Mode)
	}
	data, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	path := presenceRulesPath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, append(data, '\n'), 0o644)
}

// presenceBase returns the state without the force override. Old files that
// predate base_state fall back to their effective state.
func presenceBase(p Presence) string {
	if validPresence(p.Base) {
		return p.Base
	}
	if validPresence(p.State) {
		return p.State
	}
	return PresenceOnline
}

// loadPresence defaults to online: an agent that has never written presence is
// not "away", it is simply running.
func loadPresence(agentDir string) Presence {
	data, err := os.ReadFile(presencePath(agentDir))
	if err != nil {
		return Presence{State: PresenceOnline, Base: PresenceOnline, Source: "default"}
	}
	var p Presence
	if err := json.Unmarshal(data, &p); err != nil || !validPresence(p.State) {
		return Presence{State: PresenceOnline, Base: PresenceOnline, Source: "default"}
	}
	p.Base = presenceBase(p)
	return p
}

func savePresenceState(agentDir string, p Presence) error {
	p.State = strings.TrimSpace(p.State)
	if !validPresence(p.State) {
		return errors.New("状态只能是 online / busy / away")
	}
	p.Base = strings.TrimSpace(p.Base)
	if !validPresence(p.Base) {
		p.Base = p.State
	}
	data, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return err
	}
	path := presencePath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, append(data, '\n'), 0o644)
}

// savePresence keeps the old signature for tests and callers that only have a
// state: base and effective state are both the given state (follow mode).
func savePresence(agentDir, state, source string, now time.Time) error {
	return savePresenceState(agentDir, Presence{
		State: state, Base: state, At: now.Format(time.RFC3339), Source: source,
	})
}

func effectivePresence(base string, rules PresenceRules) string {
	switch rules.Mode {
	case PresenceModeForceOnline:
		return PresenceOnline
	case PresenceModeForceOffline:
		return PresenceAway
	}
	if validPresence(base) {
		return base
	}
	return PresenceOnline
}

// automaticPresenceBase maps existing lifecycle sources to the real state
// behind a forced mode. boot/show/restore mean the window is visible; hide and
// minimise mean it is not; quit always means the process is gone.
func automaticPresenceBase(state, source string) string {
	switch source {
	case "boot", "show", "restore":
		return PresenceOnline
	case "hide", "minimise":
		return PresenceBusy
	case "quit":
		return PresenceAway
	}
	if validPresence(state) {
		return state
	}
	return PresenceOnline
}

// isManualPresenceSource reports the user's direct status buttons (chat panel
// and tray radio). Settings' force-mode change is handled separately because it
// also rewrites the rules in the same operation.
func isManualPresenceSource(source string) bool {
	return source == presenceSourcePanel || source == presenceSourceTray
}

// presenceFactSuppressed classifies a manual transition by its target state:
// 进入=变为在线, 离开=变为离线, 切换=其余（如忙碌）. This follows the task's
// conservative reading; it is not a transition-direction heuristic.
func presenceFactSuppressed(state string, rules PresenceRules) bool {
	switch state {
	case PresenceOnline:
		return rules.QuietEnter
	case PresenceAway:
		return rules.QuietLeave
	default:
		return rules.QuietSwitch
	}
}

// presenceFactText is the objective fact sentence written to the information
// hub when the user's state changes. It describes what happened and must not
// carry behavioural instructions such as "don't speak first" or "only reply
// when called". The resident per-turn presence layer has been removed: state
// is a soft signal, never a hard gate.
func presenceFactText(state string) string {
	switch state {
	case PresenceOnline:
		return "将自己的状态改为了在线"
	case PresenceBusy:
		return "将自己的状态改为了忙碌"
	case PresenceAway:
		return "将自己的状态改为了离线"
	}
	return ""
}

// presenceAgentDir is the shared guard for AppService methods that need a
// concrete agent (the selector window has no agent of its own).
func (s *AppService) presenceAgentDir() (string, error) {
	if strings.TrimSpace(s.slug) == "" {
		return "", errors.New("当前窗口没有绑定智能体")
	}
	return s.store.AgentDir(s.slug), nil
}

// Presence returns the current status view for the chat badge and the
// Settings → 状态 card. state is the effective state after the force rules;
// base_state is what 跟随自动 would show; mode/quiet_* are the persisted rules.
func (s *AppService) Presence() map[string]any {
	dir, err := s.presenceAgentDir()
	if err != nil {
		return map[string]any{"ok": false, "error": err.Error()}
	}
	p := loadPresence(dir)
	rules := loadPresenceRules(dir)
	base := presenceBase(p)
	// p.State is the effective state written by every transition. In particular
	// quit writes away even under force_online (the process is gone); returning
	// the stored state keeps the view truthful instead of recomputing "online".
	effective := p.State
	if !validPresence(effective) {
		effective = effectivePresence(base, rules)
	}
	return map[string]any{
		"ok":           true,
		"state":        effective,
		"label":        presenceLabelCN(effective),
		"at":           p.At,
		"source":       p.Source,
		"base_state":   base,
		"mode":         rules.Mode,
		"mode_label":   presenceModeLabel(rules.Mode),
		"forced":       rules.Mode != PresenceModeFollow,
		"quiet_enter":  rules.QuietEnter,
		"quiet_leave":  rules.QuietLeave,
		"quiet_switch": rules.QuietSwitch,
	}
}

// SetPresence is called by the chat-page status buttons (source "panel"). In
// 跟随自动 it changes the user's state and may write the objective fact line;
// while a force mode is on it refuses rather than silently overriding the
// user's pinned choice. The tray radios use source "tray" through setPresence.
func (s *AppService) SetPresence(state string) error {
	return s.setPresence(state, presenceSourcePanel)
}

// SetPresenceRules persists the per-agent status policy from Settings → 状态.
// A mode change that changes the effective state is a user-initiated switch:
// it is a candidate for the objective fact line, controlled by the NEW quiet
// flags (the ones being saved in this call). Changing only quiet flags never
// writes a fact. Force modes are in-memory safe: quit still stores away; the
// rule re-applies on the next run.
func (s *AppService) SetPresenceRules(mode string, quietEnter, quietLeave, quietSwitch bool) error {
	dir, err := s.presenceAgentDir()
	if err != nil {
		return err
	}
	mode = strings.TrimSpace(mode)
	if !validPresenceMode(mode) {
		return fmt.Errorf("未知状态模式：%s", mode)
	}
	newRules := PresenceRules{
		Mode: mode, QuietEnter: quietEnter, QuietLeave: quietLeave, QuietSwitch: quietSwitch,
	}
	oldRules := loadPresenceRules(dir)
	prev := loadPresence(dir)
	base := presenceBase(prev)
	oldEffective := effectivePresence(base, oldRules)
	newEffective := effectivePresence(base, newRules)
	if err := savePresenceRules(dir, newRules); err != nil {
		return err
	}
	if newEffective == oldEffective {
		return nil
	}
	now := time.Now()
	if err := savePresenceState(dir, Presence{
		State: newEffective, Base: base, At: now.Format(time.RFC3339), Source: presenceSourceSettings,
	}); err != nil {
		// Keep the old rules if the status write failed; a half-applied mode
		// would show one thing while the rule says another.
		_ = savePresenceRules(dir, oldRules)
		return err
	}
	if s.kernel != nil {
		record := !presenceFactSuppressed(newEffective, newRules)
		s.kernel.NotePresence(newEffective, presenceSourceSettings, record)
	}
	if s.onPresenceChanged != nil {
		s.onPresenceChanged(newEffective)
	}
	return nil
}

// setPresence is the single status write path for the panel, tray and the
// automatic lifecycle callers. The source decides whether a change is a user
// action (panel/tray → may write the objective fact) or an automatic lifecycle
// change (boot/quit/show/hide/minimise/restore → never impersonate the user).
func (s *AppService) setPresence(state, source string) error {
	dir, err := s.presenceAgentDir()
	if err != nil {
		return err
	}
	prev := loadPresence(dir)
	rules := loadPresenceRules(dir)
	base := presenceBase(prev)
	oldEffective := effectivePresence(base, rules)
	manual := isManualPresenceSource(source)

	if manual {
		state = strings.TrimSpace(state)
		if !validPresence(state) {
			return errors.New("状态只能是 online / busy / away")
		}
		if rules.Mode != PresenceModeFollow {
			// The forced state is the user's pinned choice: a panel/tray click
			// must not silently override it. Resync the tray radios.
			if s.onPresenceChanged != nil {
				s.onPresenceChanged(oldEffective)
			}
			return fmt.Errorf("当前为%s，请到「设置 → 状态」修改", presenceModeLabel(rules.Mode))
		}
	}

	newBase := base
	switch {
	case source == "quit":
		// The process is ending: persist the real lifecycle state (away) even
		// under a forced mode. The forced rule applies again on the next run.
		newBase = PresenceAway
	case manual:
		newBase = state
	default:
		newBase = automaticPresenceBase(state, source)
	}
	effective := newBase
	if source != "quit" {
		effective = effectivePresence(newBase, rules)
	}
	p := Presence{
		State: effective, Base: newBase, At: time.Now().Format(time.RFC3339), Source: source,
	}
	if err := savePresenceState(dir, p); err != nil {
		return err
	}
	recordsFact := manual && effective != oldEffective && !presenceFactSuppressed(effective, rules)
	if s.kernel != nil {
		s.kernel.NotePresence(effective, source, recordsFact)
	}
	if s.onPresenceChanged != nil {
		s.onPresenceChanged(effective)
	}
	return nil
}

// presenceLabelCN maps the internal state to the unified Chinese label:
// 在线 / 忙碌 / 离线. Unknown values fall back to 在线 so an old bad file never
// shows a blank state.
func presenceLabelCN(state string) string {
	switch state {
	case PresenceBusy:
		return "忙碌"
	case PresenceAway:
		return "离线"
	default:
		return "在线"
	}
}

func presenceModeLabel(mode string) string {
	switch mode {
	case PresenceModeForceOnline:
		return "强制在线"
	case PresenceModeForceOffline:
		return "强制离线"
	default:
		return "跟随自动"
	}
}
