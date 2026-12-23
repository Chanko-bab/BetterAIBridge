package main

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The memory store is append-only by construction: this type has Append and
// read helpers, and deliberately no Update, Delete, Compact or Rewrite method.
// A summary is a new file under _summary/, never a rewrite of an old one.
//
// One file per day: entity/memory/YYYY.MM.DD.txt. The first line of a fresh
// file is the date (for humans); every following line is
// [日期][时间][项目][功能][人物]：正文, exactly the same shape as the hub event line.
// Legacy files whose rows start with [HH:MM] stay readable: readers add the
// day from the file name without rewriting the file.
type MemStore struct {
	dir string
	mu  sync.Mutex
}

// MemStats is what the diagnostics page shows. It never triggers deletion.
type MemStats struct {
	Files     int    `json:"files"`
	Bytes     int64  `json:"bytes"`
	Lines     int    `json:"lines"`
	OldestDay string `json:"oldestDay,omitempty"`
	NewestDay string `json:"newestDay,omitempty"`
	// The unified memory totals (see memory_stats.go). Lines is the same value
	// as Entries; the breakdown is carried so the settings page can show why
	// the number is what it is (timeline layers + retained legacy day logs).
	Entries         int `json:"entries,omitempty"`
	Days            int `json:"days,omitempty"`
	Digests         int `json:"digests,omitempty"`
	TimelineEntries int `json:"timelineEntries,omitempty"`
	LegacyLines     int `json:"legacyLines,omitempty"`
	LegacyMine      int `json:"legacyMine,omitempty"`
	LegacyDaily     int `json:"legacyDaily,omitempty"`
}

func NewMemStore(agentDir string) *MemStore {
	return &MemStore{dir: filepath.Join(agentDir, "entity", "memory")}
}

// Append writes one line for the given moment. Blank text writes nothing. A
// repeated call with the same line (a retried send) is dropped by comparing the
// last line of the day file, so retries cannot duplicate a memory.
func (m *MemStore) Append(at time.Time, project, function, actor, text string) error {
	text = compressMemText(text)
	if text == "" {
		return nil
	}
	line := formatEventLine(at.Format("2006-01-02"), at.Format("15:04"), project, function, actor, text)
	_, err := m.appendLine(at.Format("2006.01.02"), line)
	return err
}

// appendLine is the only write path. It returns false when the line was
// already the last line of the day file.
func (m *MemStore) appendLine(day, line string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return false, err
	}
	path := filepath.Join(m.dir, day+".txt")
	if last, err := lastLineOf(path); err == nil && last == line {
		return false, nil
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return false, err
	}
	defer f.Close()
	payload := line + "\n"
	if info, err := f.Stat(); err == nil && info.Size() == 0 {
		payload = day + "\n\n" + payload
	}
	if _, err := f.Write([]byte(payload)); err != nil {
		return false, err
	}
	return true, nil
}

func lastLineOf(path string) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	if len(lines) == 0 {
		return "", nil
	}
	return lines[len(lines)-1], nil
}

// compressMemText is the only transformation allowed on original text: line
// breaks become spaces and runs of whitespace collapse. No rewriting, no
// summarizing, no truncation.
func compressMemText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.Join(strings.Fields(s), " ")
}

// Recent returns the lines of the newest n day files, oldest first. The date
// header line of each file is dropped.
func (m *MemStore) Recent(days int) []string {
	if days <= 0 {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	names := m.dayFiles()
	if len(names) > days {
		names = names[len(names)-days:]
	}
	var out []string
	for _, name := range names {
		day := strings.TrimSuffix(name, ".txt")
		b, err := os.ReadFile(filepath.Join(m.dir, name))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "[") {
				out = append(out, normalizeMemoryLine(day, line))
			}
		}
	}
	return out
}

// memHit 是一行带日期的记忆，day 用 2006-01-02 便于分组显示。
type memHit struct {
	day  string
	line string
}

