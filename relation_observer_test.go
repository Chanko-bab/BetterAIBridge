package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func fakeRelationServer(t *testing.T, content string) (*httptest.Server, *int32) {
	t.Helper()
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		resp := map[string]any{"choices": []map[string]any{{"message": map[string]any{"content": content}}}}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
	}))
	t.Cleanup(srv.Close)
	return srv, &calls
}

func observerKernel(t *testing.T) (*Kernel, *Store, string) {
	t.Helper()
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	k := &Kernel{dataRoot: root, slug: a.Slug, agent: Agent{Slug: a.Slug, UserNickname: "库容"}}
	return k, st, a.Slug
}

func TestRelationObserverWritesCardAndDiary(t *testing.T) {
	content := `{"cards":[{"id":"user:owner","display":"库容","relation":"主人","feel":"亲近","facts":[{"k":"喜欢","v":"咖啡"}]}],"diary":{"title":"咖啡","text":"她今天想喝咖啡。","importance":4}}`
	srv, calls := fakeRelationServer(t, content)
	k, st, slug := observerKernel(t)
	cfg := KernelConfig{APIKey: "k", BaseURL: srv.URL, Model: "m", SmallModel: "small"}

	now := time.Now()
	for i := 0; i < relationObserveBatch; i++ {
		k.observeRelationTurn(context.Background(), cfg, fmt.Sprintf("今天想喝咖啡 %d", i), "好，一起去。", now.Add(time.Duration(i)*time.Second))
	}
	if got := atomic.LoadInt32(calls); got != 1 {
		t.Fatalf("model calls = %d, want 1", got)
	}
	cards, err := st.RelationCards(slug)
	if err != nil || len(cards) != 1 {
		t.Fatalf("cards: %#v %v", cards, err)
	}
	if cards[0].Relation != "主人" || len(cards[0].Facts) != 1 || cards[0].Facts[0].Value != "咖啡" {
		t.Fatalf("card content: %#v", cards[0])
	}
	entries, err := st.DiaryEntries(slug, now)
	if err != nil || len(entries) != 1 {
		t.Fatalf("diary: %#v %v", entries, err)
	}
	if entries[0].Source != "observer" || entries[0].Importance != 4 {
		t.Fatalf("diary entry: %#v", entries[0])
	}
}

func TestRelationObserverDropsBadJSON(t *testing.T) {
	srv, _ := fakeRelationServer(t, "这不是 JSON")
	k, st, slug := observerKernel(t)
	cfg := KernelConfig{APIKey: "k", BaseURL: srv.URL, Model: "m", SmallModel: "small"}
	now := time.Now()
	for i := 0; i < relationObserveBatch; i++ {
		k.observeRelationTurn(context.Background(), cfg, "随便聊聊", "嗯。", now.Add(time.Duration(i)*time.Second))
	}
	if cards, _ := st.RelationCards(slug); len(cards) != 0 {
		t.Fatalf("bad json should not write cards: %#v", cards)
	}
	k.mu.Lock()
	degraded := k.relationDegraded
	k.mu.Unlock()
	if degraded == "" {
		t.Fatal("bad json should record degraded reason")
	}
}

func TestRelationObserverHourlyRateLimit(t *testing.T) {
	o := newRelationObserver()
	now := time.Now()
	allowed := 0
	for i := 0; i < relationObservePerHour+3; i++ {
		if o.allowCall(now) {
			allowed++
		}
	}
	if allowed != relationObservePerHour {
		t.Fatalf("allowed = %d, want %d", allowed, relationObservePerHour)
	}
	// 一小时后窗口放开。
	if !o.allowCall(now.Add(61 * time.Minute)) {
		t.Fatal("window should reset after an hour")
	}
}

func TestRelationObserverFlushesOnAge(t *testing.T) {
	o := newRelationObserver()
	t0 := time.Now()
	if o.add(relationObservation{ObjectID: "user:owner", Text: "早"}, t0) {
		t.Fatal("single fresh observation should not flush")
	}
	if !o.add(relationObservation{ObjectID: "user:owner", Text: "晚"}, t0.Add(relationObserveWindow)) {
		t.Fatal("aged batch should flush")
	}
	if batch := o.take(t0.Add(relationObserveWindow)); len(batch) != 2 {
		t.Fatalf("batch = %d, want 2", len(batch))
	}
	if !strings.Contains(relationCardsBrief(nil), "暂无") {
		t.Fatal("empty brief should say 暂无")
	}
}
