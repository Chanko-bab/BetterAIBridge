package main

import (
	"context"
	"sync"
	"time"
)

const bodyGodHold = 4 * time.Second
const bodyDirectorTimeout = 15 * time.Second

// BodyDirector turns emotion changes, user text and hub events into at most one
// shape command per trigger. It owns no rendering state; all commands go through
// Kernel.DispatchBodyCommand so the existing vocabulary and reject tracking apply.
type BodyDirector struct {
	k            *Kernel
	chooseAction func(context.Context, BodyActionRequest) (BodyActionChoice, bool)
	dominant     func() string
	holdDelay    time.Duration

	mu        sync.Mutex
	holdTimer *time.Timer
	holdSeq   uint64
}

func NewBodyDirector(k *Kernel) *BodyDirector {
	d := &BodyDirector{k: k, holdDelay: bodyGodHold}
	if k != nil {
		d.chooseAction = k.chooseBodyAction
		if k.emotion != nil {
			d.dominant = k.emotion.DominantEmotionKey
		}
	}
	if d.dominant == nil {
		d.dominant = func() string { return "calm" }
	}
	return d
}

func (d *BodyDirector) cancelHoldLocked() {
	d.holdSeq++
	if d.holdTimer != nil {
		d.holdTimer.Stop()
		d.holdTimer = nil
	}
}

func (d *BodyDirector) dispatch(cmd BodyCommand) {
	if d == nil || d.k == nil {
		return
	}
	_, _ = d.k.DispatchBodyCommand(cmd)
}

// HandleEmotionCue handles the two cue kinds emitted by PromptBlock. A band
// pins the dominant emotion; a below-band change shows its key for holdDelay
// and then falls back to the dominant emotion.
func (d *BodyDirector) HandleEmotionCue(cue EmotionBodyCue) {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	switch cue.Kind {
	case "band":
		d.cancelHoldLocked()
		d.dispatch(BodyCommand{Kind: "spirit", ID: d.dominant(), Priority: 2, Source: "body-emotion"})
	case "delta":
		d.dispatch(BodyCommand{Kind: "spirit", ID: cue.Key, Priority: 2, Source: "body-emotion"})
		d.cancelHoldLocked()
		seq := d.holdSeq
		delay := d.holdDelay
		d.holdTimer = time.AfterFunc(delay, func() {
			d.mu.Lock()
			defer d.mu.Unlock()
			if d.holdSeq != seq {
				return
			}
			d.holdTimer = nil
			d.dispatch(BodyCommand{Kind: "spirit", ID: d.dominant(), Priority: 2, Source: "body-emotion"})
		})
	}
}

func (d *BodyDirector) actions() []BodyVocabEntry {
	if d == nil || d.k == nil {
		return nil
	}
	d.k.bodyMu.Lock()
	defer d.k.bodyMu.Unlock()
	if !d.k.bodyLoaded {
		return nil
	}
	out := make([]BodyVocabEntry, len(d.k.bodyVocab.Actions))
	copy(out, d.k.bodyVocab.Actions)
	return out
}

func (d *BodyDirector) requestBase(mode, event string) BodyActionRequest {
	req := BodyActionRequest{Mode: mode, Event: event, Shapes: d.actions()}
	if d.k == nil {
		return req
	}
	d.k.mu.Lock()
	req.Personality = d.k.agent.Personality
	if req.Personality == "" {
		req.Personality = d.k.agent.Style
	}
	req.Scene = d.k.agent.Scene
	d.k.mu.Unlock()
	if d.dominant != nil {
		req.Emotion = d.dominant()
	}
	return req
}

// HandleUserText is the active machine: it only tries a shape when the user
// text asks about the body. It cancels a pending spirit fallback so a stale
// timer can never overwrite the active command.
func (d *BodyDirector) HandleUserText(text string) {
	if d == nil || !bodyGate(text) {
		return
	}
	d.mu.Lock()
	d.cancelHoldLocked()
	d.mu.Unlock()
	if d.chooseAction == nil {
		return
	}
	req := d.requestBase("active", text)
	if len(req.Shapes) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), bodyDirectorTimeout)
	defer cancel()
	choice, ok := d.chooseAction(ctx, req)
	if !ok {
		return
	}
	d.dispatch(BodyCommand{Kind: "action", ID: choice.ShapeID, Priority: 0, Source: "active"})
}

// HandleHubEvent is the automatic machine. It ignores body/presence/debug
// events and direct user chat (that path belongs to HandleUserText).
func (d *BodyDirector) HandleHubEvent(e HubEvent) {
	if d == nil {
		return
	}
	if e.Visibility != VisibilityAgent {
		return
	}
	switch e.Function {
	case FuncBody, FuncPresence, FuncDebug:
		return
	}
	if e.Function == FuncChat && e.Actor == ActorUser && bodyGate(e.Text) {
		return
	}
	if d.chooseAction == nil {
		return
	}
	req := d.requestBase("auto", e.Text)
	if len(req.Shapes) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), bodyDirectorTimeout)
	defer cancel()
	choice, ok := d.chooseAction(ctx, req)
	if !ok {
		return
	}
	d.dispatch(BodyCommand{Kind: "action", ID: choice.ShapeID, Priority: 2, Source: "body-auto"})
}