// rangeHits 收集 [from, to] 内的行，旧的在前。调用方自己持锁。
func (m *MemStore) rangeHits(from, to time.Time) []memHit {
	if to.Before(from) {
		return nil
	}
	var out []memHit
	for _, name := range m.dayFiles() {
		dayStr, ok := dayFromFileName(name)
		if !ok {
			continue
		}
		day, err := time.ParseInLocation("2006.01.02", dayStr, from.Location())
		if err != nil {
			continue
		}
		if day.AddDate(0, 0, 1).Before(from) || day.After(to) {
			continue
		}
		b, err := os.ReadFile(filepath.Join(m.dir, name))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n") {
			line = strings.TrimSpace(line)
			lineDate, clock, _, ok := parseMemoryLine(line)
			if !ok {
				continue
			}
			if lineDate == "" {
				lineDate = day.Format("2006-01-02")
			}
			dayTime, err := time.ParseInLocation("2006-01-02", lineDate, from.Location())
			if err != nil {
				continue
			}
			clockTime, err := time.Parse("15:04", clock)
			if err != nil {
				continue
			}
			at := time.Date(dayTime.Year(), dayTime.Month(), dayTime.Day(), clockTime.Hour(), clockTime.Minute(), 0, 0, from.Location())
			if at.Before(from) || at.After(to) {
				continue
			}
			hitDay := dayTime.Format("2006-01-02")
			out = append(out, memHit{day: hitDay, line: normalizeMemoryLine(hitDay, line)})
		}
	}
	return out
}

// trimHits 丢掉最早的，保留离现在最近的，直到行数与字数都在预算内。
func trimHits(hits []memHit, maxLines, maxChars int) []memHit {
	if maxLines > 0 && len(hits) > maxLines {
		hits = hits[len(hits)-maxLines:]
	}
	if maxChars > 0 {
		total := 0
		cut := 0
		for i := len(hits) - 1; i >= 0; i-- {
			total += runeLen(hits[i].line)
			if total > maxChars && i < len(hits)-1 {
				cut = i + 1
				break
			}
		}
		hits = hits[cut:]
	}
	return hits
}

