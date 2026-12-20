package main

import (
	"strings"
	"sync"
	"time"
)

const (
	bodyDefaultLabel   = "安静待着"
	bodyDefaultScene   = "房间"
	bodyLabelMaxRunes  = 24
	bodyDebounceWindow = 2 * time.Second
)

// BodyEvent is an execution fact reported by the renderer's BodyRuntime.
// Label is the short, already-humanized phrase (神/形/表情/动作), never a raw
// parameter dump. Scene is the place the event happened in.
type BodyEvent struct {
	ID    string    `json:"id,omitempty"`
	Label string    `json:"label"`
	Scene string    `json:"scene,omitempty"`
	At    time.Time `json:"at,omitempty"`
}

// BodyLine is one resident body behavior line.
type BodyLine struct {
	At    time.Time `json:"at,omitempty"`
	Scene string    `json:"scene,omitempty"`
	Label string    `json:"label"`
}

// BodyContext keeps the only two visible body behavior lines, oldest first.
// It is deliberately memory-only: no file, no model, no memory pipeline.
type BodyContext struct {
	mu     sync.Mutex
	lines  []BodyLine
	ids    []string
	lastID string
	lastAt time.Time
}

// NewBodyContext returns an empty context. No default behavior line exists.
func NewBodyContext() *BodyContext {
	return &BodyContext{}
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

func bodyScene(scene string) string {
	scene = strings.TrimSpace(scene)
	if scene == "" {
		return bodyDefaultScene
	}
	return scene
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
	for i := range b.lines {
		delta := at.Sub(b.lines[i].At)
		if delta < 0 || delta >= bodyDebounceWindow {
			continue
		}
		sameID := ev.ID != "" && i < len(b.ids) && b.ids[i] == ev.ID
		if sameID || label == b.lines[i].Label {
			return false
		}
	}
	b.lines = append(b.lines, BodyLine{At: at, Scene: bodyScene(ev.Scene), Label: label})
	b.ids = append(b.ids, ev.ID)
	if len(b.lines) > 2 {
		b.lines = b.lines[len(b.lines)-2:]
		b.ids = b.ids[len(b.ids)-2:]
	}
	b.lastID = ev.ID
	b.lastAt = at
	return true
}

// Recent returns a copy of the resident behavior lines, oldest first.
func (b *BodyContext) Recent() []BodyLine {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]BodyLine, len(b.lines))
	copy(out, b.lines)
	return out
}

// Slots returns the older and newer labels; missing slots are empty strings.
func (b *BodyContext) Slots() (older, newer string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	switch len(b.lines) {
	case 0:
		return "", ""
	case 1:
		return "", b.lines[0].Label
	default:
		return b.lines[0].Label, b.lines[1].Label
	}
}

// PromptBlock renders the fixed behavior-line format, oldest to newest.
func (b *BodyContext) PromptBlock() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	var out strings.Builder
	for i, l := range b.lines {
		if i > 0 {
			out.WriteByte('\n')
		}
		out.WriteString("[" + l.At.Format("15:04") + "][" + l.Scene + "][身体][我]：" + l.Label)
	}
	return out.String()
}

// BodyEvent applies an execution event to the kernel's body context.
func (k *Kernel) BodyEvent(ev BodyEvent) bool {
	if k == nil || k.body == nil {
		return false
	}
	return k.body.Apply(ev)
}
