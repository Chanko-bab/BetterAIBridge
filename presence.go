package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Presence is the launcher's view of the user: online, busy or away. It is
// written by the panel (buttons, window show/hide, quit). Presence is a soft
// prompt only: it never gates prompts, drive urgency, proactive speech or
// reflection. The model must not be able to change it.
const (
	PresenceOnline = "online"
	PresenceBusy   = "busy"
	PresenceAway   = "away"
)

type Presence struct {
	State  string `json:"state"`
	At     string `json:"at,omitempty"`
	Source string `json:"source,omitempty"`
}

func presencePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "presence.json")
}

func validPresence(state string) bool {
	switch state {
	case PresenceOnline, PresenceBusy, PresenceAway:
		return true
	}
	return false
}

// loadPresence defaults to online: an agent that has never written presence is
// not "away", it is simply running.
func loadPresence(agentDir string) Presence {
	data, err := os.ReadFile(presencePath(agentDir))
	if err != nil {
		return Presence{State: PresenceOnline, Source: "default"}
	}
	var p Presence
	if err := json.Unmarshal(data, &p); err != nil || !validPresence(p.State) {
		return Presence{State: PresenceOnline, Source: "default"}
	}
	return p
}

func savePresence(agentDir, state, source string, now time.Time) error {
	state = strings.TrimSpace(state)
	if !validPresence(state) {
		return errors.New("状态只能是 online / busy / away")
	}
	p := Presence{State: state, At: now.Format(time.RFC3339), Source: source}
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

// Presence returns the current state for the frontend badge.
func (s *AppService) Presence() map[string]any {
	dir, err := s.presenceAgentDir()
	if err != nil {
		return map[string]any{"ok": false, "error": err.Error()}
	}
	p := loadPresence(dir)
	return map[string]any{"ok": true, "state": p.State, "at": p.At, "source": p.Source}
}

// SetPresence is called by the panel buttons.
func (s *AppService) SetPresence(state string) error {
	return s.setPresence(state, "panel")
}

// setPresence is the single write path: file first, then the status event, then
// the tray hook. Callers outside this type pass their own source label.
func (s *AppService) setPresence(state, source string) error {
	dir, err := s.presenceAgentDir()
	if err != nil {
		return err
	}
	if err := savePresence(dir, state, source, time.Now()); err != nil {
		return err
	}
	if s.kernel != nil {
		s.kernel.NotePresence(state)
	}
	if s.onPresenceChanged != nil {
		s.onPresenceChanged(state)
	}
	return nil
}

// presenceLabelCN maps the internal state to the tray's Chinese label.
func presenceLabelCN(state string) string {
	switch state {
	case PresenceBusy:
		return "忙碌"
	case PresenceAway:
		return "离开"
	default:
		return "在线"
	}
}
