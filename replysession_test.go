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

// finishReplyForTest 模拟前端把一条回复完整显示完：逐段回执，然后收尾。
// Chat 不再立刻写助手行，测试里凡是断言历史/记忆/Hub 的地方都要走这一步。
func finishReplyForTest(t *testing.T, k *Kernel, reply ChatReply) {
	t.Helper()
	if reply.MessageID == "" {
		return
	}
	for i := range reply.Segments {
		if err := k.AckSegment(reply.MessageID, i); err != nil {
			t.Fatalf("确认第 %d 段失败：%v", i, err)
		}
	}
	if err := k.FinishReply(reply.MessageID, len(reply.Segments), false); err != nil {
		t.Fatalf("收尾失败：%v", err)
	}
}

// 打断：只落盘已经发出去的段，剩下的段不能出现在历史里。
func TestInterruptedReplyWritesOnlySentSegments(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	reply, err := k.Chat(context.Background(), strings.Repeat("在吗。", 20))
	if err != nil {
		t.Fatal(err)
	}
	if len(reply.Segments) < 2 {
		t.Fatalf("这条回复没有分成多段：%#v", reply.Segments)
	}
	if err := k.AckSegment(reply.MessageID, 0); err != nil {
		t.Fatal(err)
	}
	if err := k.FinishReply(reply.MessageID, 1, true); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(k.mem.Recent(1), "\n")
	first := reply.Segments[0]
	second := reply.Segments[1]
	const marker = "][BAB][对话][我]："
	agentLines := 0
	for _, line := range k.mem.Recent(1) {
		idx := strings.Index(line, marker)
		if idx < 0 {
			continue
		}
		agentLines++
		if body := line[idx+len(marker):]; body != first {
			t.Fatalf("落盘的助手行不是第一段：%q", body)
		}
	}
	if agentLines != 1 {
		t.Fatalf("助手行应只有一条，实际 %d：%s", agentLines, joined)
	}
	if strings.Contains(joined, first+second) {
		t.Fatalf("没发出去的第二段不该落盘：%s", joined)
	}
	// 一条 [思考] 打断提示，外加下一轮要用的"刚刚"。
	found := false
	for _, e := range k.hub.Recent(10) {
		if e.Function == FuncBrain && strings.Contains(e.Text, "上一句话还没说完") {
			found = true
			if e.Memory != MemoryDigest || e.Knowledge != KnowledgeInteroception {
				t.Fatalf("打断事件字段不对：%+v", e)
			}
		}
	}
	if !found {
		t.Fatalf("没有写打断事件：%s", k.hub.PromptHistory(10))
	}
	if got := k.takeHints(); len(got) != 1 || !strings.Contains(got[0], "被打断") {
		t.Fatalf("提示队列不对：%#v", got)
	}
}

// 全部回执后再收尾，历史应当是完整的合并文本。
func TestFullySpokenReplyIsPersistedOnce(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	reply, err := k.Chat(context.Background(), "你好呀")
	if err != nil {
		t.Fatal(err)
	}
	for i := range reply.Segments {
		if err := k.AckSegment(reply.MessageID, i); err != nil {
			t.Fatal(err)
		}
	}
	// 重复回执必须幂等。
	if err := k.FinishReply(reply.MessageID, -1, false); err != nil {
		t.Fatal(err)
	}
	if err := k.FinishReply(reply.MessageID, -1, false); err != nil {
		t.Fatal(err)
	}
	lines := k.mem.Recent(1)
	n := 0
	for _, line := range lines {
		if strings.Contains(line, "[BAB][对话][我]：") {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("智能体行出现 %d 次：%#v", n, lines)
	}
}

// 「刚刚」提示只进下一轮一次：用过即清。
func TestHintLayerInjectedOnce(t *testing.T) {
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(raw))
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{"role": "assistant", "content": "好。"}}},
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
	k.noteInterrupted(false)

	for turn := 0; turn < 2; turn++ {
		reply, err := k.Chat(context.Background(), "在吗")
		if err != nil {
			t.Fatal(err)
		}
		finishReplyForTest(t, k, reply)
	}
	if len(bodies) != 2 {
		t.Fatalf("请求次数 = %d", len(bodies))
	}
	if !strings.Contains(bodies[0], "# 刚刚") || !strings.Contains(bodies[0], "上一句话还没说完") {
		t.Fatalf("第一轮没有带上刚刚提示：%s", bodies[0])
	}
	if strings.Contains(bodies[1], "# 刚刚") {
		t.Fatalf("第二轮不应重复刚刚提示：%s", bodies[1])
	}
}

// 条件提示层的顺序：驱动之后、收束句之前（"刚刚"仍早于"此刻"）；
// 没有提示时整层消失。收束句之后才是生成块与动态上下文。
func TestHintsLayerSitsBetweenDriveAndMood(t *testing.T) {
	now := time.Date(2026, 11, 29, 20, 0, 0, 0, time.Local)
	a := Agent{Name: "小兰", UserNickname: "阿辰", Relation: "搭档"}
	p := BuildPromptWithHints(a, "我是小兰。", "", "我有点开心。", "", "", "有点想找你说说话。",
		[]string{"我上一句话还没说完，被打断了。"}, nil, now)
	ids := p.LayerIDs()
	want := []string{"system", "strict", "drive", "hints", "closing", "persona", "relation", "time", "mood"}
	if strings.Join(ids, ",") != strings.Join(want, ",") {
		t.Fatalf("层顺序 = %v，期望 %v", ids, want)
	}
	if !strings.Contains(p.System, "# 刚刚") || !strings.Contains(p.System, "被打断") {
		t.Fatalf("缺刚刚层：%s", p.System)
	}
	without := BuildPromptWithDrive(a, "我是小兰。", "", "", "", "", "", nil, now)
	for _, id := range without.LayerIDs() {
		if id == "hints" {
			t.Fatal("没有提示时不该出现刚刚层")
		}
	}
}
