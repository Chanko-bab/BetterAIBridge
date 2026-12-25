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

func TestExtractRelationQuery(t *testing.T) {
	q, cleaned, ok := ExtractRelationQuery("（想了想）〔关系网：阿辰〕我在呢。")
	if !ok || q != "阿辰" || cleaned != "（想了想）我在呢。" {
		t.Fatalf("parse: %q %q %v", q, cleaned, ok)
	}
	if _, cleaned, ok := ExtractRelationQuery("没有标记"); ok || cleaned != "没有标记" {
		t.Fatalf("no marker should pass through")
	}
	// 英文方括号也认，重复标记只取第一个。
	q, _, ok = ExtractRelationQuery("[关系网: 库容] 嗯。[关系网：枫] 也在。")
	if !ok || q != "库容" {
		t.Fatalf("bracket parse: %q %v", q, ok)
	}
}

func TestQueryRelationFindsAndMisses(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	slug := "agent-1"
	if _, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "third:pbab:demo:friend", Display: "库容", Kind: "third",
		Relation: "主人", Feel: "亲近",
		Facts: []RelationFact{{Key: "爱喝", Value: "咖啡", Source: "hub"}},
	}); err != nil {
		t.Fatal(err)
	}
	got, ok := st.QueryRelation(slug, "咖啡")
	if !ok || !strings.Contains(got, "库容") || !strings.Contains(got, "爱喝：咖啡") {
		t.Fatalf("query by fact: %q %v", got, ok)
	}
	got, ok = st.QueryRelation(slug, "库容")
	if !ok || !strings.Contains(got, "关系：主人") {
		t.Fatalf("query by display: %q %v", got, ok)
	}
	if _, ok := st.QueryRelation(slug, "不存在的人"); ok {
		t.Fatal("missing card should be not found")
	}
}

func TestQueryToolsSkipUserObjects(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	slug := "agent-no-user-object"
	if _, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user", Relation: "主人",
	}); err != nil {
		t.Fatal(err)
	}
	got, ok := st.QueryObjects(slug)
	if !ok || !strings.Contains(got, "还没有记录任何对象") || strings.Contains(got, "库容") {
		t.Fatalf("QueryObjects should skip user object: %q %v", got, ok)
	}
	if got, ok := st.QueryRelation(slug, "库容"); ok || got != "" {
		t.Fatalf("QueryRelation should skip user object: %q %v", got, ok)
	}
}

// 普通 [对话] 窗口回复不因正文里出现旧查询标记或 [查询] 字样而变成查询；
// 它们只是聊天文字。查询只能走 DispatchWindow 的结构化窗口入口。
func TestChatReplyWithQueryMarkerIsPlainChat(t *testing.T) {
	calls := 0
	const literal = "我看到〔关系网：库容〕和[查询]我的功能有哪些？但只是聊天说说。"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":`+mustJSONString(t, literal)+`}}]}`)
	}))
	defer server.Close()

	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(st.AgentDir(a.Slug), "entity", "config", "llm.json")
	b, _ := json.Marshal(map[string]string{
		"api_key":  "test-key",
		"base_url": server.URL + "/v1",
		"model":    "test-model",
	})
	if err := os.WriteFile(cfgPath, b, 0o644); err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)
	code, out := postChat(t, k.Port(), "我今天想喝咖啡。")
	if code != http.StatusOK || out["ok"] != true {
		t.Fatalf("chat: %d %#v", code, out)
	}
	reply, _ := out["reply"].(map[string]any)
	if reply["text"] != literal {
		t.Fatalf("chat text must be kept verbatim: %#v", reply)
	}
	if calls != 1 {
		t.Fatalf("chat must not trigger a hidden query/model call, got %d calls", calls)
	}
	var agentChat *HubEvent
	for _, e := range k.hub.Recent(20) {
		if e.Function == FuncTool {
			t.Fatalf("normal chat must not create query events: %+v", e)
		}
		if e.Function == FuncChat && e.Actor == ActorAgent {
			cp := e
			agentChat = &cp
		}
	}
	if len(k.info.ActiveEntries()) == 0 {
		t.Fatal("expected active chat events")
	}
	_ = agentChat
}

func mustJSONString(t *testing.T, s string) string {
	t.Helper()
	b, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
