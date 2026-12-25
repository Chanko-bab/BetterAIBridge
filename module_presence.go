// 共享类的成员名单与共处类的在场名单。
// 成员 = 谁被允许参与（绑定写入）；在场 = 此刻谁在房间里（初始等于成员）。
// 房间的持久数据在 data/room/，按人分片在 data/members/<slug>/。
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

type modulePresenceFile struct {
	Version int      `json:"version"`
	Members []string `json:"members"`
	Updated string   `json:"updated"`
}

func (s *Store) presencePath(id string) string {
	return filepath.Join(s.moduleStateBase(id), "data", "room", "presence.json")
}

func cleanSlugs(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, v := range in {
		v = strings.TrimSpace(v)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

func (s *Store) validateAgents(slugs []string) error {
	agents, err := s.Agents()
	if err != nil {
		return err
	}
	known := make(map[string]bool, len(agents))
	for _, a := range agents {
		known[a.Slug] = true
	}
	for _, slug := range slugs {
		if !known[slug] {
			return fmt.Errorf("智能体不存在：%s", slug)
		}
	}
	return nil
}

// SetModuleMembers 只对共用/共处类生效；成员清零会触发停止条件。
func (s *Store) SetModuleMembers(id string, members []string) error {
	m, err := s.getModule(id)
	if err != nil {
		return err
	}
	if m.Class() != ClassSharedCommon && m.Class() != ClassSharedCoexist {
		return errors.New("只有共用/共处类能选成员")
	}
	members = cleanSlugs(members)
	if err := s.validateAgents(members); err != nil {
		return err
	}
	bindings := s.loadBindings()
	b := bindings[id]
	b.Members = members
	// 失去最后一名有效使用者 = 停止并回到未启用；重新选人后由用户手动启用。
	if len(members) == 0 && b.Enabled {
		b.Enabled = false
	}
	bindings[id] = b
	if err := s.saveBindings(bindings); err != nil {
		return err
	}
	if m.Class() == ClassSharedCoexist {
		// 成员增删即在场增删：留下交集。
		presence := intersect(members, s.readPresence(id, members))
		if err := s.writePresence(id, presence); err != nil {
			return err
		}
	}
	if len(members) == 0 {
		_ = s.StopModule(id) // 幂等；成员清零时一定停进程
	}
	s.pruneModuleIdentities(id, members)
	return nil
}

// ModulePresence 返回在场名单：共处类读 presence 文件，共用类就是成员名单。
func (s *Store) ModulePresence(id string) ([]string, error) {
	m, err := s.getModule(id)
	if err != nil {
		return nil, err
	}
	members := s.loadBindings()[id].Members
	switch m.Class() {
	case ClassSharedCoexist:
		return s.readPresence(id, members), nil
	case ClassSharedCommon:
		return members, nil
	default:
		return nil, errors.New("只有共用/共处类有成员/在场")
	}
}

// JoinModule：成员进入房间（共处类）。重复进入幂等。
func (s *Store) JoinModule(id, slug string) error {
	m, err := s.getModule(id)
	if err != nil {
		return err
	}
	if m.Class() != ClassSharedCoexist {
		return errors.New("只有共处类有在场")
	}
	slug = strings.TrimSpace(slug)
	b := s.loadBindings()[id]
	if !containsSlug(b.Members, slug) {
		return fmt.Errorf("「%s」不是这个房间的成员", slug)
	}
	presence := s.readPresence(id, b.Members)
	if containsSlug(presence, slug) {
		return nil
	}
	presence = append(presence, slug)
	if err := s.writePresence(id, presence); err != nil {
		return err
	}
	s.rpcLog(id, fmt.Sprintf("presence %s join", slug))
	return nil
}

// LeaveModule：成员离开房间（共处类）。重复离开幂等。
func (s *Store) LeaveModule(id, slug string) error {
	m, err := s.getModule(id)
	if err != nil {
		return err
	}
	if m.Class() != ClassSharedCoexist {
		return errors.New("只有共处类有在场")
	}
	slug = strings.TrimSpace(slug)
	presence := s.readPresence(id, s.loadBindings()[id].Members)
	if !containsSlug(presence, slug) {
		return nil
	}
	out := make([]string, 0, len(presence))
	for _, v := range presence {
		if v != slug {
			out = append(out, v)
		}
	}
	if err := s.writePresence(id, out); err != nil {
		return err
	}
	s.rpcLog(id, fmt.Sprintf("presence %s leave", slug))
	return nil
}

func (s *Store) readPresence(id string, fallback []string) []string {
	b, err := os.ReadFile(s.presencePath(id))
	if err != nil {
		return append([]string(nil), fallback...)
	}
	var f modulePresenceFile
	if json.Unmarshal(trimBOM(b), &f) != nil || f.Members == nil {
		return append([]string(nil), fallback...)
	}
	return cleanSlugs(f.Members)
}

func (s *Store) writePresence(id string, members []string) error {
	path := s.presencePath(id)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f := modulePresenceFile{Version: 1, Members: members, Updated: time.Now().Format(time.RFC3339)}
	raw, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, raw, 0o644)
}

func containsSlug(list []string, slug string) bool {
	for _, v := range list {
		if v == slug {
			return true
		}
	}
	return false
}

// intersect 保留 a 中同时出现在 b 里的元素（保持 a 的顺序）。
func intersect(a, b []string) []string {
	out := make([]string, 0, len(a))
	for _, v := range a {
		if containsSlug(b, v) {
			out = append(out, v)
		}
	}
	return out
}
