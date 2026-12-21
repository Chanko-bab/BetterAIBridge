package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Information-hub core: per-position context rules, the active→grayed state
// machine and the gray log that feeds memory. It sits beside the raw
// append-only Hub journal: the Hub keeps every event; InfoStore decides which
// events the agent may still see and records the moment they turn gray.
const (
	LocalModuleName = "本地"
	InfoFormatV2    = 2

	ContextActive = "active"
	ContextGrayed = "grayed"

	BucketWrite = "write"
	BucketNone  = "none"

	GrayReasonOverflow  = "overflow"
	GrayReasonConfig    = "config"
	GrayReasonDismiss   = "agent_dismiss"
	GrayReasonRefreshed = "query_refreshed"
	GrayReasonCommand   = "command_consumed"

	// QueryDismissHint is appended to a query result event's text. It is part
	// of the event body, so it survives in the gray log after a dismissal.
	QueryDismissHint = "需停用请回复[查询]停用"
)

// ContextRule is the per-position setting from the user's 信息统筹上下文栏.
type ContextRule struct {
	Include bool `json:"include"`
	Max     int  `json:"max"`
}

// InfoContextSetting is one row of the builtin-function context settings.
type InfoContextSetting struct {
	Function    string `json:"function"`
	DisplayName string `json:"displayName"`
	Include     bool   `json:"include"`
	Max         int    `json:"max"`
}

// InfoGrayEntry is one event at the moment it became gray. The gray log is a
// single append-only JSONL file; bucket/module/function are its tree keys.
type InfoGrayEntry struct {
	Event      HubEvent `json:"event"`
	Line       string   `json:"line,omitempty"`
	Bucket     string   `json:"bucket"`
	Module     string   `json:"module"`
	Function   string   `json:"function"`
	Object     string   `json:"object"`
	GraySeq    int64    `json:"graySeq"`
	GrayReason string   `json:"grayReason"`
	GrayAt     string   `json:"grayAt"`
}

type InfoLogFunction struct {
	Function   string          `json:"function"`
	Display    string          `json:"display"`
	Count      int             `json:"count"`
	Entries    []InfoGrayEntry `json:"entries"`
	WriteCount int             `json:"writeCount,omitempty"`
}

type InfoLogModule struct {
	Module    string            `json:"module"`
	Count     int               `json:"count"`
	Functions []InfoLogFunction `json:"functions"`
}

type InfoLogBucket struct {
	Bucket  string          `json:"bucket"`
	Label   string          `json:"label"`
	Count   int             `json:"count"`
	Modules []InfoLogModule `json:"modules"`
}

type InfoLogTree struct {
	Buckets []InfoLogBucket `json:"buckets"`
}

type queryResultRef struct {
	ID      string
	Seq     int64
	Kind    string
	Target  string
	Pending bool
}

// InfoStore owns context rules, the active set, gray state and the gray log
// for one agent. All methods are safe for concurrent use.
type InfoStore struct {
	mu       sync.Mutex
	agentDir string
	hub      *Hub
	rules    map[string]ContextRule
	active   map[string][]HubEvent
	grayIDs  map[string]bool
	gray     []InfoGrayEntry
	results  []queryResultRef
	seenRes  map[string]bool
	graySeq  int64
	managed  bool
}

// NewInfoStore loads saved context rules and the gray log, then rebuilds the
// active set from the raw Hub journal (events with Format 2 that are not in
// the gray log). Rebuilding writes a gray entry only if a replay actually
// overflows; untouched events and old rows are never rewritten.
func NewInfoStore(agentDir string, hub *Hub) *InfoStore {
	s := &InfoStore{
		agentDir: agentDir,
		hub:      hub,
		rules:    defaultInfoRules(),
		active:   map[string][]HubEvent{},
		grayIDs:  map[string]bool{},
		seenRes:  map[string]bool{},
	}
	s.loadConfigLocked()
	s.loadGrayLocked()
	if hub != nil {
		for _, e := range hub.Recent(5000) {
			if e.Format < InfoFormatV2 {
				continue
			}
			s.managed = true
			if e.Visibility == VisibilityDebug {
				continue
			}
			s.noteResultLocked(e)
			if s.grayIDs[eventKey(e)] {
				continue
			}
			s.admitLocked(e)
		}
	}
	return s
}

