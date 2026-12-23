package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// memory_catalog.go —— 记忆总目。
//
// 记忆的真相仍然只有 timeline.json 一份（每层若干 MemoryTimelineItem），
// 这里不是第二份数据，而是把它重新排一遍的只读视图：
//
//	按功能/来源：每条记忆归到 [模组][功能]（来源位置）—— 对话、思考、回忆…
//	按日期：每一天有多少条、分别来自哪些功能，最早/最晚到哪一天
//	按日期查询：回忆时给一个日期（或 昨天 / 上周 / 去年 / 2026年12月），
//	            列出那一段里「什么时候，我做了什么」
//
// 回忆写回的第一人称：每条记忆只写「什么时候发生了什么」，由调用方落成
// [时间][模组][回忆][我]：2026年12月10日，我去海边。这里不新造事件格式。
//
// 旧时间线条目没有 module/function/actor 字段时，从正文的
// [时间][模组][功能][对象]： 行头里解析；解析不出就归到「未分」，不丢条目。

// MemoryCatalogEntry 是总目里的一条记忆：时间线条目 + 从行头解析出的归属。
type MemoryCatalogEntry struct {
	ID       string `json:"id,omitempty"`
	Layer    string `json:"layer,omitempty"`
	At       string `json:"at,omitempty"`
	Day      string `json:"day,omitempty"`      // 2006-01-02
	When     string `json:"when,omitempty"`     // 2026年12月10日
	Module   string `json:"module,omitempty"`   // 模组/来源位置
	Function string `json:"function,omitempty"` // 功能
	Actor    string `json:"actor,omitempty"`    // 我 / 用户 / 第三方 / 结果
	Body     string `json:"body,omitempty"`     // 去掉行头之后的正文
}

// memoryLegacyLayer is the Layer name of entries read from the retained old
// day logs (entity/memory/YYYY.MM.DD.txt). They are part of the same memory
// total as the timeline (see memory_stats.go: Entries = timeline + legacy txt),
// so the catalog lists them too; the [回忆] window can still reach old events.
const memoryLegacyLayer = "旧日志"

// MemoryFunctionCount 是某一天里某个功能的条数。
type MemoryFunctionCount struct {
	Module   string `json:"module,omitempty"`
	Function string `json:"function"`
	Count    int    `json:"count"`
}

// MemoryCatalogDay 是日期总目的一行。
type MemoryCatalogDay struct {
	Day       string                `json:"day"` // 2006-01-02；时间不详时为空串
	Count     int                   `json:"count"`
	Functions []MemoryFunctionCount `json:"functions,omitempty"`
}

// MemoryCatalogFunction 是功能总目的一行：一个 模组·功能 的规模与范围。
type MemoryCatalogFunction struct {
	Module   string `json:"module"`
	Function string `json:"function"`
	Count    int    `json:"count"`
	Days     int    `json:"days"`
	FirstDay string `json:"firstDay,omitempty"`
	LastDay  string `json:"lastDay,omitempty"`
}

// MemoryCatalog 是整份记忆的总目。Days 按日期升序；展示总目时从新往旧列。
type MemoryCatalog struct {
	Entries   []MemoryCatalogEntry    `json:"-"`
	Days      []MemoryCatalogDay      `json:"days,omitempty"`
	Functions []MemoryCatalogFunction `json:"functions,omitempty"`
	Total     int                     `json:"total"`
	DayCount  int                     `json:"dayCount"`
	FirstDay  string                  `json:"firstDay,omitempty"`
	LastDay   string                  `json:"lastDay,omitempty"`
}

var (
	memoryLineV2Re = regexp.MustCompile(`^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\]\[([^\]]+)\]\[([^\]]+)\]\[([^\]]+)\]：(.*)$`)
	memoryLineV1Re = regexp.MustCompile(`^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2})\]\[([^\]]+)\]\[([^\]]+)\]\[([^\]]+)\]：(.*)$`)
)

