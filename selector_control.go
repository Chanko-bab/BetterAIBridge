package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Selector → running-agent control requests. The launcher and an agent are
// separate processes; these tiny files keep the same file-based L0 style as
// running/<slug>.json and show/<slug>.req. The agent's background loop consumes
// them and clears them after handling.
func (s *Store) controlDir() string { return filepath.Join(s.Root, "control") }

func (s *Store) controlPath(slug, kind string) string {
	return filepath.Join(s.controlDir(), slug+"."+kind+".req")
}

func (s *Store) RequestControl(slug, kind, value string) error {
	if err := os.MkdirAll(s.controlDir(), 0o755); err != nil {
		return err
	}
	return os.WriteFile(s.controlPath(slug, kind), []byte(value), 0o644)
}

func (s *Store) TakeControl(slug, kind string) (string, bool) {
	p := s.controlPath(slug, kind)
	b, err := os.ReadFile(p)
	if err != nil {
		return "", false
	}
	_ = os.Remove(p)
	return strings.TrimSpace(string(b)), true
}

// ClearControl drops stale requests when an agent process starts.
func (s *Store) ClearControl(slug string) {
	for _, kind := range []string{"quit", "presence"} {
		_ = os.Remove(s.controlPath(slug, kind))
	}
}

// SetAgentPresence asks a running agent to switch its own presence state using
// the same manual "tray" source as the tray radio (so forced modes still win).
func (s *AppService) SetAgentPresence(slug, state string) error {
	slug = strings.TrimSpace(slug)
	state = strings.TrimSpace(state)
	if state != PresenceOnline && state != PresenceBusy {
		return fmt.Errorf("状态只能是 online 或 busy")
	}
	a, err := s.store.Get(slug)
	if err != nil {
		return err
	}
	if !s.store.Running(slug) {
		return fmt.Errorf("「%s」未在运行", a.Name)
	}
	return s.store.RequestControl(slug, "presence", state)
}

// QuitAgent asks a running agent to exit gracefully through the same quit path
// as the tray 「退出」 item. It waits briefly so the selector can refresh.
func (s *AppService) QuitAgent(slug string) error {
	slug = strings.TrimSpace(slug)
	a, err := s.store.Get(slug)
	if err != nil {
		return err
	}
	if !s.store.Running(slug) {
		return fmt.Errorf("「%s」未在运行", a.Name)
	}
	if err := s.store.RequestControl(slug, "quit", ""); err != nil {
		return err
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !s.store.Running(slug) {
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("「%s」正在退出，请稍候", a.Name)
}
