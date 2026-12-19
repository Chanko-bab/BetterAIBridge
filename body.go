package main

import (
	"strings"
	"sync"
	"time"
)

const (
	bodyDefaultLabel   = "安静待着"
	bodyLabelMaxRunes  = 24
	bodyDebounceWindow = 2 * time.Second
)

// BodyEvent is an execution fact reported by the renderer's BodyRuntime.
// Label is the short, already-humanized phrase (神/形/表情/动作), never a raw
// parameter dump.
type BodyEvent struct {
	ID    string    `json:"id,omitempty"`
	Label string    `json:"label"`
	At    time.Time `json:"at,omitempty"`
}

// BodyLine is one resident body slot.
type BodyLine struct {
	Label string    `json:"label"`
	At    time.Time `json:"at,omitempty"`
}

// BodyContext keeps the only two visible body facts: 刚刚 and 现在.
// It is deliberately memory-only: no file, no model, no memory pipeline.
type BodyContext struct {
	mu     sync.Mutex
	just   BodyLine
	now    BodyLine
	lastID string
	lastAt time.Time
}

// NewBodyContext returns the restart state: both slots are the quiet default.
func NewBodyContext() *BodyContext {
	line := BodyLine{Label: bodyDefaultLabel}
	return &BodyContext{just: line, now: line}
}

func bodyTrimLabel(label string) string {
	label = strings.Join(strings.Fields(strings.TrimSpace(label)), " ")
	if label == "" {
		label = bodyDefaultLabel
	}
	r := []rune(label)
	if len(r) > bodyLabelMaxRunes {
		label = string(r[:bodyLabelMaxRunes-1]) + "…"
	}
	return label
}

// Apply applies one execution event. It returns false when the event was
// merged: same id, or the same label, within the 2-second debounce window.
func (b *BodyContext) Apply(ev BodyEvent) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	label := bodyTrimLabel(ev.Label)
	at := ev.At
	if at.IsZero() {
		at = time.Now()
	}
	if !b.lastAt.IsZero() && at.Before(b.lastAt) {
		at = b.lastAt
	}
	if !b.lastAt.IsZero() && at.Sub(b.lastAt) < bodyDebounceWindow {
		if (ev.ID != "" && ev.ID == b.lastID) || label == b.now.Label {
			return false
		}
	}
	b.just = b.now
	b.now = BodyLine{Label: label, At: at}
	b.lastID = ev.ID
	b.lastAt = at
	return true
}

// Slots returns the two labels currently visible.
func (b *BodyContext) Slots() (just, now string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.just.Label, b.now.Label
}

// PromptBlock renders the fixed two-line body context. Field names 刚刚/现在
// come from these templates and cannot be overridden by the caller.
func (b *BodyContext) PromptBlock() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return "[身体][我]：刚刚我在" + b.just.Label + "。\n[身体][我]：现在我在" + b.now.Label + "。"
}

// BodyEvent applies an execution event to the kernel's body context.
func (k *Kernel) BodyEvent(ev BodyEvent) bool {
	if k == nil || k.body == nil {
		return false
	}
	return k.body.Apply(ev)
}