// Catalog returns the whole timeline as a date/function index. Read-only.
func (m *MemoryTimeline) Catalog() MemoryCatalog {
	if m == nil {
		return MemoryCatalog{}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.catalogLocked()
}

// catalogLocked builds the index. Caller holds m.mu (or owns the state).
func (m *MemoryTimeline) catalogLocked() MemoryCatalog {
	var entries []MemoryCatalogEntry
	seenLayer := map[string]bool{}
	for _, layer := range memoryTimelineOrder {
		seenLayer[layer] = true
		for _, it := range m.state.Layers[layer] {
			entries = append(entries, memoryEntryFromItem(layer, it))
		}
	}
	// Unknown/legacy layer keys (if a future or older build wrote one) still
	// belong to the catalog; never silently drop memories on read.
	var extra []string
	for layer := range m.state.Layers {
		if !seenLayer[layer] {
			extra = append(extra, layer)
		}
	}
	sort.Strings(extra)
	for _, layer := range extra {
		for _, it := range m.state.Layers[layer] {
			entries = append(entries, memoryEntryFromItem(layer, it))
		}
	}
	entries = append(entries, legacyMemoryCatalogEntries(m.agentDir)...)
	return buildMemoryCatalog(entries)
}

// legacyMemoryCatalogEntries reads the old root-level day logs as catalog
// entries. Only files the unified counter also counts are read (same root-level
// YYYY.MM.DD.txt rule), so the catalog total matches MemoryTotals.Entries.
func legacyMemoryCatalogEntries(agentDir string) []MemoryCatalogEntry {
	if strings.TrimSpace(agentDir) == "" {
		return nil
	}
	memDir := filepath.Join(agentDir, "entity", "memory")
	matches, err := filepath.Glob(filepath.Join(memDir, "*.txt"))
	if err != nil || len(matches) == 0 {
		return nil
	}
	sort.Strings(matches)
	var out []MemoryCatalogEntry
	for _, p := range matches {
		base := filepath.Base(p)
		day := legacyMemoryTxtDay("entity/memory/" + base)
		if day == "" {
			continue
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		text := strings.ReplaceAll(string(trimBOM(raw)), "\r\n", "\n")
		text = strings.ReplaceAll(text, "\r", "\n")
		for i, line := range strings.Split(text, "\n") {
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			id := fmt.Sprintf("legacy:%s:%d", base, i+1)
			var e MemoryCatalogEntry
			if strings.HasPrefix(line, "[") {
				e = memoryEntryFromParts(memoryLegacyLayer, id, "", "", "", "", line)
			} else {
				cand := strings.TrimLeft(line, "-—·、 ")
				if !legacyClockLine(cand) {
					continue
				}
				clock := cand[:5]
				rest := strings.TrimSpace(cand[5:])
				actor, body := "", rest
				if j := strings.IndexAny(rest, "：:"); j > 0 && j <= 16 {
					actor = strings.TrimSpace(rest[:j])
					_, size := utf8.DecodeRuneInString(rest[j:])
					body = strings.TrimSpace(rest[j+size:])
				}
				e = memoryEntryFromParts(memoryLegacyLayer, id, day+" "+clock, memoryLegacyLayer, "未分", actor, body)
			}
			if e.Body == "" {
				continue
			}
			// Days are keyed like MemoryTotals: the file name decides the day.
			e.Day = day
			e.When = memoryChineseDay(day)
			out = append(out, e)
		}
	}
	return out
}

// legacyByKeyword finds old day-log entries matching the query terms. Used as
// a fallback after the timeline's older-layer recall, so events that only exist
// in the retained old logs stay reachable by keyword.
func (m *MemoryTimeline) legacyByKeyword(terms []string, limit int) []MemoryCatalogEntry {
	if m == nil || len(terms) == 0 || limit <= 0 {
		return nil
	}
	c := m.Catalog()
	type hit struct {
		e     MemoryCatalogEntry
		score int
	}
	var hits []hit
	for _, e := range c.Entries {
		if e.Layer != memoryLegacyLayer {
			continue
		}
		hay := strings.ToLower(e.Body + " " + e.Module + " " + e.Function)
		score := 0
		for _, t := range terms {
			if strings.Contains(hay, strings.ToLower(t)) {
				score++
			}
		}
		if score > 0 {
			hits = append(hits, hit{e: e, score: score})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].score != hits[j].score {
			return hits[i].score > hits[j].score
		}
		return hits[i].e.At > hits[j].e.At
	})
	if len(hits) > limit {
		hits = hits[:limit]
	}
	out := make([]MemoryCatalogEntry, 0, len(hits))
	for _, h := range hits {
		out = append(out, h.e)
	}
	return out
}

func memoryEntryFromItem(layer string, it MemoryTimelineItem) MemoryCatalogEntry {
	return memoryEntryFromParts(layer, it.ID, it.At, it.Module, it.Function, it.Actor, it.Text)
}

// memoryDayOfText reads the day out of a canonical [时间][模组][功能][对象]：
// header. Used by the unified counter when an item has no usable at value.
func memoryDayOfText(text string) string {
	text = strings.TrimSpace(text)
	if m := memoryLineV2Re.FindStringSubmatch(text); m != nil {
		return memoryDayOfAt(m[1])
	}
	if m := memoryLineV1Re.FindStringSubmatch(text); m != nil {
		return memoryDayOfAt(m[1])
	}
	return ""
}

// memoryEntryFromParts normalizes one memory into the catalog shape: fill
// missing 模组/功能/对象 from the canonical line header, strip the header from
// Body, and derive the day / Chinese date.
func memoryEntryFromParts(layer, id, at, module, function, actor, text string) MemoryCatalogEntry {
	rawText := strings.TrimSpace(text)
	e := MemoryCatalogEntry{
		ID: id, Layer: layer, At: strings.TrimSpace(at),
		Module: strings.TrimSpace(module), Function: strings.TrimSpace(function),
		Actor: strings.TrimSpace(actor), Body: rawText,
	}
	if m := memoryLineV2Re.FindStringSubmatch(e.Body); m != nil {
		if e.At == "" {
			e.At = m[1]
		}
		// The header is what the agent actually reads, so it wins over stored
		// metadata when both exist (that keeps 阿辰 vs 用户 consistent with the
		// rendered line). Stored fields only fill in when there is no header.
		e.Module, e.Function, e.Actor = m[2], m[3], m[4]
		e.Body = m[5]
	} else if m := memoryLineV1Re.FindStringSubmatch(e.Body); m != nil {
		if e.At == "" {
			e.At = m[1] + " " + m[2]
		}
		e.Module, e.Function, e.Actor = m[3], m[4], m[5]
		e.Body = m[6]
	}
	if e.Module == "" || e.Module == "本地" {
		e.Module = "未分"
	}
	e.Module = infoModuleName(e.Module)
	if e.Module == "" {
		e.Module = "未分"
	}
	if e.Function == "" {
		e.Function = "未分"
	}
	e.Function = displayFunction(e.Function)
	e.Actor = normalizeMemoryActor(e.Actor)
	e.Day = memoryDayOfAt(e.At)
	if e.Day == "" {
		e.Day = memoryDayOfText(rawText)
	}
	e.When = memoryChineseDay(e.Day)
	e.Body = normalizeMemoryBody(e.Body)
	return e
}

func normalizeMemoryActor(actor string) string {
	switch strings.TrimSpace(actor) {
	case "", "未分":
		return ""
	case ActorAgent, "我":
		return "我"
	case ActorResult:
		return "结果"
	case ActorUser:
		return "用户"
	case ActorGuest:
		return "第三方"
	default:
		return strings.TrimSpace(actor)
	}
}

func normalizeMemoryBody(body string) string {
	body = strings.ReplaceAll(body, "\r\n", "\n")
	body = strings.ReplaceAll(body, "\r", "\n")
	var lines []string
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		line = strings.TrimLeft(line, "-*· ")
		line = strings.TrimSpace(line)
		if line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "；")
}

