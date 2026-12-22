package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func fixedNow() time.Time {
	return time.Date(2026, 11, 20, 12, 0, 0, 0, time.Local)
}

func TestDetectRecallExplicitDate(t *testing.T) {
	w, ok := DetectRecall("你还记得 2026年11月18日 我说过什么吗", fixedNow())
	if !ok {
		t.Fatal("没有识别为回忆")
	}
	if w.From.Format("2006-01-02 15:04") != "2026-11-18 00:00" || w.To.Format("2006-01-02 15:04") != "2026-11-18 23:59" {
		t.Fatalf("窗口不对：%+v", w)
	}
	if w.Label != "2026-11-18" {
		t.Fatalf("label = %q", w.Label)
	}
}

func TestDetectRecallMonthDayWithoutYear(t *testing.T) {
	w, ok := DetectRecall("11月17号那天你说的话", fixedNow())
	if !ok || w.From.Format("2006-01-02") != "2026-11-17" {
		t.Fatalf("不带年份解析错：%+v %v", w, ok)
	}
}

func TestDetectRecallMonthDayRollsBackYear(t *testing.T) {
	w, ok := DetectRecall("你记得 12月25日 吗", fixedNow())
	if !ok || w.From.Format("2006-01-02") != "2025-12-25" {
		t.Fatalf("跨年应算去年：%+v %v", w, ok)
	}
}

func TestDetectRecallRange(t *testing.T) {
	w, ok := DetectRecall("你还记得从2026年11月17日到2026年11月19日 我说了什么吗", fixedNow())
	if !ok {
		t.Fatal("没识别区间")
	}
	if w.From.Format("2006-01-02") != "2026-11-17" || w.To.Format("2006-01-02") != "2026-11-19" {
		t.Fatalf("区间不对：%+v", w)
	}
}

func TestDetectRecallYesterday(t *testing.T) {
	w, ok := DetectRecall("昨天你说的话还记得吗", fixedNow())
	if !ok || w.From.Format("2006-01-02") != "2026-11-19" {
		t.Fatalf("昨天解析错：%+v %v", w, ok)
	}
}

func TestDetectRecallRecentDays(t *testing.T) {
	w, ok := DetectRecall("你还记得最近5天我们聊了什么吗", fixedNow())
	if !ok || w.Label != "最近5天" {
		t.Fatalf("最近 N 天解析错：%+v %v", w, ok)
	}
	if w.From.Format("2006-01-02") != "2026-11-16" {
		t.Fatalf("起始日应为今天减 4 天：%+v", w)
	}
}

func TestDetectRecallFallsBackToThreeDays(t *testing.T) {
	w, ok := DetectRecall("你还记得吗", fixedNow())
	if !ok || w.Label != "最近三天" {
		t.Fatalf("默认窗口错：%+v %v", w, ok)
	}
}

func TestDetectRecallIgnoresOrdinaryTalk(t *testing.T) {
	if _, ok := DetectRecall("今天天气不错", fixedNow()); ok {
		t.Fatal("普通聊天被当成回忆")
	}
}

func TestMemStoreRangeFiltersByDay(t *testing.T) {
	m := NewMemStore(t.TempDir())
	d18 := time.Date(2026, 11, 18, 10, 0, 0, 0, time.Local)
	d19 := time.Date(2026, 11, 19, 9, 0, 0, 0, time.Local)
	if err := m.Append(d18, ProjectBAB, FuncChat, ActorUser, "十八号上午"); err != nil {
		t.Fatal(err)
	}
	if err := m.Append(d18.Add(10*time.Hour), ProjectBAB, FuncChat, ActorAgent, "十八号晚上"); err != nil {
		t.Fatal(err)
	}
	if err := m.Append(d19, ProjectBAB, FuncChat, ActorUser, "十九号"); err != nil {
		t.Fatal(err)
	}
	got := m.Range(time.Date(2026, 11, 18, 0, 0, 0, 0, time.Local), time.Date(2026, 11, 18, 23, 59, 59, 0, time.Local), 40, 0)
	if len(got) != 2 || !strings.Contains(got[0], "十八号上午") || !strings.Contains(got[1], "十八号晚上") {
		t.Fatalf("窗口内容不对：%#v", got)
	}
	if got := m.Range(d19, d19.Add(time.Hour), 40, 0); len(got) != 1 || !strings.Contains(got[0], "十九号") {
		t.Fatalf("单日窗口不对：%#v", got)
	}
}

