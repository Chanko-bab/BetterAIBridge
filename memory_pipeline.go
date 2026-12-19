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

// 记忆压缩管线（M2）：把「在读窗口」挤出去的流水，按阈值压成当天摘要；
// 跨 00:00 把剩余的压进昨天，再把前天的摘要压进 [我的记忆]。
// 模型只是可选；失败、没有 Key、超时都回落到规则压缩。
const (
	memorySchema        = 1
	memoryDefaultEvents = 40
	memoryDefaultRunes  = 3000
	memoryDailyRunes    = 1600
	memoryTick          = 10 * time.Minute
)

type MemoryConfig struct {
	Enabled      bool `json:"enabled"`
	UseModel     bool `json:"useModel"`
	BufferEvents int  `json:"bufferEvents"`
	BufferRunes  int  `json:"bufferRunes"`
	DailyRunes   int  `json:"dailyRunes"`
}

func defaultMemoryConfig() MemoryConfig {
	return MemoryConfig{Enabled: true, UseModel: true, BufferEvents: memoryDefaultEvents, BufferRunes: memoryDefaultRunes, DailyRunes: memoryDailyRunes}
}

func loadMemoryConfig(agentDir string) MemoryConfig {
	cfg := defaultMemoryConfig()
	path := filepath.Join(agentDir, "entity", "config", "memory.json")
	if b, err := os.ReadFile(path); err == nil {
		b = trimBOM(b)
		var c MemoryConfig
		if json.Unmarshal(b, &c) == nil {
			cfg = c
		}
	}
	if cfg.BufferEvents <= 0 {
		cfg.BufferEvents = memoryDefaultEvents
	}
	if cfg.BufferRunes <= 0 {
		cfg.BufferRunes = memoryDefaultRunes
	}
	if cfg.DailyRunes <= 0 {
		cfg.DailyRunes = memoryDailyRunes
	}
	return cfg
}

type memoryState struct {
	Schema            int      `json:"schema"`
	LastSummarizedSeq int64    `json:"lastSummarizedSeq"`
	WindowFloorSeq    int64    `json:"windowFloorSeq"`
	LastRotationDay   string   `json:"lastRotationDay"`
	FoldedDays        []string `json:"foldedDays,omitempty"`
	Flushes           int      `json:"flushes"`
	MineFolds         int      `json:"mineFolds"`
	Failures          int      `json:"failures"`
	LastAt            string   `json:"lastAt,omitempty"`
}

type memoryPipeline struct {
	agentDir string
	agent    Agent
	hub      *Hub
	layers   *MemLayers
	cfg      MemoryConfig

	mu    sync.Mutex
	state memoryState
}

func NewMemoryPipeline(agentDir string, agent Agent, hub *Hub, layers *MemLayers) *memoryPipeline {
	p := &memoryPipeline{
		agentDir: agentDir,
		agent:    agent,
		hub:      hub,
		layers:   layers,
		cfg:      loadMemoryConfig(agentDir),
		state:    memoryState{Schema: memorySchema},
	}
	p.load()
	return p
}

func (p *memoryPipeline) statePath() string {
	return filepath.Join(p.agentDir, "entity", "state", "memory.json")
}

func (p *memoryPipeline) load() {
	b, err := os.ReadFile(p.statePath())
	if err != nil {
		return
	}
	var s memoryState
	if json.Unmarshal(trimBOM(b), &s) == nil {
		p.state = s
		if p.state.Schema == 0 {
			p.state.Schema = memorySchema
		}
	}
}

func (p *memoryPipeline) save() {
	_ = os.MkdirAll(filepath.Dir(p.statePath()), 0o755)
	b, _ := json.MarshalIndent(p.state, "", "  ")
	_ = os.WriteFile(p.statePath(), b, 0o644)
}

