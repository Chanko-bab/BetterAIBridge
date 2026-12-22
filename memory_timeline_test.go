package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func memItem(id, at, text string) MemoryTimelineItem {
	return MemoryTimelineItem{ID: id, At: at, Text: text}
}

func TestMemoryLayerForUsesExistingMonthBuckets(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local)
	cases := []struct {
		t    time.Time
		want string
	}{
		{now, MemoryToday},
		{now.AddDate(0, 0, -1), MemoryRecent},
		{now.AddDate(0, 0, -7), MemoryRecent},
		{now.AddDate(0, 0, -8), MemoryEarlier},
		{now.AddDate(0, 0, -29), MemoryEarlier},
		{now.Add(-31 * 24 * time.Hour), MemoryMonthAgo},
		{now.Add(-60 * 24 * time.Hour), MemoryMonthsAgo},
		{now.Add(-180 * 24 * time.Hour), MemoryYearAgo},
		{now.Add(-360 * 24 * time.Hour), MemoryYearsAgo},
		{now.Add(-720 * 24 * time.Hour), MemoryLongAgo},
	}
	for _, c := range cases {
		if got := memoryLayerFor(c.t.Format("2006-01-02 15:04"), now); got != c.want {
			t.Errorf("age %s = %s, want %s", now.Sub(c.t), got, c.want)
		}
	}
}

func TestMemoryTimelinePromptReadsOnlyFirstThreeLayers(t *testing.T) {
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{memItem("a", "2026-12-22 10:00", "今天的事")}
	m.state.Layers[MemoryRecent] = []MemoryTimelineItem{memItem("b", "2026-12-20 10:00", "最近的事")}
	m.state.Layers[MemoryEarlier] = []MemoryTimelineItem{memItem("c", "2026-12-10 10:00", "前不久的事")}
	m.state.Layers[MemoryMonthAgo] = []MemoryTimelineItem{memItem("d", "2026-11-01 10:00", "一月前的事")}
	got := m.PromptBlock(time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local))
	for _, want := range []string{"## 今天", "今天的事", "## 最近", "最近的事", "## 前不久", "前不久的事"} {
		if !strings.Contains(got, want) {
			t.Fatalf("prompt missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "一月前") || strings.Contains(got, "一月前的事") {
		t.Fatalf("prompt leaked an older layer:\n%s", got)
	}
}

func TestMemoryTimelinePromptKeepsNewestOnBudgetTruncation(t *testing.T) {
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{memItem("a", "2026-12-22 10:00", strings.Repeat("今天的事", 12))}
	m.state.Layers[MemoryRecent] = []MemoryTimelineItem{memItem("b", "2026-12-20 10:00", strings.Repeat("最近的事", 12))}
	m.state.Layers[MemoryEarlier] = []MemoryTimelineItem{memItem("c", "2026-12-10 10:00", strings.Repeat("前不久的事", 12))}
	got := m.PromptBlock(time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local))
	if i, j, k := strings.Index(got, "## 前不久"), strings.Index(got, "## 最近"), strings.Index(got, "## 今天"); !(i >= 0 && i < j && j < k) {
		t.Fatalf("layer order should be oldest → newest: %d %d %d\n%s", i, j, k, got)
	}
	tail := tailRunes(got, 40)
	if !strings.Contains(tail, "今天的事") || strings.Contains(tail, "前不久的事") {
		t.Fatalf("tail truncation lost today instead of the oldest layer: %q", tail)
	}
}

func TestMemoryTimelineCapacityCompressesOldestToNextLayer(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local)
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.capacity[MemoryToday] = 2
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{
		memItem("a", "2026-12-22 10:00", "第一件"),
		memItem("b", "2026-12-22 10:01", "第二件"),
		memItem("c", "2026-12-22 10:02", "第三件"),
	}
	var gotTarget string
	m.compress = func(ctx context.Context, dir string, agent Agent, items []MemoryTimelineItem, target string, now time.Time) (string, error) {
		gotTarget = target
		var texts []string
		for _, it := range items {
			texts = append(texts, it.Text)
		}
		return "摘要：" + strings.Join(texts, "；"), nil
	}
	if _, err := m.Reconcile(context.Background(), now); err != nil {
		t.Fatal(err)
	}
	if gotTarget != MemoryRecent {
		t.Fatalf("target = %q, want 最近", gotTarget)
	}
	if len(m.state.Layers[MemoryToday]) != 2 {
		t.Fatalf("today = %+v", m.state.Layers[MemoryToday])
	}
	recent := m.state.Layers[MemoryRecent]
	if len(recent) != 1 || !strings.Contains(recent[0].Text, "第一件") {
		t.Fatalf("recent = %+v", recent)
	}
}

