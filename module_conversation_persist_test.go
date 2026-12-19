package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestConversationPersistsAcrossRestart 锁住 P2：会话视图落盘后，新 Store（模拟
// 重启）能读回标题、条数与最近几条。
func TestConversationPersistsAcrossRestart(t *testing.T) {
	root := t.TempDir()
	st1, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	st1.noteConversation("pbab", "msg:g1", "user", "今晚有空吗", "")
	st1.noteConversation("pbab", "msg:g1", "agent", "有", "")
	if err := st1.flushConversation("pbab"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(conversationFilePath(root, "pbab")); err != nil {
		t.Fatalf("应写出 conversations.json：%v", err)
	}

	st2, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st2}
	list := svc.ConversationList()
	if len(list) != 1 {
		t.Fatalf("重启后应有 1 个会话，得到 %d", len(list))
	}
	if list[0].Instance != "msg:g1" || list[0].Title != "今晚有空吗" || list[0].Lines != 2 {
		t.Fatalf("读回的会话不对：%+v", list[0])
	}
	lines, err := svc.ConversationOpen("msg:g1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(lines) != 2 || !strings.Contains(lines[1].Text, "有") {
		t.Fatalf("读回的对话不对：%+v", lines)
	}
}

// TestConversationPersistKeepsLastLines：盘上也只留最近 conversationKeep 条。
func TestConversationPersistKeepsLastLines(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < conversationKeep+5; i++ {
		st.noteConversation("pbab", "msg:g1", "user", "第"+itoa(i)+"句", "")
	}
	if err := st.flushConversation("pbab"); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(conversationFilePath(root, "pbab"))
	if err != nil {
		t.Fatal(err)
	}
	var f conversationFile
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	e := f.Entries["msg:g1"]
	if e == nil {
		t.Fatal("盘上应有 msg:g1")
	}
	if len(e.Lines) != conversationKeep {
		t.Fatalf("盘上应只留 %d 条，得到 %d", conversationKeep, len(e.Lines))
	}
	if e.Lines[0].Text != "第5句" {
		t.Fatalf("保留的应是最后 30 条，首条得到 %q", e.Lines[0].Text)
	}
}

// TestConversationListSkipsCorruptFile：坏文件不 panic，只是读不出来。
func TestConversationListSkipsCorruptFile(t *testing.T) {
	root := t.TempDir()
	path := conversationFilePath(root, "pbab")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if got := (&AppService{store: st}).ConversationList(); len(got) != 0 {
		t.Fatalf("坏文件应读不出会话，得到 %+v", got)
	}
}
