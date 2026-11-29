package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newTestKernel(t *testing.T, nickname string) *Kernel {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: nickname}, "你是小兰。", "sk-test", "http://127.0.0.1:1/v1", "test")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	k.mu.Lock()
	k.config.APIKey = ""
	k.mu.Unlock()
	return k
}

func TestKernelWritesMemoryLines(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	reply, err := k.Chat(context.Background(), "你好呀")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, reply)
	lines := k.mem.Recent(1)
	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, "[BAB][聊天][用户]：你好呀") {
		t.Fatalf("没有写用户行：%s", joined)
	}
	if !strings.Contains(joined, "[BAB][聊天][智能体]：") {
		t.Fatalf("没有写智能体行：%s", joined)
	}
}

func TestKernelMeetingLineOnlyOnce(t *testing.T) {
	k := newTestKernel(t, "阿辰")
	reply, err := k.Chat(context.Background(), "早上好")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, reply)
	reply2, err := k.Chat(context.Background(), "中午好")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, reply2)
	lines := k.mem.Recent(1)
	meet := "[BAB][大脑][智能体]：今天，我开始认识「阿辰」。"
	n := 0
	for _, line := range lines {
		if strings.HasSuffix(line, meet) {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("相遇行出现 %d 次：%#v", n, lines)
	}
	lc, err := os.ReadFile(filepath.Join(k.agentDir, "entity", "state", "lifecycle.json"))
	if err != nil || !strings.Contains(string(lc), "metAt") {
		t.Fatalf("lifecycle.json 没有落盘：%v %s", err, lc)
	}
	meets := 0
	for _, e := range k.hub.Recent(20) {
		if !strings.Contains(e.Text, "我开始认识") {
			continue
		}
		meets++
		if e.Memory != MemoryWrite || e.Function != FuncBrain || e.Actor != ActorAgent {
			t.Fatalf("相遇事件字段不对：%+v", e)
		}
	}
	if meets != 1 {
		t.Fatalf("相遇事件出现 %d 次：%s", meets, k.hub.PromptHistory(20))
	}
}

func TestKernelMeetingFallsBackToUserWord(t *testing.T) {
	k := newTestKernel(t, "")
	reply, err := k.Chat(context.Background(), "在吗")
	if err != nil {
		t.Fatal(err)
	}
	finishReplyForTest(t, k, reply)
	joined := strings.Join(k.mem.Recent(1), "\n")
	if !strings.Contains(joined, "今天，我开始认识「用户」。") {
		t.Fatalf("没有昵称时没有回落：%s", joined)
	}
}