func TestMemoryTimelineAgeMovesToOlderLayer(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local)
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{memItem("old", "2026-12-14 10:00", "八天前的事")}
	var gotTarget string
	m.compress = func(ctx context.Context, dir string, agent Agent, items []MemoryTimelineItem, target string, now time.Time) (string, error) {
		gotTarget = target
		return "压短：" + items[0].Text, nil
	}
	if _, err := m.Reconcile(context.Background(), now); err != nil {
		t.Fatal(err)
	}
	if gotTarget != MemoryEarlier {
		t.Fatalf("target = %q, want 前不久", gotTarget)
	}
	if len(m.state.Layers[MemoryToday]) != 0 || len(m.state.Layers[MemoryEarlier]) != 1 {
		t.Fatalf("layers = %+v", m.state.Layers)
	}
}

func TestMemoryTimelineFailureKeepsSource(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local)
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.capacity[MemoryToday] = 1
	before := []MemoryTimelineItem{
		memItem("a", "2026-12-22 10:00", "a"),
		memItem("b", "2026-12-22 10:01", "b"),
	}
	m.state.Layers[MemoryToday] = append([]MemoryTimelineItem(nil), before...)
	m.compress = func(ctx context.Context, dir string, agent Agent, items []MemoryTimelineItem, target string, now time.Time) (string, error) {
		return "", context.DeadlineExceeded
	}
	if _, err := m.Reconcile(context.Background(), now); err == nil {
		t.Fatal("want compression error")
	}
	got := m.state.Layers[MemoryToday]
	if len(got) != 2 || got[0].ID != "a" || got[1].ID != "b" {
		t.Fatalf("source changed after failed compression: %+v", got)
	}
}