// defaultInfoRules mirrors the old observable context: the five working
// channels kept their visibility, 身体 was a separate two-line layer and is
// now a normal configurable function with its current two entries. Values not
// listed stay out of context (false/0) until someone configures them.
func defaultInfoRules() map[string]ContextRule {
	r := func(include bool, max int) ContextRule { return ContextRule{Include: include, Max: max} }
	return map[string]ContextRule{
		infoKey(LocalModuleName, FuncChat):       r(true, 30),
		infoKey(LocalModuleName, FuncRecall):     r(true, 10),
		infoKey(LocalModuleName, FuncBrain):      r(true, 10),
		infoKey(LocalModuleName, FuncSmallBrain): r(true, 5),
		infoKey(LocalModuleName, FuncSystem):     r(true, 10),
		infoKey(LocalModuleName, FuncTool):       r(true, 20),
		infoKey(LocalModuleName, FuncBody):       r(true, 2),
		infoKey(LocalModuleName, FuncEmotion):    r(false, 0),
		infoKey(LocalModuleName, FuncPresence):   r(false, 0),
		infoKey(LocalModuleName, FuncDebug):      r(false, 0),
	}
}

func infoKey(module, function string) string { return module + "|" + function }

// infoModuleName normalises the first slot: local builtins are 本地; module
// events keep the project/module value they were written with.
func infoModuleName(project string) string {
	p := strings.TrimSpace(project)
	if p == "" || p == ProjectBAB || p == LocalModuleName {
		return LocalModuleName
	}
	return p
}

func infoFunctionName(e HubEvent) string {
	return displayFunction(fallback(strings.TrimSpace(e.Function), FuncChat))
}

// infoBucket is the provisional two-bucket mapping for newly written events:
// explicit write material (chat and other MemoryWrite events) goes to the
// write tree; everything else goes to no-write. Old digest/skip rows are not
// migrated here (their migration is still undecided).
func infoBucket(e HubEvent) string {
	if e.Memory == MemoryWrite && e.Visibility != VisibilityDebug {
		return BucketWrite
	}
	return BucketNone
}

func infoObjectLabel(e HubEvent) string {
	switch e.Actor {
	case ActorAgent:
		return "我"
	case ActorResult:
		return "结果"
	case ActorUser:
		return "用户"
	default:
		return e.Actor
	}
}

func eventKey(e HubEvent) string {
	if strings.TrimSpace(e.ID) != "" {
		return e.ID
	}
	return fmt.Sprintf("seq:%d", e.Seq)
}

func (s *InfoStore) grayPath() string {
	return filepath.Join(s.agentDir, "entity", "info", "gray.jsonl")
}

func (s *InfoStore) configPath() string {
	return filepath.Join(s.agentDir, "entity", "state", "info_context.json")
}

func (s *InfoStore) loadConfigLocked() {
	b, err := os.ReadFile(s.configPath())
	if err != nil {
		return
	}
	var f struct {
		Rules map[string]ContextRule `json:"rules"`
	}
	if json.Unmarshal(b, &f) != nil {
		return
	}
	for k, v := range f.Rules {
		if v.Max < 0 {
			v.Max = 0
		}
		s.rules[k] = v
	}
}

func (s *InfoStore) saveConfigLocked() error {
	b, err := json.MarshalIndent(struct {
		Rules map[string]ContextRule `json:"rules"`
	}{Rules: s.rules}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.configPath()), 0o755); err != nil {
		return err
	}
	return os.WriteFile(s.configPath(), append(b, '\n'), 0o644)
}

func (s *InfoStore) loadGrayLocked() {
	f, err := os.Open(s.grayPath())
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var e InfoGrayEntry
		if json.Unmarshal([]byte(line), &e) != nil {
			continue
		}
		s.gray = append(s.gray, e)
		s.grayIDs[eventKey(e.Event)] = true
		if e.GraySeq > s.graySeq {
			s.graySeq = e.GraySeq
		}
		s.managed = true
	}
}

