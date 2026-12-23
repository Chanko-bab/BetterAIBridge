package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// memory_stats.go —— 记忆统计的唯一口径。
//
// 以前每处各数各的：设置页只数 timeline.json 的条目，archive 预检把
// timeline + 旧 .txt 相加，导出/导入报告只数旧 .txt（v2 包因此显示 0 条）。
// 现在所有入口（设置页 MemStats/Stats、ArchiveInfo、ArchiveDraft、
// ImportReport、导出 manifest）都只调这里的 MemoryTotals：
//
//	Entries = 时间线条目（所有层） + 旧 day-txt 事件行
//
// 两者是不同文件里的两份记录（新时间线是灰事件压出来的记忆，旧 .txt 是旧版
// 逐日日志），并存时都算；但 mine.jsonl / daily/*.md 是旧实现从旧日志派生的
// 汇总，只作为附注（LegacyMine / LegacyDaily），不再叠加进 Entries，避免重复
// 计数。_summary/*.md 只数 Digests 份数。
//
// 天数按条目自身的日期去重：时间线取 item.at 的 YYYY-MM-DD，旧 txt 取文件名
// 的 YYYY.MM.DD（规整成 YYYY-MM-DD）。大小 Bytes 是「被计入的来源文件」的
// 原始字节数（timeline.json + 有事件的旧 txt），是磁盘占用口径，不是正文字数。

// MemorySourceFile 是一份可能带记忆的文件。Name 用相对智能体目录的斜杠路径
// （如 entity/memory/timeline.json）；存档 zip 里的条目名可以直接用。
type MemorySourceFile struct {
	Name string
	Raw  []byte
}

// MemoryTotals 是统一后的记忆统计。JSON 字段同时服务设置页、存档预检和报告。
type MemoryTotals struct {
	// Entries 是唯一的「记忆条数」：TimelineEntries + LegacyLines。
	Entries int `json:"entries"`
	// Days 是 Entries 覆盖到的去重天数。
	Days int `json:"days"`
	// Digests 是旧 _summary/*.md 的份数（仅存档展示用）。
	Digests int `json:"digests"`
	// TimelineEntries 是 timeline.json 所有层的条目数。
	TimelineEntries int `json:"timelineEntries"`
	// LegacyLines 是旧 entity/memory/YYYY.MM.DD.txt 的事件行数。
	LegacyLines int `json:"legacyLines"`
	// LegacyMine 是旧 mine.jsonl 里可见条目数（不含墓碑/被拆原文，仅附注）。
	LegacyMine int `json:"legacyMine,omitempty"`
	// LegacyDaily 是旧 daily/*.md 的天文件数（仅附注）。
	LegacyDaily int    `json:"legacyDaily,omitempty"`
	OldestDay   string `json:"oldestDay,omitempty"`
	NewestDay   string `json:"newestDay,omitempty"`
	// Bytes 是计入 Entries 的来源文件原始字节数。
	Bytes int64 `json:"bytes"`
}

// MemoryTotalsFromDir 读智能体目录下的 entity/memory，算出统一统计。
// 目录不存在时返回零值（不报错）。
func MemoryTotalsFromDir(agentDir string) MemoryTotals {
	if strings.TrimSpace(agentDir) == "" {
		return MemoryTotals{}
	}
	memDir := filepath.Join(agentDir, "entity", "memory")
	var files []MemorySourceFile
	read := func(abs, rel string) {
		raw, err := os.ReadFile(abs)
		if err != nil {
			return
		}
		files = append(files, MemorySourceFile{Name: rel, Raw: raw})
	}
	read(filepath.Join(memDir, "timeline.json"), "entity/memory/timeline.json")
	if matches, err := filepath.Glob(filepath.Join(memDir, "*.txt")); err == nil {
		for _, p := range matches {
			read(p, "entity/memory/"+filepath.Base(p))
		}
	}
	read(filepath.Join(memDir, "mine.jsonl"), "entity/memory/mine.jsonl")
	if matches, err := filepath.Glob(filepath.Join(memDir, "daily", "*.md")); err == nil {
		for _, p := range matches {
			read(p, "entity/memory/daily/"+filepath.Base(p))
		}
	}
	summaryDir := filepath.Join(memDir, "_summary")
	_ = filepath.WalkDir(summaryDir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d == nil || d.IsDir() {
			return nil
		}
		if !strings.HasSuffix(strings.ToLower(d.Name()), ".md") {
			return nil
		}
		rel, rerr := filepath.Rel(agentDir, p)
		if rerr != nil {
			return nil
		}
		read(p, filepath.ToSlash(rel))
		return nil
	})
	return MemoryTotalsFromFiles(files)
}

// MemoryTotalsFromFiles 是纯字节入口：存档 zip 预检、目录扫描都走这里。
// 认得的路径只有 entity/memory 下的 timeline.json、根层 day-txt、mine.jsonl、
// daily/*.md、_summary/**/*.md；其余文件忽略。
func MemoryTotalsFromFiles(files []MemorySourceFile) MemoryTotals {
	var t MemoryTotals
	days := map[string]bool{}
	addDay := func(d string) {
		if d != "" {
			days[d] = true
		}
	}
	for _, f := range files {
		name := normalizeMemorySourceName(f.Name)
		switch {
		case name == "entity/memory/timeline.json":
			n, ds, ok := memoryTimelineTotals(f.Raw)
			if ok {
				t.TimelineEntries += n
				for _, d := range ds {
					addDay(d)
				}
				if n > 0 {
					t.Bytes += int64(len(f.Raw))
				}
			}
		case legacyMemoryTxtDay(name) != "":
			n := countLegacyMemoryTxtEntries(f.Raw)
			if n > 0 {
				t.LegacyLines += n
				t.Bytes += int64(len(f.Raw))
				addDay(legacyMemoryTxtDay(name))
			}
		case name == "entity/memory/mine.jsonl":
			t.LegacyMine = countLegacyMineEntries(f.Raw)
		case strings.HasPrefix(name, "entity/memory/daily/") && strings.HasSuffix(strings.ToLower(name), ".md"):
			t.LegacyDaily++
		case strings.HasPrefix(name, "entity/memory/_summary/") && strings.HasSuffix(strings.ToLower(name), ".md"):
			t.Digests++
		}
	}
	t.Entries = t.TimelineEntries + t.LegacyLines
	t.Days = len(days)
	if len(days) > 0 {
		all := make([]string, 0, len(days))
		for d := range days {
			all = append(all, d)
		}
		sort.Strings(all)
		t.OldestDay, t.NewestDay = all[0], all[len(all)-1]
	}
	return t
}

