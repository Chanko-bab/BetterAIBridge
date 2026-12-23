package main

// P2 投递面：不在当前内核里的成员靠收件箱收话。
//
// 规则：投递只落盘、不写 hub 正文（hub 是「在场记录」）；每条带 ref，读走即标记已读。
// 收件箱按目标智能体存，最多保留 200 条；读与投递都要求「进入上下文」/「主动动作」权限。

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const inboxFileName = "inbox.json"
const inboxPerAgent = 200

// InboxEntry 是投给某个成员的一句话；Preamble 是「对方不在时」的回补首句。
type InboxEntry struct {
	ID       string    `json:"id"`
	From     string    `json:"from"`
	To       string    `json:"to"`
	Ref      string    `json:"ref"`
	Text     string    `json:"text"`
	Preamble string    `json:"preamble,omitempty"`
	At       time.Time `json:"at"`
	Read     bool      `json:"read"`
}

type inboxFile struct {
	Version int                     `json:"version"`
	Agents  map[string][]InboxEntry `json:"agents"`
}

type inboxBook struct {
	mu      sync.Mutex
	loaded  bool
	agents  map[string][]InboxEntry
	seq     int
	lastErr string
}

func (s *Store) inboxPath() string {
	return filepath.Join(s.Root, inboxFileName)
}

func (s *Store) inboxBook() *inboxBook {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.inbox == nil {
		s.inbox = &inboxBook{agents: map[string][]InboxEntry{}}
	}
	return s.inbox
}

// loadInboxLocked 只读一次盘；坏文件退回空表（不阻断投递）。
func (s *Store) loadInboxLocked(b *inboxBook) {
	if b.loaded {
		return
	}
	b.loaded = true
	raw, err := os.ReadFile(s.inboxPath())
	if err != nil {
		return
	}
	var f inboxFile
	if err := json.Unmarshal(trimBOM(raw), &f); err != nil || f.Agents == nil {
		return
	}
	for k, list := range f.Agents {
		if len(list) > inboxPerAgent {
			list = list[len(list)-inboxPerAgent:]
		}
		b.agents[k] = list
	}
}

func (s *Store) saveInboxLocked(b *inboxBook) error {
	f := inboxFile{Version: 1, Agents: b.agents}
	if f.Agents == nil {
		f.Agents = map[string][]InboxEntry{}
	}
	raw, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.inboxPath() + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.inboxPath())
}

// peekMemberLine 取「上次不在」的一句但不消费；读收件箱时才清。
func (s *Store) peekMemberLine(moduleID, agent string) string {
	book := s.membersBook()
	book.mu.Lock()
	defer book.mu.Unlock()
	return book.lines[moduleID+"|"+agent].Text
}

// InboxEntries 读某成员的收件箱；markRead=true 时把返回的条目全部标记已读并落盘。
func (s *Store) InboxEntries(agent string, markRead bool) ([]InboxEntry, int, error) {
	b := s.inboxBook()
	b.mu.Lock()
	defer b.mu.Unlock()
	s.loadInboxLocked(b)
	list := b.agents[agent]
	out := make([]InboxEntry, len(list))
	copy(out, list)
	unread := 0
	for _, e := range list {
		if !e.Read {
			unread++
		}
	}
	if !markRead || unread == 0 {
		return out, unread, nil
	}
	for i := range list {
		list[i].Read = true
	}
	b.agents[agent] = list
	if err := s.saveInboxLocked(b); err != nil {
		return out, 0, err
	}
	return out, 0, nil
}

// DeliverToMember 把一条带引用号的消息投进目标成员的收件箱。
func (s *Store) DeliverToMember(moduleID, from, to, ref, text string) (InboxEntry, int, error) {
	b := s.inboxBook()
	b.mu.Lock()
	defer b.mu.Unlock()
	s.loadInboxLocked(b)
	b.seq++
	entry := InboxEntry{
		ID:       fmt.Sprintf("%s-in%03d", time.Now().Format("20060102T150405"), b.seq),
		From:     from,
		To:       to,
		Ref:      ref,
		Text:     text,
		Preamble: "",
		At:       time.Now(),
	}
	if to != s.KernelAgent() {
		entry.Preamble = s.peekMemberLine(moduleID, to)
	}
	list := append(b.agents[to], entry)
	if len(list) > inboxPerAgent {
		list = list[len(list)-inboxPerAgent:]
	}
	b.agents[to] = list
	if err := s.saveInboxLocked(b); err != nil {
		return InboxEntry{}, 0, err
	}
	unread := 0
	for _, e := range list {
		if !e.Read {
			unread++
		}
	}
	return entry, unread, nil
}

// handleMemberDeliver 投递一句话给成员（POST /v1/modules/deliver）。
func (s *Store) handleMemberDeliver(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	var req struct {
		Instance string `json:"instance"`
		Agent    string `json:"agent"`
		To       string `json:"to"`
		Ref      string `json:"ref"`
		Text     string `json:"text"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	to := strings.TrimSpace(req.To)
	if to == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "deliver 需要 to"})
		return
	}
	if strings.TrimSpace(req.Ref) == "" || strings.TrimSpace(req.Text) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "deliver 需要 ref 与 text"})
		return
	}
	if msg := s.memberWriteGate(moduleID, req.Instance, req.Agent, "deliver"); msg != "" {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": msg})
		return
	}
	if !s.isMemberSlug(to) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "「" + to + "」不是成员"})
		return
	}
	entry, unread, err := s.DeliverToMember(moduleID, strings.TrimSpace(req.Agent), to, strings.TrimSpace(req.Ref), strings.TrimSpace(req.Text))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": entry.ID, "unread": unread})
}

// handleMemberInbox 读收件箱（GET /v1/modules/inbox?instance=&agent=&mark=1）。
func (s *Store) handleMemberInbox(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 GET"})
		return
	}
	moduleID := strings.TrimSpace(r.Header.Get(moduleHeader))
	instance := strings.TrimSpace(r.URL.Query().Get("instance"))
	agent := strings.TrimSpace(r.URL.Query().Get("agent"))
	if moduleID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	if agent == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "inbox 需要 agent"})
		return
	}
	if _, inst, err := s.moduleEventGate(moduleID, instance); err != nil {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": err.Error()})
		return
	} else if !s.instancePermissions(moduleID, inst.ID).Context {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "上下文权限未开启"})
		return
	}
	if !s.isMemberSlug(agent) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "「" + agent + "」不是成员"})
		return
	}
	mark := r.URL.Query().Get("mark") == "1"
	entries, unread, err := s.InboxEntries(agent, mark)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if mark {
		// 读走即消费「上次不在」的回补线索，避免重复贴同一句。
		s.takeMemberLine(moduleID, agent)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "entries": entries, "unread": unread})
}

// isMemberSlug 判断 slug 是否是 BAB 里的智能体。
func (s *Store) isMemberSlug(slug string) bool {
	agents, err := s.Agents()
	if err != nil {
		return false
	}
	for _, a := range agents {
		if a.Slug == slug {
			return true
		}
	}
	return false
}
