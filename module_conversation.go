// module_conversation.go —— P7 B3：功能类型 conversation 的列表/打开/回复。
//
// 内核没有独立的「会话」存储（message_hub.jsonl 是平铺的事件流，回复分段状态机
// 只算一条回复的分段）。所以这里把「会话」定义成模组实例（msg:群号 这类
// instance）的聚合视图：事件进网关时记一行元数据，面板据此列会话；「打开」
// 返回该实例最近几条事件；「回复」交回内核当一次普通聊天（内核负责写 hub /
// 记忆 / 情绪），不直接往 hub 塞行，避免绕过权限与指标。
//
// P2：视图落盘到 modules/<id>/conversations.json，重启后读回；写入走
// dirty 标记 + 2 秒定时冲刷，打开会话/回复成功时同步冲一次，避免事件洪峰里
// 每条都写盘。
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const conversationKeep = 30

type conversationEntry struct {
	Instance string             `json:"instance"`
	Module   string             `json:"module"`
	Title    string             `json:"title"`
	LastText string             `json:"lastText"`
	LastAt   time.Time          `json:"lastAt"`
	Lines    []conversationLine `json:"lines"`
}

type conversationLine struct {
	At      string `json:"at"`
	Actor   string `json:"actor"`
	Text    string `json:"text"`
	Module  string `json:"module,omitempty"`
	Visible string `json:"visibility,omitempty"`
}

// ConversationView 是面板列表要的一行。
type ConversationView struct {
	Instance string `json:"instance"`
	Module   string `json:"module"`
	Title    string `json:"title"`
	LastText string `json:"lastText"`
	LastAt   string `json:"lastAt"`
	Lines    int    `json:"lines"`
}

type conversationBook struct {
	mu sync.Mutex
	by map[string]*conversationEntry
	// root 为空时（测试直接 &Store{Root:...}）不落盘。
	root   string
	loaded map[string]bool
	dirty  map[string]bool
	// lastTick 保证同一毫秒内的多次写入也严格递增，列表排序才稳定。
	lastTick time.Time
}

// conversationFile 是 modules/<id>/conversations.json 的形状。
type conversationFile struct {
	Version int                           `json:"version"`
	Entries map[string]*conversationEntry `json:"entries"`
}

func conversationFilePath(root, moduleID string) string {
	return filepath.Join(modulePersistentDir(root, moduleID), "conversations.json")
}

// noteConversation 记一次「这个实例有动静」；只保留最近 conversationKeep 条。
func (s *Store) noteConversation(moduleID, instance, actor, text, at string) {
	if instance == "" {
		return
	}
	s.convBook.mu.Lock()
	defer s.convBook.mu.Unlock()
	if s.convBook.by == nil {
		s.convBook.by = map[string]*conversationEntry{}
	}
	if moduleID != "" {
		s.loadConversationsLocked(moduleID)
	}
	e := s.convBook.by[instance]
	if e == nil {
		e = &conversationEntry{Instance: instance, Module: moduleID}
		s.convBook.by[instance] = e
	}
	if moduleID != "" {
		e.Module = moduleID
	}
	when := time.Now()
	if at != "" {
		if t, err := time.Parse(time.RFC3339, at); err == nil {
			when = t
		}
	}
	if e.Title == "" && text != "" {
		e.Title = truncateRunes(text, 24)
	}
	// 同一毫秒可能写多条；用单调时钟兜底，避免列表排序抖动。
	if !when.After(s.convBook.lastTick) {
		when = s.convBook.lastTick.Add(time.Millisecond)
	}
	s.convBook.lastTick = when
	e.LastText = text
	e.LastAt = when
	e.Lines = append(e.Lines, conversationLine{At: when.Format(time.RFC3339), Actor: actor, Text: text, Module: moduleID})
	if len(e.Lines) > conversationKeep {
		e.Lines = e.Lines[len(e.Lines)-conversationKeep:]
	}
	if moduleID != "" {
		if s.convBook.dirty == nil {
			s.convBook.dirty = map[string]bool{}
		}
		s.convBook.dirty[moduleID] = true
	}
}

