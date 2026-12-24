package main

import (
	"context"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	bodyGodHold         = 4 * time.Second
	bodyDirectorTimeout = 15 * time.Second

	bodyActionWindowMaxLines = 10
	bodyActionWindowMaxRunes = 1600
	bodyActionLineMaxRunes   = 400
	// 自动动作模型叠加的表现型细节只短暂停留，随后由渲染层恢复用户/主动机设置。
	autoDetailRevertMs = 6000
)

// BodyDirector owns the body machine coordination: emotion spirit cues and the
// automatic action model. It owns no rendering state; all commands go through
// Kernel.DispatchBodyCommand so the existing vocabulary and reject tracking
// apply. The active machine does not come here: it is driven by the main
// agent's body tool via Kernel.RunBodyAction.
type BodyDirector struct {
	k            *Kernel
	chooseAction func(context.Context, BodyActionRequest) (BodyActionChoice, bool)
	dominant     func() string
	holdDelay    time.Duration

	mu        sync.Mutex
	holdTimer *time.Timer
	holdSeq   uint64

	// Automatic action-model call state: at most one in flight; switch/supersede
	// advances autoSeq so a late result can never dispatch.
	autoInFlight bool
	autoCancel   context.CancelFunc
	autoSeq      uint64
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
	if k != nil {
		// Register with the kernel's shared mode state so a mode switch cancels
		// this director's in-flight automatic request too.
		bodyModeStateOf(k).registerDirector(d)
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

func (d *BodyDirector) cancelAutoLocked() {
	d.autoSeq++
	if d.autoInFlight {
		if d.autoCancel != nil {
			d.autoCancel()
		}
		d.autoInFlight = false
		d.autoCancel = nil
	}
}

// cancelAutoInFlight is called after a successful mode switch. It cancels the
// current automatic request and invalidates its completion.
func (d *BodyDirector) cancelAutoInFlight() {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.cancelAutoLocked()
}

func (d *BodyDirector) dispatch(cmd BodyCommand) {
	if d == nil || d.k == nil {
		return
	}
	_, _ = d.k.DispatchBodyCommand(cmd)
}

// HandleEmotionCue handles the two cue kinds emitted by PromptBlock. A band
// pins the dominant emotion; a below-band change shows its key for holdDelay
// and then falls back to the dominant emotion. Emotion spirits are a rule
// channel independent of the body machine mode (no action model involved).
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

// HandleUserText is retired. The active machine no longer calls the action
// model from keyword-gated user text; the main agent drives it through the body
// tool (RunBodyAction). Kept as a no-op for old callers/tests.
func (d *BodyDirector) HandleUserText(_ string) {}

func bodyActionCleanText(s string) string {
	s = strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
	r := []rune(s)
	if len(r) > bodyActionLineMaxRunes {
		s = string(r[:bodyActionLineMaxRunes-1]) + "…"
	}
	return s
}

// sessionWindow builds the bounded recent conversation sent to the automatic
// action model. Its only source is the information-hub active set
// (InfoStore.ActiveEntries, already Seq-ordered): active chat lines keep their
// user/assistant role, active non-chat events use their canonical four-slot
// line as an [事件] item. Chat history (k.History / chat.jsonl), the raw hub
// journal and grayed entries are never read here. In particular, a seeded old
// chat.jsonl or a gray event cannot leak into the action model.
//
// The trigger is not appended separately: recordRef admits the trigger into the
// information store before calling HandleHubEvent, so a hidden/grayed trigger
// must not be smuggled in. If there is no InfoStore (or no active entries), the
// window is empty and the caller skips the model instead of falling back to
// chat history.
func (d *BodyDirector) sessionWindow(_ HubEvent) []BodyActionLine {
	if d == nil || d.k == nil || d.k.info == nil {
		return nil
	}
	d.k.mu.Lock()
	agent := d.k.agent
	d.k.mu.Unlock()

	entries := d.k.info.ActiveEntries()
	lines := make([]BodyActionLine, 0, len(entries))
	for _, e := range entries {
		if e.Visibility == VisibilityDebug {
			continue // defensive: debug never reaches active, but keep it out.
		}
		if infoFunctionName(e) == FuncChat {
			role := ""
			switch e.Actor {
			case ActorUser:
				role = "user"
			case ActorAgent:
				role = "assistant"
			}
			if role != "" {
				if text := bodyActionCleanText(e.Text); text != "" {
					lines = append(lines, BodyActionLine{Role: role, Text: text})
				}
				continue
			}
		}
		// Non-chat active events (and unusual chat actors) keep their canonical
		// information-hub line so module/function/object context is not lost.
		if line := bodyActionCleanText(e.LineWith(agent)); line != "" {
			lines = append(lines, BodyActionLine{Role: "event", Text: line})
		}
	}
	if len(lines) > bodyActionWindowMaxLines {
		lines = lines[len(lines)-bodyActionWindowMaxLines:]
	}
	total := 0
	start := len(lines)
	for i := len(lines) - 1; i >= 0; i-- {
		n := utf8.RuneCountInString(lines[i].Text)
		if start < len(lines) && total+n > bodyActionWindowMaxRunes {
			break
		}
		total += n
		start = i
	}
	if start < len(lines) {
		lines = lines[start:]
	}
	return lines
}

// buildAutoRequest assembles the automatic action-model request. The semantic
// action table is derived from the current allowed action labels; if it is
// empty there is nothing the model may choose, so callers skip the model call
// instead of exposing shape ids or inventing actions.
func (d *BodyDirector) buildAutoRequest(trigger HubEvent) BodyActionRequest {
	if d == nil || d.k == nil {
		return BodyActionRequest{}
	}
	return BodyActionRequest{
		Window:  d.sessionWindow(trigger),
		Actions: d.k.ActiveBodyActions(),
		Details: autoBodyDetailInfos(d.k.activeLive2DDetails()),
	}
}

// HandleHubEvent is the automatic machine. It runs only in auto mode; active
// mode never calls the action model. In auto mode it keeps the existing broad
// trigger range: newly written agent-visible hub events except body/presence/
// debug. The old bodyGate keyword special-case is gone. At most one automatic
// request runs at a time; triggers arriving while one is in flight are dropped.
// The exact auto trigger policy (per-message/per-turn/cooldown) is still an
// open product choice; see docs/plans/2026-12-22-* and task-25 notes.
func (d *BodyDirector) HandleHubEvent(e HubEvent) {
	if d == nil || d.k == nil {
		return
	}
	mode, epoch := d.k.bodyModeSnapshot()
	if mode != BodyModeAuto {
		return
	}
	if e.Visibility != VisibilityAgent {
		return
	}
	switch e.Function {
	case FuncBody, FuncPresence, FuncDebug:
		return
	}
	if d.chooseAction == nil {
		return
	}
	req := d.buildAutoRequest(e)
	if (len(req.Actions) == 0 && len(req.Details) == 0) || len(req.Window) == 0 {
		return
	}

	d.mu.Lock()
	if d.autoInFlight {
		d.mu.Unlock()
		return
	}
	d.autoSeq++
	seq := d.autoSeq
	ctx, cancel := context.WithTimeout(context.Background(), bodyDirectorTimeout)
	d.autoInFlight = true
	d.autoCancel = cancel
	d.mu.Unlock()

	choice, ok := d.chooseAction(ctx, req)
	cancel()
	if !ok || (strings.TrimSpace(choice.Action) == bodyActionNone && strings.TrimSpace(choice.Detail) == "") {
		d.mu.Lock()
		if d.autoSeq == seq && d.autoInFlight {
			d.cancelAutoLocked()
		}
		d.mu.Unlock()
		return
	}

	// Final gate: dispatch only if the same mode generation is still current and
	// this call was not superseded/cancelled while the model was running. The
	// semantic action is resolved again against the latest vocabulary so a shape
	// that became unavailable during the model call is not dispatched.
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.autoSeq != seq || !d.autoInFlight {
		return
	}
	mode, curEpoch := d.k.bodyModeSnapshot()
	if mode != BodyModeAuto || curEpoch != epoch {
		d.cancelAutoLocked()
		return
	}
	// 细节是可选的瞬时表现：只在当前模型/白名单仍允许时下发，AutoRevertMs 让渲染层到点恢复；
	// 不写 Go 状态文件、不写 Hub/记忆；不在白名单或失活的细节直接忽略，但不挡同回合的动作。
	if choice.Detail != "" {
		details := d.k.activeLive2DDetails()
		if sw, opt, err := resolveLive2DDetailSelection(details.Switches, choice.Detail, choice.State); err == nil && sw.AutoWritable {
			_, _ = d.k.DispatchBodyCommand(BodyCommand{
				Kind: "detail", ID: sw.ID, Value: opt.ID, Priority: 2, Source: "body-auto",
				AutoRevertMs: autoDetailRevertMs,
			})
		}
	}
	binding, found := bodyActionBindingFor(d.k.bodyActionBindings(), choice.Action)
	if strings.TrimSpace(choice.Action) != bodyActionNone && found {
		_, _ = d.k.DispatchBodyCommand(BodyCommand{Kind: "action", ID: binding.ShapeID, Priority: 2, Source: "body-auto"})
	}
	d.cancelAutoLocked()
}
