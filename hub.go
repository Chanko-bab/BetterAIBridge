package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Knowledge says how the agent came to know an event. It is a small closed set
// on purpose: mechanism events must never claim more than they can know.
const (
	KnowledgeInteroception = "interoception" // felt from the inside
	KnowledgeObserved      = "observed"      // directly seen/heard
	KnowledgeTold          = "told"          // the user told her
	KnowledgeCapability    = "capability"    // something the program did
	KnowledgeInferred      = "inferred"      // derived; never written to memory
)

// Visibility separates what the agent may see from debug-only plumbing.
const (
	VisibilityAgent = "agent"
	VisibilityDebug = "debug"
)

// Memory says what the memory gate should do with an event.
const (
	MemoryWrite  = "write"  // append a line to entity/memory/YYYY.MM.DD.txt
	MemoryDigest = "digest" // hub only; the small brain may summarise it later
	MemorySkip   = "skip"   // plumbing; not memory material at all
)

// Intent is what the router should do with an event, mirroring the bridge
// design: call → invoke a tool/function, reply → enter the reply aggregation,
// hint → context only, never a reply and never memory.
const (
	IntentCall  = "call"
	IntentReply = "reply"
	IntentHint  = "hint"
)

// Capability names a function may declare, mirroring the bridge design doc.
const (
	CapCallable  = "callable"
	CapReplyable = "replyable"
	CapHintOnly  = "hint_only"
)

// FunctionSpec is the launcher-internal equivalent of a module function
// registration. It says what a [功能] can do, which intent its events default
// to, and how they touch memory.
type FunctionSpec struct {
	Project       string   `json:"project"`
	ID            string   `json:"id"`
	DisplayName   string   `json:"displayName"`
	Capabilities  []string `json:"capabilities"`
	DefaultIntent string   `json:"defaultIntent"`
	Memory        string   `json:"memory"`
	AggregateMS   int      `json:"aggregateMs,omitempty"`
	MaxBatch      int      `json:"maxBatch,omitempty"`
}

// builtinFunctions are the functions the launcher itself exposes today.
// Modules register their own functions through the bridge shell.
var builtinFunctions = []FunctionSpec{
	{Project: ProjectBAB, ID: FuncChat, DisplayName: "聊天", Capabilities: []string{CapReplyable}, DefaultIntent: IntentReply, Memory: MemoryWrite},
	{Project: ProjectBAB, ID: FuncRecall, DisplayName: "回忆", Capabilities: []string{CapReplyable}, DefaultIntent: IntentReply, Memory: MemoryWrite},
	{Project: ProjectBAB, ID: FuncBrain, DisplayName: "大脑", Capabilities: []string{CapHintOnly}, DefaultIntent: IntentHint, Memory: MemoryDigest},
	{Project: ProjectBAB, ID: FuncSmallBrain, DisplayName: "小脑", Capabilities: []string{CapCallable, CapHintOnly}, DefaultIntent: IntentHint, Memory: MemorySkip},
	{Project: ProjectBAB, ID: FuncSystem, DisplayName: "系统", Capabilities: []string{CapHintOnly}, DefaultIntent: IntentHint, Memory: MemorySkip},
	{Project: ProjectBAB, ID: FuncDebug, DisplayName: "调试", Capabilities: []string{CapHintOnly}, DefaultIntent: IntentHint, Memory: MemorySkip},
	{Project: ProjectBAB, ID: FuncPresence, DisplayName: "状态", Capabilities: []string{CapHintOnly}, DefaultIntent: IntentHint, Memory: MemorySkip},
}

// BuiltinFunctions returns a copy of the launcher's own function catalog.
func BuiltinFunctions() []FunctionSpec {
	out := make([]FunctionSpec, len(builtinFunctions))
	copy(out, builtinFunctions)
	return out
}

// functionSpecFor looks a function up in the builtin catalog.
func functionSpecFor(function string) (FunctionSpec, bool) {
	for _, spec := range builtinFunctions {
		if spec.ID == function {
			return spec, true
		}
	}
	return FunctionSpec{}, false
}

// validIntent reports whether s is one of the three intents.
func validIntent(s string) bool {
	switch s {
	case IntentCall, IntentReply, IntentHint:
		return true
	}
	return false
}

// validCapability reports whether s is a known function capability.
func validCapability(s string) bool {
	switch s {
	case CapCallable, CapReplyable, CapHintOnly:
		return true
	}
	return false
}

