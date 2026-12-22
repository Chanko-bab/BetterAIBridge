package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestConversationListAndOpen 锁住 B3 的列表/打开：标题取第一条、行数封顶、
// 打开只回最近 N 条，并往模组审计里补一行 read。
func TestConversationListAndOpen(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	svc := &AppService{store: st}

	st.noteConversation("pbab", "msg:g1", "user", "今晚有空吗", "")
	st.noteConversation("pbab", "msg:g2", "user", "打本吗", "")
	for i := 0; i < conversationKeep+5; i++ {
		st.noteConversation("pbab", "msg:g1", "assistant", "回一句", "")
	}
	list := svc.ConversationList()
	if len(list) != 2 {
		t.Fatalf("应有 2 个会话，得到 %d", len(list))
	}
	// 最近活动的排前面：g1 刚被写满，g2 更早。
	if list[0].Instance != "msg:g1" || list[0].Title != "今晚有空吗" {
		t.Fatalf("排序或标题不对：%+v", list[0])
	}
	if list[0].Module != "pbab" {
		t.Fatalf("模组不对：%+v", list[0])
	}
	if list[0].Lines != conversationKeep {
		t.Fatalf("行数应封顶 %d，得到 %d", conversationKeep, list[0].Lines)
	}

	lines, err := svc.ConversationOpen("msg:g1", 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(lines) != 3 {
		t.Fatalf("应回最近 3 条，得到 %d", len(lines))
	}
	for _, l := range lines {
		if l.Actor != "assistant" {
			t.Fatalf("最近几条应是 assistant，得到 %+v", l)
		}
	}
	if _, err := svc.ConversationOpen("msg:none", 3); err == nil {
		t.Fatal("没见过的会话应报错")
	}

	raw, err := os.ReadFile(filepath.Join(st.Root, "modules", "pbab", "logs", "module_rpc.log"))
	if err != nil {
		t.Fatalf("审计日志应含 read 行：%v", err)
	}
	if !strings.Contains(string(raw), "read msg:g1") {
		t.Fatalf("审计里应有 read 行：%s", raw)
	}
}

// TestConversationReplyNeedsKernel 锁住「回复走内核」：没内核时明确报错，
// 不去伪造一条 hub 行。
func TestConversationReplyNeedsKernel(t *testing.T) {
	svc := &AppService{store: &Store{Root: t.TempDir()}}
	if _, err := svc.ConversationReply("msg:g1", "在的"); err == nil || !strings.Contains(err.Error(), "内核") {
		t.Fatalf("没内核时应报「内核还没启动」，得到 %v", err)
	}
	if _, err := svc.ConversationReply("", "在的"); err == nil {
		t.Fatal("空会话应报错")
	}
}

// TestConversationReplyRecordsBothSides：回复走内核成功后，这一来一回要立刻
// 出现在会话视图里（面板不用再等模组推事件）。
func TestConversationReplyRecordsBothSides(t *testing.T) {
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"好的"}}]}`)
	}))
	defer llm.Close()

	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(map[string]string{"api_key": "k", "base_url": llm.URL + "/v1", "model": "m"})
	if err := os.WriteFile(filepath.Join(st.AgentDir(a.Slug), "entity", "config", "llm.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)
	svc := &AppService{store: st, kernel: k}
	writeFunctionModule(t, st.modulesRoot(), "pbab", "auto")
	if _, err := st.RegisterFunction("pbab", "msg", "g1", "演示群"); err != nil {
		t.Fatal(err)
	}
	st.noteConversation("pbab", "msg:g1", "user", "在吗", "")

	reply, err := svc.ConversationReply("msg:g1", "在的")
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(reply.Text) == "" {
		t.Fatal("内核应回一句话")
	}
	lines, err := svc.ConversationOpen("msg:g1", 10)
	if err != nil {
		t.Fatal(err)
	}
	var sawUser, sawAgent bool
	for _, l := range lines {
		if l.Actor == "user" && strings.Contains(l.Text, "在的") {
			sawUser = true
		}
		if l.Actor == "agent" && strings.TrimSpace(l.Text) != "" {
			sawAgent = true
		}
	}
	if !sawUser || !sawAgent {
		t.Fatalf("会话里应有一来一回：user=%v agent=%v lines=%+v", sawUser, sawAgent, lines)
	}
	// The exchange belongs to the module conversation window ([功能]=演示群),
	// never to the local [对话] window.
	var windowUser, windowAgent bool
	for _, e := range k.info.ActiveEntries() {
		if e.Project != "演示 PBAB" || e.Function != "演示群" {
			if e.Function == FuncChat && strings.TrimSpace(e.Text) != "" {
				t.Fatalf("module window message leaked into local [对话]: %+v", e)
			}
			continue
		}
		if strings.Contains(e.Text, "在的") && e.Actor == ActorUser {
			windowUser = true
		}
		if strings.TrimSpace(e.Text) == "好的" {
			windowAgent = true
		}
	}
	if !windowUser || !windowAgent {
		t.Fatalf("module exchange should be recorded under [演示群]: user=%v agent=%v entries=%+v", windowUser, windowAgent, k.info.ActiveEntries())
	}
}
