package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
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

// 关系摘要分支属于“智能体脑模型”：显式 small_model 优先，为空按其它脑分支规则回落
// 主 model；全程只用用户唯一的一把 Key/Base URL，不接动作/保姆模型或独立 Key。
func TestRelationObserverBrainModelResolutionWithSingleKey(t *testing.T) {
	const objectID = "third:pbab:bridge:friend-1"
	content := `{"cards":[{"id":"third:pbab:bridge:friend-1","display":"小明","module":"bridge","instance":"invites:g1","function":"测试群","relation":"与我的关系","feel":"亲切","events":["一起聊猫"]}]}`
	cases := []struct {
		name       string
		smallModel string
		mainModel  string
		wantModel  string
		wantCalls  int32
	}{
		{name: "explicit brain model wins", smallModel: "brain-branch-model", mainModel: "agent-main-model", wantModel: "brain-branch-model", wantCalls: 1},
		{name: "empty brain model falls back to main model", smallModel: "", mainModel: "agent-main-model", wantModel: "agent-main-model", wantCalls: 1},
		{name: "no model configured does not call", smallModel: "", mainModel: "", wantCalls: 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var mu sync.Mutex
			var calls int32
			var gotModel, gotAuth string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				atomic.AddInt32(&calls, 1)
				var body struct {
					Model string `json:"model"`
				}
				_ = json.NewDecoder(r.Body).Decode(&body)
				mu.Lock()
				gotModel = body.Model
				gotAuth = r.Header.Get("Authorization")
				mu.Unlock()
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{"choices": []map[string]any{{"message": map[string]any{"content": content}}}})
			}))
			defer srv.Close()
			k, st, slug := observerKernel(t)
			if _, err := st.UpsertRelationSlice(slug, objectID, "小明", "third", RelationSlice{
				Module: "bridge", Instance: "invites:g1", Function: "测试群",
				ObjectID: "friend-1", ObjectDisplay: "小明", FirstSeenAt: "2026-12-25T10:00:00+08:00",
			}); err != nil {
				t.Fatal(err)
			}
			cfg := KernelConfig{APIKey: "user-single-key", BaseURL: srv.URL, Model: tc.mainModel, SmallModel: tc.smallModel}
			now := time.Now()
			for i := 0; i < relationObserveBatch; i++ {
				k.observeModuleRelationTurn(context.Background(), cfg, "bridge", "invites:g1", "测试群",
					objectID, "小明", "聊聊", "好", now.Add(time.Duration(i)*time.Second))
			}
			if got := atomic.LoadInt32(&calls); got != tc.wantCalls {
				t.Fatalf("model calls=%d want %d", got, tc.wantCalls)
			}
			if tc.wantCalls == 0 {
				card, _, _ := st.RelationCard(slug, objectID)
				if card.Relation != "" || card.Feel != "" || len(card.Events) != 0 {
					t.Fatalf("no model configured should leave brief empty: %+v", card)
				}
				return
			}
			mu.Lock()
			model, auth := gotModel, gotAuth
			mu.Unlock()
			if model != tc.wantModel {
				t.Fatalf("relation branch model=%q want %q", model, tc.wantModel)
			}
			if auth != "Bearer user-single-key" {
				t.Fatalf("relation branch must use the one user key, got %q", auth)
			}
			card, _, _ := st.RelationCard(slug, objectID)
			if card.Relation != "与我的关系" || card.Feel != "亲切" || len(card.Events) != 1 || card.Events[0] != "一起聊猫" {
				t.Fatalf("brief not written: %+v", card)
			}
		})
	}
}

func TestRelationObserverKeepsDiaryButDoesNotWriteUserCard(t *testing.T) {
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
	if err != nil || len(cards) != 0 {
		t.Fatalf("用户不应再写关系卡：%#v %v", cards, err)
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
