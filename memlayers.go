package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// 记忆三层（见 docs/change-plan.md §56）：
//
//	[在读信息统筹日志]  最近 16 轮（一轮 = 信息来 + 智能体回），或 4500 字
//	[信息统筹日志摘要]  前天 / 昨天 / 今天
//	[我的记忆]          更早的事，默认不读，提及才检索
//
// 原始日志 message_hub.jsonl 只追加、不删除；这里是它的三种视图。
const (
	memWindowRounds = 16
	memWindowRunes  = 4500
	memSummaryRunes = 900
	memMineRunes    = 600
	memMineLimit    = 3
	memMineSchema   = 1
)

// 哪些功能算“这一轮里的话”。状态、时间、调试属于背景，不进轮。
var memRoundFunctions = map[string]bool{
	FuncChat:       true,
	FuncRecall:     true,
	FuncBrain:      true,
	FuncSmallBrain: true,
	FuncSystem:     true,
}

type MemLayers struct {
	dir      string // <agent>/entity/memory
	agentDir string // <agent>：日摘要的“当天场景”要读 entity/state/scene.json
}

func NewMemLayers(agentDir string) *MemLayers {
	return &MemLayers{dir: filepath.Join(agentDir, "entity", "memory"), agentDir: agentDir}
}

func (m *MemLayers) dailyDir() string { return filepath.Join(m.dir, "daily") }
func (m *MemLayers) minePath() string { return filepath.Join(m.dir, "mine.jsonl") }

// LiveWindow 返回提示词里的 [在读信息统筹日志]：从最近往前数 16 轮，
// 轮从一条用户发言开始；再按 4500 字截断（截断也落在轮边界上）。
// 调试行和状态/时间行不进来；没有用户发言的尾巴（比如只有小脑念头）不单独成窗。
// 每条事件自带 [日期][时间]，不再另插日期分隔；模型直接看到每行的日期。
func (m *MemLayers) LiveWindow(events []HubEvent, a Agent, now time.Time) (string, int) {
	type row struct {
		line  string
		user  bool
		chars int
	}
	rows := make([]row, 0, len(events))
	for _, e := range events {
		if e.Visibility == VisibilityDebug {
			continue
		}
		if !memRoundFunctions[e.Function] {
			continue
		}
		line := e.LineWith(a)
		if line == "" {
			continue
		}
		rows = append(rows, row{
			line:  line,
			user:  e.Function == FuncChat && e.Actor == ActorUser,
			chars: runeLen(line) + 1,
		})
	}
	if len(rows) == 0 {
		return "", 0
	}
	// 从后往前数用户发言，第 16 条就是窗口起点。
	start := 0
	seen := 0
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i].user {
			seen++
			if seen == memWindowRounds {
				start = i
				break
			}
		}
	}
	// 字数上限：从窗口起点往后累加，超了就前移到一个用户发言处。
	chars := 0
	for i := start; i < len(rows); i++ {
		chars += rows[i].chars
	}
	for chars > memWindowRunes && start < len(rows)-1 {
		chars -= rows[start].chars
		start++
		for start < len(rows) && !rows[start].user {
			chars -= rows[start].chars
			start++
		}
	}
	if start >= len(rows) {
		return "", 0
	}
	lines := make([]string, 0, len(rows)-start)
	for _, r := range rows[start:] {
		lines = append(lines, r.line)
	}
	return strings.Join(lines, "\n"), len(rows) - start
}

// SummaryBlock 读 daily/YYYY.MM.DD.md，按 前天、昨天、今天 的顺序拼起来。
// 缺哪天就跳过；总量按 900 字保留最新的部分（今天在最后）。
func (m *MemLayers) SummaryBlock(now time.Time) string {
	days := []struct {
		label string
		day   time.Time
	}{
		{"前天", now.AddDate(0, 0, -2)},
		{"昨天", now.AddDate(0, 0, -1)},
		{"今天", now},
	}
	var parts []string
	for _, d := range days {
		path := filepath.Join(m.dailyDir(), d.day.Format("2006.01.02")+".md")
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		text := strings.TrimSpace(string(b))
		if text == "" {
			continue
		}
		parts = append(parts, "## "+d.label+"\n"+text)
	}
	if len(parts) == 0 {
		return ""
	}
	return tailRunes(strings.Join(parts, "\n\n"), memSummaryRunes)
}