func normalizeMemorySourceName(name string) string {
	name = strings.ReplaceAll(strings.TrimSpace(name), "\\", "/")
	name = strings.TrimPrefix(name, "./")
	name = strings.TrimPrefix(name, "/")
	return path.Clean(name)
}

// legacyMemoryTxtDay 判断是不是 entity/memory 根层的旧日文件（YYYY.MM.DD.txt
// 或 YYYY-MM-DD.txt），返回规整的 YYYY-MM-DD。
func legacyMemoryTxtDay(name string) string {
	const prefix = "entity/memory/"
	if !strings.HasPrefix(name, prefix) {
		return ""
	}
	rel := strings.TrimPrefix(name, prefix)
	if rel == "" || strings.Contains(rel, "/") {
		return ""
	}
	lower := strings.ToLower(rel)
	if !strings.HasSuffix(lower, ".txt") {
		return ""
	}
	base := strings.TrimSuffix(rel, filepath.Ext(rel))
	for _, layout := range []string{"2006.01.02", "2006-01-02"} {
		if t, err := time.ParseInLocation(layout, base, time.Local); err == nil {
			return t.Format("2006-01-02")
		}
	}
	return ""
}

// memoryTimelineTotals 从 timeline.json 的原始字节数条目与日期。
// 所有层（含旧名层，如 前不久）都算；坏 JSON 返回 ok=false，不假装有数。
func memoryTimelineTotals(raw []byte) (int, []string, bool) {
	raw = trimBOM(raw)
	if len(bytes.TrimSpace(raw)) == 0 {
		return 0, nil, false
	}
	var doc struct {
		Layers map[string][]MemoryTimelineItem `json:"layers"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return 0, nil, false
	}
	n := 0
	seen := map[string]bool{}
	var days []string
	for _, items := range doc.Layers {
		n += len(items)
		for _, it := range items {
			d := memoryDayOfAt(it.At)
			if d == "" {
				d = memoryDayOfText(it.Text)
			}
			if d != "" && !seen[d] {
				seen[d] = true
				days = append(days, d)
			}
		}
	}
	return n, days, true
}

// memoryDayOfAt 把 "2006-01-02 15:04" / RFC3339 / "2006.01.02..." 取成 YYYY-MM-DD。
func memoryDayOfAt(at string) string {
	s := strings.TrimSpace(at)
	if s == "" {
		return ""
	}
	if len(s) >= 4 {
		y := s[0:4]
		if y[0] >= '0' && y[0] <= '9' {
			for _, sep := range []byte{'-', '.', '/'} {
				if len(s) >= 10 && s[4] == sep && s[7] == sep {
					d := s[0:4] + "-" + s[5:7] + "-" + s[8:10]
					if validMemoryDay(d) {
						return d
					}
				}
			}
		}
	}
	return ""
}

func validMemoryDay(d string) bool {
	if len(d) != 10 || d[4] != '-' || d[7] != '-' {
		return false
	}
	for i, c := range []byte(d) {
		if i == 4 || i == 7 {
			continue
		}
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// countLegacyMemoryTxtEntries 数旧日记忆文件里的事件行：新版 [日期][时间]… 行
// 与旧版 "09:10 我：…" 行都算一条；日期头/空行/「凌晨」等时段头不算。
func countLegacyMemoryTxtEntries(raw []byte) int {
	text := string(trimBOM(raw))
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	n := 0
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") {
			n++
			continue
		}
		cand := strings.TrimLeft(line, "-—·、 ")
		if legacyClockLine(cand) {
			n++
		}
	}
	return n
}

func legacyClockLine(s string) bool {
	if len(s) < 6 || s[2] != ':' {
		return false
	}
	for _, i := range []int{0, 1, 3, 4} {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// countLegacyMineEntries 数旧 mine.jsonl 的可见条目（墓碑与已被拆掉的原文块
// 不算），与 memsplit.go 的 mineVisible 同口径。
func countLegacyMineEntries(raw []byte) int {
	var all []MineEntry
	for _, line := range strings.Split(string(trimBOM(raw)), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var e MineEntry
		if json.Unmarshal([]byte(line), &e) != nil {
			continue
		}
		all = append(all, e)
	}
	if len(all) == 0 {
		return 0
	}
	return len(mineVisible(all))
}

// memoryTotalsArchiveStat 把统一统计映射到存档的 ArchiveMemoryStat 形状。
// archive.go 的 memoryStatOf / 预检 / 导入报告都应通过它取值。
func memoryTotalsArchiveStat(t MemoryTotals) ArchiveMemoryStat {
	return ArchiveMemoryStat{Lines: t.Entries, Days: t.Days, Digests: t.Digests}
}