func memoryChineseDay(day string) string {
	if validMemoryDay(day) {
		if t, err := time.ParseInLocation("2006-01-02", day, time.Local); err == nil {
			return fmt.Sprintf("%d年%d月%d日", t.Year(), int(t.Month()), t.Day())
		}
	}
	return ""
}

// buildMemoryCatalog indexes entries by day and by module·function.
func buildMemoryCatalog(entries []MemoryCatalogEntry) MemoryCatalog {
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].At != entries[j].At {
			return entries[i].At < entries[j].At
		}
		if entries[i].Day != entries[j].Day {
			return entries[i].Day < entries[j].Day
		}
		return entries[i].ID < entries[j].ID
	})
	c := MemoryCatalog{Entries: entries, Total: len(entries)}
	type funcAcc struct {
		module, function string
		count, days      int
		first, last      string
		daySet           map[string]bool
	}
	type dayKey struct{ module, function string }
	dayAcc := map[string]*MemoryCatalogDay{}
	dayFuncs := map[string]map[dayKey]int{}
	funcs := map[string]*funcAcc{}
	for _, e := range entries {
		d := dayAcc[e.Day]
		if d == nil {
			d = &MemoryCatalogDay{Day: e.Day}
			dayAcc[e.Day] = d
			dayFuncs[e.Day] = map[dayKey]int{}
		}
		d.Count++
		dayFuncs[e.Day][dayKey{e.Module, e.Function}]++
		if e.Day != "" {
			if c.FirstDay == "" || e.Day < c.FirstDay {
				c.FirstDay = e.Day
			}
			if c.LastDay == "" || e.Day > c.LastDay {
				c.LastDay = e.Day
			}
		}
		fk := e.Module + "\x00" + e.Function
		fa := funcs[fk]
		if fa == nil {
			fa = &funcAcc{module: e.Module, function: e.Function, daySet: map[string]bool{}}
			funcs[fk] = fa
		}
		fa.count++
		if e.Day != "" && !fa.daySet[e.Day] {
			fa.daySet[e.Day] = true
			fa.days++
			if fa.first == "" || e.Day < fa.first {
				fa.first = e.Day
			}
			if fa.last == "" || e.Day > fa.last {
				fa.last = e.Day
			}
		}
	}
	dayKeys := make([]string, 0, len(dayAcc))
	for k := range dayAcc {
		dayKeys = append(dayKeys, k)
	}
	sort.Strings(dayKeys)
	for _, k := range dayKeys {
		d := dayAcc[k]
		if k != "" {
			c.DayCount++
		}
		var fcs []MemoryFunctionCount
		for key, n := range dayFuncs[k] {
			fcs = append(fcs, MemoryFunctionCount{Module: key.module, Function: key.function, Count: n})
		}
		sort.SliceStable(fcs, func(i, j int) bool {
			if fcs[i].Count != fcs[j].Count {
				return fcs[i].Count > fcs[j].Count
			}
			if fcs[i].Function != fcs[j].Function {
				return fcs[i].Function < fcs[j].Function
			}
			return fcs[i].Module < fcs[j].Module
		})
		d.Functions = fcs
		c.Days = append(c.Days, *d)
	}
	for _, fa := range funcs {
		c.Functions = append(c.Functions, MemoryCatalogFunction{
			Module: fa.module, Function: fa.function, Count: fa.count, Days: fa.days,
			FirstDay: fa.first, LastDay: fa.last,
		})
	}
	sort.SliceStable(c.Functions, func(i, j int) bool {
		if c.Functions[i].Count != c.Functions[j].Count {
			return c.Functions[i].Count > c.Functions[j].Count
		}
		if c.Functions[i].Function != c.Functions[j].Function {
			return c.Functions[i].Function < c.Functions[j].Function
		}
		return c.Functions[i].Module < c.Functions[j].Module
	})
	return c
}

