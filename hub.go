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

// Intent is the router's coarse reading of an event, borrowed from the module
// bridge design (call / reply / hint). It is stored now so the bridge can be
// layered on later without rewriting the log format.
const (
	IntentCall  = "call"  // a capability call; the agent invoked something
	IntentReply = "reply" // conversational material to be answered
	IntentHint  = "hint"  // context only; never answered directly
)

// Memory says what the memory gate should do with an event.
const (
	MemoryWrite  = "write"  // append a line to entity/memory/YYYY.MM.DD.txt
	MemoryDigest = "digest" // hub only; the small brain may summarise it later
	MemorySkip   = "skip"   // plumbing; not memory material at all
)

// HubEvent is the single normalized event shape. All sources (chat, abilities,
// small brain, modules) write here; only this hub is replayed to the agent.
type HubEvent struct {
	Seq        int64  `json:"seq,omitempty"`
	ID         string `json:"id,omitempty"`
	At         string `json:"at"`
	Project    string `json:"project"`
	Function   string `json:"function"`
	Actor      string `json:"actor"`
	Text       string `json:"text"`
	Knowledge  string `json:"knowledge,omitempty"`
	Intent     string `json:"intent,omitempty"`
	Importance int    `json:"importance,omitempty"`
	Visibility string `json:"visibility,omitempty"`
	Memory     string `json:"memory,omitempty"`
	Cooldown   string `json:"cooldown,omitempty"`
	Source     string `json:"source,omitempty"`
	// References points back at the events a reply is built from. The module
	// bridge design requires it, so the field exists before the bridge does.
	References []string `json:"references,omitempty"`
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

// Emit normalises the event, checks the cooldown key, appends it, and reports
// whether it was actually written. importance==3 bypasses the cooldown.
func (h *Hub) Emit(e HubEvent) (bool, error) {
	if h == nil {
		return false, nil
	}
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
	if strings.TrimSpace(e.Intent) == "" {
		e.Intent = defaultIntent(e)
	}
	if strings.TrimSpace(e.Visibility) == "" {
		e.Visibility = VisibilityAgent
	}
	if strings.TrimSpace(e.Memory) == "" {
		e.Memory = classifyMemory(e)
	}
	if strings.TrimSpace(e.Text) == "" {
		return false, nil
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	if e.Cooldown != "" && e.Importance < 3 {
		if last, ok := h.cooldown[e.Cooldown]; ok && now.Sub(last) < hubCooldownWindow {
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
	case FuncSystem:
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
	if strings.TrimSpace(e.Intent) == "" {
		e.Intent = defaultIntent(*e)
	}
	if strings.TrimSpace(e.Visibility) == "" {
		e.Visibility = VisibilityAgent
	}
	if strings.TrimSpace(e.Memory) == "" {
		e.Memory = MemorySkip
	}
}

// defaultIntent maps a function to its router intent. Chat and recall are
// answered; brain/system lines are context only.
func defaultIntent(e HubEvent) string {
	switch e.Function {
	case FuncChat, FuncRecall:
		return IntentReply
	case FuncBrain, FuncSystem:
		return IntentHint
	default:
		return IntentReply
	}
}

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