// Run 每十分钟看一次：跨天就滚动，否则按阈值压。stop 返回 true 时退出。
func (p *memoryPipeline) Run(stop func() bool) {
	p.Tick(time.Now())
	t := time.NewTicker(memoryTick)
	defer t.Stop()
	for range t.C {
		if stop != nil && stop() {
			return
		}
		p.Tick(time.Now())
	}
}

// Tick 是纯函数式的一步，方便测试。
func (p *memoryPipeline) Tick(now time.Time) {
	if !p.cfg.Enabled {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	day := now.Format("2006.01.02")
	if p.state.LastRotationDay == "" {
		// 第一次启动：以今天为基准，不把当天的流水提前压进昨天。
		p.state.LastRotationDay = day
		p.save()
	}
	p.catchUpLocked(now)
	if p.state.LastRotationDay != day {
		return
	}
	p.flushLocked(now, now, false)
}

// catchUpLocked 补跑错过的午夜：程序几天没开时，逐天滚动到当天。
// 最多补 30 天，更早的直接并进昨天，避免启动时读上千个文件。
func (p *memoryPipeline) catchUpLocked(now time.Time) {
	last, err := time.ParseInLocation("2006.01.02", p.state.LastRotationDay, now.Location())
	if err != nil {
		p.state.LastRotationDay = now.Format("2006.01.02")
		p.save()
		return
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	if !last.Before(today) {
		return
	}
	start := last
	if today.Sub(start) > 30*24*time.Hour {
		start = today.AddDate(0, 0, -30)
	}
	for d := start.AddDate(0, 0, 1); !d.After(today); d = d.AddDate(0, 0, 1) {
		p.rotateLocked(d)
	}
}

func (p *memoryPipeline) rotateLocked(now time.Time) {
	prev := now.AddDate(0, 0, -1)
	if n, err := p.flushLocked(now, prev, true); err != nil {
		p.state.Failures++
	} else if n > 0 {
		_ = n
	}
	p.foldOldLocked(now)
	p.state.LastRotationDay = now.Format("2006.01.02")
	p.state.LastAt = now.Format(time.RFC3339)
	p.save()
}

// flushLocked 把 lastSummarizedSeq 之后的事件压进 day 那一天。
func (p *memoryPipeline) flushLocked(now, day time.Time, force bool) (int, error) {
	events := p.pendingLocked()
	if len(events) == 0 {
		return 0, nil
	}
	runes := 0
	for _, e := range events {
		runes += runeLen(e.Text) + 24
	}
	if !force && len(events) < p.cfg.BufferEvents && runes < p.cfg.BufferRunes {
		return 0, nil
	}
	lines := p.compressLocked(events)
	if len(lines) == 0 {
		p.state.LastSummarizedSeq = events[len(events)-1].Seq
		p.save()
		return 0, nil
	}
	if err := appendDailyLines(p.agentDir, day, lines); err != nil {
		return 0, err
	}
	p.state.LastSummarizedSeq = events[len(events)-1].Seq
	p.state.Flushes++
	p.state.LastAt = now.Format(time.RFC3339)
	p.save()
	return len(lines), nil
}

func (p *memoryPipeline) pendingLocked() []HubEvent {
	if p.hub == nil {
		return nil
	}
	all := p.hub.Recent(2000)
	out := make([]HubEvent, 0, len(all))
	for _, e := range all {
		if e.Seq <= p.state.LastSummarizedSeq {
			continue
		}
		if e.Visibility == VisibilityDebug {
			continue
		}
		if !memRoundFunctions[e.Function] {
			continue
		}
		if strings.TrimSpace(e.Text) == "" {
			continue
		}
		out = append(out, e)
	}
	return out
}

func (p *memoryPipeline) compressLocked(events []HubEvent) []string {
	if p.cfg.UseModel {
		if lines, err := p.compressWithModelLocked(events); err == nil && len(lines) > 0 {
			return lines
		} else if err != nil {
			p.state.Failures++
		}
	}
	return ruleCompressEvents(p.agent, events, p.cfg.DailyRunes)
}

const memoryCompressSystem = `你是记忆整理器。把下面的流水压成给当事人以后翻看的摘要：
- 第一人称「我」，其他人用流水里对他们的称呼；
- 每行一句，最多八行，同一件事合并成一行；
- 只留人物、承诺、偏好、正在做的事、还没结束的事；
- 状态、网络、报错、调试、数字都不要；
- 不要标题，不要编号，不要解释，只输出正文行。`

func (p *memoryPipeline) compressWithModelLocked(events []HubEvent) ([]string, error) {
	cfg := readKernelConfig(p.agentDir)
	model := strings.TrimSpace(cfg.SmallModel)
	if model == "" {
		model = strings.TrimSpace(cfg.Model)
	}
	if model == "" || strings.TrimSpace(cfg.APIKey) == "" {
		return nil, fmt.Errorf("没有可用的模型")
	}
	var b strings.Builder
	for _, e := range events {
		b.WriteString(simpleEventLine(p.agent, e.LineWith(p.agent)))
		b.WriteByte('\n')
	}
	user := trimRunes(b.String(), 6000)
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	out, _, err := callSmallModel(ctx, cfg, model, memoryCompressSystem, user)
	if err != nil {
		return nil, err
	}
	return cleanSummaryLines(out, 8, p.cfg.DailyRunes), nil
}

func cleanSummaryLines(out string, maxLines, maxRunes int) []string {
	out = strings.TrimSpace(out)
	out = strings.TrimPrefix(out, "```")
	out = strings.TrimSuffix(out, "```")
	var lines []string
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		line = strings.TrimLeft(line, "-*0123456789.、) ")
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if runeLen(line) > 120 {
			line = trimRunes(line, 120)
		}
		lines = append(lines, line)
		if len(lines) >= maxLines {
			break
		}
	}
	if runeLen(strings.Join(lines, "\n")) > maxRunes {
		lines = lines[:len(lines)/2+1]
	}
	return lines
}

// ruleCompressEvents 是没有模型时的兜底：只留聊天、回忆、大脑，合并同人短句。
func ruleCompressEvents(a Agent, events []HubEvent, maxRunes int) []string {
	type bucket struct {
		at   string
		who  string
		text []string
	}
	var buckets []*bucket
	var last *bucket
	for _, e := range events {
		if e.Function != FuncChat && e.Function != FuncRecall && e.Function != FuncBrain {
			continue
		}
		text := strings.TrimSpace(e.Text)
		if runeLen(text) < 2 {
			continue
		}
		who := slotLabel(a, e.Actor)
		clock := shortClock(e.At)
		if last != nil && last.who == who && len(last.text) < 3 {
			last.text = append(last.text, text)
			continue
		}
		b := &bucket{at: clock, who: who, text: []string{text}}
		buckets = append(buckets, b)
		last = b
	}
	var lines []string
	for _, b := range buckets {
		text := strings.Join(b.text, "；")
		if runeLen(text) > 90 {
			text = trimRunes(text, 90) + "…"
		}
		lines = append(lines, fmt.Sprintf("%s %s：%s", b.at, b.who, text))
		if len(lines) >= 12 {
			break
		}
	}
	if maxRunes > 0 && runeLen(strings.Join(lines, "\n")) > maxRunes {
		lines = lines[:len(lines)*maxRunes/runeLen(strings.Join(lines, "\n"))]
	}
	return lines
}

func shortClock(at string) string {
	if t, err := time.Parse("2006-01-02 15:04", at); err == nil {
		return t.Format("15:04")
	}
	if len(at) >= 5 {
		return at[len(at)-5:]
	}
	return at
}

func appendDailyLines(agentDir string, day time.Time, lines []string) error {
	dir := filepath.Join(agentDir, "entity", "memory", "daily")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	path := filepath.Join(dir, day.Format("2006.01.02")+".md")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	var b strings.Builder
	for _, line := range lines {
		b.WriteString("- ")
		b.WriteString(strings.TrimSpace(line))
		b.WriteByte('\n')
	}
	_, err = f.WriteString(b.String())
	return err
}

// foldOldLocked 把「前天及更早」还没折进 [我的记忆] 的日摘要折进去。
func (p *memoryPipeline) foldOldLocked(now time.Time) {
	files, _ := filepath.Glob(filepath.Join(p.layers.dailyDir(), "*.md"))
	sort.Strings(files)
	cut := now.AddDate(0, 0, -1).Format("2006.01.02")
	folded := map[string]bool{}
	for _, d := range p.state.FoldedDays {
		folded[d] = true
	}
	for _, path := range files {
		day := strings.TrimSuffix(filepath.Base(path), ".md")
		if day >= cut || folded[day] {
			continue
		}
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		entries := foldSummaryToMine(p.agent, day, string(b))
		if len(entries) > 0 {
			if err := p.layers.MineAppend(entries, now); err != nil {
				p.state.Failures++
				continue
			}
			// 新折出来的块立刻拆成单条，避免又攒成三百字的大块。
			for _, e := range entries {
				if _, err := p.layers.SplitMineBlock(e, now); err != nil {
					p.state.Failures++
					break
				}
			}
			p.state.MineFolds++
		}
		p.state.FoldedDays = append(p.state.FoldedDays, day)
	}
}

// foldSummaryToMine 把一天的摘要折成 1–3 条 [我的记忆]，纯规则。
func foldSummaryToMine(a Agent, day, body string) []MineEntry {
	raw, err := time.ParseInLocation("2006.01.02", day, time.Local)
	if err != nil {
		return nil
	}
	var lines []string
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		line = strings.TrimLeft(line, "- ")
		if line == "" {
			continue
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		return nil
	}
	// 每 8 行一组，最多三组。
	const group = 8
	var out []MineEntry
	for i := 0; i < len(lines) && i/group < 3; i += group {
		end := i + group
		if end > len(lines) {
			end = len(lines)
		}
		text := strings.Join(lines[i:end], "；")
		if runeLen(text) > 300 {
			text = trimRunes(text, 300) + "…"
		}
		out = append(out, MineEntry{
			At:         raw.Format(time.RFC3339),
			Date:       fmt.Sprintf("%d年%d月%d日", raw.Year(), int(raw.Month()), raw.Day()),
			Fuzzy:      mineFuzzy(raw, time.Now()),
			Importance: ruleImportance(text),
			Text:       text,
			From:       "daily:" + day,
		})
	}
	return out
}

// MemoryLayersStats 给设置页看。
func (p *memoryPipeline) Stats() map[string]any {
	p.mu.Lock()
	defer p.mu.Unlock()
	window, windowLines := p.layers.LiveWindow(p.hub.Recent(400), p.agent, time.Now())
	_ = window
	mine, _ := p.layers.MineAll()
	daily, _ := filepath.Glob(filepath.Join(p.layers.dailyDir(), "*.md"))
	return map[string]any{
		"windowLines":  windowLines,
		"windowChars":  runeLen(window),
		"dailyFiles":   len(daily),
		"mineEntries":  len(mineVisible(mine)),
		"flushes":      p.state.Flushes,
		"mineFolds":    p.state.MineFolds,
		"failures":     p.state.Failures,
		"lastRotation": p.state.LastRotationDay,
		"lastAt":       p.state.LastAt,
		"enabled":      p.cfg.Enabled,
		"useModel":     p.cfg.UseModel,
	}
}

// FoldNow 强制压一次（设置页「立即整理」）。压完再滚一次旧日摘要。
func (p *memoryPipeline) FoldNow(now time.Time) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	n, err := p.flushLocked(now, now, true)
	p.foldOldLocked(now)
	p.save()
	return n, err
}