// memorySourceLabel is the display name of a 模组·功能 source. Local builtins
// in the default scene show just the function (对话); a module or a non-default
// scene keeps the location (QQ·对话 / 家·对话).
func memorySourceLabel(module, function string) string {
	if function == "" || function == "未分" {
		if module == "" || module == "未分" {
			return "未分"
		}
		return module
	}
	if module == "" || module == "未分" || module == ProjectBAB {
		return function
	}
	return module + "·" + function
}

// OverviewText is the 总目: function summary first, then the date index
// (newest first), bounded by maxRunes when there are many days.
func (c MemoryCatalog) OverviewText(maxRunes int) string {
	if c.Total == 0 {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, "我记得这些日子（共 %d 条 · %d 天", c.Total, c.DayCount)
	if c.FirstDay != "" {
		fmt.Fprintf(&b, " · %s 到 %s", c.FirstDay, c.LastDay)
	}
	b.WriteString("）：\n")
	if len(c.Functions) > 0 {
		parts := make([]string, 0, len(c.Functions))
		for _, f := range c.Functions {
			parts = append(parts, fmt.Sprintf("%s %d 条/%d 天", memorySourceLabel(f.Module, f.Function), f.Count, f.Days))
		}
		b.WriteString("按功能：" + strings.Join(parts, "；") + "\n")
	}
	b.WriteString("按日期：\n")
	shown := 0
	used := runeLen(b.String())
	for i := len(c.Days) - 1; i >= 0; i-- {
		d := c.Days[i]
		label := d.Day
		if label == "" {
			label = "时间不详"
		}
		var fparts []string
		for _, f := range d.Functions {
			fparts = append(fparts, fmt.Sprintf("%s %d", memorySourceLabel(f.Module, f.Function), f.Count))
		}
		line := fmt.Sprintf("- %s（%d 条）：%s\n", label, d.Count, strings.Join(fparts, "、"))
		if maxRunes > 0 && shown > 0 && used+runeLen(line) > maxRunes {
			break
		}
		b.WriteString(line)
		used += runeLen(line)
		shown++
	}
	if shown < len(c.Days) {
		fmt.Fprintf(&b, "……还有 %d 天没列完，可以按日期或功能再翻。\n", len(c.Days)-shown)
	}
	return strings.TrimRight(b.String(), "\n")
}

