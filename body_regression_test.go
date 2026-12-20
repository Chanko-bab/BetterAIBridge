package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestBodyBehaviorDoesNotWriteMemory(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	report := sampleBodyReport()
	report.Event = &BodyEvent{ID: "action:small_nod", Label: "高兴地点了点头。", Scene: "房间"}
	if !k.BodyReport(report) {
		t.Fatal("事件应被身体上下文接受")
	}
	events := k.hub.Recent(20)
	found := false
	for _, e := range events {
		if e.Function == FuncBody {
			found = true
			if e.Memory != MemorySkip {
				t.Fatalf("身体事件不能写记忆：%+v", e)
			}
		}
	}
	if !found {
		t.Fatal("缺少 [身体] hub 事件")
	}
	memDir := filepath.Join(k.agentDir, "entity", "memory")
	_ = filepath.WalkDir(memDir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d == nil || d.IsDir() {
			return nil
		}
		b, _ := os.ReadFile(path)
		if strings.Contains(string(b), "高兴地点了点头") {
			t.Errorf("身体行为写进了记忆文件 %s", path)
		}
		return nil
	})
}

func TestBodyFunctionNotInLiveWindow(t *testing.T) {
	now := time.Date(2026, 12, 20, 15, 0, 0, 0, time.Local)
	at := now.Add(-time.Minute).Format("2006-01-02 15:04")
	got, _ := NewMemLayers(t.TempDir()).LiveWindow([]HubEvent{
		{At: at, Function: FuncBody, Actor: ActorAgent, Text: "轻点头", Visibility: VisibilityAgent},
		{At: at, Function: FuncChat, Actor: ActorUser, Text: "你好", Visibility: VisibilityAgent},
	}, Agent{Name: "小兰", UserNickname: "阿辰"}, now)
	if strings.Contains(got, "轻点头") {
		t.Fatalf("身体事件进入了 LiveWindow: %q", got)
	}
}

func TestMainPromptExcludesLegacyBodyVocab(t *testing.T) {
	body := "[10:00][房间][身体][我]：轻点头"
	legacy := "<<body:action:small_nod>>\n<<act:small_nod>>\n动作：small_nod(轻点头)\n姿势：pose_none"
	p := BuildPromptWithObjectAndBody(Agent{Name: "库容"}, "", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, legacy, "", body, time.Now())
	for _, bad := range []string{"<<body:", "<<act:", "动作：", "姿势：", "身体可用词表", "small_nod"} {
		if strings.Contains(p.System, bad) || strings.Contains(p.System, "small_nod(轻点头)") {
			t.Fatalf("主提示词仍包含旧身体/动作词表 %q", bad)
		}
	}
	found := false
	for _, l := range p.Layers {
		if l.ID == "body" {
			found = true
			if l.Chars > bodyPromptBudgetRunes {
				t.Fatalf("身体层超预算：%d", l.Chars)
			}
		}
	}
	if !found {
		t.Fatal("缺少身体层")
	}
	if !strings.Contains(p.System, "轻点头") {
		t.Fatal("身体行为行丢失")
	}
}

func TestActiveBeatsStaleAutoTimer(t *testing.T) {
	k := directorTestKernel(t)
	d := NewBodyDirector(k)
	d.holdDelay = 10 * time.Millisecond
	d.dominant = func() string { return "calm" }
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		time.Sleep(35 * time.Millisecond)
		return BodyActionChoice{ShapeID: "small_nod", Behavior: "点头"}, true
	}
	var mu sync.Mutex
	var got []BodyCommand
	k.SetBodyEmitter(func(c BodyCommand) {
		mu.Lock()
		got = append(got, c)
		mu.Unlock()
	})
	d.HandleEmotionCue(EmotionBodyCue{Kind: "delta", Key: "anger"})
	d.HandleUserText("请点个头")
	time.Sleep(60 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if len(got) < 2 || got[len(got)-1].Kind != "action" || got[len(got)-1].Source != "active" {
		t.Fatalf("主动动作应压过过期自动回退: %+v", got)
	}
	for _, c := range got[1:] {
		if c.Kind == "spirit" && c.ID == "calm" {
			t.Fatalf("过期自动回退不应出现: %+v", got)
		}
	}
}

func TestBodyEventDedupOneHubLine(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	report := sampleBodyReport()
	at := time.Now()
	report.Event = &BodyEvent{ID: "action:small_nod", Label: "高兴地点了点头。", Scene: "房间", At: at}
	if !k.BodyReport(report) {
		t.Fatal("首个事件应记录")
	}
	report.Event.At = at.Add(time.Second)
	if k.BodyReport(report) {
		t.Fatal("2 秒内同 id 事件应合并")
	}
	count := 0
	for _, e := range k.hub.Recent(20) {
		if e.Function == FuncBody && e.Text == "高兴地点了点头。" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("身体 Hub 行应只有 1 条，实际 %d", count)
	}
}
