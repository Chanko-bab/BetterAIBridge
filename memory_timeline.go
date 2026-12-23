package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// 记忆时间层：写入记忆的灰事件先进「今天」，之后由脑模型压到更老层。
// 层名沿用旧 mineFuzzyBuckets 的月阈值；「一月内」拆成
// 今天 / 最近(1–7天) / 一月内(8–<30天)。只有前两层直接进提示词。
const (
	MemoryToday         = "今天"
	MemoryRecent        = "最近"
	MemoryWithinMonth   = "一月内"
	MemoryMonthAgo      = "一月前"
	MemoryMonthsAgo     = "几月前"
	MemoryYearAgo       = "一年前"
	MemoryYearsAgo      = "几年前"
	MemoryLongAgo       = "很久以前"
	legacyMemoryEarlier = "前不久"
)

var memoryTimelineOrder = []string{
	MemoryToday, MemoryRecent, MemoryWithinMonth, MemoryMonthAgo,
	MemoryMonthsAgo, MemoryYearAgo, MemoryYearsAgo, MemoryLongAgo,
}

var defaultMemoryLayerCapacity = map[string]int{
	MemoryToday: 40, MemoryRecent: 30, MemoryWithinMonth: 20, MemoryMonthAgo: 15,
	MemoryMonthsAgo: 10, MemoryYearAgo: 6, MemoryYearsAgo: 3, MemoryLongAgo: 1,
}

// MemoryTimelineItem is one line in a time layer. Today items carry the grey
// event id; items in older layers are brain-compressed summaries.
type MemoryTimelineItem struct {
	ID      string `json:"id"`
	At      string `json:"at"` // original time, "2006-01-02 15:04"
	Text    string `json:"text"`
	EventID string `json:"eventId,omitempty"`
	// Module / Function / Actor keep the source position of the grey event
	// (模组 / 功能 / 对象) so the catalog can arrange memories by function and
	// date without re-parsing every line. Older items leave these empty; the
	// catalog fills them from the canonical [时间][模组][功能][对象]： header.
	Module   string `json:"module,omitempty"`
	Function string `json:"function,omitempty"`
	Actor    string `json:"actor,omitempty"`
}

type memoryTimelineState struct {
	Schema      int                             `json:"schema"`
	LastGraySeq int64                           `json:"lastGraySeq"`
	Layers      map[string][]MemoryTimelineItem `json:"layers"`
}

type memoryTimelineCompress func(ctx context.Context, agentDir string, agent Agent, items []MemoryTimelineItem, target string, now time.Time) (string, error)

// MemoryTimeline stores the time layers in one small JSON file, so there is
// one state machine rather than a daily/mine/summary chain.
type MemoryTimeline struct {
	mu          sync.Mutex
	reconcileMu sync.Mutex
	agentDir    string
	agent       Agent
	capacity    map[string]int
	state       memoryTimelineState
	fresh       bool
	compressed  int64
	compress    memoryTimelineCompress
}

func newMemoryTimeline(agentDir string, agent Agent) *MemoryTimeline {
	m := &MemoryTimeline{
		agentDir: agentDir,
		agent:    agent,
		capacity: loadMemoryTimelineCapacity(agentDir),
		state: memoryTimelineState{
			Schema: 1,
			Layers: map[string][]MemoryTimelineItem{},
		},
		compress: compressMemoryTimeline,
	}
	if b, err := os.ReadFile(m.path()); err == nil {
		var st memoryTimelineState
		if json.Unmarshal(trimBOM(b), &st) == nil {
			if st.Layers == nil {
				st.Layers = map[string][]MemoryTimelineItem{}
			}
			m.state = st
			m.fresh = false
		} else {
			// A corrupt timeline must not look like a freshly migrated store:
			// Prime would then import every historical grey row as today.
			m.fresh = true
		}
	} else if os.IsNotExist(err) {
		m.fresh = true
	}
	if m.migrateLegacyEarlierLocked() {
		m.saveLocked()
	}
	return m
}

func (m *MemoryTimeline) path() string {
	return filepath.Join(m.agentDir, "entity", "memory", "timeline.json")
}

// migrateLegacyEarlierLocked folds the retired 前不久 layer into 一月内. The old
// name was only an alias for the layer now called MemoryWithinMonth; keeping the
// items is what matters, so both sets are merged and sorted.
func (m *MemoryTimeline) migrateLegacyEarlierLocked() bool {
	old, ok := m.state.Layers[legacyMemoryEarlier]
	if !ok {
		return false
	}
	delete(m.state.Layers, legacyMemoryEarlier)
	if len(old) > 0 {
		m.state.Layers[MemoryWithinMonth] = append(m.state.Layers[MemoryWithinMonth], old...)
		m.sortLayerLocked(MemoryWithinMonth)
	}
	return true
}

