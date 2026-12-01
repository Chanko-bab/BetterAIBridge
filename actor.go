package main

import "strings"

// Data files keep role words — 用户 / 智能体 / 第三方 — because they are stable:
// they survive a rename of the display name, they survive import/export, and
// old memory files stay readable without a migration.
//
// Everything that is *read out* — the info-hub log, recall lines fed back into
// the prompt, anything a person or the model looks at — goes through this file
// instead, so a line says who actually spoke: 「小兰」「琛柯」, not two faceless
// roles.
//
// This is the single mapping point on purpose. If the rule ever needs to change
// (a title instead of a nickname, a group name for a guest), it changes here and
// every reader follows.

// actorName turns a stored role word into the name a reader should see.
// It never invents a name: when the agent has nothing recorded, the role word
// itself is still the honest thing to show.
func actorName(a Agent, actor string) string {
	switch actor {
	case ActorAgent:
		if name := strings.TrimSpace(a.Name); name != "" {
			return name
		}
		if name := strings.TrimSpace(a.SelfName); name != "" {
			return name
		}
	case ActorUser:
		if name := strings.TrimSpace(a.UserNickname); name != "" {
			return name
		}
		// A title like "您 / 大人" is not a name; firstUserTitle already drops
		// the separators, and "您" alone would read like a pronoun, so it is
		// skipped on purpose.
		if title := firstUserTitle(a.UserTitle); title != "" && title != "您" && title != "你" {
			return title
		}
	}
	return actor
}

// localizeEventText rewrites the actor slot of memory/hub lines for a reader.
// Lines look like 「[08:12][BAB][聊天][用户]：你好」; only the bracketed actor
// right before the full-width colon is touched, so the text after it is left
// exactly as it was written.
func localizeEventText(a Agent, text string) string {
	if text == "" {
		return ""
	}
	for _, actor := range []string{ActorUser, ActorAgent, ActorGuest} {
		name := actorName(a, actor)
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