// Range 是回忆用的时间窗查询：只返回 [from, to] 内的行，旧的在前。
// 超出 maxLines / maxChars 时丢掉最早的，保留离现在最近的。
func (m *MemStore) Range(from, to time.Time, maxLines, maxChars int) []string {
	if maxLines <= 0 {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	hits := trimHits(m.rangeHits(from, to), maxLines, maxChars)
	out := make([]string, 0, len(hits))
	for _, h := range hits {
		out = append(out, h.line)
	}
	return out
}

// RangeText 是 Range 的提示词形态：按天分组，带「11 月 18 日」的日期头，
// 这样跨天回忆时她不会把两天的对话混成一天。
func (m *MemStore) RangeText(from, to time.Time, maxLines, maxChars int) string {
	if maxLines <= 0 {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	hits := trimHits(m.rangeHits(from, to), maxLines, maxChars)
	if len(hits) == 0 {
		return ""
	}
	var b strings.Builder
	lastDay := ""
	for _, h := range hits {
		if h.day != lastDay {
			if b.Len() > 0 {
				b.WriteString("\n")
			}
			t, err := time.ParseInLocation("2006-01-02", h.day, from.Location())
			if err == nil {
				b.WriteString("## " + strconv.Itoa(int(t.Month())) + " 月 " + strconv.Itoa(t.Day()) + " 日\n")
			} else {
				b.WriteString("## " + h.day + "\n")
			}
			lastDay = h.day
		}
		b.WriteString(h.line + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// LatestDigest reads the newest summary copy under _summary/. Digests are new
// files, so the largest file name is the newest summary.
func (m *MemStore) LatestDigest(maxChars int) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	dir := filepath.Join(m.dir, "_summary")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".md") {
			names = append(names, e.Name())
		}
	}
	if len(names) == 0 {
		return ""
	}
	sort.Strings(names)
	b, err := os.ReadFile(filepath.Join(dir, names[len(names)-1]))
	if err != nil {
		return ""
	}
	return tailRunes(strings.TrimSpace(string(b)), maxChars)
}

// Stats walks the day files. It is read-only and never deletes anything.
func (m *MemStore) Stats() MemStats {
	m.mu.Lock()
	defer m.mu.Unlock()
	names := m.dayFiles()
	var st MemStats
	st.Files = len(names)
	if len(names) > 0 {
		st.OldestDay = strings.TrimSuffix(names[0], ".txt")
		st.NewestDay = strings.TrimSuffix(names[len(names)-1], ".txt")
	}
	for _, name := range names {
		path := filepath.Join(m.dir, name)
		info, err := os.Stat(path)
		if err != nil {
			continue
		}
		st.Bytes += info.Size()
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(line, "[") {
				st.Lines++
			}
		}
	}
	return st
}

// TotalBytes is the digest trigger input: how much original text exists.
func (m *MemStore) TotalBytes() int64 {
	return m.Stats().Bytes
}

func (m *MemStore) dayFiles() []string {
	entries, err := os.ReadDir(m.dir)
	if err != nil {
		return nil
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".txt") {
			continue
		}
		if len(name) != len("2006.01.02.txt") {
			continue
		}
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// MemMigrateResult is what --migrate-memory --dry-run prints.
type MemMigrateResult struct {
	Source  string `json:"source"`
	Target  string `json:"target"`
	Files   int    `json:"files"`
	Lines   int    `json:"lines"`
	Written int    `json:"written"`
	Skipped int    `json:"skipped"`
	DryRun  bool   `json:"dryRun"`
}

// Migrate merges an old memory tree into the single-line store. The source is
// read only: nothing is moved, renamed or deleted. Rows already present in the
// target (same day, same line) are skipped, so the command is idempotent.
func (m *MemStore) Migrate(srcDir string, apply bool) (MemMigrateResult, error) {
	res := MemMigrateResult{Source: srcDir, Target: m.dir, DryRun: !apply}
	info, err := os.Stat(srcDir)
	if err != nil || !info.IsDir() {
		return res, fmt.Errorf("旧记忆目录不存在：%s", srcDir)
	}
	type row struct {
		day  string
		line string
	}
	var rows []row
	err = filepath.WalkDir(srcDir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".txt") {
			return nil
		}
		day, ok := dayFromFileName(d.Name())
		if !ok {
			return nil
		}
		project, function, actor := migratePrefix(path)
		res.Files++
		b, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		for _, raw := range strings.Split(string(b), "\n") {
			raw = strings.TrimSpace(raw)
			if raw == "" || !startsWithClock(raw) {
				continue
			}
			clock, text := parseOldLine(raw)
			text = compressMemText(text)
			if text == "" {
				continue
			}
			res.Lines++
			date := strings.ReplaceAll(day, ".", "-")
			rows = append(rows, row{day: day, line: formatEventLine(date, clock, project, function, actor, text)})
		}
		return nil
	})
	if err != nil {
		return res, err
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].day != rows[j].day {
			return rows[i].day < rows[j].day
		}
		return rows[i].line < rows[j].line
	})
	seen := map[string]bool{}
	for _, name := range m.dayFiles() {
		b, _ := os.ReadFile(filepath.Join(m.dir, name))
		day := strings.TrimSuffix(name, ".txt")
		for _, line := range strings.Split(string(b), "\n") {
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			seen[day+"\x00"+normalizeMemoryLine(day, line)] = true
		}
	}
	for _, r := range rows {
		key := r.day + "\x00" + r.line
		if seen[key] {
			res.Skipped++
			continue
		}
		seen[key] = true
		res.Written++
		if !apply {
			continue
		}
		if _, err := m.appendLine(r.day, r.line); err != nil {
			return res, err
		}
	}
	return res, nil
}