// memoryFirstPersonEntry renders one memory the way the agent recalls it:
// 「什么时候，我做了什么」. The actor is kept honest:
//   - 我 / no actor  -> 2026年12月10日，我去海边
//   - 结果           -> 2026年12月10日，我查到：…
//   - 用户/第三人称   -> 2026年12月10日，阿辰对我说：…
func memoryFirstPersonEntry(e MemoryCatalogEntry) string {
	when := e.When
	if when == "" {
		when = "很久以前"
	}
	body := strings.TrimSpace(e.Body)
	body = strings.TrimRight(body, "。；; ")
	if body == "" {
		return ""
	}
	switch e.Actor {
	case "", "我":
		if strings.HasPrefix(body, "我") {
			return when + "，" + body
		}
		return when + "，我" + body
	case "结果":
		return when + "，我查到：" + body
	case ActorUser:
		// Old rows that only stored the role word (no nickname) read more
		// naturally as "你对我说"; named objects keep their name.
		return when + "，你对我说：" + body
	default:
		return when + "，" + e.Actor + "对我说：" + body
	}
}

// firstPersonText joins entries into one first-person recollection, bounded by
// maxRunes. Returns how many entries were included.
func firstPersonText(entries []MemoryCatalogEntry, maxRunes int) (string, int) {
	parts := make([]string, 0, len(entries))
	used := 0
	for _, e := range entries {
		s := memoryFirstPersonEntry(e)
		if s == "" {
			continue
		}
		if maxRunes > 0 && len(parts) > 0 && used+runeLen(s)+1 > maxRunes {
			break
		}
		parts = append(parts, s)
		used += runeLen(s) + 1
	}
	return strings.Join(parts, "；"), len(parts)
}

// ---------- 查询：总目 / 日期 / 功能 ----------

type memoryCatalogQuery struct {
	Kind     string // overview | date | function
	FromDay  string
	ToDay    string
	Label    string
	Module   string
	Function string
}

var memoryCatalogCues = []string{
	"总目", "总览", "总目录", "目录", "索引", "清单", "哪几天", "哪些天", "哪些日子",
	"哪一天", "哪天", "都记了", "记过什么", "记了什么", "有哪些记忆", "有什么记忆",
	"所有记忆", "全部记忆", "记忆都有", "都有什么记忆", "都发生了什么", "发生了什么",
}

