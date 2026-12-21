package main

import "strings"

// Data files keep role words — 用户 / 智能体 / 第三方 — because they are stable:
// they survive a rename of the display name, they survive import/export, and
// old memory files stay readable without a migration.
//
// Everything that is *written out* — the info-hub log, memory lines, recall
// lines fed back into the prompt — goes through this file instead. The agent
// reads its own log, so its own lines say 「我」; the user is written with the
// nickname they gave (never 「对方」, which only appears inside prose the model
// writes); everyone else keeps their own identifier.
//
// This is the single mapping point on purpose. If the rule ever needs to
// change, it changes here and every reader follows.

// slotLabel turns a stored role word into the label used in the 「谁」 slot of
// a line.
func slotLabel(a Agent, actor string) string {
	switch actor {
	case ActorAgent:
		return "我"
	case ActorResult:
		return "结果"
	case ActorUser:
		name := strings.TrimSpace(a.UserNickname)
		// A nickname that reads like a pronoun, or that collides with the
		// agent's own name, would make 「我」 ambiguous in the log; fall back to
		// the role word instead of inventing a distinction.
		switch name {
		case "", "我", "结果", "对方", "你", "您", "他", "她", "TA":
			return ActorUser
		}
		if name == strings.TrimSpace(a.Name) {
			return ActorUser
		}
		return name
	}
	return actor
}

// localizeEventText rewrites the actor slot of memory/hub lines for a reader.
// Lines look like 「[2026-12-15][08:12][BAB][对话][用户]：你好」; only the bracketed actor
// right before the full-width colon is touched, so the text after it is left
// exactly as it was written. Old lines keep the literal role words and are
// mapped here; new lines already carry the labels and pass through unchanged.
func localizeEventText(a Agent, text string) string {
	if text == "" {
		return ""
	}
	for _, actor := range []string{ActorUser, ActorAgent, ActorGuest} {
		name := slotLabel(a, actor)
		if name == actor {
			continue
		}
		text = strings.ReplaceAll(text, "["+actor+"]：", "["+name+"]：")
	}
	return text
}

// localizeEventLines is the same mapping for a batch of lines.
func localizeEventLines(a Agent, lines []string) []string {
	if len(lines) == 0 {
		return lines
	}
	out := make([]string, len(lines))
	for i, line := range lines {
		out[i] = localizeEventText(a, line)
	}
	return out
}