// WriteDaily 写（覆盖）某一天的摘要。只由压缩管线调用，M1 里先留接口。
// 场景头由 scene.json 的历史段推出：连续同一天写两次也不会出现两行。
func (m *MemLayers) WriteDaily(day time.Time, body string) error {
	if err := os.MkdirAll(m.dailyDir(), 0o755); err != nil {
		return err
	}
	body = strings.TrimSpace(body)
	if header := LoadScene(m.agentDir).DaySceneHeader(day); header != "" {
		if body == "" {
			body = header
		} else {
			body = header + "\n" + body
		}
	}
	return os.WriteFile(filepath.Join(m.dailyDir(), day.Format("2006.01.02")+".md"), []byte(strings.TrimSpace(body)+"\n"), 0o644)
}

// MineEntry 是 [我的记忆] 的一行。只追加，不修改。
type MineEntry struct {
	Schema     int      `json:"schema"`
	ID         string   `json:"id"`
	At         string   `json:"at,omitempty"`    // 2026-11-29T22:48:00+08:00
	Date       string   `json:"date,omitempty"`  // 2026年11月29日
	Fuzzy      string   `json:"fuzzy,omitempty"` // 很久以前 / 几年前 / …
	Importance int      `json:"importance"`      // 1..5
	Text       string   `json:"text"`
	From       string   `json:"from,omitempty"`
	Tags       []string `json:"tags,omitempty"`
	CreatedAt  string   `json:"createdAt"`
	// 拆分用：Parent 指向来源大块；Splitter 非空表示这条是拆出来的；
	// Superseded 只出现在墓碑行（大块已被拆开），读的时候跳过。
	Parent       string   `json:"parent,omitempty"`
	Splitter     string   `json:"splitter,omitempty"`
	Superseded   bool     `json:"superseded,omitempty"`
	SupersededBy []string `json:"supersededBy,omitempty"`
}

var mineImportanceLabels = map[int]string{
	5: "非常重要",
	4: "十分重要",
	3: "很重要",
	2: "重要",
	1: "不重要但得记得",
}

var mineFuzzyBuckets = []struct {
	months int
	label  string
}{
	{1, "一月内"},
	{2, "一月前"},
	{6, "几月前"},
	{12, "一年前"},
	{24, "几年前"},
	{1 << 20, "很久以前"},
}

func mineFuzzy(at, now time.Time) string {
	months := int(now.Sub(at).Hours() / 24 / 30)
	for _, b := range mineFuzzyBuckets {
		if months < b.months {
			return b.label
		}
	}
	return "很久以前"
}

// MineAppend 追加若干条。文件只增不改。
func (m *MemLayers) MineAppend(entries []MineEntry, now time.Time) error {
	if len(entries) == 0 {
		return nil
	}
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(m.minePath(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	w := bufio.NewWriter(f)
	for i := range entries {
		e := &entries[i]
		e.Schema = memMineSchema
		if e.ID == "" {
			e.ID = fmt.Sprintf("m-%d-%d", now.UnixNano(), i)
		}
		if e.CreatedAt == "" {
			e.CreatedAt = now.Format(time.RFC3339)
		}
		if e.Text = strings.TrimSpace(e.Text); e.Text == "" {
			continue
		}
		b, err := json.Marshal(e)
		if err != nil {
			return err
		}
		if _, err := w.Write(append(b, '\n')); err != nil {
			return err
		}
	}
	return w.Flush()
}

func (m *MemLayers) MineAll() ([]MineEntry, error) {
	f, err := os.Open(m.minePath())
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	defer f.Close()
	var out []MineEntry
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var e MineEntry
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			continue
		}
		out = append(out, e)
	}
	return out, sc.Err()
}

