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
	// LocalModuleName is the internal rule-scope key for built-in functions and
	// the default value of the first slot (the scene is BAB by default). It is
	// never a substitute for the displayed project: a built-in event shows the
	// scene that was current when it was written (BAB, 家, ...).
	LocalModuleName       = ProjectBAB
	legacyLocalModuleName = "本地"
	InfoFormatV2          = 2

	ContextActive = "active"
	ContextGrayed = "grayed"

	BucketWrite = "write"
	BucketNone  = "none"

	GrayReasonOverflow          = "overflow"
	GrayReasonConfig            = "config"
	GrayReasonDismiss           = "agent_dismiss"
	GrayReasonRefreshed         = "query_refreshed"
	GrayReasonCommand           = "command_consumed"
	GrayReasonAuto              = "auto_expire"
	GrayReasonEmotionSuperseded = "emotion_superseded"
	GrayReasonEmotionExit       = "emotion_exit"

	// QueryDismissHint is appended to a query result event's text. It is part
	// of the event body, so it survives in the gray log after a dismissal.
	// The command keeps window semantics: reply 停用 in the query window, with
	// no [查询] prefix/body label.
	QueryDismissHint = "需停用请回复：停用"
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

// InfoGrayEntry is one event at the moment it became gray. It is persisted as
// one JSONL line under the real folder tree
// entity/info/logs/<写入记忆|不写记忆>/<模组>/<功能>/YYYY-MM-DD.jsonl;
// bucket/module/function stay in the entry too so the tree is self-describing.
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

// InfoStore owns context rules, the active set, gray state and the gray log
// for one agent. All methods are safe for concurrent use.
type InfoStore struct {
	mu       sync.Mutex
	agentDir string
	hub      *Hub
	rules    map[string]ContextRule
	active   map[string][]HubEvent
	// pinned holds time-limited rows (AutoGrayAt) that are exempt from normal
	// rule/config gray and from overflow while they are fresh. They are still
	// part of ActiveEntries/ContextText; Expire grays them with GrayReasonAuto.
	pinned  map[string]HubEvent
	grayIDs map[string]bool
	gray    []InfoGrayEntry
	graySeq int64
	managed bool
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
		pinned:   map[string]HubEvent{},
		grayIDs:  map[string]bool{},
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
			if s.grayIDs[eventKey(e)] {
				continue
			}
			s.admitLocked(e)
		}
	}
	return s
}

// defaultInfoRules mirrors the old observable context: the working channels
// kept their visibility, 身体 was a separate two-line layer and is now a normal
// configurable function with its current two entries. 现场 has retired and has
// no default rule (old rows stay readable in the gray log). Values not listed
// stay out of context (false/0) until someone configures them.
func defaultInfoRules() map[string]ContextRule {
	r := func(include bool, max int) ContextRule { return ContextRule{Include: include, Max: max} }
	return map[string]ContextRule{
		infoKey(LocalModuleName, FuncChat):       r(true, 30),
		infoKey(LocalModuleName, FuncRecall):     r(true, 10),
		infoKey(LocalModuleName, FuncBrain):      r(true, 10),
		infoKey(LocalModuleName, FuncSmallBrain): r(true, 5),
		infoKey(LocalModuleName, FuncTool):       r(true, 20),
		infoKey(LocalModuleName, FuncBody):       r(true, 2),
		infoKey(LocalModuleName, FuncPresence):   r(false, 0),
		infoKey(LocalModuleName, FuncDebug):      r(false, 0),
	}
}

func infoKey(module, function string) string { return module + "|" + function }

// infoModuleName returns the first slot exactly as it should be shown. Local
// events use the scene current at write time (BAB by default); module events
// keep their module id. The old interim value 本地 is only a read-layer alias.
func infoModuleName(project string) string {
	p := strings.TrimSpace(project)
	if p == "" || p == legacyLocalModuleName {
		return ProjectBAB
	}
	return p
}

// infoModuleScope returns the key used by context rules. Built-in functions
// are always the same local scope, even when the display value is a scene
// name; module functions keep their module id.
func infoModuleScope(e HubEvent) string {
	// Module events always carry their module source. Check that first so a
	// module function may also be named 对话/查询 without being folded into the
	// built-in scope.
	if strings.HasPrefix(strings.TrimSpace(e.Source), "pbab:") {
		return infoModuleName(e.Project)
	}
	if _, ok := functionSpecFor(infoFunctionName(e)); ok {
		return LocalModuleName
	}
	return infoModuleName(e.Project)
}

func infoFunctionName(e HubEvent) string {
	return displayFunction(fallback(strings.TrimSpace(e.Function), FuncChat))
}