var (
	reMemoryYearMonth = regexp.MustCompile(`(\d{4})\s*年\s*(\d{1,2})\s*月`)
	reMemoryYear      = regexp.MustCompile(`(\d{4})\s*年`)
	reMemoryRecentN   = regexp.MustCompile(`最近\s*(\d{1,3})\s*天`)
	reMemoryDaysAgo   = regexp.MustCompile(`(\d{1,3})\s*天前`)
)

// memoryDateSpanOf parses a date or range out of a recall question without
// requiring any recall cue word (the [回忆] tool is already the cue).
// Returns inclusive YYYY-MM-DD bounds, a human label, and whether a span matched.
func memoryDateSpanOf(text string, now time.Time) (fromDay, toDay, label string, ok bool) {
	loc := now.Location()
	startOfDay := func(t time.Time) time.Time {
		return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
	}
	dayAt := func(t time.Time) string { return t.Format("2006-01-02") }
	chinese := func(t time.Time) string {
		return fmt.Sprintf("%d年%d月%d日", t.Year(), int(t.Month()), t.Day())
	}

	// 1) explicit dates: 2026年12月10日 / 2026-12-10 / 12月10日; two = range.
	if dates := parseDates(text, now); len(dates) >= 2 {
		from, to := dates[0], dates[1]
		if to.Before(from) {
			from, to = to, from
		}
		return dayAt(from), dayAt(to), chinese(from) + "到" + chinese(to), true
	} else if len(dates) == 1 {
		return dayAt(dates[0]), dayAt(dates[0]), chinese(dates[0]), true
	}

	// 2) 2026年12月 → that month; 2025年 → that year.
	if m := reMemoryYearMonth.FindStringSubmatch(text); len(m) == 3 {
		y, mo := atoiSafe(m[1]), atoiSafe(m[2])
		if y > 0 && mo >= 1 && mo <= 12 {
			from := time.Date(y, time.Month(mo), 1, 0, 0, 0, 0, loc)
			to := from.AddDate(0, 1, -1)
			return dayAt(from), dayAt(to), fmt.Sprintf("%d年%d月", y, mo), true
		}
	}
	if m := reMemoryYear.FindStringSubmatch(text); len(m) == 2 {
		y := atoiSafe(m[1])
		if y > 0 {
			return fmt.Sprintf("%04d-01-01", y), fmt.Sprintf("%04d-12-31", y), fmt.Sprintf("%d年", y), true
		}
	}

	// 3) relative days.
	daySpan := func(t time.Time, lbl string) (string, string, string, bool) {
		d := dayAt(t)
		return d, d, lbl, true
	}
	switch {
	case strings.Contains(text, "大前天"):
		return daySpan(now.AddDate(0, 0, -3), "大前天")
	case strings.Contains(text, "前天"):
		return daySpan(now.AddDate(0, 0, -2), "前天")
	case strings.Contains(text, "昨天") || strings.Contains(text, "昨晚"):
		return daySpan(now.AddDate(0, 0, -1), "昨天")
	case strings.Contains(text, "今天") || strings.Contains(text, "今早") || strings.Contains(text, "今晚"):
		return daySpan(now, "今天")
	}

	// 4) years.
	switch {
	case strings.Contains(text, "前年"):
		y := now.Year() - 2
		return fmt.Sprintf("%04d-01-01", y), fmt.Sprintf("%04d-12-31", y), "前年", true
	case strings.Contains(text, "去年"):
		y := now.Year() - 1
		return fmt.Sprintf("%04d-01-01", y), fmt.Sprintf("%04d-12-31", y), "去年", true
	case strings.Contains(text, "今年"):
		y := now.Year()
		return fmt.Sprintf("%04d-01-01", y), fmt.Sprintf("%04d-12-31", y), "今年", true
	}

	// 5) months / weeks / recent N days.
	monthStart := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, loc)
	switch {
	case strings.Contains(text, "上上个月"):
		from := monthStart.AddDate(0, -2, 0)
		return dayAt(from), dayAt(from.AddDate(0, 1, -1)), "上上个月", true
	case strings.Contains(text, "上个月") || strings.Contains(text, "上月"):
		from := monthStart.AddDate(0, -1, 0)
		return dayAt(from), dayAt(monthStart.AddDate(0, 0, -1)), "上个月", true
	case strings.Contains(text, "这个月") || strings.Contains(text, "本月"):
		return dayAt(monthStart), dayAt(now), "这个月", true
	case strings.Contains(text, "上上周"):
		from := startOfDay(now).AddDate(0, 0, -20)
		to := startOfDay(now).AddDate(0, 0, -14)
		return dayAt(from), dayAt(to), "上上周", true
	case strings.Contains(text, "上周"):
		from := startOfDay(now).AddDate(0, 0, -13)
		to := startOfDay(now).AddDate(0, 0, -7)
		return dayAt(from), dayAt(to), "上周", true
	case strings.Contains(text, "这周") || strings.Contains(text, "本周"):
		return dayAt(startOfDay(now).AddDate(0, 0, -6)), dayAt(now), "这周", true
	}
	if m := reMemoryRecentN.FindStringSubmatch(text); len(m) == 2 {
		n := atoiSafe(m[1])
		if n < 1 {
			n = 1
		}
		return dayAt(startOfDay(now).AddDate(0, 0, -(n - 1))), dayAt(now), fmt.Sprintf("最近%d天", n), true
	}
	if m := reMemoryDaysAgo.FindStringSubmatch(text); len(m) == 2 {
		n := atoiSafe(m[1])
		if n < 0 {
			n = 0
		}
		return daySpan(now.AddDate(0, 0, -n), fmt.Sprintf("%d天前", n))
	}
	if strings.Contains(text, "这几天") || strings.Contains(text, "最近几天") {
		return dayAt(startOfDay(now).AddDate(0, 0, -2)), dayAt(now), "这几天", true
	}
	return "", "", "", false
}

