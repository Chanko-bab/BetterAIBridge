package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func pipeTestAgent() Agent { return Agent{Slug: "a", Name: "小兰", UserNickname: "阿辰"} }

func newPipeForTest(t *testing.T) (*memoryPipeline, string, *Hub) {
	t.Helper()
	dir := t.TempDir()
	agent := pipeTestAgent()
	hub := NewHub(dir)
	layers := NewMemLayers(dir)
	p := NewMemoryPipeline(dir, agent, hub, layers)
	p.cfg = MemoryConfig{Enabled: true, UseModel: false, BufferEvents: 3, BufferRunes: 500, DailyRunes: 200}
	return p, dir, hub
}

func emitChat(t *testing.T, hub *Hub, at time.Time, text string, user bool) {
	t.Helper()
	actor := ActorAgent
	if user {
		actor = ActorUser
	}
	if _, err := hub.Emit(HubEvent{
		At: at.Format("2006-01-02 15:04"), Project: "BAB", Function: FuncChat, Actor: actor,
		Text: text, Visibility: VisibilityAgent,
	}); err != nil {
		t.Fatal(err)
	}
}

func TestPipelineFlushesAtThreshold(t *testing.T) {
	p, dir, hub := newPipeForTest(t)
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	emitChat(t, hub, now, "在吗", true)
	emitChat(t, hub, now, "在", false)
	p.Tick(now)
	if got := dailyBody(t, dir, now); got != "" {
		t.Fatalf("flushed too early: %q", got)
	}
	emitChat(t, hub, now, "今天有点累", true)
	p.Tick(now)
	body := dailyBody(t, dir, now)
	if body == "" {
		t.Fatal("threshold reached but nothing written")
	}
	if !strings.Contains(body, "有点累") {
		t.Fatalf("summary lost the content: %s", body)
	}
	if p.state.Flushes != 1 {
		t.Fatalf("flushes = %d", p.state.Flushes)
	}
	// 第二次 Tick 不应重复压缩。
	p.Tick(now)
	if p.state.Flushes != 1 {
		t.Fatalf("flushed twice: %d", p.state.Flushes)
	}
}

func TestPipelineRotationFoldsOldDayIntoMine(t *testing.T) {
	p, dir, hub := newPipeForTest(t)
	now := time.Date(2026, 12, 4, 0, 10, 0, 0, time.Local)
	old := now.AddDate(0, 0, -2)
	if err := appendDailyLines(dir, old, []string{"12:00 阿辰：答应周末去看海"}); err != nil {
		t.Fatal(err)
	}
	// 昨天还有没压缩的流水。
	emitChat(t, hub, now.Add(-time.Hour), "我先睡了", true)
	p.state.LastRotationDay = now.AddDate(0, 0, -1).Format("2006.01.02")
	p.Tick(now)
	mine, err := p.layers.MineAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(mine) != 1 || !strings.Contains(mine[0].Text, "看海") {
		t.Fatalf("old day not folded: %#v", mine)
	}
	if !strings.Contains(mine[0].Date, "12月2日") {
		t.Fatalf("bad date: %s", mine[0].Date)
	}
	if got := dailyBody(t, dir, now.AddDate(0, 0, -1)); got == "" {
		t.Fatal("yesterday flush missing")
	}
	// 同一天再 Tick 不重复折。
	p.Tick(now)
	mine2, _ := p.layers.MineAll()
	if len(mine2) != 1 {
		t.Fatalf("folded twice: %d", len(mine2))
	}
}

func TestPipelineCatchUpFoldsAllOldDays(t *testing.T) {
	p, dir, _ := newPipeForTest(t)
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.Local)
	for _, d := range []int{-7, -5, -3} {
		_ = appendDailyLines(dir, now.AddDate(0, 0, d), []string{"10:00 阿辰：旧事"})
	}
	p.state.LastRotationDay = now.AddDate(0, 0, -10).Format("2006.01.02")
	p.Tick(now)
	mine, _ := p.layers.MineAll()
	if len(mine) != 3 {
		t.Fatalf("expected 3 folded days, got %d", len(mine))
	}
	if len(p.state.FoldedDays) != 3 {
		t.Fatalf("foldedDays = %v", p.state.FoldedDays)
	}
}

func TestPipeRuleCompressDropsNoise(t *testing.T) {
	a := pipeTestAgent()
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.Local)
	events := []HubEvent{
		{At: now.Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorUser, Text: "在吗"},
		{At: now.Format("2006-01-02 15:04"), Function: "状态", Actor: ActorUser, Text: "上线了"},
		{At: now.Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorAgent, Text: "在。"},
	}
	lines := ruleCompressEvents(a, events, 200)
	joined := strings.Join(lines, "\n")
	if strings.Contains(joined, "上线了") {
		t.Fatalf("status leaked: %s", joined)
	}
	if !strings.Contains(joined, "在吗") {
		t.Fatalf("chat missing: %s", joined)
	}
}

func TestCurrentMemoryConfigDefaults(t *testing.T) {
	dir := t.TempDir()
	cfg := loadMemoryConfig(dir)
	if !cfg.Enabled || !cfg.UseModel || cfg.BufferEvents != memoryDefaultEvents {
		t.Fatalf("bad defaults: %#v", cfg)
	}
	if err := os.MkdirAll(filepath.Join(dir, "entity", "config"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "entity", "config", "memory.json"), []byte(`{"enabled":false,"bufferEvents":7}`), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg = loadMemoryConfig(dir)
	if cfg.Enabled || cfg.BufferEvents != 7 || cfg.BufferRunes != memoryDefaultRunes {
		t.Fatalf("config not loaded: %#v", cfg)
	}
}

func dailyBody(t *testing.T, agentDir string, day time.Time) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(agentDir, "entity", "memory", "daily", day.Format("2006.01.02")+".md"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}