func TestMemoryTimelinePromptDoesNotBlockDuringCompression(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local)
	m := newMemoryTimeline(t.TempDir(), Agent{Name: "小兰"})
	m.fresh = false
	m.capacity[MemoryToday] = 1
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{
		memItem("a", "2026-12-22 10:00", "一"),
		memItem("b", "2026-12-22 10:01", "二"),
	}
	started := make(chan struct{})
	release := make(chan struct{})
	m.compress = func(ctx context.Context, dir string, agent Agent, items []MemoryTimelineItem, target string, now time.Time) (string, error) {
		close(started)
		<-release
		return "压短", nil
	}
	done := make(chan error, 1)
	go func() {
		_, err := m.Reconcile(context.Background(), now)
		done <- err
	}()
	<-started
	promptDone := make(chan string, 1)
	go func() { promptDone <- m.PromptBlock(now) }()
	select {
	case got := <-promptDone:
		if !strings.Contains(got, "二") {
			t.Fatalf("prompt during compression = %q", got)
		}
	case <-time.After(time.Second):
		t.Fatal("PromptBlock blocked while compression waited on the model")
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestMemoryTimelineCapacityConfigAndCascade(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "entity", "config"), 0o755); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(map[string]any{"layerCapacity": map[string]int{MemoryToday: 1, MemoryRecent: 1}})
	if err := os.WriteFile(filepath.Join(dir, "entity", "config", "memory.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.Local)
	m := newMemoryTimeline(dir, Agent{Name: "小兰"})
	if m.capacity[MemoryToday] != 1 || m.capacity[MemoryRecent] != 1 || m.capacity[MemoryEarlier] != defaultMemoryLayerCapacity[MemoryEarlier] {
		t.Fatalf("capacity config = %+v", m.capacity)
	}
	m.fresh = false
	m.state.Layers[MemoryToday] = []MemoryTimelineItem{
		memItem("t1", "2026-12-22 10:00", "今天一"),
		memItem("t2", "2026-12-22 10:01", "今天二"),
	}
	m.state.Layers[MemoryRecent] = []MemoryTimelineItem{memItem("r1", "2026-12-21 10:00", "最近旧")}
	var targets []string
	m.compress = func(ctx context.Context, dir string, agent Agent, items []MemoryTimelineItem, target string, now time.Time) (string, error) {
		targets = append(targets, target)
		return "压:" + items[0].Text, nil
	}
	if _, err := m.Reconcile(context.Background(), now); err != nil {
		t.Fatal(err)
	}
	if strings.Join(targets, ",") != MemoryRecent+","+MemoryEarlier {
		t.Fatalf("cascade targets = %v", targets)
	}
	if got := m.state.Layers[MemoryToday]; len(got) != 1 || !strings.Contains(got[0].Text, "今天二") {
		t.Fatalf("today = %+v", got)
	}
	if got := m.state.Layers[MemoryRecent]; len(got) != 1 || !strings.Contains(got[0].Text, "压:今天一") {
		t.Fatalf("recent = %+v", got)
	}
	if got := m.state.Layers[MemoryEarlier]; len(got) != 1 || !strings.Contains(got[0].Text, "压:最近旧") {
		t.Fatalf("earlier = %+v", got)
	}
}

func TestMemoryTimelineCorruptStateIsTreatedAsFresh(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "entity", "memory", "timeline.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{bad json"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := newMemoryTimeline(dir, Agent{Name: "小兰"})
	if !m.fresh || len(m.state.Layers) != 0 || m.state.LastGraySeq != 0 {
		t.Fatalf("corrupt state should reset and prime cursor, got fresh=%v state=%+v", m.fresh, m.state)
	}
}

func TestMemoryTimelineCaptureGoesOnlyToToday(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	timeline := newMemoryTimeline(k.agentDir, k.agent)
	timeline.Prime(k.info, k.agent) // start cursor at current grey log
	if err := k.info.SetLocalRule(FuncChat, true, 1); err != nil {
		t.Fatal(err)
	}
	at := time.Now()
	k.recordRef(HubEvent{At: at.Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorUser, Text: "第一句", Memory: MemoryWrite})
	k.recordRef(HubEvent{At: at.Add(time.Minute).Format("2006-01-02 15:04"), Function: FuncChat, Actor: ActorUser, Text: "第二句", Memory: MemoryWrite})
	added := timeline.Capture(k.info, k.agent, at)
	if added != 1 {
		t.Fatalf("captured = %d, want 1", added)
	}
	if got := timeline.state.Layers[MemoryToday]; len(got) != 1 || !strings.Contains(got[0].Text, "第一句") {
		t.Fatalf("today = %+v", got)
	}
	if len(timeline.state.Layers[MemoryRecent]) != 0 {
		t.Fatalf("capture must write only today: %+v", timeline.state.Layers)
	}
	// Calling again must not duplicate the same grey event.
	if again := timeline.Capture(k.info, k.agent, at); again != 0 {
		t.Fatalf("second capture = %d, want 0", again)
	}
}

// Full path: greyed chat events enter 今天; a full 今天 layer calls the brain
// branch once and puts the compressed segment into 最近, without a second path.
func TestKernelMemoryTickCompressesOverflowIntoRecent(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("- 她把两件小事收成了一句"))
	k.memTimeline.mu.Lock()
	k.memTimeline.capacity[MemoryToday] = 1
	k.memTimeline.mu.Unlock()
	if err := k.info.SetLocalRule(FuncChat, true, 1); err != nil {
		t.Fatal(err)
	}
	at := time.Now()
	for i, text := range []string{"第一件事", "第二件事", "第三件事"} {
		if _, ok, _ := k.recordRef(HubEvent{
			At:       at.Add(time.Duration(i) * time.Minute).Format("2006-01-02 15:04"),
			Function: FuncChat, Actor: ActorUser, Text: text, Memory: MemoryWrite,
		}); !ok {
			t.Fatalf("record %d failed", i)
		}
	}
	n, err := k.tickMemory(at)
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("compressed = %d, want 1", n)
	}
	if cap.count() != 1 {
		t.Fatalf("brain calls = %d, want 1", cap.count())
	}
	if got := k.memTimeline.state.Layers[MemoryToday]; len(got) != 1 || !strings.Contains(got[0].Text, "第二件事") {
		t.Fatalf("today = %+v", got)
	}
	recent := k.memTimeline.state.Layers[MemoryRecent]
	if len(recent) != 1 || !strings.Contains(recent[0].Text, "她把两件小事收成了一句") {
		t.Fatalf("recent = %+v", recent)
	}
	p := k.memTimeline.PromptBlock(at)
	for _, want := range []string{"## 今天", "第二件事", "## 最近", "她把两件小事收成了一句"} {
		if !strings.Contains(p, want) {
			t.Fatalf("prompt block missing %q:\n%s", want, p)
		}
	}
	if strings.Contains(p, "第一件事") {
		t.Fatalf("compressed source leaked into prompt:\n%s", p)
	}
}