// MineSearch 用本地关键词找 1–3 条，不调模型。命中按重要度、日期排序。
func (m *MemLayers) MineSearch(query string, now time.Time) (string, []MineEntry) {
	query = strings.TrimSpace(query)
	if query == "" {
		return "", nil
	}
	all, err := m.MineAll()
	if err != nil || len(all) == 0 {
		return "", nil
	}
	all = mineVisible(all)
	terms := mineTerms(query)
	if len(terms) == 0 {
		return "", nil
	}
	usage := m.loadMineUsage()
	type hit struct {
		e     MineEntry
		score int
	}
	var hits []hit
	for _, e := range all {
		score := 0
		text := e.Text
		for _, t := range terms {
			if strings.Contains(text, t) {
				score += 3
			}
			for _, tag := range e.Tags {
				if strings.Contains(tag, t) {
					score += 4
				}
			}
			if e.Date != "" && strings.Contains(e.Date, t) {
				score += 4
			}
		}
		if score == 0 {
			continue
		}
		score += e.Importance * 2
		// 越近的事越值得翻：30 天内 +2，半年内 +1。
		if at, err := time.Parse(time.RFC3339, e.At); err == nil {
			age := now.Sub(at)
			if age <= 30*24*time.Hour {
				score += 2
			} else if age <= 180*24*time.Hour {
				score += 1
			}
		}
		// 取过的旧事往后排，免得每次翻出来都是同一件。
		if use, ok := usage.Used[e.ID]; ok {
			penalty := use.N * 2
			if penalty > 8 {
				penalty = 8
			}
			score -= penalty
		}
		hits = append(hits, hit{e: e, score: score})
	}
	if len(hits) == 0 {
		return "", nil
	}
	sort.SliceStable(hits, func(i, j int) bool {
		if hits[i].score != hits[j].score {
			return hits[i].score > hits[j].score
		}
		return hits[i].e.At > hits[j].e.At
	})
	limit := memMineLimit
	if len(hits) < limit {
		limit = len(hits)
	}
	// 同一天最多取两条：一天里的事往往互相不相关，多取只是占预算。
	perDay := map[string]int{}
	picked := make([]hit, 0, limit)
	for _, h := range hits {
		day := h.e.Date
		if day != "" {
			if perDay[day] >= 2 {
				continue
			}
			perDay[day]++
		}
		picked = append(picked, h)
		if len(picked) >= limit {
			break
		}
	}
	hits = picked
	var lines []string
	out := make([]MineEntry, 0, limit)
	for _, h := range hits {
		when := h.e.Date
		if when == "" {
			when = h.e.Fuzzy
		}
		if when == "" {
			when = "以前"
		}
		label := mineImportanceLabels[h.e.Importance]
		if label == "" {
			label = "重要"
		}
		lines = append(lines, fmt.Sprintf("- %s（%s）：%s", when, label, h.e.Text))
		out = append(out, h.e)
	}
	return tailRunes(strings.Join(lines, "\n"), memMineRunes), out
}

// mineUse 记录一条旧事被取用过几次、最后一次是什么时候。
type mineUse struct {
	N    int    `json:"n"`
	Last string `json:"last,omitempty"`
}

type mineUsage struct {
	Attempts int                `json:"attempts"`
	Hits     int                `json:"hits"`
	Rule     int                `json:"rule,omitempty"`
	Model    int                `json:"model,omitempty"`
	Clarify  int                `json:"clarify,omitempty"`
	Used     map[string]mineUse `json:"used,omitempty"`
}

func (m *MemLayers) usagePath() string { return filepath.Join(m.dir, "mine_used.json") }

func (m *MemLayers) loadMineUsage() mineUsage {
	u := mineUsage{Used: map[string]mineUse{}}
	if b, err := os.ReadFile(m.usagePath()); err == nil {
		_ = json.Unmarshal(b, &u)
	}
	if u.Used == nil {
		u.Used = map[string]mineUse{}
	}
	return u
}

