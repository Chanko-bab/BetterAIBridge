package main

import (
	"regexp"
	"strings"
)

// 动作标记的协议：回复的最后单独一行写 <<act:id>>，可以用逗号或空格写第二个。
// 只认「最后一行整行都是标记」的情况，正文里冒出来的标记一律当噪声删掉，
// 免得模型把标记混进句子里时整段话被吞掉。
const replyActionMaxIDs = 2

var (
	replyActionToken = regexp.MustCompile(`<<act:([a-z][a-z0-9_]{1,23})>>`)
	replyActionSep   = regexp.MustCompile(`^[\s,，、]*$`)
)

// parseReplyActions 从回复里取出动作 id，并返回剥掉标记的正文。
// 正文剥空时返回原文与空 id：宁可什么都不做，也不要发一个空气泡。
func parseReplyActions(reply string) (clean string, ids []string) {
	text := strings.ReplaceAll(reply, "\r\n", "\n")
	if strings.TrimSpace(text) == "" {
		return reply, nil
	}

	lines := strings.Split(text, "\n")
	last := len(lines) - 1
	for last >= 0 && strings.TrimSpace(lines[last]) == "" {
		last--
	}
	if last < 0 {
		return reply, nil
	}
	if got, ok := parseActionOnlyLine(lines[last]); ok {
		ids = append(ids, got...)
		lines = append(lines[:last], lines[last+1:]...)
	}

	clean = strings.Join(lines, "\n")
	// 行内标记：删标记本身，保留文字。
	clean = replyActionToken.ReplaceAllString(clean, "")
	clean = strings.TrimSpace(clean)
	if clean == "" {
		return reply, nil
	}
	return clean, dedupeActionIDs(ids)
}

// parseActionOnlyLine 判断整行是否只由一两个动作标记与分隔符组成。
func parseActionOnlyLine(line string) ([]string, bool) {
	line = strings.TrimSpace(line)
	if line == "" {
		return nil, false
	}
	tokens := replyActionToken.FindAllStringSubmatch(line, -1)
	if len(tokens) == 0 || len(tokens) > replyActionMaxIDs {
		return nil, false
	}
	rest := replyActionToken.ReplaceAllString(line, "")
	if !replyActionSep.MatchString(rest) {
		return nil, false
	}
	out := make([]string, 0, len(tokens))
	for _, t := range tokens {
		out = append(out, t[1])
	}
	return out, true
}

func dedupeActionIDs(ids []string) []string {
	if len(ids) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(ids))
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
		if len(out) >= replyActionMaxIDs {
			break
		}
	}
	return out
}

// stripActionTokens 只删标记、不动正文，给 TTS 兜底用。
func stripActionTokens(s string) string {
	return replyActionToken.ReplaceAllString(s, "")
}