func TestMemStoreRangeKeepsTailUnderBudget(t *testing.T) {
	m := NewMemStore(t.TempDir())
	d := time.Date(2026, 11, 18, 8, 0, 0, 0, time.Local)
	for i := 0; i < 5; i++ {
		if err := m.Append(d.Add(time.Duration(i)*time.Minute), ProjectBAB, FuncChat, ActorUser, strings.Repeat("字", 20)); err != nil {
			t.Fatal(err)
		}
	}
	got := m.Range(d, d.Add(24*time.Hour), 40, 150)
	if len(got) == 0 || runeLen(strings.Join(got, "\n")) > 150 {
		t.Fatalf("预算没生效：%d %#v", runeLen(strings.Join(got, "\n")), got)
	}
}

func TestBuildPromptAddsRecallLayer(t *testing.T) {
	a := sampleAgent()
	p := BuildPromptWithRecall(a, "我是小兰。", "", "", "［11-18 20:43］你说的那句话", fixedNow())
	ids := strings.Join(p.LayerIDs(), ",")
	// 旧记忆/回忆块独立保留在上下文区（收束句与生成块之后），不再有旧的
	// ability/rules 层；recall 必须仍在，且不回到系统与功能说明里。
	if !strings.Contains(ids, "time,recall") {
		t.Fatalf("recall 层位置不对：%s", ids)
	}
	if strings.Contains(ids, "ability") || strings.Contains(ids, "rules") {
		t.Fatalf("旧 ability/rules 层不应再出现：%s", ids)
	}
	if !strings.Contains(p.System, "# 我想起来了") || !strings.Contains(p.System, "我想起来了……") {
		t.Fatalf("缺回忆层文案：%s", p.System)
	}
	if BuildPromptWithRecall(a, "我是小兰。", "", "", "", fixedNow()).System == p.System {
		t.Fatal("空回忆不该多出层")
	}
}

func TestKernelRecallTurnRecordsRecallFunction(t *testing.T) {
	var body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body = string(raw)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{"role": "assistant", "content": "我想起来了，你那天说过。［笑］"}}},
		})
	}))
	defer srv.Close()

	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ag, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: "阿辰"}, "你是小兰。", "sk-test", srv.URL+"/v1", "demo")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, ag.Slug)
	if err != nil {
		t.Fatal(err)
	}
	prev := time.Now().AddDate(0, 0, -1)
	yesterday := time.Date(prev.Year(), prev.Month(), prev.Day(), 12, 0, 0, 0, prev.Location())
	if err := k.mem.Append(yesterday, ProjectBAB, FuncChat, ActorUser, "我们说好周末去看海"); err != nil {
		t.Fatal(err)
	}
	reply, err := k.Chat(context.Background(), "你还记得昨天说好的事吗")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, reply)
	if !strings.Contains(body, "# 我想起来了") || !strings.Contains(body, "我们说好周末去看海") {
		t.Fatalf("请求里没有回忆层：%s", body)
	}
	lines := k.mem.Recent(1)
	last := lines[len(lines)-1]
	if !strings.Contains(last, "[BAB][回想][我]：") {
		t.Fatalf("回忆回复没有记成回忆：%s", last)
	}
	if !strings.Contains(k.hub.PromptHistory(10), "][BAB][回想][") {
		t.Fatalf("hub 里没有回忆事件：%s", k.hub.PromptHistory(10))
	}
}