func (m *MemLayers) saveMineUsage(u mineUsage) {
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return
	}
	if b, err := json.MarshalIndent(u, "", "  "); err == nil {
		_ = writeFileAtomic(m.usagePath(), b, 0o644)
	}
}

// MineAttempt 记一次“要不要翻旧事”的判断，hit 表示翻到了东西。
func (m *MemLayers) MineAttempt(hit bool) {
	u := m.loadMineUsage()
	u.Attempts++
	if hit {
		u.Hits++
	}
	m.saveMineUsage(u)
}

// NoteRecall 记一次回忆判断，source 取 rule / model / clarify。
// clarify 说明当时没听懂问的是哪件事，单独计数，不算命中。
func (m *MemLayers) NoteRecall(source string, hit bool) {
	u := m.loadMineUsage()
	u.Attempts++
	if hit {
		u.Hits++
	}
	switch source {
	case "rule":
		u.Rule++
	case "model":
		u.Model++
	case "clarify":
		u.Clarify++
	}
	m.saveMineUsage(u)
}

// RecallUsage 返回总尝试、命中、规则、模型、澄清各多少次。
func (m *MemLayers) RecallUsage() (attempts, hits, rule, model, clarify int) {
	u := m.loadMineUsage()
	return u.Attempts, u.Hits, u.Rule, u.Model, u.Clarify
}

// MarkMineUsed 把这次取到的条目记上，下次排序会往后放。
func (m *MemLayers) MarkMineUsed(ids []string, now time.Time) {
	if len(ids) == 0 {
		return
	}
	u := m.loadMineUsage()
	for _, id := range ids {
		use := u.Used[id]
		use.N++
		use.Last = now.Format(time.RFC3339)
		u.Used[id] = use
	}
	m.saveMineUsage(u)
}

// MineUsageStats 返回（尝试翻旧事的次数，翻到的次数）。
func (m *MemLayers) MineUsageStats() (int, int) {
	u := m.loadMineUsage()
	return u.Attempts, u.Hits
}

// MineRecallNote 是“把回忆写回日志”的那句话：只写看到了什么，不带数字。
func MineRecallNote(hits []MineEntry) string {
	if len(hits) == 0 {
		return ""
	}
	e := hits[0]
	when := e.Date
	if when == "" {
		when = e.Fuzzy
	}
	if when == "" {
		when = "以前"
	}
	text := mineReadableText(e.Text)
	if text == "" {
		return ""
	}
	if runeLen(text) > 18 {
		text = trimRunes(text, 18) + "…"
	}
	return fmt.Sprintf("（我想起了 %s 的事：%s）", when, text)
}

// mineReadableText 去掉旧记忆里的“18:49 阿辰：”这种前缀，只留一句人话。
func mineReadableText(text string) string {
	cleaned := mineSpeakerPrefix.ReplaceAllString(text, "")
	cleaned = strings.ReplaceAll(cleaned, "；", "，")
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	return strings.TrimSpace(cleaned)
}

var mineSpeakerPrefix = regexp.MustCompile(`\d{1,2}:\d{2}\s*[^：:；，。]{1,12}\s*[：:]\s*`)

// memoryExportOwner 是“XX的记忆”里的 XX：取当前智能体名，空白时沿用旧称“我”。
func memoryExportOwner(name string) string {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		return "我"
	}
	return name
}

