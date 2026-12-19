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
		ID: "user:owner", Display: "库容", Kind: "user",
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

// 模型先写工具标记，启动器查完回灌一次；第二次回复才是最终正文。
func TestKernelRelationToolHopCallsTwice(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		if calls == 1 {
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"〔关系网：库容〕我查查。"}}]}`)
			return
		}
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"记得，你爱喝咖啡。"}}]}`)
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
	if _, err := st.UpsertRelationCard(a.Slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user",
		Relation: "主人", Facts: []RelationFact{{Key: "爱喝", Value: "咖啡"}},
	}); err != nil {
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
	if reply["text"] != "记得，你爱喝咖啡。" {
		t.Fatalf("second reply not used: %#v", reply)
	}
	if calls != 2 {
		t.Fatalf("expected 2 model calls, got %d", calls)
	}
	found := false
	for _, e := range k.hub.Recent(10) {
		if e.Function == FuncTool && e.AskKind == "object" && strings.Contains(e.AskTarget, "库容") {
			found = true
		}
	}
	if !found {
		t.Fatalf("tool audit line missing: %#v", k.hub.Recent(10))
	}
}
