package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const gatesFileName = "gates.json"

// gateAdoption 是用户对一扇门的选择：哪些智能体走“新门”。
type gateAdoption struct {
	Adopters []string `json:"adopters,omitempty"`
}

type gatesFile struct {
	Version int                     `json:"version"`
	Gates   map[string]gateAdoption `json:"gates"`
}

func (s *Store) gatesPath() string {
	return filepath.Join(s.Root, gatesFileName)
}

// loadGates 读 gates.json；缺文件、坏文件都退回空表，不让门配置阻断启动。
func (s *Store) loadGates() gatesFile {
	f := gatesFile{Version: 1, Gates: map[string]gateAdoption{}}
	raw, err := os.ReadFile(s.gatesPath())
	if err != nil {
		return f
	}
	if err := json.Unmarshal(trimBOM(raw), &f); err != nil || f.Gates == nil {
		return gatesFile{Version: 1, Gates: map[string]gateAdoption{}}
	}
	if f.Version == 0 {
		f.Version = 1
	}
	// 丢掉清单里已不存在的门，避免旧文件长期残留。
	for name := range f.Gates {
		if _, ok := GateSpecByName(name); !ok {
			delete(f.Gates, name)
		}
	}
	return f
}

func (s *Store) saveGates(f gatesFile) error {
	if f.Gates == nil {
		f.Gates = map[string]gateAdoption{}
	}
	raw, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.gatesPath() + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.gatesPath())
}

// GateAdopters 返回某扇门当前的使用者（已按 agents.json 剪掉不存在的智能体）。
func (s *Store) GateAdopters(name string) []string {
	f := s.loadGates()
	a := f.Gates[name]
	if len(a.Adopters) == 0 {
		return nil
	}
	agents, err := s.Agents()
	if err != nil {
		return a.Adopters
	}
	known := make(map[string]bool, len(agents))
	for _, ag := range agents {
		known[ag.Slug] = true
	}
	out := make([]string, 0, len(a.Adopters))
	for _, slug := range a.Adopters {
		if known[slug] {
			out = append(out, slug)
		}
	}
	return out
}

// SetGateAdopters 写某扇门的使用者（使用者）：谁走这套新门规则。
// 所有门类型（single/multi、system/placeholder）都按选中的使用者决定；
// 传空列表 = 没人走新门，全部走默认槽位（placeholder 无默认实现则不可用）。
func (s *Store) SetGateAdopters(name string, slugs []string) error {
	spec, ok := GateSpecByName(name)
	if !ok {
		return fmt.Errorf("未知的门：%s；现有门：%s", name, GateNamesText())
	}
	_ = spec
	seen := make(map[string]bool, len(slugs))
	clean := make([]string, 0, len(slugs))
	for _, slug := range slugs {
		slug = strings.TrimSpace(slug)
		if slug == "" || seen[slug] {
			continue
		}
		seen[slug] = true
		clean = append(clean, slug)
	}
	if err := s.validateAgents(clean); err != nil {
		return err
	}
	agents, err := s.Agents()
	if err != nil {
		return err
	}
	rank := make(map[string]int, len(agents))
	for i, ag := range agents {
		rank[ag.Slug] = i
	}
	sort.SliceStable(clean, func(i, j int) bool { return rank[clean[i]] < rank[clean[j]] })

	f := s.loadGates()
	f.Gates[name] = gateAdoption{Adopters: clean}
	return s.saveGates(f)
}

// clearGateAdopters 清空一扇门的使用者（卸载门模组时用）。门不存在时忽略。
func (s *Store) clearGateAdopters(name string) {
	f := s.loadGates()
	if _, ok := f.Gates[name]; !ok {
		return
	}
	delete(f.Gates, name)
	_ = s.saveGates(f)
}

// pruneGateAdopters 在智能体被删后调用：把已不存在的 slug 从各门剪掉。
func (s *Store) pruneGateAdopters() error {
	agents, err := s.Agents()
	if err != nil {
		return err
	}
	known := make(map[string]bool, len(agents))
	for _, ag := range agents {
		known[ag.Slug] = true
	}
	f := s.loadGates()
	changed := false
	for name, a := range f.Gates {
		keep := a.Adopters[:0]
		for _, slug := range a.Adopters {
			if known[slug] {
				keep = append(keep, slug)
				continue
			}
			changed = true
		}
		if len(keep) == 0 {
			delete(f.Gates, name)
			changed = true
			continue
		}
		a.Adopters = keep
		f.Gates[name] = a
	}
	if !changed {
		return nil
	}
	return s.saveGates(f)
}
