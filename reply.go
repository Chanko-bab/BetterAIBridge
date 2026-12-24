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

// 成对引号/书名号内的句子不在句末切开：一首诗、一段引文保持在同一气泡里，
// 不因分段逻辑被“拦腰截断”。（动作 〖〗 仍由 insideAction 保护。）
var replyQuotePairs = map[rune]rune{
	'「': '」', '『': '』', '“': '”', '‘': '’', '《': '》',
}

var replyQuoteClosers = map[rune]bool{
	'」': true, '』': true, '”': true, '’': true, '》': true,
}

func replyQuoteDepthAt(runes []rune, upto int) int {
	depth := 0
	for i := 0; i < upto && i < len(runes); i++ {
		if _, ok := replyQuotePairs[runes[i]]; ok {
			depth++
		} else if replyQuoteClosers[runes[i]] && depth > 0 {
			depth--
		}
	}
	return depth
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
	quoteDepth := 0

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
		if _, ok := replyQuotePairs[ch]; ok {
			quoteDepth++
		} else if replyQuoteClosers[ch] && quoteDepth > 0 {
			quoteDepth--
		}
		if insideAction {
			continue
		}
		if replySentenceEnd[ch] && quoteDepth == 0 && len(buf) >= 12 {
			flush(string(buf))
			buf = buf[:0]
			continue
		}
		if len(buf) >= hard {
			cut := -1
			for i := len(buf) - 1; i >= 11; i-- {
				if replySentenceEnd[buf[i]] && replyQuoteDepthAt(buf, i+1) == 0 {
					cut = i + 1
					break
				}
			}
			if cut < 0 {
				// 仍在引号/书名号内部：先不拦腰切；引文极长时才按硬上限切。
				if quoteDepth > 0 && len(buf) < hard*2 {
					continue
				}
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
