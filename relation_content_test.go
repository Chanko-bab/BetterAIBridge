package main

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestRelationObjectContentIsOneBriefWithObjectAliases(t *testing.T) {
	card := RelationCard{
		ID: "agent:b", Display: "库容", Kind: "agent",
		Relation: "与我的关系", Feel: "放松",
		Events: []string{"一起在冬夜聊天", "互道晚安"},
		Facts:  []RelationFact{{Key: "喜欢", Value: "咖啡"}},
		Slices: []RelationSlice{
			{
				Module: "minichat", Instance: "chat:fixed", Function: "MiniChat",
				ObjectID: "b", ObjectDisplay: "库容",
				FirstSeenAt: "2026-12-20T09:00:00+08:00", LastSeenAt: "2026-12-26T00:24:00+08:00",
			},
			{
				Module: "QQ", Instance: "群聊:g1", Function: "群聊:g1",
				ObjectID: "member:123", ObjectDisplay: "阿库",
				FirstSeenAt: "2026-12-22T12:00:00+08:00", LastSeenAt: "2026-12-22T12:00:00+08:00",
			},
		},
	}
	got := relationObjectContent(card)
	want := strings.Join([]string{
		"对象：库容",
		"结识于 2026-12-20，来自 [minichat][MiniChat]",
		"与 [QQ][群聊:g1] 下的「阿库」是同一个",
		"与关系是：与我的关系",
		"对其的感觉是：放松",
		"有关的事件有：一起在冬夜聊天；互道晚安",
	}, "\n")
	if got != want {
		t.Fatalf("content mismatch:\n got: %q\nwant: %q", got, want)
	}
	// 不是“与位置是同一个人”；不是按位置重复摘要；不带 facts/聊天原文。
	for _, unwanted := range []string{"与 [QQ][群聊:g1] 是同一个人", "喜欢", "咖啡", "最近一次", "知道的", "我对"} {
		if strings.Contains(got, unwanted) {
			t.Fatalf("content must not contain %q:\n%s", unwanted, got)
		}
	}
	if strings.Count(got, "与关系是：") != 1 || strings.Count(got, "有关的事件有：") != 1 {
		t.Fatalf("one object must have exactly one brief summary:\n%s", got)
	}
}

func TestRelationObjectContentDefaultsWhenBriefMissing(t *testing.T) {
	card := RelationCard{
		ID: "agent:b", Display: "库容", Kind: "agent",
		Slices: []RelationSlice{{
			Module: "minichat", Instance: "chat:fixed", Function: "MiniChat",
			ObjectDisplay: "库容", FirstSeenAt: "2026-12-26T00:00:00+08:00",
		}},
	}
	got := relationObjectContent(card)
	for _, want := range []string{
		"对象：库容", "结识于 2026-12-26，来自 [minichat][MiniChat]",
		"与关系是：不认识或还不熟", "对其的感觉是：暂无", "有关的事件有：暂无",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("defaults missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "下的") {
		t.Fatalf("single origin should not emit alias line:\n%s", got)
	}
}

func TestRelationAliasFallsBackToCardDisplayWhenLocalNameMissing(t *testing.T) {
	card := RelationCard{
		ID: "agent:b", Display: "库容", Kind: "agent",
		Slices: []RelationSlice{
			{Module: "minichat", Instance: "chat:fixed", Function: "MiniChat", FirstSeenAt: "2026-12-20T00:00:00+08:00"},
			{Module: "QQ", Instance: "群聊:g1", Function: "群聊:g1", FirstSeenAt: "2026-12-22T00:00:00+08:00"},
		},
	}
	got := relationObjectContent(card)
	if !strings.Contains(got, "与 [QQ][群聊:g1] 下的「库容」是同一个") {
		t.Fatalf("alias should fall back to card display:\n%s", got)
	}
}

func TestRelationBriefLimitsAndOverwrite(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	slug := "agent-brief-test"
	id := "agent:other"
	if _, err := st.UpsertRelationSlice(slug, id, "库容", "agent", RelationSlice{
		Module: "minichat", Instance: "chat:fixed", Function: "MiniChat",
		ObjectDisplay: "库容", FirstSeenAt: "2026-12-20T00:00:00+08:00",
	}); err != nil {
		t.Fatal(err)
	}
	card, err := st.UpdateRelationBrief(slug, id, "库容", "agent",
		strings.Repeat("关", 100), strings.Repeat("感", 30),
		[]string{strings.Repeat("事", 70), strings.Repeat("情", 70), "第三件"})
	if err != nil {
		t.Fatal(err)
	}
	if n := utf8.RuneCountInString(card.Feel); n > relationFeelLimit {
		t.Fatalf("feel over limit: %d %q", n, card.Feel)
	}
	if len(card.Events) == 0 || len(card.Events) > relationEventSummaryMax {
		t.Fatalf("events count invalid: %d %v", len(card.Events), card.Events)
	}
	if n := utf8.RuneCountInString(strings.Join(card.Events, "；")); n > relationEventSummaryLimit {
		t.Fatalf("events summary over limit: %d %q", n, card.Events)
	}
	if strings.Contains(strings.Join(card.Events, "；"), "第三件") {
		t.Fatalf("third event should be dropped: %v", card.Events)
	}
	// 覆盖更新：新的感觉/事件替换旧的，不追加历史。
	oldEvents := append([]string(nil), card.Events...)
	card, err = st.UpdateRelationBrief(slug, id, "库容", "agent", "与用户的关系", "安心", []string{"今天一起喝茶"})
	if err != nil {
		t.Fatal(err)
	}
	if card.Relation != "与用户的关系" || card.Feel != "安心" || len(card.Events) != 1 || card.Events[0] != "今天一起喝茶" {
		t.Fatalf("brief should overwrite, not append: %+v", card)
	}
	for _, old := range oldEvents {
		if strings.Contains(strings.Join(card.Events, "；"), old) {
			t.Fatalf("old events leaked after overwrite: %v", card.Events)
		}
	}
	content := relationObjectContent(card)
	for _, want := range []string{"与关系是：与用户的关系", "对其的感觉是：安心", "有关的事件有：今天一起喝茶"} {
		if !strings.Contains(content, want) {
			t.Fatalf("content missing %q:\n%s", want, content)
		}
	}
	if _, exists, _ := st.RelationCard(slug, "user:owner"); exists {
		t.Fatal("user must not be a relation object")
	}
}
