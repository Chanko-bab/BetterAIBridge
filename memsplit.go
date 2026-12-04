package main

import (
	"fmt"
	"regexp"
	"strings"
	"time"
)

// memsplit.go —— 把「一整天」的旧事大块拆成一条一件。
//
// 迁移与折旧写进 mine.jsonl 的是按天打包的块：一天最多 6 行、300 字，
// 用「；」拼起来。检索命中其中一个词，就把六件不相干的事一起塞进
// 提示词。这里按规则拆开，只追加、不改写：
//
//	派生行：Parent=大块 ID，Splitter="rule-v1"
//	墓碑行：ID="<大块ID>#tomb"，Superseded=true
//
// 读的时候跳过墓碑；原文仍留在文件里，出问题可回查。

const (
	mineSplitVersion  = "rule-v1"
	mineSplitPerBlock = 12
	mineSplitMinRunes = 4
	mineSplitMaxRunes = 80
)

var mineTimePrefixRe = regexp.MustCompile(`^(\d{1,2}:\d{2})\s*([^：:]{1,16})[：:]\s*(.+)$`)

// mineVisible 过滤掉墓碑行，以及「已经被墓碑标记过」的原文大块。
func mineVisible(all []MineEntry) []MineEntry {
	hidden := map[string]bool{}
	for _, e := range all {
		if e.Superseded {
			hidden[strings.TrimSuffix(e.ID, "#tomb")] = true
		}
	}
	out := make([]MineEntry, 0, len(all))
	for _, e := range all {
		if e.Superseded || hidden[e.ID] {
			continue
		}
		out = append(out, e)
	}
	return out
}

// SplitMineEntry 把一个大块拆成若干小条。不写盘，纯函数，便于测试。
func SplitMineEntry(e MineEntry, now time.Time) ([]MineEntry, bool) {
	if e.Superseded || e.Parent != "" || e.Splitter != "" {
		return nil, false
	}
	frags := splitMineBlob(e.Text)
	if len(frags) < 2 {
		return nil, false
	}
	derived := make([]MineEntry, 0, len(frags))
	for _, f := range frags {
		f = strings.TrimSpace(f)
		at, who, body := splitMineLine(f)
		body = strings.TrimSpace(strings.Trim(body, "，,、 "))
		if len([]rune(body)) < mineSplitMinRunes {
			continue
		}
		if len([]rune(body)) > mineSplitMaxRunes {
			body = string([]rune(body)[:mineSplitMaxRunes]) + "…"
		}
		text := body
		if who != "" {
			text = who + "：" + body
		}
		derived = append(derived, MineEntry{
			At:         mineAtWithTime(e, at, now),
			Date:       e.Date,
			Fuzzy:      e.Fuzzy,
			Importance: e.Importance,
			Text:       text,
			From:       e.From,
			Tags:       e.Tags,
			Parent:     e.ID,
			Splitter:   mineSplitVersion,
			CreatedAt:  now.Format(time.RFC3339),
		})
	}
	if len(derived) < 2 {
		return nil, false
	}
	if len(derived) > mineSplitPerBlock {
		// 超出的并回最后一条，避免把一天拆成几十条。
		rest := derived[mineSplitPerBlock-1:]
		var parts []string
		for _, r := range rest {
			parts = append(parts, r.Text)
		}
		merged := strings.Join(parts, "；")
		derived = derived[:mineSplitPerBlock]
		if len([]rune(merged)) > 120 {
			merged = string([]rune(merged)[:120]) + "…"
		}
		derived[len(derived)-1].Text = merged
	}
	for i := range derived {
		derived[i].ID = fmt.Sprintf("%s#%d", e.ID, i)
	}
	return derived, true
}

// splitMineBlob 按「；」、换行、句号切分；引号里的分隔符不切。
func splitMineBlob(text string) []string {
	var out []string
	var buf []rune
	depth := 0
	flush := func() {
		s := strings.TrimSpace(string(buf))
		if s != "" {
			out = append(out, s)
		}
		buf = buf[:0]
	}
	for _, r := range text {
		switch r {
		case '「', '『', '“', '‘':
			depth++
			buf = append(buf, r)
			continue
		case '」', '』', '”', '’':
			if depth > 0 {
				depth--
			}
			buf = append(buf, r)
			continue
		}
		if depth == 0 {
			if r == '；' || r == ';' || r == '\n' {
				flush()
				continue
			}
			// 句号只在当前片段已经够长时才切，免得「她答应了。」单独成条。
			if r == '。' {
				if len(buf) >= 30 {
					flush()
					continue
				}
				buf = append(buf, r)
				continue
			}
		}
		buf = append(buf, r)
	}
	flush()
	return out
}

// splitMineLine 拆掉「18:51 阿辰：」这种前缀。
func splitMineLine(s string) (at, who, body string) {
	if m := mineTimePrefixRe.FindStringSubmatch(strings.TrimSpace(s)); len(m) == 4 {
		return m[1], strings.TrimSpace(m[2]), strings.TrimSpace(m[3])
	}
	return "", "", s
}

// mineAtWithTime 尽量把「日期 + 片段里的时间」拼回 RFC3339。
func mineAtWithTime(e MineEntry, hhmm string, now time.Time) string {
	if hhmm == "" {
		return e.At
	}
	base, err := time.Parse(time.RFC3339, e.At)
	if err != nil {
		base = now
		for _, layout := range []string{"2006年01月02日", "2006-01-02"} {
			if d, derr := time.ParseInLocation(layout, e.Date, now.Location()); derr == nil {
				base = d
				break
			}
		}
	}
	var h, m int
	if _, err := fmt.Sscanf(hhmm, "%d:%d", &h, &m); err != nil {
		return e.At
	}
	return time.Date(base.Year(), base.Month(), base.Day(), h, m, 0, 0, base.Location()).Format(time.RFC3339)
}

// SplitMineBlock 拆一块并落盘：先写派生，最后写墓碑。
func (m *MemLayers) SplitMineBlock(e MineEntry, now time.Time) (int, error) {
	derived, ok := SplitMineEntry(e, now)
	if !ok {
		return 0, nil
	}
	if err := m.MineAppend(derived, now); err != nil {
		return 0, err
	}
	ids := make([]string, 0, len(derived))
	for _, d := range derived {
		ids = append(ids, d.ID)
	}
	tomb := MineEntry{
		Schema:       e.Schema,
		ID:           e.ID + "#tomb",
		At:           now.Format(time.RFC3339),
		Date:         e.Date,
		Fuzzy:        e.Fuzzy,
		Importance:   e.Importance,
		Text:         "（这块已拆成单条）",
		From:         e.From,
		Superseded:   true,
		SupersededBy: ids,
	}
	if err := m.MineAppend([]MineEntry{tomb}, now); err != nil {
		return 0, err
	}
	return len(derived), nil
}

// SplitMineBackfill 每次启动最多拆 limit 块，返回拆了多少块。
func (m *MemLayers) SplitMineBackfill(now time.Time, limit int) (int, error) {
	all, err := m.MineAll()
	if err != nil {
		return 0, err
	}
	done := map[string]bool{}
	for _, e := range all {
		if e.Superseded {
			done[e.ID] = true
		}
	}
	blocks := 0
	for _, e := range all {
		if blocks >= limit {
			break
		}
		if e.Superseded || e.Parent != "" || e.Splitter != "" {
			continue
		}
		if done[e.ID+"#tomb"] {
			continue
		}
		n, err := m.SplitMineBlock(e, now)
		if err != nil {
			return blocks, err
		}
		if n > 0 {
			blocks++
		}
	}
	return blocks, nil
}
