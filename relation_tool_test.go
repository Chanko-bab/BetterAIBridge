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

// 查询是正常的 [查询][我] → [查询][结果] 事件对：只调用一次模型，不再隐式第二跳。
func TestKernelQueryRecordsEventPairWithoutSecondCall(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"〔关系网：库容〕我查查。"}}]}`)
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
	if reply["text"] != "我查查。" {
		t.Fatalf("query marker should be stripped, keeping surrounding chat: %#v", reply)
	}
	if calls != 1 {
		t.Fatalf("query must not trigger a hidden second model call, got %d", calls)
	}
	var req, res *HubEvent
	for i, e := range k.hub.Recent(20) {
		if e.Function != FuncTool {
			continue
		}
		cp := k.hub.Recent(20)[i]
		if e.Actor == ActorAgent {
			req = &cp
		}
		if e.Actor == ActorResult {
			res = &cp
		}
	}
	if req == nil || req.Text != "对象 库容" {
		t.Fatalf("missing [查询][我] request event: %+v", req)
	}
	if res == nil || !strings.Contains(res.Text, "库容") || !strings.Contains(res.Text, "爱喝：咖啡") {
		t.Fatalf("missing [查询][结果] result event: %+v", res)
	}
	if !strings.HasSuffix(strings.TrimSpace(res.Text), QueryDismissHint) {
		t.Fatalf("result event must end with the dismiss hint: %q", res.Text)
	}
	if len(res.References) != 1 || res.References[0] != req.ID {
		t.Fatalf("result should reference its request: %+v", res.References)
	}
	if !strings.Contains(req.LineWith(k.agent), "][本地][查询][我]：对象 库容") {
		t.Fatalf("request line wrong: %s", req.LineWith(k.agent))
	}
	if !strings.Contains(res.LineWith(k.agent), "][本地][查询][结果]：") {
		t.Fatalf("result line wrong: %s", res.LineWith(k.agent))
	}
	active := k.info.ActiveEntries()
	for _, e := range active {
		if e.ID != req.ID && e.ID != res.ID {
			continue
		}
		if e.ContextState != ContextActive || e.Format != InfoFormatV2 {
			t.Fatalf("query event should be active v2: %+v", e)
		}
	}
}