// dayFromFileName accepts 2026.11.19.txt and 2026-11-19.txt.
func dayFromFileName(name string) (string, bool) {
	name = strings.TrimSuffix(name, ".txt")
	name = strings.ReplaceAll(name, "-", ".")
	parts := strings.Split(name, ".")
	if len(parts) != 3 || len(parts[0]) != 4 {
		return "", false
	}
	if _, err := time.Parse("2006.01.02", name); err != nil {
		return "", false
	}
	return name, true
}

func startsWithClock(line string) bool {
	if len(line) < 5 || line[2] != ':' {
		return false
	}
	for _, i := range []int{0, 1, 3, 4} {
		if line[i] < '0' || line[i] > '9' {
			return false
		}
	}
	return true
}

func parseOldLine(line string) (clock, text string) {
	clock = line[:5]
	text = strings.TrimSpace(line[5:])
	text = strings.TrimLeft(text, "-—·、 ")
	return clock, text
}

// parseMemoryLine splits either a canonical [YYYY-MM-DD][HH:MM]... row or a
// legacy [HH:MM]... row. The date is empty for legacy rows; the caller knows
// the day from the file name.
func parseMemoryLine(line string) (date, clock, rest string, ok bool) {
	if len(line) >= 19 && line[0] == '[' && line[11] == ']' && line[12] == '[' && line[18] == ']' && line[5] == '-' && line[8] == '-' && line[15] == ':' {
		date, clock = line[1:11], line[13:18]
		if _, err := time.Parse("2006-01-02", date); err != nil {
			return "", "", "", false
		}
		if _, err := time.Parse("15:04", clock); err != nil {
			return "", "", "", false
		}
		return date, clock, line[19:], true
	}
	if len(line) >= 7 && line[0] == '[' && line[3] == ':' && line[6] == ']' {
		clock = line[1:6]
		if _, err := time.Parse("15:04", clock); err != nil {
			return "", "", "", false
		}
		return "", clock, line[7:], true
	}
	return "", "", "", false
}

// normalizeMemoryLine renders a stored row in the canonical shape for readers
// without rewriting the file. Legacy rows get the date from their day file.
func normalizeMemoryLine(day, line string) string {
	line = strings.TrimSpace(line)
	date, clock, rest, ok := parseMemoryLine(line)
	if !ok {
		return line
	}
	if date == "" {
		date = strings.ReplaceAll(day, ".", "-")
	}
	return "[" + date + "][" + clock + "]" + rest
}

// migratePrefix maps an old door/external path to (project, function, actor).
// These module names only describe historical rows; the program itself never
// registers a module.
func migratePrefix(path string) (project, function, actor string) {
	p := strings.ToLower(filepath.ToSlash(path))
	switch {
	case strings.Contains(p, "/external/program_qq/"):
		return "QQ", externalCategory(p), ActorUser
	case strings.Contains(p, "/external/program_bilibili/"):
		return "B站", externalCategory(p), ActorUser
	case strings.Contains(p, "qq_group"):
		return "QQ", "群聊", ActorGuest
	case strings.Contains(p, "qq_friend"):
		return "QQ", "私聊", ActorGuest
	case strings.Contains(p, "qq_owner"):
		return "QQ", "私聊", ActorUser
	case strings.Contains(p, "bili_owner"):
		return "B站", "私信", ActorUser
	case strings.Contains(p, "bili_other"):
		return "B站", "私信", ActorGuest
	case strings.Contains(p, "/external/"):
		return ProjectBAB, "事件", ActorUser
	default:
		return ProjectBAB, FuncChat, ActorUser
	}
}

func externalCategory(p string) string {
	rest := p[strings.Index(p, "/external/")+len("/external/"):]
	parts := strings.Split(rest, "/")
	if len(parts) >= 3 {
		return parts[1]
	}
	return "事件"
}

// readLines is a small helper for tests and diagnostics.
func readLines(path string) ([]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		out = append(out, sc.Text())
	}
	return out, sc.Err()
}