// loadConversationsLocked 每个模组只读一次盘：把 conversations.json 并进内存。
// 调用方需持有 convBook.mu。
func (s *Store) loadConversationsLocked(moduleID string) {
	b := &s.convBook
	if b.root == "" || moduleID == "" {
		return
	}
	if b.loaded == nil {
		b.loaded = map[string]bool{}
	}
	if b.loaded[moduleID] {
		return
	}
	b.loaded[moduleID] = true
	raw, err := os.ReadFile(conversationFilePath(b.root, moduleID))
	if err != nil {
		return
	}
	var f conversationFile
	if err := json.Unmarshal(trimBOM(raw), &f); err != nil {
		return
	}
	if b.by == nil {
		b.by = map[string]*conversationEntry{}
	}
	for inst, e := range f.Entries {
		if e == nil || strings.TrimSpace(inst) == "" {
			continue
		}
		if strings.TrimSpace(e.Module) == "" {
			e.Module = moduleID
		}
		if e.Instance == "" {
			e.Instance = inst
		}
		if len(e.Lines) > conversationKeep {
			e.Lines = e.Lines[len(e.Lines)-conversationKeep:]
		}
		// 内存里更新的（比如刚推的事件）不覆盖盘上的旧版本。
		if cur := b.by[inst]; cur != nil && !cur.LastAt.Before(e.LastAt) {
			continue
		}
		b.by[inst] = e
	}
}

// loadAllConversationsLocked 扫程序目录与 protocol 2 状态目录，把各模组会话读回来。
func (s *Store) loadAllConversationsLocked() {
	b := &s.convBook
	if b.root == "" {
		return
	}
	for _, base := range []string{"modules", "module_state"} {
		dir, err := os.ReadDir(filepath.Join(b.root, base))
		if err != nil {
			continue
		}
		for _, d := range dir {
			if d.IsDir() {
				s.loadConversationsLocked(d.Name())
			}
		}
	}
}

// flushConversation 把某模组的会话视图原子写到 conversations.json。
func (s *Store) flushConversation(moduleID string) error {
	b := &s.convBook
	if b.root == "" || moduleID == "" {
		return nil
	}
	b.mu.Lock()
	entries := map[string]*conversationEntry{}
	for inst, e := range b.by {
		if e.Module != moduleID {
			continue
		}
		cp := *e
		cp.Lines = append([]conversationLine(nil), e.Lines...)
		entries[inst] = &cp
	}
	if b.dirty != nil {
		delete(b.dirty, moduleID)
	}
	b.mu.Unlock()
	if len(entries) == 0 {
		return nil
	}
	raw, err := json.MarshalIndent(conversationFile{Version: 1, Entries: entries}, "", "  ")
	if err != nil {
		return err
	}
	path := conversationFilePath(b.root, moduleID)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, raw, 0o644)
}

// flushDirtyConversations 由 conversationFlusher 定时调用。
func (s *Store) flushDirtyConversations() {
	b := &s.convBook
	b.mu.Lock()
	ids := make([]string, 0, len(b.dirty))
	for id, d := range b.dirty {
		if d {
			ids = append(ids, id)
		}
	}
	b.mu.Unlock()
	for _, id := range ids {
		_ = s.flushConversation(id)
	}
}

// conversationFlusher 每 2 秒把脏的会话视图落一次盘。
func (s *Store) conversationFlusher() {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for range t.C {
		s.flushDirtyConversations()
	}
}

