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
	k, _ := newToolTestKernel(t, chatTextResponse(strings.Repeat("在吗。", 20)))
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
	first := reply.Segments[0]
	second := reply.Segments[1]
	agentLines := 0
	for _, e := range k.hub.Recent(20) {
		if e.Function != FuncChat || e.Actor != ActorAgent {
			continue
		}
		agentLines++
		if e.Text != first {
			t.Fatalf("记录的助手行不是第一段：%q", e.Text)
		}
	}
	if agentLines != 1 {
		t.Fatalf("助手行应只有一条，实际 %d", agentLines)
	}
	for _, e := range k.hub.Recent(20) {
		if e.Function == FuncChat && e.Actor == ActorAgent && e.Text == first+second {
			t.Fatalf("没发出去的第二段不该落盘：%+v", e)
		}
	}
	// 一条 [思考] 打断提示，外加下一轮要用的"刚刚"。
	found := false
	for _, e := range k.hub.Recent(10) {
		if e.Function == FuncBrain && strings.Contains(e.Text, "我还想说") && strings.Contains(e.Text, "结果被打断了") {
			found = true
			// 显示句已完整存在；[思考] 只能把未显示句当被打断内容，不能写第几分之几。
			for _, banned := range []string{"第 1/", "话停在", "刚说完", "上一句话还没说完"} {
				if strings.Contains(e.Text, banned) {
					t.Fatalf("打断思考不应把显示句/分数写成被打断（%q）：%q", banned, e.Text)
				}
			}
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
	// 历史里只落已发出的第一段，并且 Segments 也要是 [第一段]：重开面板后
	// 不能把被打断后剩下的段也算进来，也不能把已发段合成别的样子。
	hist := k.History()
	var last ChatMessage
	for _, m := range hist {
		if m.Role == "assistant" {
			last = m
		}
	}
	if last.Content != first || len(last.Segments) != 1 || last.Segments[0] != first {
		t.Fatalf("被打断后的历史分段 = content %q segments %#v，want 仅第一段 %q", last.Content, last.Segments, first)
	}
}

// 完整说完的回复：chat.jsonl/History 要保存实际发出的 segments，重开面板/刷新后
// 按原段恢复，而不是一个 content 合并气泡（12-23 历史回显合并 bug）。
func TestFullySpokenReplyKeepsSegmentsInHistory(t *testing.T) {
	k, _ := newToolTestKernel(t, chatTextResponse(strings.Repeat("在吗。", 20)))
	reply, err := k.Chat(context.Background(), strings.Repeat("在吗。", 20))
	if err != nil {
		t.Fatal(err)
	}
	if len(reply.Segments) < 2 {
		t.Fatalf("测试回复应至少分成两段：%#v", reply.Segments)
	}
	finishReplyForTest(t, k, reply)
	hist := k.History()
	var last ChatMessage
	for _, m := range hist {
		if m.Role == "assistant" {
			last = m
		}
	}
	if len(last.Segments) != len(reply.Segments) {
		t.Fatalf("历史 segments = %#v，want %#v", last.Segments, reply.Segments)
	}
	for i := range reply.Segments {
		if last.Segments[i] != reply.Segments[i] {
			t.Fatalf("第 %d 段历史 = %q，want %q", i, last.Segments[i], reply.Segments[i])
		}
	}
	if last.Content != strings.Join(reply.Segments, "") {
		t.Fatalf("历史 content = %q，不是已发段的拼接", last.Content)
	}
}

// 全部回执后再收尾，历史应当是完整的合并文本。
func TestFullySpokenReplyIsPersistedOnce(t *testing.T) {
	k, _ := newToolTestKernel(t, chatTextResponse("你好呀。"))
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
	n := 0
	for _, e := range k.hub.Recent(20) {
		if e.Function == FuncChat && e.Actor == ActorAgent {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("智能体行出现 %d 次", n)
	}
}

// "刚刚" 提示层已退出提示词；被打断仍记事件，但不再注入。
func TestHintLayerRetired(t *testing.T) {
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
	for i, body := range bodies {
		if strings.Contains(body, "# 刚刚") {
			t.Fatalf("第 %d 轮不应再出现刚刚提示：%s", i+1, body)
		}
	}
}

// 只保留 初见 与 念头（drive）；旧的 现在/此刻/刚刚 都不再进入提示词。
func TestRetiredDynamicLayersAbsent(t *testing.T) {
	now := time.Date(2026, 11, 29, 20, 0, 0, 0, time.Local)
	a := Agent{Name: "小兰", UserNickname: "阿辰", Relation: "搭档"}
	p := BuildPromptWithHints(a, "我是小兰。", "", "我有点开心。", "", "", "有点想找你说说话。",
		[]string{"我上一句话还没说完，被打断了。"}, nil, now)
	ids := p.LayerIDs()
	want := []string{"system", "drive", "closing", "persona", "relation"}
	if strings.Join(ids, ",") != strings.Join(want, ",") {
		t.Fatalf("层顺序 = %v，期望 %v", ids, want)
	}
	if !strings.Contains(p.System, "# 现在想干什么") {
		t.Fatalf("念头层应保留：%s", p.System)
	}
	for _, banned := range []string{"# 刚刚", "# 此刻", "# 现在\n", "被打断"} {
		if strings.Contains(p.System, banned) {
			t.Fatalf("旧动态层 %q 不应再出现：%s", banned, p.System)
		}
	}
}