func (s *InfoStore) ruleLocked(module, function string) ContextRule {
	if r, ok := s.rules[infoKey(module, function)]; ok {
		return r
	}
	if r, ok := s.rules[infoKey(LocalModuleName, function)]; ok && module == LocalModuleName {
		return r
	}
	return ContextRule{}
}

// Managed reports whether any Format-2 event exists for this agent. Once it
// is true the kernel reads context from InfoStore instead of the legacy
// LiveWindow. Before that, old rows keep their legacy rendering/window.
func (s *InfoStore) Managed() bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.managed
}

// Admit takes an event that was already written to the raw Hub journal and
// applies context rules: debug is dropped, transient commands are logged as
// gray immediately, excluded positions are logged as gray, and overflow grays
// the oldest active entries of the same position.
func (s *InfoStore) Admit(e HubEvent) {
	if s == nil || e.Format < InfoFormatV2 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.managed = true
	if e.Visibility == VisibilityDebug {
		return
	}
	s.noteResultLocked(e)
	if e.GrayOnAdmit != "" {
		e.GrayOnAdmit = ""
		s.grayLocked(e, GrayReasonCommand)
		return
	}
	s.admitLocked(e)
}

func (s *InfoStore) admitLocked(e HubEvent) {
	module := infoModuleName(e.Project)
	function := infoFunctionName(e)
	key := infoKey(module, function)

	// A fresh detail query for the same object at the same position ends the
	// previous result for that object. Ambiguous (same-name) targets are only
	// recorded as pending and never supersede an earlier result.
	if e.Actor == ActorResult && e.QueryKind == "object" && strings.TrimSpace(e.QueryTarget) != "" && !e.QueryPending {
		act := s.active[key]
		kept := make([]HubEvent, 0, len(act))
		for _, old := range act {
			if old.Actor == ActorResult && old.QueryKind == "object" && old.QueryTarget == e.QueryTarget {
				s.grayLocked(old, GrayReasonRefreshed)
				continue
			}
			kept = append(kept, old)
		}
		if len(kept) == 0 {
			delete(s.active, key)
		} else {
			s.active[key] = kept
		}
	}

	rule := s.ruleLocked(module, function)
	if !rule.Include || rule.Max <= 0 {
		s.grayLocked(e, GrayReasonConfig)
		return
	}
	e.ContextState = ContextActive
	e.GrayReason = ""
	e.GraySeq = 0
	act := append(s.active[key], e)
	for len(act) > rule.Max {
		old := act[0]
		act = act[1:]
		s.grayLocked(old, GrayReasonOverflow)
	}
	s.active[key] = act
}

// noteResultLocked remembers every query result (active or gray) in sequence
// order so [查询]停用 can target the previous round, not the newest result.
func (s *InfoStore) noteResultLocked(e HubEvent) {
	if e.Actor != ActorResult || infoFunctionName(e) != FuncTool {
		return
	}
	id := eventKey(e)
	if s.seenRes[id] {
		return
	}
	s.seenRes[id] = true
	s.results = append(s.results, queryResultRef{ID: id, Seq: e.Seq, Kind: e.QueryKind, Target: e.QueryTarget, Pending: e.QueryPending})
}

