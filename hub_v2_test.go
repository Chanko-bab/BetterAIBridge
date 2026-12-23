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

func newTestHub(t *testing.T) *Hub {
	t.Helper()
	return NewHub(t.TempDir())
}

func TestHubAssignsSeqAndID(t *testing.T) {
	h := newTestHub(t)
	for i := 0; i < 3; i++ {
		ok, err := h.Emit(HubEvent{Function: FuncChat, Actor: ActorUser, Text: "第" + string(rune('一'+i)) + "条"})
		if err != nil || !ok {
			t.Fatalf("Emit 失败 ok=%v err=%v", ok, err)
		}
	}
	events := h.Recent(10)
	if len(events) != 3 {
		t.Fatalf("事件数 %d", len(events))
	}
	for i, e := range events {
		if e.Seq != int64(i+1) {
			t.Fatalf("seq 不连续：%d at %d", e.Seq, i)
		}
		if e.ID == "" {
			t.Fatal("id 为空")
		}
	}
}

func TestHubDefaultsAndLegacyLines(t *testing.T) {
	dir := t.TempDir()
	h := NewHub(dir)
	path := filepath.Join(dir, "entity", "state", "message_hub.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	legacy := `{"at":"2026-11-20 10:00","project":"BAB","function":"聊天","actor":"用户","text":"旧行"}`
	if err := os.WriteFile(path, []byte(legacy+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	events := h.Recent(5)
	if len(events) != 1 {
		t.Fatalf("读到 %d 条", len(events))
	}
	e := events[0]
	if e.Knowledge != KnowledgeObserved || e.Visibility != VisibilityAgent || e.Memory != MemorySkip {
		t.Fatalf("旧行默认值不对：%+v", e)
	}
}

func TestHubCooldownAndBypass(t *testing.T) {
	h := newTestHub(t)
	first, _ := h.Emit(HubEvent{Function: FuncBrain, Text: "心里一动", Cooldown: "emotion:x", Importance: 2})
	second, _ := h.Emit(HubEvent{Function: FuncBrain, Text: "心里一动", Cooldown: "emotion:x", Importance: 2})
	if !first || second {
		t.Fatalf("冷却没有生效 first=%v second=%v", first, second)
	}
	third, _ := h.Emit(HubEvent{Function: FuncBrain, Text: "心里一动", Cooldown: "emotion:x", Importance: 3})
	if !third {
		t.Fatal("importance=3 应该绕过冷却")
	}
}

func TestHubClassifyMemory(t *testing.T) {
	cases := []struct {
		fn   string
		want string
	}{
		{FuncChat, MemoryWrite},
		{FuncRecall, MemorySkip},
		{FuncBrain, MemoryDigest},
		{FuncSystem, MemorySkip},
		{FuncSmallBrain, MemorySkip},
		{"模组", MemorySkip},
	}
	for _, c := range cases {
		if got := classifyMemory(HubEvent{Function: c.fn}); got != c.want {
			t.Fatalf("%s → %s，期望 %s", c.fn, got, c.want)
		}
	}
}

func TestMemoryWorthyRules(t *testing.T) {
	base := HubEvent{Function: FuncChat, Text: "在吗", Memory: MemoryWrite, Visibility: VisibilityAgent, Knowledge: KnowledgeTold}
	if !MemoryWorthy(base) {
		t.Fatal("普通聊天应该写记忆")
	}
	debug := base
	debug.Visibility = VisibilityDebug
	if MemoryWorthy(debug) {
		t.Fatal("debug 事件不该写记忆")
	}
	inferred := base
	inferred.Knowledge = KnowledgeInferred
	if MemoryWorthy(inferred) {
		t.Fatal("inferred 不该写记忆")
	}
	empty := base
	empty.Text = "  "
	if MemoryWorthy(empty) {
		t.Fatal("空文本不该写记忆")
	}
}

func TestHubStatsGroups(t *testing.T) {
	h := newTestHub(t)
	_, _ = h.Emit(HubEvent{Function: FuncChat, Actor: ActorUser, Text: "a"})
	_, _ = h.Emit(HubEvent{Function: FuncChat, Actor: ActorAgent, Text: "b"})
	_, _ = h.Emit(HubEvent{Function: FuncBrain, Text: "c"})
	rows := h.Stats(time.Now().Add(-time.Hour))
	if len(rows) != 2 {
		t.Fatalf("分组数 %d：%+v", len(rows), rows)
	}
	for _, r := range rows {
		switch r.Function {
		case FuncChat:
			if r.Count != 2 || r.Memory != MemoryWrite {
				t.Fatalf("聊天统计不对：%+v", r)
			}
		case FuncBrain:
			if r.Count != 1 || r.Memory != MemoryDigest {
				t.Fatalf("大脑统计不对：%+v", r)
			}
		}
	}
}

func TestKernelChatHubFieldsAndMemory(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	reply, err := k.Chat(context.Background(), "今天好累")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, reply)
	var user *HubEvent
	for i, e := range k.hub.Recent(10) {
		if e.Function == FuncChat && e.Actor == ActorUser {
			user = &k.hub.Recent(10)[i]
		}
	}
	if user == nil {
		t.Fatal("hub 里没有用户聊天事件")
	}
	if user.Memory != MemoryWrite || user.Knowledge != KnowledgeTold || user.Importance != 2 || user.Seq == 0 {
		t.Fatalf("用户事件字段不对：%+v", *user)
	}
	if strings.Contains(k.hub.PromptHistory(20), "我想起") {
		t.Fatal("普通聊天不该出现回忆行")
	}
}

func TestRecallWritesSummaryNotVerbatim(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	k.memTimeline.mu.Lock()
	k.memTimeline.state.Layers[MemoryYearAgo] = []MemoryTimelineItem{{
		ID: "old-see", At: "2025-12-01 10:00", Text: "[2025-12-01 10:00][BAB][对话][阿辰]：我们说好回去看海",
	}}
	k.memTimeline.mu.Unlock()
	res, err := k.DispatchWindow(RecallFunctionWindow(), WindowMessage{Text: "看海"}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if res.ResultID == "" {
		t.Fatalf("recall result = %+v", res)
	}
	joined := k.hub.PromptHistory(10)
	if !strings.Contains(joined, "[BAB][回忆][我]：看海") ||
		!strings.Contains(joined, "[BAB][回忆][我]：2025年12月1日，阿辰对我说：我们说好回去看海") {
		t.Fatalf("没有写回忆请求/结果（第一人称）：%s", joined)
	}
	if !strings.Contains(joined, "我们说好回去看海") {
		t.Fatalf("回忆结果没有旧事：%s", joined)
	}
	// 回忆行不能是本地回复的原文。
	for _, e := range k.hub.Recent(20) {
		if e.Function == FuncRecall && strings.Contains(e.Text, "Go 内核已经接上") {
			t.Fatalf("回忆行是原文复制：%+v", e)
		}
	}
}

func TestRecallMemoryLineCompacts(t *testing.T) {
	got := recallMemoryLine("我想起来了，昨天你说想去看海〖点头〗，后来我们又聊了别的。还有更多。", "昨天")
	if !strings.HasPrefix(got, "关于昨天：") {
		t.Fatalf("前缀不对：%s", got)
	}
	if strings.Contains(got, "我想起来") || strings.Contains(got, "〖") {
		t.Fatalf("没有清掉开头或动作：%s", got)
	}
	if strings.Contains(got, "还有更多") {
		t.Fatalf("没有截到第一句：%s", got)
	}
	long := recallMemoryLine(strings.Repeat("很长的回忆", 20), "上周")
	if len([]rune(long)) > 70 {
		t.Fatalf("没有截断：%d", len([]rune(long)))
	}
}

func TestEmotionNoticeBecomesDigest(t *testing.T) {
	dir := t.TempDir()
	e, err := NewEmotionEngine(dir, "温柔共情")
	if err != nil {
		t.Fatal(err)
	}
	e.ApplyEvent("joy", 4.0, "测试", "test", 1)
	block := e.PromptBlock()
	if strings.TrimSpace(block) == "" {
		t.Fatal("情绪没有到提示线")
	}
	notices := e.TakeNotices()
	if len(notices) == 0 {
		t.Fatal("没有留下 notice")
	}
	found := false
	for _, n := range notices {
		if n.Memory == MemoryDigest && n.Visibility == VisibilityAgent && n.Knowledge == KnowledgeInteroception {
			found = true
		}
	}
	if !found {
		t.Fatalf("情绪 notice 字段不对：%+v", notices)
	}
	// 情绪事件永远不该被当成可写记忆。
	for _, n := range notices {
		if n.Memory == MemoryWrite {
			t.Fatalf("情绪 notice 不该写记忆：%+v", n)
		}
	}
}

func TestSubstrateNoticeIsDebugOnly(t *testing.T) {
	dir := t.TempDir()
	e, err := NewEmotionEngine(dir, "温柔共情")
	if err != nil {
		t.Fatal(err)
	}
	e.TakeNotices()
	e.ApplyStimulus("praise")
	notices := e.TakeNotices()
	if len(notices) == 0 {
		t.Fatal("基质被推但没有 notice")
	}
	for _, n := range notices {
		if n.Visibility != VisibilityDebug || n.Memory != MemorySkip {
			t.Fatalf("基质 notice 应该是 debug/skip：%+v", n)
		}
	}
}

func TestHubEventJSONRoundTrip(t *testing.T) {
	h := newTestHub(t)
	_, _ = h.Emit(HubEvent{
		Function: FuncRecall, Actor: ActorAgent, Text: "关于昨天：想去看海",
		Knowledge: KnowledgeInteroception, Importance: 2, Memory: MemoryWrite, Source: "chat",
	})
	events := h.Recent(1)
	b, _ := json.Marshal(events[0])
	for _, key := range []string{`"seq"`, `"knowledge"`, `"importance"`, `"memory"`, `"visibility"`} {
		if !strings.Contains(string(b), key) {
			t.Fatalf("序列化缺 %s：%s", key, b)
		}
	}
}