// defaultIntent is the router fallback when the caller did not declare one.
func defaultIntent(e HubEvent) string {
	if spec, ok := functionSpecFor(e.Function); ok && validIntent(spec.DefaultIntent) {
		return spec.DefaultIntent
	}
	switch e.Function {
	case FuncChat, FuncRecall:
		return IntentReply
	case FuncBrain, FuncSmallBrain, FuncSystem, FuncDebug, FuncPresence:
		return IntentHint
	}
	return IntentReply
}

// HubEvent is the single normalized event shape. All sources (chat, abilities,
// small brain, modules) write here; only this hub is replayed to the agent.
type HubEvent struct {
	Seq      int64  `json:"seq,omitempty"`
	ID       string `json:"id,omitempty"`
	At       string `json:"at"`
	Project  string `json:"project"`
	Function string `json:"function"`
	Actor    string `json:"actor"`
	Text     string `json:"text"`
	// Summary 只给人看：例如“愤怒 +2、理智 -1”。它不参与提示词，
	// 智能体只读 Text 里的那句内心话。
	Summary    string   `json:"summary,omitempty"`
	Intent     string   `json:"intent,omitempty"`
	References []string `json:"references,omitempty"`
	Knowledge  string   `json:"knowledge,omitempty"`
	Importance int      `json:"importance,omitempty"`
	Visibility string   `json:"visibility,omitempty"`
	Memory     string   `json:"memory,omitempty"`
	Cooldown   string   `json:"cooldown,omitempty"`
	// Cool overrides the default cooldown window for this event only. Zero
	// means hubCooldownWindow; it is not persisted.
	Cool   time.Duration `json:"-"`
	Source string        `json:"source,omitempty"`
}

// Line renders one event the way the timeline shows it:
// [HH:MM][项目][功能][对象]：事件. The prompt reuses it verbatim so that what
// the agent reads and what the user reads are the same line.
//
// The object slot is a label, not a role word: the agent's own events say 「我」,
// the user's say the nickname they gave. Callers that know the agent use
// LineWith; Line is the bare fallback (no nickname available).
func (e HubEvent) Line() string {
	return e.LineWith(Agent{})
}

// LineWith is Line with the agent's names available for the object slot.
func (e HubEvent) LineWith(a Agent) string {
	clock := e.At
	if t, err := time.Parse("2006-01-02 15:04", e.At); err == nil {
		clock = t.Format("15:04")
	} else if len(e.At) >= 5 {
		clock = e.At[len(e.At)-5:]
	}
	project := e.Project
	if project == "" {
		project = "BAB"
	}
	return fmt.Sprintf("[%s][%s][%s][%s]：%s", clock, project, displayFunction(e.Function), slotLabel(a, e.Actor), e.Text)
}

// displayFunction maps legacy function names onto the single thinker. Old rows
// still say 小脑 or 调试; new rows never do.
func displayFunction(f string) string {
	if f == FuncSmallBrain || f == FuncDebug {
		return FuncBrain
	}
	return f
}

// Hub is a tiny append-only JSONL event log plus the memory gate. It has no
// model or network dependency: writing an event and deciding whether it may
// become a memory are both local and deterministic.
type Hub struct {
	mu       sync.Mutex
	path     string
	seq      int64
	cooldown map[string]time.Time
}

func NewHub(agentDir string) *Hub {
	h := &Hub{
		path:     filepath.Join(agentDir, "entity", "state", "message_hub.jsonl"),
		cooldown: map[string]time.Time{},
	}
	h.seq = h.lastSeq()
	return h
}

// lastSeq reads the highest seq already on disk so restarts keep it monotonic.
func (h *Hub) lastSeq() int64 {
	b, err := os.ReadFile(h.path)
	if err != nil {
		return 0
	}
	lines := bytes.Split(b, []byte{'\n'})
	for i := len(lines) - 1; i >= 0; i-- {
		line := bytes.TrimSpace(lines[i])
		if len(line) == 0 {
			continue
		}
		var e HubEvent
		if json.Unmarshal(line, &e) == nil && e.Seq > 0 {
			return e.Seq
		}
	}
	return 0
}

