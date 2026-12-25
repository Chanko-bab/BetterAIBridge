package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// 红线：模组网关没有 relation/notes 路由，任何模组都读不到这两样本机记忆。
func TestGatewayHasNoRelationOrNotesRoutes(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	mux := st.gatewayMux()
	paths := []string{
		"/v1/relation", "/v1/relation/user:owner", "/v1/notes", "/v1/notes/diary-2026-12-13",
	}
	for _, path := range paths {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}"))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound && rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s should not be routed, got %d", path, rec.Code)
		}
	}
}

func TestAppServiceRelationAndDiaryReadOnly(t *testing.T) {
	now := time.Now()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpsertRelationCard(a.Slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user", Relation: "主人",
		LastSeenAt: "2026-12-13T05:00:00+08:00",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpsertRelationCard(a.Slug, RelationCard{
		ID: "third:pbab:demo:friend", Display: "小明", Kind: "third", Relation: "与用户的关系",
		LastSeenAt: "2026-12-13T05:00:00+08:00",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AppendDiary(a.Slug, DiaryEntry{
		At: now.Format(time.RFC3339), Text: "今天她来得很早。", Importance: 4,
	}); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, slug: a.Slug}

	cards, err := svc.RelationCards()
	if err != nil || len(cards) != 1 || cards[0].ID != "third:pbab:demo:friend" || cards[0].Display != "小明" {
		t.Fatalf("RelationCards: %#v %v", cards, err)
	}
	// 旧卡没有 slices：只读接口也要按旧数据派生出「旧数据」位置片，页面/查询才能显示。
	if len(cards[0].Slices) != 1 || cards[0].Slices[0].PositionLabel() != "[旧数据]" {
		t.Fatalf("legacy card should expose derived slice: %#v", cards[0].Slices)
	}
	if cards[0].Content == "" || !strings.Contains(cards[0].Content, "对象：小明") || !strings.Contains(cards[0].Content, "与关系是：与用户的关系") {
		t.Fatalf("API should expose the same canonical relation content: %q", cards[0].Content)
	}
	days, err := svc.DiaryDays(7)
	if err != nil || len(days) != 1 || days[0] != now.Format("2006-01-02") {
		t.Fatalf("DiaryDays: %#v %v", days, err)
	}
	entries, err := svc.DiaryEntries(days[0])
	if err != nil || len(entries) != 1 || entries[0].Text != "今天她来得很早。" {
		t.Fatalf("DiaryEntries: %#v %v", entries, err)
	}
	if got, err := svc.DiaryEntries("不是日期"); err != nil || len(got) != 0 {
		t.Fatalf("bad day should be empty: %#v %v", got, err)
	}
}
