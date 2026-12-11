package main

import (
	"strings"
	"testing"
	"time"
)

// 场景只追加、不合并同名；同名改回也是新的一段。
func TestSceneSetAppendsSegments(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	if err := st.save([]Agent{{Slug: "a1", Name: "小兰", Created: "2026-12-01T10:00:00+08:00"}}); err != nil {
		t.Fatal(err)
	}
	// 没有 scene.json 时默认 BAB。
	if got := st.Scene("a1").Current; got != sceneDefault {
		t.Fatalf("默认场景 = %q，想要 %q", got, sceneDefault)
	}
	if _, err := st.SetScene("a1", "家"); err != nil {
		t.Fatal(err)
	}
	s := st.Scene("a1")
	if s.Current != "家" || len(s.Segments) != 2 {
		t.Fatalf("第一次改场景后 current=%q segments=%d", s.Current, len(s.Segments))
	}
	if s.Segments[0].Name != sceneDefault || s.Segments[0].StartedAt != "2026-12-01T10:00:00+08:00" {
		t.Fatalf("旧段应回填创建时刻：%+v", s.Segments[0])
	}
	// 同名 = 不改。
	if _, err := st.SetScene("a1", "家"); err != nil {
		t.Fatal(err)
	}
	if got := len(st.Scene("a1").Segments); got != 2 {
		t.Fatalf("同名改场景不该加段，实际 %d", got)
	}
	// 改回 BAB 也算新的一段。
	if _, err := st.SetScene("a1", sceneDefault); err != nil {
		t.Fatal(err)
	}
	if got := len(st.Scene("a1").Segments); got != 3 {
		t.Fatalf("改回 BAB 应加一段，实际 %d", got)
	}
}

// 空名字被拒绝，且不动文件。
func TestSceneRejectsEmpty(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	if _, err := st.SetScene("missing", "  "); err == nil {
		t.Fatal("空场景名应报错")
	}
}

// 日摘要头：跨天沿用带“（延续）”，当天多段按顺序连起来。
func TestSceneDayHeader(t *testing.T) {
	loc := time.Local
	day := time.Date(2026, 12, 10, 12, 0, 0, 0, loc)
	st := SceneState{Current: "家", Segments: []SceneSegment{
		{Name: "BAB", StartedAt: "2026-12-08T09:00:00+08:00"},
		{Name: "家", StartedAt: "2026-12-10T09:00:00+08:00"},
		{Name: "学校", StartedAt: "2026-12-11T09:00:00+08:00"},
	}}
	if got, want := st.DaySceneHeader(day), "当天场景：BAB（延续） → 家"; got != want {
		t.Fatalf("当天场景头 = %q，想要 %q", got, want)
	}
	// 当天从 BAB 开始，上午换家，下午换学校。
	st2 := SceneState{Current: "学校", Segments: []SceneSegment{
		{Name: sceneDefault, StartedAt: "2026-12-01T09:00:00+08:00"},
		{Name: "家", StartedAt: "2026-12-10T09:00:00+08:00"},
		{Name: "学校", StartedAt: "2026-12-10T15:00:00+08:00"},
	}}
	if got, want := st2.DaySceneHeader(day), "当天场景：BAB（延续） → 家 → 学校"; got != want {
		t.Fatalf("多段场景头 = %q，想要 %q", got, want)
	}
	// 没有历史段时不加头。
	if got := (SceneState{Current: sceneDefault}).DaySceneHeader(day); got != "" {
		t.Fatalf("没有段不该有头：%q", got)
	}
}

// 提示词层只在非 BAB 时出现。
func TestScenePromptLayer(t *testing.T) {
	now := time.Now()
	bab := Agent{Name: "小兰", Scene: sceneDefault}
	if p := BuildPromptWithMemoryLayers(bab, "我是小兰。", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, now); containsLayer(p, "scene") {
		t.Fatal("BAB 不该有场景层")
	}
	home := Agent{Name: "小兰", Scene: "家"}
	p := BuildPromptWithMemoryLayers(home, "我是小兰。", "", "", "", "", "", nil, "", "", "", time.Time{}, nil, now)
	if !containsLayer(p, "scene") {
		t.Fatal("自定义场景应有场景层")
	}
	if !hasLayerText(p, "scene", "你所在的场景叫「家」。") {
		t.Fatalf("场景层文案不对：%+v", p.Layers)
	}
	if got := p.Layers[len(p.Layers)-1]; got.ID == "scene" {
		t.Fatal("场景层不该排在最后")
	}
}

func hasLayerText(p Prompt, id, want string) bool {
	for _, l := range p.Layers {
		if l.ID == id && strings.Contains(l.Body, want) {
			return true
		}
	}
	return false
}

func containsLayer(p Prompt, id string) bool {
	for _, l := range p.Layers {
		if l.ID == id {
			return true
		}
	}
	return false
}