// memoryExportStem 把智能体名规整成安全的文件名前缀：Windows 非法字符剔除，
// 空白或只剩非法字符时回落到“我”，并限制长度避免整条路径过长。
func memoryExportStem(name string) string {
	var b strings.Builder
	for _, r := range memoryExportOwner(name) {
		switch r {
		case '\\', '/', ':', '*', '?', '"', '<', '>', '|':
			continue
		}
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	stem := strings.TrimRight(strings.TrimSpace(b.String()), ". ")
	if rs := []rune(stem); len(rs) > 40 {
		stem = strings.TrimRight(string(rs[:40]), ". ")
	}
	if stem == "" {
		return "我"
	}
	return stem
}

// memoryExportTitle 是导出 Markdown 的首行标题（# XX的记忆）。
func memoryExportTitle(name string) string {
	return "# " + memoryExportOwner(name) + "的记忆"
}

// memoryExportFileName 是导出 Markdown 的文件名（XX的记忆-时间.md）。
func memoryExportFileName(name string, now time.Time) string {
	return fmt.Sprintf("%s的记忆-%s.md", memoryExportStem(name), now.Format("20060102-1504"))
}

// MineMarkdown 把 [我的记忆] 导出成可读的 Markdown。
func (m *MemLayers) MineMarkdown(now time.Time, owner string) string {
	all, err := m.MineAll()
	var b strings.Builder
	b.WriteString(memoryExportTitle(owner) + "\n\n")
	if err != nil || len(all) == 0 {
		b.WriteString("（还没有可导出的内容。）\n")
		return b.String()
	}
	raw := len(all)
	all = mineVisible(all)
	hidden := raw - len(all)
	if len(all) == 0 {
		b.WriteString("（还没有可导出的内容。）\n")
		return b.String()
	}
	sort.SliceStable(all, func(i, j int) bool {
		if all[i].At != all[j].At {
			return all[i].At > all[j].At
		}
		return all[i].Importance > all[j].Importance
	})
	fmt.Fprintf(&b, "导出时间：%s；共 %d 条。\n\n", now.Format("2006-01-02 15:04"), len(all))
	for _, e := range all {
		when := e.Date
		if when == "" {
			when = e.Fuzzy
		}
		if when == "" {
			when = "时间不详"
		}
		label := mineImportanceLabels[e.Importance]
		if label == "" {
			label = "重要"
		}
		fmt.Fprintf(&b, "- %s（%s）：%s\n", when, label, e.Text)
	}
	if hidden > 0 {
		fmt.Fprintf(&b, "\n（另有 %d 条大块已拆分，原文保留在 mine.jsonl。）\n", hidden)
	}
	return b.String()
}

// MineQueryFor 判断这句话要不要去翻 [我的记忆]。只在被提及线索时翻。
func (m *MemLayers) MineQueryFor(userText string) string {
	t := strings.TrimSpace(userText)
	if t == "" {
		return ""
	}
	for _, cue := range []string{"记得", "以前", "上次", "曾经", "那时候", "之前", "还记得", "过去", "当年"} {
		if strings.Contains(t, cue) {
			return t
		}
	}
	return ""
}

// mineStopTerms 是检索时没有区分度的词：全是问法和代词，留着只会让
// “你还记得吗”这种句子把每条旧事都算命中。
var mineStopTerms = map[string]bool{
	"记得": true, "还记": true, "得吗": true, "你还": true, "我吗": true,
	"以前": true, "上次": true, "曾经": true, "那时": true, "时候": true,
	"之前": true, "过去": true, "当年": true, "我们": true, "你们": true,
	"他们": true, "她们": true, "什么": true, "怎么": true, "这个": true,
	"那个": true, "还有": true, "就是": true, "不是": true, "可以": true,
	"一个": true, "一些": true, "事情": true, "东西": true, "了吧": true,
	"了吗": true, "的时": true, "说的": true, "是的": true,
}

func mineTerms(query string) []string {
	repl := strings.NewReplacer("？", " ", "?", " ", "，", " ", "。", " ", "！", " ", "!", " ", "\n", " ")
	seen := map[string]bool{}
	var out []string
	add := func(s string) {
		if runeLen(s) < 2 || seen[s] || mineStopTerms[s] || len(out) >= 24 {
			return
		}
		seen[s] = true
		out = append(out, s)
	}
	for _, f := range strings.Fields(repl.Replace(query)) {
		f = strings.TrimSpace(f)
		rs := []rune(f)
		for i := 0; i+1 < len(rs); i++ {
			add(string(rs[i : i+2]))
		}
	}
	return out
}

// MigrateOldRules 一次性把旧的日记忆导进新结构，纯规则、不调模型。
// 今天/昨天的日文件复制成 daily 摘要；更早的按天压成 1–3 条 [我的记忆]。
func (m *MemLayers) MigrateOldRules(agentDir string, a Agent, now time.Time) error {
	flagPath := filepath.Join(m.dir, "migration.json")
	if b, err := os.ReadFile(flagPath); err == nil {
		var f struct {
			Done bool `json:"done"`
		}
		if json.Unmarshal(b, &f) == nil && f.Done {
			return nil
		}
	}
	old, err := filepath.Glob(filepath.Join(m.dir, "*.txt"))
	if err != nil {
		return err
	}
	sort.Strings(old)
	cut := now.AddDate(0, 0, -1).Format("2006.01.02")
	var entries []MineEntry
	for _, path := range old {
		base := strings.TrimSuffix(filepath.Base(path), ".txt")
		day, err := time.ParseInLocation("2006.01.02", base, time.Local)
		if err != nil {
			continue
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		lines := ruleLines(string(raw), 12)
		if len(lines) == 0 {
			continue
		}
		for i := range lines {
			lines[i] = simpleEventLine(a, lines[i])
		}
		if base >= cut {
			_ = m.WriteDaily(day, "- "+strings.Join(lines, "\n- "))
			continue
		}
		if len(lines) > 6 {
			lines = lines[:6]
		}
		text := strings.Join(lines, "；")
		if runeLen(text) > 300 {
			text = trimRunes(text, 300) + "…"
		}
		entries = append(entries, MineEntry{
			At:         day.Format(time.RFC3339),
			Date:       fmt.Sprintf("%d年%d月%d日", day.Year(), int(day.Month()), day.Day()),
			Importance: ruleImportance(strings.Join(lines, " ")),
			Text:       text,
			From:       "old:" + base,
		})
	}
	if err := m.MineAppend(entries, now); err != nil {
		return err
	}
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return err
	}
	b, _ := json.Marshal(map[string]any{"done": true, "at": now.Format(time.RFC3339), "entries": len(entries)})
	return os.WriteFile(flagPath, b, 0o644)
}

var simpleLinePattern = regexp.MustCompile(`^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2})\]\[[^\]]*\]\[[^\]]*\]\[([^\]]*)\]：(.*)$`)
var legacySimpleLinePattern = regexp.MustCompile(`^\[(\d{2}:\d{2})\]\[[^\]]*\]\[[^\]]*\]\[([^\]]*)\]：(.*)$`)

// simpleEventLine 把 [日期][时间][项目][功能][对象]：正文 收成
// 日期 时间 对象：正文；旧的 [HH:MM] 行仍可读取。
func simpleEventLine(a Agent, line string) string {
	line = localizeEventText(a, line)
	if m := simpleLinePattern.FindStringSubmatch(line); m != nil {
		return m[1] + " " + m[2] + " " + m[3] + "：" + m[4]
	}
	if m := legacySimpleLinePattern.FindStringSubmatch(line); m != nil {
		return m[1] + " " + m[2] + "：" + m[3]
	}
	return line
}

func ruleLines(raw string, max int) []string {
	var out []string
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || !strings.HasPrefix(line, "[") || strings.Contains(line, "][状态][") || strings.Contains(line, "][调试][") || strings.Contains(line, "][时间][") {
			continue
		}
		if runeLen(line) > 160 {
			line = trimRunes(line, 160) + "…"
		}
		out = append(out, line)
		if len(out) >= max {
			break
		}
	}
	return out
}

func ruleImportance(text string) int {
	switch {
	case strings.Contains(text, "答应") || strings.Contains(text, "承诺") || strings.Contains(text, "记住") || strings.Contains(text, "道歉"):
		return 4
	case strings.Contains(text, "喜欢") || strings.Contains(text, "讨厌") || strings.Contains(text, "害怕"):
		return 3
	case strings.Contains(text, "骂") || strings.Contains(text, "吵架") || strings.Contains(text, "哭"):
		return 3
	default:
		return 2
	}
}
