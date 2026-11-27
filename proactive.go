package main

import (
	"context"
	"strings"
	"time"
)

// Proactive speech: when nobody has said anything for a while and an urge is
// strong, she may open her mouth once. It is not a notification system and it
// has no daily quota — the only brakes are the eight-minute gap, the drive
// cooldown and the "busy/away" gate.
const (
	driveProactiveUrgency = 0.75
	driveProactiveGap     = 8 * time.Minute
	proactiveTick         = 30 * time.Second
	proactiveTimeout      = 90 * time.Second
	proactiveDecline      = "。"
)

// proactiveReply is what the renderer receives; it is a normal chat message plus
// the drive that caused it.
type proactiveReply struct {
	Text     string   `json:"text"`
	Segments []string `json:"segments,omitempty"`
	DriveID  string   `json:"driveId,omitempty"`
	At       string   `json:"at"`
}

// shouldProactive is pure so the decision can be tested without a model.
func shouldProactive(now time.Time, lastSeen time.Time, lastProactive time.Time, p Presence, snap DriveSnapshot, hasKey bool) bool {
	if !hasKey {
		return false
	}
	if p.State != PresenceOnline {
		return false
	}
	if snap.CurrentID == "" || snap.Hint == "" {
		return false
	}
	if bestUrgency(snap, snap.CurrentID) < driveProactiveUrgency {
		return false
	}
	if !lastProactive.IsZero() && now.Sub(lastProactive) < driveProactiveGap {
		return false
	}
	if !lastSeen.IsZero() && now.Sub(lastSeen) < driveProactiveGap {
		return false
	}
	return true
}

func bestUrgency(snap DriveSnapshot, id string) float64 {
	for _, v := range snap.Values {
		if v.ID == id {
			return v.Urgency
		}
	}
	return 0
}

// proactiveLoop is a slow ticker. Failures are silent: a missed window just
// means she says nothing this time.
func (k *Kernel) proactiveLoop() {
	ticker := time.NewTicker(proactiveTick)
	defer ticker.Stop()
	for range ticker.C {
		k.tryProactive(time.Now())
	}
}

func (k *Kernel) tryProactive(now time.Time) {
	cfg, history, system := k.snapshotForProactive()
	lastSeen := lastSeenAt(k.agentDir)
	presence := loadPresence(k.agentDir)

	emo, sub := k.emotion.DriveInputs(now)
	snap := k.drives.Snapshot(now, emo, sub, presence, lastSeen)
	if !shouldProactive(now, lastSeen, k.lastProactiveAt(), presence, snap, strings.TrimSpace(cfg.APIKey) != "") {
		return
	}

	driveID := snap.CurrentID
	hint := snap.CurrentText
	system = system + "\n\n# 现在没人在说话\n没有人刚跟你说话。你现在想做的事是：" + hint +
		"\n如果你想做，就主动说一句，一到两句，别解释你为什么开口；不想做就只回一个句号。"

	ctx, cancel := context.WithTimeout(context.Background(), proactiveTimeout)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg, system, history)
	if err != nil {
		k.markProactive(now)
		return
	}
	reply = strings.TrimSpace(reply)
	k.markProactive(now)
	if reply == "" || reply == proactiveDecline || reply == "。" {
		k.drives.Satisfy(driveID, now)
		return
	}
	k.drives.Satisfy(driveID, now)
	k.appendProactive(reply)
}

// snapshotForProactive copies what the model call needs so the network request
// never holds the kernel lock.
func (k *Kernel) snapshotForProactive() (KernelConfig, []ChatMessage, string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	history := append([]ChatMessage(nil), k.history...)
	if len(history) > 12 {
		history = history[len(history)-12:]
	}
	return k.config, history, k.system
}

// appendProactive writes the sentence like any other reply, but marks the event
// as proactive and queues it for the UI, which polls at its own pace.
func (k *Kernel) appendProactive(text string) {
	now := time.Now()
	m := ChatMessage{Role: "assistant", Content: text, At: now.Format(time.RFC3339)}
	k.record(HubEvent{
		At: now.Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorAgent,
		Text: text, Knowledge: KnowledgeInteroception, Importance: 2,
		Memory: MemoryWrite, Source: "proactive", Cooldown: "proactive",
	})
	k.mu.Lock()
	k.history = append(k.history, m)
	if len(k.history) > 40 {
		k.history = append([]ChatMessage(nil), k.history[len(k.history)-40:]...)
	}
	k.pending = append(k.pending, m)
	k.mu.Unlock()
	k.persistMessage(m)
}

// TakeProactive drains the queue. The renderer calls this on a timer.
func (k *Kernel) TakeProactive() []ChatMessage {
	k.mu.Lock()
	defer k.mu.Unlock()
	if len(k.pending) == 0 {
		return nil
	}
	out := k.pending
	k.pending = nil
	return out
}

func (k *Kernel) lastProactiveAt() time.Time {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.lastProactive
}

func (k *Kernel) markProactive(now time.Time) {
	k.mu.Lock()
	k.lastProactive = now
	k.mu.Unlock()
}