// ConversationList 列出见过的会话，按最近活动排序。
func (s *AppService) ConversationList() []ConversationView {
	s.store.convBook.mu.Lock()
	s.store.loadAllConversationsLocked()
	type row struct {
		at time.Time
		v  ConversationView
	}
	rows := make([]row, 0, len(s.store.convBook.by))
	for _, e := range s.store.convBook.by {
		rows = append(rows, row{at: e.LastAt, v: ConversationView{
			Instance: e.Instance, Module: e.Module, Title: e.Title,
			LastText: e.LastText, LastAt: e.LastAt.Format(time.RFC3339), Lines: len(e.Lines),
		}})
	}
	s.store.convBook.mu.Unlock()
	for i := 1; i < len(rows); i++ {
		for j := i; j > 0 && rows[j].at.After(rows[j-1].at); j-- {
			rows[j], rows[j-1] = rows[j-1], rows[j]
		}
	}
	out := make([]ConversationView, 0, len(rows))
	for _, r := range rows {
		out = append(out, r.v)
	}
	return out
}

// ConversationOpen 返回该实例最近的 limit 条事件，并记一条 read 审计行。
func (s *AppService) ConversationOpen(instance string, limit int) ([]conversationLine, error) {
	if instance == "" {
		return nil, fmt.Errorf("没指定会话")
	}
	s.store.convBook.mu.Lock()
	s.store.loadAllConversationsLocked()
	e := s.store.convBook.by[instance]
	var moduleID string
	var lines []conversationLine
	if e != nil {
		moduleID = e.Module
		from := 0
		if limit > 0 && len(e.Lines) > limit {
			from = len(e.Lines) - limit
		}
		lines = append(lines, e.Lines[from:]...)
	}
	s.store.convBook.mu.Unlock()
	if e == nil {
		return nil, fmt.Errorf("没见过的会话：%s", instance)
	}
	// 打开即冲刷一次：用户看到的会话要马上落盘。
	if moduleID != "" {
		_ = s.store.flushConversation(moduleID)
		// P7 B3：读也留痕（以前只记写）。审计行落在该实例所属模组的 module_rpc.log。
		s.store.rpcLog(moduleID, "read "+instance)
	}
	return lines, nil
}

// ConversationReply 把回复交回内核：内核照常写 hub、走权限、算指标。
// 成功后把「用户这句 + 内核回复」记进会话视图，面板上能立刻看到这一来一回。
func (s *AppService) ConversationReply(instance, text string) (ChatReply, error) {
	if instance == "" || strings.TrimSpace(text) == "" {
		return ChatReply{}, fmt.Errorf("会话或内容为空")
	}
	if s.kernel == nil {
		return ChatReply{}, fmt.Errorf("内核还没启动")
	}
	s.store.convBook.mu.Lock()
	s.store.loadAllConversationsLocked()
	moduleID := ""
	if e := s.store.convBook.by[instance]; e != nil {
		moduleID = e.Module
	}
	s.store.convBook.mu.Unlock()
	if moduleID == "" {
		return ChatReply{}, fmt.Errorf("找不到这个会话所属的模组")
	}
	m, err := s.store.getModule(moduleID)
	if err != nil {
		return ChatReply{}, err
	}
	instances, err := s.store.loadFunctionInstances(moduleID)
	if err != nil {
		return ChatReply{}, err
	}
	var inst *FunctionInstance
	for i := range instances {
		if instances[i].ID == instance {
			inst = &instances[i]
			break
		}
	}
	if inst == nil {
		return ChatReply{}, fmt.Errorf("找不到这个会话窗口")
	}
	if !moduleFunctionAllows(m, inst.Kind, CapReplyable) {
		return ChatReply{}, fmt.Errorf("这个功能窗口不可回复")
	}
	window := moduleWindowLabel(*inst)

	ctx, cancel := context.WithTimeout(context.Background(), 70*time.Second)
	defer cancel()
	// Route the user's message and the agent's answer to this particular
	// [功能] window; the model still reads the same unified information hub.
	reply, err := s.kernel.ChatInWindow(ctx, m.Name, window, "pbab:"+moduleID, strings.TrimSpace(text))
	if err != nil {
		return reply, err
	}
	s.store.noteConversation(moduleID, instance, "user", strings.TrimSpace(text), "")
	if got := strings.TrimSpace(reply.Text); got != "" {
		s.store.noteConversation(moduleID, instance, "agent", got, "")
	}
	_ = s.store.flushConversation(moduleID)
	return reply, nil
}
