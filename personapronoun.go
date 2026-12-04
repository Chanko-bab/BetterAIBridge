package main

import "strings"

// personaIssues lists second/third-person pronouns that leaked into the
// persona's narration. Text inside quotes is skipped: an address like 「您」 is
// legitimate as a quoted form of address, while a bare 您 means the persona is
// addressing the reader instead of describing the relationship.
//
// 对方 is deliberately not an issue: it is the canonical way the persona refers
// to the user (see nannySectionsUser).
func personaIssues(persona string) []string {
	bare := stripQuoted(persona)
	var issues []string
	for _, p := range []string{"你", "您", "用户", "她", "他"} {
		if strings.Contains(bare, p) {
			issues = append(issues, p)
		}
	}
	return issues
}

// stripQuoted removes 「」, “”, ‘’ and ASCII double-quoted spans so quoted
// addresses do not count as narration.
func stripQuoted(s string) string {
	var b strings.Builder
	var quote rune // 0 = outside, otherwise the closing delimiter
	for _, r := range s {
		if quote == 0 {
			switch r {
			case '「':
				quote = '」'
				continue
			case '“':
				quote = '”'
				continue
			case '‘':
				quote = '’'
				continue
			case '"':
				quote = '"'
				continue
			}
			b.WriteRune(r)
			continue
		}
		if r == quote {
			quote = 0
		}
	}
	return b.String()
}

// personaRetryHint is appended to the second attempt when the first persona
// used the wrong person. It restates the rule without changing the material.
func personaRetryHint(issues []string) string {
	return "\n\n上一版把对方写成了「" + strings.Join(issues, "」「") + "」。请重写：叙述里只用「我」和「对方」指人；" +
		"不要出现「你」「您」「用户」，也不要用「她」「他」指自己或对方；材料里的称呼只能放在引号里。"
}