func loadMemoryTimelineCapacity(agentDir string) map[string]int {
	out := map[string]int{}
	for k, v := range defaultMemoryLayerCapacity {
		out[k] = v
	}
	b, err := os.ReadFile(filepath.Join(agentDir, "entity", "config", "memory.json"))
	if err != nil {
		return out
	}
	var f struct {
		LayerCapacity map[string]int `json:"layerCapacity"`
	}
	if json.Unmarshal(trimBOM(b), &f) != nil {
		return out
	}
	// Old configs called 一月内 by its former name. Map it only when the config
	// still uses the legacy key; an explicit 一月内 entry below wins.
	if v := f.LayerCapacity[legacyMemoryEarlier]; v > 0 {
		out[MemoryWithinMonth] = v
	}
	for k, v := range f.LayerCapacity {
		if v <= 0 || k == legacyMemoryEarlier {
			continue
		}
		out[k] = v
	}
	return out
}

// Prime is called once after the info store exists. On a brand-new timeline
// it starts at the current grey cursor so old logs are not re-imported; from
// then on only newly greyed 写入记忆 events enter 今天.
func (m *MemoryTimeline) Prime(info *InfoStore, a Agent) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.fresh {
		return
	}
	var max int64
	for _, g := range info.WriteMemoryEntries(a) {
		if g.GraySeq > max {
			max = g.GraySeq
		}
	}
	m.state.LastGraySeq = max
	m.fresh = false
	m.saveLocked()
}