// infoBucket uses the same memory eligibility gate as the rest of the
// launcher: only MemoryWorthy events go to the write tree. Empty text, debug
// rows, inferred knowledge and skip/digest material go to no-write.
func infoBucket(e HubEvent) string {
	if MemoryWorthy(e) {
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

// grayRoot is the real folder tree root: 写入记忆/不写记忆 → 模组 → 功能 →
// YYYY-MM-DD.jsonl. Each gray event is appended immediately to its leaf file.
func (s *InfoStore) grayRoot() string {
	return filepath.Join(s.agentDir, "entity", "info", "logs")
}

// legacyGrayPath is the old single-file gray log. It is read-only fallback for
// data roots that still contain it; new writes never go there and the old file
// is never rewritten. (Current user data was cleared; this only protects old
// data from loss.)
func (s *InfoStore) legacyGrayPath() string {
	return filepath.Join(s.agentDir, "entity", "info", "gray.jsonl")
}

func grayBucketDirName(bucket string) string {
	switch bucket {
	case BucketWrite:
		return "写入记忆"
	case BucketNone:
		return "不写记忆"
	default:
		return safeDirSegment(bucket)
	}
}

var reservedWindowsNames = map[string]bool{
	"CON": true, "PRN": true, "AUX": true, "NUL": true,
	"COM1": true, "COM2": true, "COM3": true, "COM4": true, "COM5": true,
	"COM6": true, "COM7": true, "COM8": true, "COM9": true,
	"LPT1": true, "LPT2": true, "LPT3": true, "LPT4": true, "LPT5": true,
	"LPT6": true, "LPT7": true, "LPT8": true, "LPT9": true,
}

// safeDirSegment turns a module/function/object name into one safe folder
// component. Display names in the entry stay untouched; only the folder name
// is normalised (invalid Windows characters -> _, trailing dots/spaces
// stripped, reserved device names prefixed, length bounded).
func safeDirSegment(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return "未命名"
	}
	var b strings.Builder
	for _, r := range name {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(`<>:"/\|?*`, r) {
			b.WriteRune('_')
			continue
		}
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	out = strings.TrimRight(out, ". ")
	if out == "" {
		return "未命名"
	}
	if rs := []rune(out); len(rs) > 64 {
		out = string(rs[:64])
		out = strings.TrimRight(out, ". ")
		if out == "" {
			return "未命名"
		}
	}
	if reservedWindowsNames[strings.ToUpper(out)] {
		out = "_" + out
	}
	return out
}

// grayEntryPath is the leaf file for an entry: bucket folder → module folder →
// function folder → local date file. The date comes from GrayAt.
func (s *InfoStore) grayEntryPath(entry InfoGrayEntry) string {
	day := time.Now().Format("2006-01-02")
	if t, err := time.Parse(time.RFC3339, entry.GrayAt); err == nil {
		day = t.Format("2006-01-02")
	}
	return filepath.Join(s.grayRoot(), grayBucketDirName(entry.Bucket), safeDirSegment(entry.Module), safeDirSegment(entry.Function), day+".jsonl")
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
		// Interim data used 本地 as the built-in module key. Normalize it to
		// the default BAB scope on read; the next save writes the single key.
		if strings.HasPrefix(k, legacyLocalModuleName+"|") {
			k = infoKey(LocalModuleName, strings.TrimPrefix(k, legacyLocalModuleName+"|"))
		}
		// 回忆 was called 回想 before the rename: old saved context rules must
		// keep applying to the same window without a data migration.
		if strings.HasSuffix(k, "|回想") {
			k = strings.TrimSuffix(k, "|回想") + "|" + FuncRecall
		}
		// 现场已退场：旧配置文件里的现场规则不再生效，也不进入 /context 列表；
		// 其他旧规则保持不变，下一次保存会自然去掉这个键。
		if k == infoKey(LocalModuleName, FuncSystem) || k == infoKey(LocalModuleName, FuncEmotion) {
			continue
		}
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
	// Load every leaf under the real folder tree.
	_ = filepath.Walk(s.grayRoot(), func(path string, info os.FileInfo, err error) error {
		if err != nil || info == nil || info.IsDir() {
			return nil
		}
		if !strings.HasSuffix(strings.ToLower(info.Name()), ".jsonl") {
			return nil
		}
		s.readGrayFileLocked(path)
		return nil
	})
	// Legacy single gray.jsonl is read-only fallback; never required, never
	// rewritten by new writes.
	s.readGrayFileLocked(s.legacyGrayPath())
	if len(s.gray) == 0 {
		return
	}
	// Files are split by bucket/module/function/date; graySeq is the global
	// order across them. Sort once after loading everything.
	sort.SliceStable(s.gray, func(i, j int) bool {
		if s.gray[i].GraySeq != s.gray[j].GraySeq {
			return s.gray[i].GraySeq < s.gray[j].GraySeq
		}
		if s.gray[i].GrayAt != s.gray[j].GrayAt {
			return s.gray[i].GrayAt < s.gray[j].GrayAt
		}
		return eventKey(s.gray[i].Event) < eventKey(s.gray[j].Event)
	})
	for _, e := range s.gray {
		if e.GraySeq > s.graySeq {
			s.graySeq = e.GraySeq
		}
		s.managed = true
	}
}

func (s *InfoStore) readGrayFileLocked(path string) {
	f, err := os.Open(path)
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
		// Old gray rows may still carry the pre-rename function name.
		e.Function = displayFunction(e.Function)
		if e.Module == legacyLocalModuleName {
			e.Module = infoModuleName(e.Event.Project)
		}
		key := eventKey(e.Event)
		if key == "" || s.grayIDs[key] {
			continue
		}
		s.grayIDs[key] = true
		s.gray = append(s.gray, e)
	}
}

func (s *InfoStore) ruleLocked(module, function string) ContextRule {
	if r, ok := s.rules[infoKey(module, function)]; ok {
		return r
	}
	if r, ok := s.rules[infoKey(LocalModuleName, function)]; ok && module == LocalModuleName {
		return r
	}
	// Every accessible module conversation is a [功能] window and every window
	// belongs to the one aggregated information hub. Module windows therefore
	// enter the unified context by default (a configured rule still wins).
	if module != "" && module != LocalModuleName {
		// 模组窗口默认留够一轮多人对话的历史；实际行数仍受用户单窗口设置与
		// overflow 规则约束。房间自己的 max_history 与这里不是同一个上限。
		return ContextRule{Include: true, Max: 60}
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
	if e.GrayOnAdmit != "" {
		e.GrayOnAdmit = ""
		s.grayLocked(e, GrayReasonCommand)
		return
	}
	s.admitLocked(e)
}

func (s *InfoStore) admitLocked(e HubEvent) {
	if e.EmotionPrompt != "" {
		s.admitEmotionPromptLocked(e)
		return
	}
	if e.AutoGrayAt > 0 {
		if time.Now().Unix() >= e.AutoGrayAt {
			s.grayLocked(e, GrayReasonAuto)
			return
		}
		e.ContextState = ContextActive
		e.GrayReason = ""
		e.GraySeq = 0
		s.pinned[eventKey(e)] = e
		return
	}
	module := infoModuleScope(e)
	function := infoFunctionName(e)
	key := infoKey(module, function)

	// 同一对象/同一问题再次查询：所有查询都自动结束旧结果（不只关系网）。
	// QueryTarget is the match key for every query kind (canonical object ID,
	// objects/modules, functions:<scope>, unknown:<question>). Same-name
	// ambiguous targets are only recorded as pending and never auto-end an
	// earlier result.
	if e.Actor == ActorResult && !e.QueryPending && strings.TrimSpace(e.QueryTarget) != "" {
		act := s.active[key]
		kept := make([]HubEvent, 0, len(act))
		for _, old := range act {
			if old.Actor == ActorResult && !old.QueryPending && old.QueryTarget == e.QueryTarget {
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

// admitEmotionPromptLocked is the dedicated [心情] channel. It is not governed
// by info_context rules; a new prompt replaces (grays) the old one, a transient
// prompt has an AutoGrayAt deadline, and a persistent prompt stays until the
// next replacement or an explicit threshold-exit clear.
func (s *InfoStore) admitEmotionPromptLocked(e HubEvent) {
	for id, old := range s.pinned {
		if old.EmotionPrompt == "" {
			continue
		}
		delete(s.pinned, id)
		s.grayLocked(old, GrayReasonEmotionSuperseded)
	}
	if e.EmotionPrompt == "clear" {
		return
	}
	if e.AutoGrayAt > 0 && time.Now().Unix() >= e.AutoGrayAt {
		s.grayLocked(e, GrayReasonAuto)
		return
	}
	e.ContextState = ContextActive
	e.GrayReason = ""
	e.GraySeq = 0
	s.pinned[eventKey(e)] = e
}

// ClearEmotionPrompt ends the active [心情] row (threshold exit / max change
// while below threshold). No new prompt is created.
func (s *InfoStore) ClearEmotionPrompt(reason string) int {
	if s == nil {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for id, e := range s.pinned {
		if e.EmotionPrompt == "" {
			continue
		}
		delete(s.pinned, id)
		s.grayLocked(e, reason)
		n++
	}
	return n
}

func (s *InfoStore) grayLocked(e HubEvent, reason string) {
	id := eventKey(e)
	if s.grayIDs[id] {
		return
	}
	delete(s.pinned, id)
	e.ContextState = ContextGrayed
	e.GrayReason = reason
	s.graySeq++
	e.GraySeq = s.graySeq
	module := infoModuleName(e.Project)
	function := infoFunctionName(e)
	entry := InfoGrayEntry{
		Event:      e,
		Line:       e.LineWith(Agent{}),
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
	// must not crash a chat turn. Tests read the leaf file to catch failures.
	// Real directory: 写入记忆|不写记忆 / 模组 / 功能 / YYYY-MM-DD.jsonl.
	if b, err := json.Marshal(entry); err == nil {
		path := s.grayEntryPath(entry)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err == nil {
			if f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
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

// DismissPrevious implements the confirmed query-window 停用 target rule:
// among the *active* query results, when several exist gray the previous
// (second-newest) result and keep the newest; when only one exists gray that
// one. If a same-query re-query already made the old result gray, only the new
// result remains active and 停用 ends it. Only results are touched; requests
// keep their normal quota lifecycle.
func (s *InfoStore) DismissPrevious() (string, bool) {
	if s == nil {
		return "", false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	type cand struct {
		id  string
		seq int64
	}
	cands := make([]cand, 0, 4)
	for _, act := range s.active {
		for _, e := range act {
			if e.Actor == ActorResult && infoFunctionName(e) == FuncTool && infoModuleScope(e) == LocalModuleName {
				cands = append(cands, cand{id: eventKey(e), seq: e.Seq})
			}
		}
	}
	if len(cands) == 0 {
		return "", false
	}
	sort.SliceStable(cands, func(i, j int) bool {
		if cands[i].seq != cands[j].seq {
			return cands[i].seq < cands[j].seq
		}
		return cands[i].id < cands[j].id
	})
	// 多条结果：停上一轮旧结果、保留最新；只有一条：灰该条。
	target := len(cands) - 1
	if len(cands) >= 2 {
		target = len(cands) - 2
	}
	id := cands[target].id
	if s.grayActiveByIDLocked(id, GrayReasonDismiss) {
		return id, true
	}
	return "", false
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
	if module == LocalModuleName && function == FuncEmotion {
		return fmt.Errorf("心情提示是固定生命周期，不能配置上下文")
	}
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
	if function == FuncEmotion {
		return fmt.Errorf("心情提示是固定生命周期，不能配置上下文")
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
		if f.ID == FuncEmotion {
			continue // [心情] has a fixed lifecycle, not a configurable context row.
		}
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
	s.expireLocked(time.Now())
	out := make([]HubEvent, 0)
	for _, act := range s.active {
		out = append(out, act...)
	}
	for _, pin := range s.pinned {
		out = append(out, pin)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Seq != out[j].Seq {
			return out[i].Seq < out[j].Seq
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// Expire grays pinned rows whose AutoGrayAt has passed. Safe to call on a
// timer and from read paths (which also makes tests independent of a ticker).
func (s *InfoStore) Expire(now time.Time) int {
	if s == nil {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.expireLocked(now)
}

func (s *InfoStore) expireLocked(now time.Time) int {
	if len(s.pinned) == 0 {
		return 0
	}
	due := make([]HubEvent, 0, len(s.pinned))
	for id, e := range s.pinned {
		if e.AutoGrayAt > 0 && now.Unix() >= e.AutoGrayAt {
			due = append(due, e)
			delete(s.pinned, id)
		}
	}
	if len(due) == 0 {
		return 0
	}
	// Gray in creation order for a stable log/UI sequence.
	sort.SliceStable(due, func(i, j int) bool {
		if due[i].Seq != due[j].Seq {
			return due[i].Seq < due[j].Seq
		}
		return due[i].ID < due[j].ID
	})
	for _, e := range due {
		s.grayLocked(e, GrayReasonAuto)
	}
	return len(due)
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
		if _, ok := functionSpecFor(infoFunctionName(e)); ok && e.EmotionPrompt == "" && e.AutoGrayAt == 0 {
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
	return s.ruleLocked(infoModuleScope(e), infoFunctionName(e))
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
		// Interim builds wrote 本地 into saved gray entries. Read them back
		// under the default BAB slot instead of showing two module groups.
		if e.Module == "" || e.Module == legacyLocalModuleName {
			e.Module = infoModuleName(e.Event.Project)
		}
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