func atoiSafe(s string) int {
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0
		}
		n = n*10 + int(r-'0')
	}
	return n
}

func (c MemoryCatalog) hasCatalogCue(text string) bool {
	for _, cue := range memoryCatalogCues {
		if strings.Contains(text, cue) {
			return true
		}
	}
	return false
}

// matchSource finds a function and/or module named in the question. 回忆 is
// skipped as a function filter because it is the verb the user is invoking.
func (c MemoryCatalog) matchSource(text string) (module, function string) {
	funcs := map[string]bool{}
	mods := map[string]bool{}
	for _, f := range c.Functions {
		// 回忆 and 查询 are verbs in a recall question ("回忆总目" / "查询总目"),
		// not a filter on the 回忆/查询 function; skip them as source filters.
		if f.Function != "" && f.Function != "未分" && f.Function != FuncRecall && f.Function != FuncTool {
			funcs[f.Function] = true
		}
		if f.Module != "" && f.Module != "未分" && f.Module != ProjectBAB && f.Module != "本地" {
			mods[f.Module] = true
		}
	}
	for fn := range funcs {
		if strings.Contains(text, fn) && runeLen(fn) > runeLen(function) {
			function = fn
		}
	}
	for m := range mods {
		if strings.Contains(text, m) && runeLen(m) > runeLen(module) {
			module = m
		}
	}
	return module, function
}

var memorySourceFillers = []string{
	"回忆", "回想", "记忆", "记录", "事件", "总目录", "总目", "总览", "目录", "索引", "清单", "有哪些记忆",
	"有什么记忆", "哪些日子", "哪几天", "哪些天", "哪一天", "哪天", "有哪些", "有什么",
	"所有", "全部", "关于", "方面", "部分", "这一块", "这块", "内容", "事情", "一下",
	"查询", "查看", "翻翻", "翻一翻", "查", "看", "翻", "找", "里", "中", "的", "了",
	"过", "都", "和", "与", "那", "这", "些", "天", "日", "是", "有", "发生", "什么",
}

func memoryOnlySourceWords(text, module, function string) bool {
	rest := text
	if function != "" {
		rest = strings.ReplaceAll(rest, function, "")
	}
	if module != "" {
		rest = strings.ReplaceAll(rest, module, "")
	}
	for _, f := range memorySourceFillers {
		rest = strings.ReplaceAll(rest, f, "")
	}
	rest = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r) {
			return -1
		}
		return r
	}, rest)
	return strings.TrimSpace(rest) == ""
}