// Capture appends newly greyed write-memory events to the first layer only.
func (m *MemoryTimeline) Capture(info *InfoStore, a Agent, now time.Time) int {
	if m == nil || info == nil {
		return 0
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fresh = false
	added := 0
	for _, g := range info.WriteMemoryEntries(a) {
		if g.GraySeq <= m.state.LastGraySeq {
			continue
		}
		at := eventTimeForMemory(g.Event.At, now).Format("2006-01-02 15:04")
		// Render with the agent's names so the memory layer says 阿辰/我, not the
		// bare role words stored in the grey log; fall back to the saved line.
		text := strings.TrimSpace(g.Event.LineWith(a))
		if text == "" {
			text = strings.TrimSpace(g.Line)
		}
		if text == "" {
			text = strings.TrimSpace(g.Event.Text)
		}
		if text == "" {
			continue
		}
		item := MemoryTimelineItem{
			ID: fmt.Sprintf("g-%d", g.GraySeq), At: at, Text: text, EventID: g.Event.ID,
			Module: infoModuleName(g.Event.Project), Function: infoFunctionName(g.Event),
			Actor: slotLabel(a, g.Event.Actor),
		}
		if item.Module == "" {
			item.Module = infoModuleName(g.Module)
		}
		if item.Function == "" {
			item.Function = g.Function
		}
		if item.Actor == "" {
			item.Actor = g.Object
		}
		m.state.Layers[MemoryToday] = append(m.state.Layers[MemoryToday], item)
		if g.GraySeq > m.state.LastGraySeq {
			m.state.LastGraySeq = g.GraySeq
		}
		added++
	}
	if added > 0 {
		m.sortLayerLocked(MemoryToday)
		m.saveLocked()
	}
	return added
}

func eventTimeForMemory(at string, fallback time.Time) time.Time {
	if t, err := time.ParseInLocation("2006-01-02 15:04", strings.TrimSpace(at), time.Local); err == nil {
		return t
	}
	return fallback
}

func memoryLayerFor(at string, now time.Time) string {
	t, err := time.ParseInLocation("2006-01-02 15:04", strings.TrimSpace(at), now.Location())
	if err != nil {
		return MemoryToday
	}
	start := func(x time.Time) time.Time {
		return time.Date(x.Year(), x.Month(), x.Day(), 0, 0, 0, 0, now.Location())
	}
	days := int(start(now).Sub(start(t)).Hours() / 24)
	if days < 0 {
		days = 0
	}
	switch {
	case days == 0:
		return MemoryToday
	case days <= 7:
		return MemoryRecent
	case days < 30:
		return MemoryWithinMonth
	}
	months := int(now.Sub(t).Hours() / 24 / 30)
	switch {
	case months < 2:
		return MemoryMonthAgo
	case months < 6:
		return MemoryMonthsAgo
	case months < 12:
		return MemoryYearAgo
	case months < 24:
		return MemoryYearsAgo
	default:
		return MemoryLongAgo
	}
}

func memoryLayerIndex(name string) int {
	for i, n := range memoryTimelineOrder {
		if n == name {
			return i
		}
	}
	return -1
}

// Reconcile is the single capacity-driven pass:
//   - entries that have aged into an older layer are compressed and moved there;
//   - a layer above its own capacity sends its oldest excess to the next layer;
//   - the last layer is condensed in place.
//
// There is no separate timer threshold and no rule-based fallback: if the
// brain call fails, the source layer is left untouched so nothing is lost.
func (m *MemoryTimeline) Reconcile(ctx context.Context, now time.Time) (int, error) {
	if m == nil {
		return 0, nil
	}
	// Only one reconcile may run at once, but the state lock is released while
	// the brain call is in flight: PromptBlock/Capture must not stall for up to
	// the model timeout.
	m.reconcileMu.Lock()
	defer m.reconcileMu.Unlock()
	changed := 0
	for pass := 0; pass < 64; pass++ {
		m.mu.Lock()
		m.fresh = false
		action := m.nextCompactionLocked(now)
		m.mu.Unlock()
		if action == nil {
			break
		}
		text, err := m.compress(ctx, m.agentDir, m.agent, action.part, memoryTimelineOrder[action.targetIdx], now)
		if err != nil {
			return changed, err
		}
		text = strings.TrimSpace(text)
		if text == "" {
			return changed, fmt.Errorf("记忆压缩为空")
		}
		m.mu.Lock()
		applied := m.applyCompactionLocked(action, text, now)
		m.mu.Unlock()
		if !applied {
			return changed, fmt.Errorf("记忆压缩期间源已变化")
		}
		changed += action.count
	}
	return changed, nil
}

type memoryCompaction struct {
	from      string
	targetIdx int
	count     int
	part      []MemoryTimelineItem
}

func (m *MemoryTimeline) nextCompactionLocked(now time.Time) *memoryCompaction {
	for i, name := range memoryTimelineOrder {
		items := append([]MemoryTimelineItem(nil), m.state.Layers[name]...)
		if len(items) == 0 {
			continue
		}
		sort.SliceStable(items, func(a, b int) bool {
			if items[a].At != items[b].At {
				return items[a].At < items[b].At
			}
			return items[a].ID < items[b].ID
		})
		m.state.Layers[name] = items
		cut, targetIdx := 0, -1
		for cut < len(items) {
			ti := memoryLayerIndex(memoryLayerFor(items[cut].At, now))
			if ti > i {
				cut++
				if ti > targetIdx {
					targetIdx = ti
				}
			} else {
				break
			}
		}
		if cut > 0 && targetIdx >= 0 {
			return &memoryCompaction{from: name, targetIdx: targetIdx, count: cut, part: append([]MemoryTimelineItem(nil), items[:cut]...)}
		}
		cap := m.capacity[name]
		if cap > 0 && len(items) > cap {
			count := len(items) - cap
			target := i + 1
			if i == len(memoryTimelineOrder)-1 {
				count = len(items)
				target = i
			}
			return &memoryCompaction{from: name, targetIdx: target, count: count, part: append([]MemoryTimelineItem(nil), items[:count]...)}
		}
	}
	return nil
}

func (m *MemoryTimeline) applyCompactionLocked(action *memoryCompaction, text string, now time.Time) bool {
	items := m.state.Layers[action.from]
	if action.count <= 0 || len(items) < action.count {
		return false
	}
	for i := 0; i < action.count; i++ {
		if items[i].ID != action.part[i].ID {
			return false
		}
	}
	m.compressed++
	item := MemoryTimelineItem{
		ID:   fmt.Sprintf("c-%d-%d", now.UnixNano(), m.compressed),
		At:   action.part[0].At,
		Text: text,
	}
	remaining := append([]MemoryTimelineItem(nil), items[action.count:]...)
	if action.targetIdx == memoryLayerIndex(action.from) {
		m.state.Layers[action.from] = append([]MemoryTimelineItem{item}, remaining...)
	} else {
		m.state.Layers[action.from] = remaining
		target := memoryTimelineOrder[action.targetIdx]
		m.state.Layers[target] = append(m.state.Layers[target], item)
		m.sortLayerLocked(target)
	}
	m.sortLayerLocked(action.from)
	m.saveLocked()
	return true
}

func (m *MemoryTimeline) sortLayerLocked(name string) {
	items := m.state.Layers[name]
	sort.SliceStable(items, func(a, b int) bool {
		if items[a].At != items[b].At {
			return items[a].At < items[b].At
		}
		return items[a].ID < items[b].ID
	})
	m.state.Layers[name] = items
}

// PromptBlock returns only the two layers the agent reads directly: 最近 then 今天.
func (m *MemoryTimeline) PromptBlock(now time.Time) string {
	if m == nil {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var b strings.Builder
	// Oldest → newest, so the prompt budget's tail truncation keeps today's
	// clearest layer and drops the older, shorter sections first.
	for _, name := range []string{MemoryRecent, MemoryToday} {
		items := m.state.Layers[name]
		if len(items) == 0 {
			continue
		}
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
		b.WriteString("## ")
		b.WriteString(name)
		b.WriteByte('\n')
		for _, it := range items {
			b.WriteString("- ")
			b.WriteString(strings.TrimSpace(it.Text))
			b.WriteByte('\n')
		}
	}
	return strings.TrimSpace(b.String())
}

func (m *MemoryTimeline) Stats() map[string]any {
	if m == nil {
		return map[string]any{}
	}
	m.mu.Lock()
	counts := map[string]int{}
	for _, name := range memoryTimelineOrder {
		counts[name] = len(m.state.Layers[name])
	}
	lastSeq := m.state.LastGraySeq
	catalog := m.catalogLocked()
	m.mu.Unlock()
	// One count across the settings page and the archive: timeline entries +
	// legacy day-txt lines (see memory_stats.go). The layer cards stay as the
	// timeline-only breakdown, so both numbers are visible and reconcile.
	tot := MemoryTotalsFromDir(m.agentDir)
	out := map[string]any{
		"layers":    counts,
		"lastSeq":   lastSeq,
		"capacity":  m.capacity,
		"timeline":  "entity/memory/timeline.json",
		"updatedAt": time.Now().Format(time.RFC3339),

		"entries":         tot.Entries,
		"days":            tot.Days,
		"digests":         tot.Digests,
		"timelineEntries": tot.TimelineEntries,
		"legacyLines":     tot.LegacyLines,
		"legacyMine":      tot.LegacyMine,
		"legacyDaily":     tot.LegacyDaily,
		"oldestDay":       tot.OldestDay,
		"newestDay":       tot.NewestDay,
		"bytes":           tot.Bytes,
		"catalogDays":     catalog.DayCount,
		"functions":       catalog.Functions,
		"catalog":         catalog.OverviewText(600),
	}
	return out
}

// MemStats maps the timeline to the existing settings/nanny stat shape.
// Lines is the unified memory-entry count from MemoryTotals (timeline + legacy
// day-txt); Files is the number of non-empty timeline layers ("层数").
func (m *MemoryTimeline) MemStats() MemStats {
	if m == nil {
		return MemStats{}
	}
	m.mu.Lock()
	var out MemStats
	for _, name := range memoryTimelineOrder {
		items := m.state.Layers[name]
		if len(items) == 0 {
			continue
		}
		out.Files++
	}
	m.mu.Unlock()
	tot := MemoryTotalsFromDir(m.agentDir)
	out.Entries = tot.Entries
	out.Days = tot.Days
	out.Digests = tot.Digests
	out.TimelineEntries = tot.TimelineEntries
	out.LegacyLines = tot.LegacyLines
	out.LegacyMine = tot.LegacyMine
	out.LegacyDaily = tot.LegacyDaily
	out.Lines = tot.Entries
	out.Bytes = tot.Bytes
	out.OldestDay = tot.OldestDay
	out.NewestDay = tot.NewestDay
	return out
}

// Markdown is the export view of every layer. It is the same data the prompt
// reads for the first two sections plus the recall-only older layers. The
// catalog (by function, by date) is printed first; the layer view follows so
// the export shows both the 总目 and every stored line.
func (m *MemoryTimeline) Markdown(owner string) string {
	title := memoryExportTitle(owner)
	if m == nil {
		return title + "\n\n（还没有可导出的内容。）\n"
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var b strings.Builder
	b.WriteString(title)
	b.WriteString("\n")
	catalog := m.catalogLocked()
	if catalog.Total > 0 {
		b.WriteString("\n## 总目\n\n")
		b.WriteString(catalog.OverviewText(0))
		b.WriteString("\n")
	}
	b.WriteString("\n## 按层\n")
	for _, name := range memoryTimelineOrder {
		items := m.state.Layers[name]
		if len(items) == 0 {
			continue
		}
		b.WriteString("\n## ")
		b.WriteString(name)
		b.WriteString("\n")
		for _, it := range items {
			b.WriteString("- ")
			b.WriteString(strings.TrimSpace(it.Text))
			b.WriteString("\n")
		}
	}
	// Old day logs are part of the same memory total and catalog; print them
	// too so the export is complete rather than silently dropping old events.
	var legacy []MemoryCatalogEntry
	for _, e := range catalog.Entries {
		if e.Layer == memoryLegacyLayer {
			legacy = append(legacy, e)
		}
	}
	if len(legacy) > 0 {
		b.WriteString("\n## 旧日志\n")
		for _, e := range legacy {
			fmt.Fprintf(&b, "- [%s][%s][%s][%s]：%s\n", e.At, e.Module, e.Function, e.Actor, e.Body)
		}
	}
	return b.String()
}

// MemoryRecallHit is one older-layer item returned to the recall window.
type MemoryRecallHit struct {
	Layer string
	At    string
	Text  string
}

// RecallOlder searches only the layers the agent cannot read directly
// (一月内 and older). The first two layers stay in the prompt itself.
func (m *MemoryTimeline) RecallOlder(question string, limit int) []MemoryRecallHit {
	if m == nil {
		return nil
	}
	if limit <= 0 {
		limit = 4
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	terms := mineTerms(question)
	type hit struct {
		item  MemoryRecallHit
		score int
	}
	var hits []hit
	for _, layer := range memoryTimelineOrder[2:] {
		for _, it := range m.state.Layers[layer] {
			text := strings.ToLower(it.Text)
			score := 0
			for _, term := range terms {
				if strings.Contains(text, strings.ToLower(term)) {
					score++
				}
			}
			if score == 0 {
				continue
			}
			hits = append(hits, hit{item: MemoryRecallHit{Layer: layer, At: it.At, Text: it.Text}, score: score})
		}
	}
	if len(hits) == 0 && len(terms) == 0 {
		for _, layer := range memoryTimelineOrder[2:] {
			for _, it := range m.state.Layers[layer] {
				hits = append(hits, hit{item: MemoryRecallHit{Layer: layer, At: it.At, Text: it.Text}})
			}
		}
	}
	sort.SliceStable(hits, func(a, b int) bool {
		if hits[a].score != hits[b].score {
			return hits[a].score > hits[b].score
		}
		return hits[a].item.At > hits[b].item.At
	})
	if len(hits) > limit {
		hits = hits[:limit]
	}
	out := make([]MemoryRecallHit, 0, len(hits))
	for _, h := range hits {
		out = append(out, h.item)
	}
	return out
}

func (m *MemoryTimeline) saveLocked() {
	b, err := json.MarshalIndent(m.state, "", "  ")
	if err != nil {
		return
	}
	path := m.path()
	_ = os.MkdirAll(filepath.Dir(path), 0o755)
	_ = os.WriteFile(path, append(b, '\n'), 0o644)
}

// compressMemoryTimeline is the single brain branch used for every layer.
// It receives only the segment being pressed and the target layer; no persona,
// no chat history and no old memory store.
func compressMemoryTimeline(ctx context.Context, agentDir string, agent Agent, items []MemoryTimelineItem, target string, now time.Time) (string, error) {
	cfg := readKernelConfig(agentDir)
	model := strings.TrimSpace(cfg.SmallModel)
	if model == "" {
		model = strings.TrimSpace(cfg.Model)
	}
	if model == "" || strings.TrimSpace(cfg.APIKey) == "" {
		return "", fmt.Errorf("没有可用的脑模型")
	}
	var b strings.Builder
	for _, it := range items {
		b.WriteString(strings.TrimSpace(it.Text))
		b.WriteByte('\n')
	}
	b.WriteString("目标时间层：" + target)
	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	out, _, err := callSmallModel(cctx, cfg, model, memoryCompressSystem, trimRunes(b.String(), 6000))
	if err != nil {
		return "", err
	}
	lines := cleanSummaryLines(out, 8, 1600)
	if len(lines) == 0 {
		return "", fmt.Errorf("记忆压缩结果为空")
	}
	return strings.Join(lines, "\n"), nil
}