func (s *InfoStore) grayLocked(e HubEvent, reason string) {
	id := eventKey(e)
	if s.grayIDs[id] {
		return
	}
	e.ContextState = ContextGrayed
	e.GrayReason = reason
	s.graySeq++
	e.GraySeq = s.graySeq
	module := infoModuleName(e.Project)
	function := infoFunctionName(e)
	entry := InfoGrayEntry{
		Event:      e,
		Bucket:     infoBucket(e),
		Module:     module,
		Function:   function,
		Object:     infoObjectLabel(e),
		GraySeq:    s.graySeq,
		GrayReason: reason,
		GrayAt:     time.Now().Format(time.RFC3339),
	}
	s.grayIDs[id] = true
	s.gray = append(s.gray, entry)
	// The in-memory transition is authoritative; failing to append the log
	// must not crash a chat turn. Tests read the file to catch write failures.
	if b, err := json.Marshal(entry); err == nil {
		if err := os.MkdirAll(filepath.Dir(s.grayPath()), 0o755); err == nil {
			if f, err := os.OpenFile(s.grayPath(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
				_, _ = f.Write(append(b, '\n'))
				_ = f.Close()
			}
		}
	}
}

func (s *InfoStore) activeByIDLocked(id string) (string, int) {
	for key, act := range s.active {
		for i, e := range act {
			if eventKey(e) == id {
				return key, i
			}
		}
	}
	return "", -1
}

func (s *InfoStore) grayActiveByIDLocked(id, reason string) bool {
	key, idx := s.activeByIDLocked(id)
	if idx < 0 {
		return false
	}
	act := s.active[key]
	e := act[idx]
	act = append(act[:idx], act[idx+1:]...)
	if len(act) == 0 {
		delete(s.active, key)
	} else {
		s.active[key] = act
	}
	s.grayLocked(e, reason)
	return true
}

// DismissPrevious implements the user's 停用 target rule: end the previous
// round's result, never the newest result by default. With only one round in
// history its result is the only candidate. If the previous candidate was
// already grayed (for example by a same-object re-query), nothing is grayed
// and the newest result stays untouched.
func (s *InfoStore) DismissPrevious() (string, bool) {
	if s == nil {
		return "", false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.results) == 0 {
		return "", false
	}
	latest := len(s.results) - 1
	target := -1
	for i := latest - 1; i >= 0; i-- {
		if s.isActiveLocked(s.results[i].ID) {
			target = i
			break
		}
	}
	if target < 0 && len(s.results) == 1 && s.isActiveLocked(s.results[0].ID) {
		target = 0
	}
	if target < 0 {
		return "", false
	}
	id := s.results[target].ID
	if s.grayActiveByIDLocked(id, GrayReasonDismiss) {
		return id, true
	}
	return "", false
}

func (s *InfoStore) isActiveLocked(id string) bool {
	_, idx := s.activeByIDLocked(id)
	return idx >= 0
}

// SetRule updates one position's include/max, persists it and immediately
// applies it: entries that no longer fit turn gray with reason config; raising
// the max or re-enabling never revives a gray entry.
func (s *InfoStore) SetRule(module, function string, rule ContextRule) error {
	if s == nil {
		return fmt.Errorf("信息统筹未就绪")
	}
	if rule.Max < 0 {
		return fmt.Errorf("最多几条不能为负")
	}
	module = infoModuleName(module)
	function = displayFunction(fallback(strings.TrimSpace(function), FuncChat))
	s.mu.Lock()
	defer s.mu.Unlock()
	key := infoKey(module, function)
	s.rules[key] = rule
	if err := s.saveConfigLocked(); err != nil {
		return err
	}
	act := s.active[key]
	if len(act) == 0 {
		return nil
	}
	keepFrom := 0
	if !rule.Include || rule.Max <= 0 {
		keepFrom = len(act)
	} else if len(act) > rule.Max {
		keepFrom = len(act) - rule.Max
	}
	for i := 0; i < keepFrom; i++ {
		s.grayLocked(act[i], GrayReasonConfig)
	}
	if keepFrom == 0 {
		return nil
	}
	kept := append([]HubEvent(nil), act[keepFrom:]...)
	if len(kept) == 0 {
		delete(s.active, key)
	} else {
		s.active[key] = kept
	}
	return nil
}

// SetLocalRule is SetRule for a builtin (本地) function.
func (s *InfoStore) SetLocalRule(function string, include bool, max int) error {
	if _, ok := functionSpecFor(function); !ok {
		return fmt.Errorf("未知的内置功能：%s", function)
	}
	return s.SetRule(LocalModuleName, function, ContextRule{Include: include, Max: max})
}

// Settings lists the builtin context settings in the catalog's order.
func (s *InfoStore) Settings() []InfoContextSetting {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]InfoContextSetting, 0, len(builtinFunctions))
	for _, f := range builtinFunctions {
		r := s.rules[infoKey(LocalModuleName, f.ID)]
		out = append(out, InfoContextSetting{Function: f.ID, DisplayName: f.DisplayName, Include: r.Include, Max: r.Max})
	}
	return out
}

