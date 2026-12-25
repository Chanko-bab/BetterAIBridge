package main

import (
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestRelationLayerBuildsAndClamps(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	slug := "agent-1"
	card := RelationCard{
		ID:       "third:pbab:demo:friend",
		Display:  "库容",
		Kind:     "third",
		Relation: strings.Repeat("主", 40),
		Feel:     "亲近",
		Facts: []RelationFact{
			{Key: "喜欢", Value: strings.Repeat("咖啡", 30), Source: "hub"},
			{Key: "作息", Value: "夜猫子", Source: "hub"},
		},
		LastSeenAt: "2026-12-13T05:00:00+08:00",
	}
	if _, err := st.UpsertRelationCard(slug, card); err != nil {
		t.Fatalf("upsert: %v", err)
	}
	layer := st.RelationLayer(slug, "third:pbab:demo:friend", "库容")
	if layer == "" {
		t.Fatal("layer empty")
	}
	if n := utf8.RuneCountInString(layer); n > relationLayerBudgetRunes {
		t.Fatalf("layer too long: %d", n)
	}
	for _, want := range []string{"库容", "关系：", "感觉：", "喜欢：", "2026-12-13"} {
		if !strings.Contains(layer, want) {
			t.Fatalf("missing %q in %q", want, layer)
		}
	}

	if got := objectBlock(layer); !strings.HasPrefix(got, "# 我和这个对象") {
		t.Fatalf("objectBlock header: %q", got)
	}
	if got := objectBlock("  "); got != "" {
		t.Fatalf("empty objectBlock should drop layer: %q", got)
	}
	// 用户不是关系网对象：不再通过关系卡生成 user:owner 对象层。
	if _, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user", Relation: "主人",
	}); err != nil {
		t.Fatal(err)
	}
	if got := st.RelationLayer(slug, "user:owner", "库容"); got != "" {
		t.Fatalf("user object layer must be retired, got %q", got)
	}
}

func TestRelationLayerEmptyWhenNoCard(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	if got := st.RelationLayer("agent-1", "group:demo", ""); got != "" {
		t.Fatalf("missing card should be empty, got %q", got)
	}
	if got := st.RelationLayer("agent-1", "  ", ""); got != "" {
		t.Fatalf("blank id should be empty, got %q", got)
	}
}

func TestBuildPromptWithObjectInjectsOnlyWhenPresent(t *testing.T) {
	a := Agent{Name: "小兰", Slug: "agent-1"}
	now := time.Date(2026, 12, 13, 5, 0, 0, 0, time.Local)

	with := BuildPromptWithObject(a, "我是小兰。", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, "", "我对「库容」的印象\n- 关系：主人", now)
	if !containsLayer(with, "object") {
		t.Fatalf("object layer missing: %v", with.LayerIDs())
	}
	if !strings.Contains(with.System, "我和这个对象") {
		t.Fatalf("object body missing: %q", with.System)
	}

	without := BuildPromptWithObject(a, "我是小兰。", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, "", "", now)
	if containsLayer(without, "object") {
		t.Fatalf("empty object should drop layer: %v", without.LayerIDs())
	}
}
