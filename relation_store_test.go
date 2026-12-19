package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newRelationStore(t *testing.T) *Store {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	return st
}

func TestRelationCardUpsertMergeAndLock(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-rel"

	card, err := st.UpsertRelationCard(slug, RelationCard{
		ID:       "agent:xiaolan",
		Display:  "小蓝",
		Kind:     "agent",
		Relation: "是我的搭档",
		Facts:    []RelationFact{{Key: "喜欢夜跑", Source: "hub:1"}},
	})
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}
	if card.Revision != 1 || len(card.Facts) != 1 {
		t.Fatalf("首卡不对：%+v", card)
	}

	// 同事实同来源去重；新事实追加；relation 可改。
	card, err = st.UpsertRelationCard(slug, RelationCard{
		ID:       "agent:xiaolan",
		Display:  "小蓝",
		Kind:     "agent",
		Relation: "是我的搭档",
		Facts: []RelationFact{
			{Key: "喜欢夜跑", Source: "hub:1"},
			{Key: "怕打雷", Source: "hub:2"},
		},
	})
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	if card.Revision != 2 || len(card.Facts) != 2 {
		t.Fatalf("合并后事实/版本不对：%+v", card)
	}

	// 锁卡：先以当前关系上锁，之后 relation 改动被忽略，facts 仍可追加。
	card, err = st.UpsertRelationCard(slug, RelationCard{
		ID:       "agent:xiaolan",
		Display:  "小蓝",
		Kind:     "agent",
		Relation: "是我的搭档",
		Locked:   true,
	})
	if err != nil {
		t.Fatalf("lock: %v", err)
	}
	card, err = st.UpsertRelationCard(slug, RelationCard{
		ID:       "agent:xiaolan",
		Display:  "小蓝",
		Kind:     "agent",
		Relation: "是我讨厌的人",
		Facts:    []RelationFact{{Key: "搬到隔壁", Source: "hub:3"}},
	})
	if err != nil {
		t.Fatalf("locked merge: %v", err)
	}
	if card.Relation != "是我的搭档" {
		t.Fatalf("锁卡竟被改 relation：%q", card.Relation)
	}
	if len(card.Facts) != 3 || card.Revision != 4 {
		t.Fatalf("锁卡应只追加 facts：%+v", card)
	}

	// 重新加载：落盘可读。
	cards, err := st.RelationCards(slug)
	if err != nil || len(cards) != 1 || cards[0].ID != "agent:xiaolan" {
		t.Fatalf("reload: %v %+v", err, cards)
	}
}

func TestRelationCardValidation(t *testing.T) {
	st := newRelationStore(t)
	cases := []RelationCard{
		{ID: "xiaolan", Display: "小蓝", Kind: "agent"},
		{ID: "agent:", Display: "小蓝", Kind: "agent"},
		{ID: "agent:xiaolan", Display: "", Kind: "agent"},
	}
	for _, c := range cases {
		if _, err := st.UpsertRelationCard("a", c); err == nil {
			t.Fatalf("应拒绝非法卡：%+v", c)
		}
	}
}

func TestRelationCardScopedPerAgent(t *testing.T) {
	st := newRelationStore(t)
	if _, err := st.UpsertRelationCard("agent-a", RelationCard{ID: "third:路人", Display: "路人", Kind: "third"}); err != nil {
		t.Fatalf("a upsert: %v", err)
	}
	cards, err := st.RelationCards("agent-b")
	if err != nil || len(cards) != 0 {
		t.Fatalf("b 不应看到 a 的卡：%v %+v", err, cards)
	}
}

func TestDiaryAppendListAndValidation(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-diary"
	day := time.Date(2026, 12, 13, 10, 0, 0, 0, time.Local)

	if _, err := st.AppendDiary(slug, DiaryEntry{Text: "今天一起修了门控", Importance: 3, At: day.Format(time.RFC3339)}); err != nil {
		t.Fatalf("append1: %v", err)
	}
	if _, err := st.AppendDiary(slug, DiaryEntry{Text: "傍晚散步", Importance: 4, At: day.Add(2 * time.Hour).Format(time.RFC3339)}); err != nil {
		t.Fatalf("append2: %v", err)
	}
	list, err := st.DiaryEntries(slug, day)
	if err != nil || len(list) != 2 {
		t.Fatalf("list: %v %+v", err, list)
	}
	if list[0].Text != "今天一起修了门控" || list[1].Text != "傍晚散步" {
		t.Fatalf("日记顺序不对：%+v", list)
	}

	// 低重要性、超长、坏时间都拒绝。
	if _, err := st.AppendDiary(slug, DiaryEntry{Text: "琐事", Importance: 2, At: day.Format(time.RFC3339)}); err == nil {
		t.Fatal("importance=2 应拒绝")
	}
	if _, err := st.AppendDiary(slug, DiaryEntry{Text: strings.Repeat("字", 201), Importance: 3, At: day.Format(time.RFC3339)}); err == nil {
		t.Fatal("超长正文应拒绝")
	}
	if _, err := st.AppendDiary(slug, DiaryEntry{Text: "x", Importance: 3, At: "not-a-time"}); err == nil {
		t.Fatal("坏时间应拒绝")
	}

	raw, err := os.ReadFile(st.diaryPath(slug, day))
	if err != nil || !strings.Contains(string(raw), "今天一起修了门控") {
		t.Fatalf("日记文件不对：%v %s", err, raw)
	}
	if _, err := os.Stat(filepath.Join(st.AgentDir(slug), "entity", "notes")); err != nil {
		t.Fatalf("日记目录未建：%v", err)
	}
}
