package main

import (
	"testing"
	"time"
)

func testLayers(t *testing.T) *MemLayers {
	t.Helper()
	return NewMemLayers(t.TempDir())
}

func TestSplitMineBlobKeepsQuotedSeparators(t *testing.T) {
	blob := "18:51 阿辰：他说『先这样；再说』；18:52 小兰：好"
	frags := splitMineBlob(blob)
	if len(frags) != 2 {
		t.Fatalf("got %d: %#v", len(frags), frags)
	}
	if frags[0] != "18:51 阿辰：他说『先这样；再说』" {
		t.Fatalf("quote lost: %q", frags[0])
	}
}

func TestSplitMineEntryBasics(t *testing.T) {
	now := time.Date(2026, 12, 4, 18, 0, 0, 0, time.Local)
	e := MineEntry{
		ID: "m-1", Date: "2026年11月20日", Importance: 3,
		Text: "18:51 阿辰：今天去看了海；18:52 小兰：嗯。；19:10 阿辰：回来的路上一直在想那句话",
	}
	derived, ok := SplitMineEntry(e, now)
	if !ok {
		t.Fatal("should split")
	}
	if len(derived) != 2 {
		t.Fatalf("noise not dropped: %#v", derived)
	}
	if derived[0].ID != "m-1#0" || derived[1].ID != "m-1#1" {
		t.Fatalf("ids: %s %s", derived[0].ID, derived[1].ID)
	}
	if derived[0].Parent != "m-1" || derived[0].Splitter != mineSplitVersion {
		t.Fatalf("parent/splitter: %#v", derived[0])
	}
	if derived[0].Text != "阿辰：今天去看了海" {
		t.Fatalf("prefix: %q", derived[0].Text)
	}
	if derived[0].At == "" || derived[0].At[:10] != "2026-11-20" {
		t.Fatalf("at: %q", derived[0].At)
	}
}

func TestSplitMineEntryCap(t *testing.T) {
	now := time.Now()
	var text string
	for i := 0; i < 20; i++ {
		if i > 0 {
			text += "；"
		}
		text += "10:0" + string(rune('0'+i%10)) + " 阿辰：第" + string(rune('A'+i)) + "件事发生了"
	}
	e := MineEntry{ID: "m-cap", Text: text}
	derived, ok := SplitMineEntry(e, now)
	if !ok {
		t.Fatal("should split")
	}
	if len(derived) != mineSplitPerBlock {
		t.Fatalf("cap: %d", len(derived))
	}
	if len([]rune(derived[len(derived)-1].Text)) > 140 {
		t.Fatalf("merged tail too long: %d", len([]rune(derived[len(derived)-1].Text)))
	}
}

func TestSplitBackfillIdempotent(t *testing.T) {
	m := testLayers(t)
	now := time.Now()
	blob := MineEntry{
		ID: "m-old", Date: "2026年11月20日", Importance: 2,
		Text: "18:51 阿辰：今天去看了海；19:10 阿辰：回来的路上一直在想那句话；20:00 小兰：晚安",
	}
	if err := m.MineAppend([]MineEntry{blob}, now); err != nil {
		t.Fatal(err)
	}
	n, err := m.SplitMineBackfill(now, 200)
	if err != nil || n != 1 {
		t.Fatalf("first backfill n=%d err=%v", n, err)
	}
	n2, err := m.SplitMineBackfill(now, 200)
	if err != nil || n2 != 0 {
		t.Fatalf("second backfill should be no-op, n=%d err=%v", n2, err)
	}
	all, _ := m.MineAll()
	visible := mineVisible(all)
	if len(visible) != 2 {
		t.Fatalf("visible=%d", len(visible))
	}
	for _, e := range visible {
		if e.Superseded {
			t.Fatal("tombstone leaked into visible")
		}
	}
}

func TestMineSearchPerDayLimit(t *testing.T) {
	m := testLayers(t)
	now := time.Now()
	var entries []MineEntry
	for i := 0; i < 4; i++ {
		entries = append(entries, MineEntry{
			ID: "m-d" + string(rune('a'+i)), Date: "2026年11月20日",
			Importance: 3,
			Text:       "阿辰：海边那天说了很多话" + string(rune('一'+i)),
		})
	}
	if err := m.MineAppend(entries, now); err != nil {
		t.Fatal(err)
	}
	block, hits := m.MineSearch("海边", now)
	if len(hits) > 2 {
		t.Fatalf("same-day limit: %d", len(hits))
	}
	if block == "" {
		t.Fatal("empty block")
	}
}
