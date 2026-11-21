package main

import (
	"strings"
	"unicode/utf8"
)

// Reply segmentation follows the old Python splitter: one short thought per
// message, break at sentence ends, never cut an action in half, and at most
// three bubbles per turn. The full text is still what gets stored in memory and
// the hub; segments only change how the chat page shows it.
const (
	replyMaxLen   = 42
	replyMaxParts = 3
)

var replySentenceEnd = map[rune]bool{
	'。': true, '！': true, '？': true, '!': true, '?': true, '…': true, '～': true,
}

func splitReply(text string) []string {
	clean := strings.Join(strings.Fields(strings.ReplaceAll(text, "\n", " ")), " ")
	if clean == "" {
		return nil
	}
	if utf8.RuneCountInString(clean) <= replyMaxLen {
		return []string{clean}
	}

	hard := replyMaxLen + 12
	if half := replyMaxLen * 3 / 2; half > hard {
		hard = half
	}

	var parts []string
	var buf []rune
	insideAction := false

	flush := func(s string) {
		if s = strings.TrimSpace(s); s != "" {
			parts = append(parts, s)
		}
	}

	for _, ch := range clean {
		buf = append(buf, ch)
		switch ch {
		case '〖':
			insideAction = true
		case '〗':
			insideAction = false
		}
		if insideAction {
			continue
		}
		if replySentenceEnd[ch] && len(buf) >= 12 {
			flush(string(buf))
			buf = buf[:0]
			continue
		}
		if len(buf) >= hard {
			cut := -1
			for i := len(buf) - 1; i >= 11; i-- {
				if replySentenceEnd[buf[i]] {
					cut = i + 1
					break
				}
			}
			if cut < 0 {
				cut = hard
			}
			flush(string(buf[:cut]))
			buf = append([]rune{}, buf[cut:]...)
		}
	}
	flush(string(buf))

	// Merge a too-short tail into the previous bubble so we never send a lone
	// "嗯。" as its own message.
	for len(parts) > 1 {
		last := parts[len(parts)-1]
		if utf8.RuneCountInString(last) >= 12 {
			break
		}
		parts[len(parts)-2] = strings.TrimSpace(parts[len(parts)-2] + " " + last)
		parts = parts[:len(parts)-1]
	}

	if len(parts) > replyMaxParts {
		tail := strings.Join(parts[replyMaxParts-1:], " ")
		parts = append(parts[:replyMaxParts-1], tail)
	}
	return parts
}