// ActiveEntries returns copies of all active events in sequence order.
func (s *InfoStore) ActiveEntries() []HubEvent {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]HubEvent, 0)
	for _, act := range s.active {
		out = append(out, act...)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Seq != out[j].Seq {
			return out[i].Seq < out[j].Seq
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// ContextText renders the active information-hub layer for the agent. Only
// active entries are read; there is no extra round/character/total cap.
func (s *InfoStore) ContextText(a Agent) (string, int) {
	events := s.ActiveEntries()
	lines := make([]string, 0, len(events))
	for _, e := range events {
		if e.Visibility == VisibilityDebug {
			continue
		}
		if _, ok := functionSpecFor(infoFunctionName(e)); ok {
			r := s.ruleFor(e)
			if !r.Include {
				continue
			}
		}
		if line := e.LineWith(a); line != "" {
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		return "", 0
	}
	return strings.Join(lines, "\n"), len(lines)
}

func (s *InfoStore) ruleFor(e HubEvent) ContextRule {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ruleLocked(infoModuleName(e.Project), infoFunctionName(e))
}

// GrayEntries returns gray entries in gray order, filling the rendered line.
func (s *InfoStore) GrayEntries(a Agent) []InfoGrayEntry {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]InfoGrayEntry, len(s.gray))
	for i, e := range s.gray {
		e.Line = e.Event.LineWith(a)
		out[i] = e
	}
	return out
}

// WriteMemoryEntries is the only gray-log view a memory writer may consume:
// events in the 写入记忆 bucket that have already turned gray. Active events
// and 不写记忆 events never appear here.
func (s *InfoStore) WriteMemoryEntries(a Agent) []InfoGrayEntry {
	all := s.GrayEntries(a)
	out := make([]InfoGrayEntry, 0, len(all))
	for _, e := range all {
		if e.Bucket == BucketWrite {
			out = append(out, e)
		}
	}
	return out
}

// GrayTree groups the gray log as 写入记忆/不写记忆 → 模组 → 功能. Empty
// buckets/modules/functions are omitted. Buckets always appear in write,
// none order; modules and functions are sorted for stable UI.
func (s *InfoStore) GrayTree(a Agent) InfoLogTree {
	entries := s.GrayEntries(a)
	tree := InfoLogTree{Buckets: []InfoLogBucket{
		{Bucket: BucketWrite, Label: "写入记忆", Modules: []InfoLogModule{}},
		{Bucket: BucketNone, Label: "不写记忆", Modules: []InfoLogModule{}},
	}}
	index := map[string]int{BucketWrite: 0, BucketNone: 1}
	for _, e := range entries {
		bi, ok := index[e.Bucket]
		if !ok {
			continue
		}
		b := &tree.Buckets[bi]
		b.Count++
		mi := -1
		for i := range b.Modules {
			if b.Modules[i].Module == e.Module {
				mi = i
				break
			}
		}
		if mi < 0 {
			b.Modules = append(b.Modules, InfoLogModule{Module: e.Module})
			mi = len(b.Modules) - 1
		}
		m := &b.Modules[mi]
		m.Count++
		fi := -1
		for i := range m.Functions {
			if m.Functions[i].Function == e.Function {
				fi = i
				break
			}
		}
		if fi < 0 {
			m.Functions = append(m.Functions, InfoLogFunction{Function: e.Function})
			fi = len(m.Functions) - 1
		}
		f := &m.Functions[fi]
		f.Count++
		f.Entries = append(f.Entries, e)
	}
	for i := range tree.Buckets {
		sort.SliceStable(tree.Buckets[i].Modules, func(a, b int) bool {
			return tree.Buckets[i].Modules[a].Module < tree.Buckets[i].Modules[b].Module
		})
		for j := range tree.Buckets[i].Modules {
			mod := &tree.Buckets[i].Modules[j]
			sort.SliceStable(mod.Functions, func(a, b int) bool {
				return mod.Functions[a].Function < mod.Functions[b].Function
			})
			for k := range mod.Functions {
				mod.Functions[k].Display = displayFunction(mod.Functions[k].Function)
			}
		}
	}
	return tree
}