// parseQuery classifies a [回忆] question as catalog overview, a date/range
// lookup, or a function/source lookup. Anything else is left to the classic
// keyword search in memory_recall.go.
func (c MemoryCatalog) parseQuery(question string, now time.Time) (memoryCatalogQuery, bool) {
	text := strings.TrimSpace(question)
	if text == "" {
		return memoryCatalogQuery{}, false
	}
	module, function := c.matchSource(text)
	if from, to, label, ok := memoryDateSpanOf(text, now); ok {
		return memoryCatalogQuery{Kind: "date", FromDay: from, ToDay: to, Label: label, Module: module, Function: function}, true
	}
	if c.hasCatalogCue(text) {
		return memoryCatalogQuery{Kind: "overview", Module: module, Function: function}, true
	}
	if (module != "" || function != "") && memoryOnlySourceWords(text, module, function) {
		return memoryCatalogQuery{Kind: "function", Module: module, Function: function}, true
	}
	return memoryCatalogQuery{}, false
}

// filterSource keeps entries from the given module/function (empty = any).
func filterMemorySource(entries []MemoryCatalogEntry, module, function string) []MemoryCatalogEntry {
	if module == "" && function == "" {
		return entries
	}
	out := make([]MemoryCatalogEntry, 0, len(entries))
	for _, e := range entries {
		if module != "" && e.Module != module {
			continue
		}
		if function != "" && e.Function != function {
			continue
		}
		out = append(out, e)
	}
	return out
}

// CatalogRecallText answers a catalog/date/function question in first person.
// handled=false means this is not a catalog-style question: fall back to the
// older keyword recall path. maxRunes bounds the returned text.
func (m *MemoryTimeline) CatalogRecallText(question string, now time.Time, maxRunes int) (text string, handled bool) {
	text, _, handled = m.catalogRecall(question, now, maxRunes)
	return text, handled
}

// catalogRecall is CatalogRecallText plus the query kind ("overview",
// "date", "function"), so the caller can widen notebook lookup for 总目.
func (m *MemoryTimeline) catalogRecall(question string, now time.Time, maxRunes int) (text, kind string, handled bool) {
	c := m.Catalog()
	q, ok := c.parseQuery(question, now)
	if !ok {
		return "", "", false
	}
	switch q.Kind {
	case "overview":
		sub := buildMemoryCatalog(filterMemorySource(c.Entries, q.Module, q.Function))
		if sub.Total == 0 {
			return "我记得的旧事里还没有这一块的记录。", "overview", true
		}
		return sub.OverviewText(maxRunes), "overview", true
	case "date":
		var matched []MemoryCatalogEntry
		for _, e := range c.Entries {
			if e.Day != "" && e.Day >= q.FromDay && e.Day <= q.ToDay {
				matched = append(matched, e)
			}
		}
		matched = filterMemorySource(matched, q.Module, q.Function)
		if len(matched) == 0 {
			return "我记得的旧事里没有 " + q.Label + " 这一段。", "date", true
		}
		body, shown := firstPersonText(matched, maxRunes)
		if body == "" {
			return "我记得的旧事里没有 " + q.Label + " 这一段。", "date", true
		}
		if rest := len(matched) - shown; rest > 0 {
			body += fmt.Sprintf("（另有 %d 条没列出）", rest)
		}
		return body, "date", true
	case "function":
		matched := filterMemorySource(c.Entries, q.Module, q.Function)
		if len(matched) == 0 {
			return "我记得的旧事里没有这一块的记录。", "function", true
		}
		body, shown := firstPersonText(matched, maxRunes)
		label := memorySourceLabel(q.Module, q.Function)
		head := "我记得这些和「" + label + "」有关的事：\n"
		if shown < len(matched) {
			body += fmt.Sprintf("（另有 %d 条没列出）", len(matched)-shown)
		}
		return head + body, "function", true
	}
	return "", "", false
}