// LastSeq is the seq of the newest event on disk. The brain-eval queue uses it
// to tag a judgement with the line it belongs to.
func (h *Hub) LastSeq() int64 {
	if h == nil {
		return 0
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.seq
}

// Emit normalises the event, checks the cooldown key, appends it, and reports
// whether it was actually written. importance==3 bypasses the cooldown.
func (h *Hub) Emit(e HubEvent) (bool, error) {
	if h == nil {
		return false, nil
	}
	return h.emit(&e)
}

// EmitRef is Emit for callers that need the assigned id, so a reply can point
// back at the event it answers.
func (h *Hub) EmitRef(e *HubEvent) (bool, error) {
	if h == nil || e == nil {
		return false, nil
	}
	return h.emit(e)
}

func (h *Hub) emit(e *HubEvent) (bool, error) {
	now := time.Now()
	if strings.TrimSpace(e.At) == "" {
		e.At = now.Format("2006-01-02 15:04")
	}
	if strings.TrimSpace(e.Project) == "" {
		e.Project = ProjectBAB
	}
	if strings.TrimSpace(e.Function) == "" {
		e.Function = FuncChat
	}
	if strings.TrimSpace(e.Actor) == "" {
		e.Actor = ActorAgent
	}
	if strings.TrimSpace(e.Knowledge) == "" {
		e.Knowledge = KnowledgeObserved
	}
	if strings.TrimSpace(e.Visibility) == "" {
		e.Visibility = VisibilityAgent
	}
	if !validIntent(strings.TrimSpace(e.Intent)) {
		e.Intent = defaultIntent(*e)
	}
	if strings.TrimSpace(e.Memory) == "" {
		if spec, ok := functionSpecFor(e.Function); ok {
			e.Memory = spec.Memory
		} else {
			e.Memory = classifyMemory(*e)
		}
		// A pure hint is not a memory line: if the function would normally
		// write, a hint event degrades to digest. An explicit Memory=write is
		// still honoured, because the writer already appended the memory line
		// itself (the meeting line is the one example).
		if e.Intent == IntentHint && e.Memory == MemoryWrite {
			e.Memory = MemoryDigest
		}
	}
	// Debug plumbing never becomes memory, no matter what the caller said.
	if e.Visibility == VisibilityDebug {
		e.Memory = MemorySkip
	}
	if strings.TrimSpace(e.Text) == "" {
		return false, nil
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	if e.Cooldown != "" && e.Importance < 3 {
		window := hubCooldownWindow
		if e.Cool > 0 {
			window = e.Cool
		}
		if last, ok := h.cooldown[e.Cooldown]; ok && now.Sub(last) < window {
			return false, nil
		}
	}
	h.seq++
	e.Seq = h.seq
	e.ID = fmt.Sprintf("%s-%d", now.Format("20060102T150405"), e.Seq)

	if err := os.MkdirAll(filepath.Dir(h.path), 0o755); err != nil {
		return false, err
	}
	b, err := json.Marshal(e)
	if err != nil {
		return false, err
	}
	f, err := os.OpenFile(h.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return false, err
	}
	defer f.Close()
	if _, err := f.Write(append(b, '\n')); err != nil {
		return false, err
	}
	if e.Cooldown != "" {
		h.cooldown[e.Cooldown] = now
	}
	return true, nil
}

// Append keeps the old call shape for callers that do not care about the gate.
func (h *Hub) Append(e HubEvent) error {
	_, err := h.Emit(e)
	return err
}

// classifyMemory is the default when the caller did not say. Only chat, recall
// and explicit brain lines are memory material; everything else is digested or
// skipped.
func classifyMemory(e HubEvent) string {
	switch e.Function {
	case FuncChat:
		return MemoryWrite
	case FuncRecall:
		return MemoryWrite
	case FuncBrain:
		return MemoryDigest
	case FuncSmallBrain, FuncSystem, FuncPresence:
		return MemorySkip
	default:
		return MemorySkip
	}
}

// MemoryWorthy reports whether this event may be copied into the memory file.
// debug events and inferred knowledge are never memory material.
func MemoryWorthy(e HubEvent) bool {
	if strings.TrimSpace(e.Text) == "" {
		return false
	}
	if e.Visibility == VisibilityDebug {
		return false
	}
	if e.Knowledge == KnowledgeInferred {
		return false
	}
	return e.Memory == MemoryWrite
}

// FormatEvent is the human/LLM-readable line from the design document.
func FormatEvent(e HubEvent) string {
	at := strings.TrimSpace(e.At)
	if at == "" {
		at = time.Now().Format("2006-01-02 15:04")
	}
	project := fallback(e.Project, ProjectBAB)
	function := fallback(e.Function, FuncChat)
	actor := fallback(e.Actor, ActorAgent)
	return "[" + at + "][" + project + "][" + function + "][" + actor + "]：" + e.Text
}

func fallback(s, d string) string {
	if strings.TrimSpace(s) == "" {
		return d
	}
	return s
}

// normalize fills the defaults for events read back from disk, including lines
// written before the v2 fields existed.
func (e *HubEvent) normalize() {
	if strings.TrimSpace(e.Project) == "" {
		e.Project = ProjectBAB
	}
	if strings.TrimSpace(e.Function) == "" {
		e.Function = FuncChat
	}
	if strings.TrimSpace(e.Actor) == "" {
		e.Actor = ActorAgent
	}
	if strings.TrimSpace(e.Knowledge) == "" {
		e.Knowledge = KnowledgeObserved
	}
	if strings.TrimSpace(e.Visibility) == "" {
		e.Visibility = VisibilityAgent
	}
	if !validIntent(strings.TrimSpace(e.Intent)) {
		e.Intent = defaultIntent(*e)
	}
	if strings.TrimSpace(e.Memory) == "" {
		e.Memory = MemorySkip
	}
	if e.Visibility == VisibilityDebug {
		e.Memory = MemorySkip
	}
}

// RecentSince returns at most n events from the last `cutoff` onwards, oldest
// first. The log page is a window over the file, not the whole file.
func (h *Hub) RecentSince(n int, cutoff time.Time) []HubEvent {
	if h == nil {
		return nil
	}
	if n <= 0 {
		n = 1000
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	b, err := os.ReadFile(h.path)
	if err != nil {
		return nil
	}
	lines := bytes.Split(b, []byte{'\n'})
	out := make([]HubEvent, 0, n)
	for i := len(lines) - 1; i >= 0 && len(out) < n; i-- {
		line := bytes.TrimSpace(lines[i])
		if len(line) == 0 {
			continue
		}
		var e HubEvent
		if json.Unmarshal(line, &e) != nil {
			continue
		}
		if !cutoff.IsZero() {
			if at, ok := parseArchiveTime(e.At); !ok || at.Before(cutoff) {
				continue
			}
		}
		e.normalize()
		out = append(out, e)
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out
}

// Recent returns the last n events in chronological order.
func (h *Hub) Recent(n int) []HubEvent {
	if h == nil {
		return nil
	}
	if n <= 0 {
		n = 20
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	b, err := os.ReadFile(h.path)
	if err != nil {
		return nil
	}
	lines := bytes.Split(b, []byte{'\n'})
	out := make([]HubEvent, 0, n)
	for i := len(lines) - 1; i >= 0 && len(out) < n; i-- {
		line := bytes.TrimSpace(lines[i])
		if len(line) == 0 {
			continue
		}
		var e HubEvent
		if json.Unmarshal(line, &e) == nil {
			e.normalize()
			out = append(out, e)
		}
	}
	// reverse back to chronological order
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out
}

// PromptHistory returns the last n lines as text. It is intentionally not
// injected automatically: callers decide whether this turn needs it.
func (h *Hub) PromptHistory(n int) string {
	events := h.Recent(n)
	lines := make([]string, 0, len(events))
	for _, e := range events {
		lines = append(lines, FormatEvent(e))
	}
	return strings.Join(lines, "\n")
}

// HubStat is one row of the --hub-stats report.
type HubStat struct {
	Function string `json:"function"`
	Memory   string `json:"memory"`
	Count    int    `json:"count"`
}

// Stats counts events since a cut-off by function and memory class.
func (h *Hub) Stats(since time.Time) []HubStat {
	if h == nil {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	b, err := os.ReadFile(h.path)
	if err != nil {
		return nil
	}
	counts := map[string]*HubStat{}
	for _, line := range bytes.Split(b, []byte{'\n'}) {
		line = bytes.TrimSpace(line)
		if len(line) == 0 {
			continue
		}
		var e HubEvent
		if json.Unmarshal(line, &e) != nil {
			continue
		}
		e.normalize()
		if at, err := time.ParseInLocation("2006-01-02 15:04", e.At, time.Local); err == nil && at.Before(since) {
			continue
		}
		key := e.Function + "|" + e.Memory
		row, ok := counts[key]
		if !ok {
			row = &HubStat{Function: e.Function, Memory: e.Memory}
			counts[key] = row
		}
		row.Count++
	}
	out := make([]HubStat, 0, len(counts))
	for _, row := range counts {
		out = append(out, *row)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		if out[i].Function != out[j].Function {
			return out[i].Function < out[j].Function
		}
		return out[i].Memory < out[j].Memory
	})
	return out
}

const hubCooldownWindow = 10 * time.Minute
