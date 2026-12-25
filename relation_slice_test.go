package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 位置片：对象 × [模组][功能] 一片；本地 [对话] 落在 [BAB][对话]；旧卡按 Origin 派生。
func TestRelationSliceUpsertMergeAndReload(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-slice"
	at1 := "2026-12-23T10:00:00+08:00"
	at2 := "2026-12-23T11:00:00+08:00"

	card, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user",
		Slices: []RelationSlice{{
			Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
			Relation: "主人", Feel: "亲近",
			Facts:      []RelationFact{{Key: "喜欢", Value: "咖啡", Source: "hub:1"}},
			LastSeenAt: at1,
		}},
	})
	if err != nil {
		t.Fatalf("upsert new slice card: %v", err)
	}
	if len(card.Slices) != 1 || card.Slices[0].PositionLabel() != "[BAB][对话]" {
		t.Fatalf("local slice not created: %+v", card.Slices)
	}
	// 旧字段兼容：只给位置片时，卡片级字段由本地片补齐。
	if card.Relation != "主人" || card.Feel != "亲近" || len(card.Facts) != 1 || card.Revision != 1 {
		t.Fatalf("legacy fields not filled from slice: %+v", card)
	}

	// 同位置片：facts 去重追加、relation 更新、lastSeen 取较晚；旧片不丢。
	card, err = st.UpsertRelationCard(slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user",
		Slices: []RelationSlice{{
			Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
			Relation: "我的主人", Feel: "亲近",
			Facts: []RelationFact{
				{Key: "喜欢", Value: "咖啡", Source: "hub:1"},
				{Key: "作息", Value: "夜猫子", Source: "hub:2"},
			},
			LastSeenAt: at2,
		}},
	})
	if err != nil {
		t.Fatalf("merge slice: %v", err)
	}
	if len(card.Slices) != 1 {
		t.Fatalf("same position should merge into one slice: %+v", card.Slices)
	}
	sl := card.Slices[0]
	if sl.Relation != "我的主人" || len(sl.Facts) != 2 || sl.LastSeenAt != at2 || sl.Revision != 2 {
		t.Fatalf("slice merge wrong: %+v", sl)
	}
	if card.Revision != 2 || len(card.Facts) != 2 || card.Relation != "我的主人" {
		t.Fatalf("legacy merge wrong: %+v", card)
	}

	cards, err := st.RelationCards(slug)
	if err != nil || len(cards) != 1 {
		t.Fatalf("reload: %v %+v", err, cards)
	}
	if len(cards[0].Slices) != 1 || cards[0].Slices[0].Relation != "我的主人" || len(cards[0].Slices[0].Facts) != 2 {
		t.Fatalf("slices not persisted: %+v", cards[0])
	}
}

func TestRelationLegacyCardDerivesSlicesFromOrigin(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-legacy-origin"
	path := st.relationPath(slug)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	raw := `{"version":1,"objects":[{"id":"user:owner","display":"库容","kind":"user","origin":[{"module":"QQ","instance":"群聊:g1"},{"module":"pbab-http-demo","instance":"msg:demo-1"}],"relation":"主人","feel":"亲近","facts":[{"k":"喜欢","v":"咖啡","at":"2026-12-13T05:00:00+08:00","source":"hub"}],"lastSeenAt":"2026-12-13T05:00:00+08:00","updatedAt":"2026-12-13T05:00:00+08:00","locked":false,"revision":1}]}`
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	cards, err := st.RelationCards(slug)
	if err != nil || len(cards) != 1 {
		t.Fatalf("read legacy: %v %+v", err, cards)
	}
	c := cards[0]
	if len(c.Slices) != 2 {
		t.Fatalf("want 2 slices derived from origin, got %+v", c.Slices)
	}
	labels := map[string]bool{}
	for _, s := range c.Slices {
		labels[s.PositionLabel()] = true
		if s.Relation != "主人" || s.Feel != "亲近" || len(s.Facts) != 1 || s.LastSeenAt != "2026-12-13T05:00:00+08:00" {
			t.Fatalf("legacy content lost in slice: %+v", s)
		}
	}
	if !labels["[QQ][群聊:g1]"] || !labels["[pbab-http-demo][msg:demo-1]"] {
		t.Fatalf("origin positions lost: %+v", labels)
	}
	if c.Relation != "主人" || len(c.Facts) != 1 {
		t.Fatalf("legacy card fields changed on read: %+v", c)
	}
}

func TestRelationLegacySeedOriginFallsBackToLegacySlice(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-legacy-seed"
	path := st.relationPath(slug)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	// 12-13 的 seed_relation.py 写过 {source,hubId} 形状；读时不能丢内容，也不能编造位置。
	raw := `{"version":1,"objects":[{"id":"user:owner","display":"库容","kind":"user","origin":[{"source":"hub","hubId":"20261213T050000-1"}],"relation":"主人","feel":"亲近，想多待一会儿","facts":[{"k":"喜欢","v":"咖啡，尤其是冰美式","at":"2026-12-13T05:51:14+08:00","source":"hub"}],"lastSeenAt":"2026-12-13T05:51:14+08:00","updatedAt":"2026-12-13T05:51:14+08:00","locked":false,"revision":1}]}`
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	cards, err := st.RelationCards(slug)
	if err != nil || len(cards) != 1 || len(cards[0].Slices) != 1 {
		t.Fatalf("legacy seed: %v %+v", err, cards)
	}
	sl := cards[0].Slices[0]
	if sl.PositionLabel() != "[旧数据]" {
		t.Fatalf("legacy slice label = %q", sl.PositionLabel())
	}
	if sl.Relation != "主人" || len(sl.Facts) != 1 || sl.Facts[0].Value != "咖啡，尤其是冰美式" {
		t.Fatalf("legacy seed content lost: %+v", sl)
	}
}

func TestRelationLegacyLocalOriginMergesWithLocalSlice(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-legacy-local"
	path := st.relationPath(slug)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	raw := `{"version":1,"objects":[{"id":"user:owner","display":"库容","kind":"user","origin":[{"module":"BAB","instance":"对话"}],"relation":"主人","facts":[{"k":"喜欢","v":"咖啡","source":"hub"}],"lastSeenAt":"2026-12-13T05:00:00+08:00","updatedAt":"2026-12-13T05:00:00+08:00","revision":1}]}`
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	card, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user",
		Slices: []RelationSlice{{
			Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
			Relation: "我的主人", Facts: []RelationFact{{Key: "作息", Value: "夜猫子", Source: "hub:2"}},
			LastSeenAt: "2026-12-23T10:00:00+08:00",
		}},
	})
	if err != nil {
		t.Fatalf("merge legacy local: %v", err)
	}
	if len(card.Slices) != 1 {
		t.Fatalf("legacy BAB+对话 origin should map to the local slice, got %+v", card.Slices)
	}
	sl := card.Slices[0]
	if sl.PositionLabel() != "[BAB][对话]" || sl.Relation != "我的主人" || len(sl.Facts) != 2 {
		t.Fatalf("legacy local slice merge wrong: %+v", sl)
	}
}

func TestRelationObserverDoesNotWriteUserOrThirdCards(t *testing.T) {
	// 本地观察器只保留日记等非关系网产出；用户不再是关系网对象，third 也不由本地对话写。
	content := `{"cards":[{"id":"user:owner","display":"库容","relation":"主人","feel":"亲近","facts":[{"k":"喜欢","v":"咖啡"}]},{"id":"third:路人","display":"路人","relation":"路人"}],"diary":{"title":"咖啡","text":"她今天想喝咖啡。","importance":4}}`
	srv, _ := fakeRelationServer(t, content)
	k, st, slug := observerKernel(t)
	cfg := KernelConfig{APIKey: "k", BaseURL: srv.URL, Model: "m", SmallModel: "small"}
	now := time.Now()
	for i := 0; i < relationObserveBatch; i++ {
		k.observeRelationTurn(context.Background(), cfg, fmt.Sprintf("今天想喝咖啡 %d", i), "好，一起去。", now.Add(time.Duration(i)*time.Second))
	}
	cards, err := st.RelationCards(slug)
	if err != nil || len(cards) != 0 {
		t.Fatalf("local observer must not write relation cards, got %+v (%v)", cards, err)
	}
	entries, err := st.DiaryEntries(slug, now)
	if err != nil || len(entries) != 1 || entries[0].Text != "她今天想喝咖啡。" {
		t.Fatalf("diary should still be written: %+v (%v)", entries, err)
	}
}

func TestRelationLayerUsesLocalSliceAndKeepsOtherObjects(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-layer-slice"
	if _, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user",
		Slices: []RelationSlice{
			{
				Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
				Relation: "我的主人", Feel: "亲近",
				Facts:      []RelationFact{{Key: "喜欢", Value: "咖啡", Source: "local"}},
				LastSeenAt: "2026-12-23T10:00:00+08:00",
			},
			{
				Module: "QQ", Instance: "群聊:g1", Function: "群聊:g1",
				Relation: "群里的熟人", Feel: "放松",
				Facts:      []RelationFact{{Key: "群昵称", Value: "阿库", Source: "qq"}},
				LastSeenAt: "2026-12-22T10:00:00+08:00",
			},
		},
	}); err != nil {
		t.Fatal(err)
	}
	// 用户不再是关系网对象：RelationLayer 不再为 user:owner 生成对象层。
	if layer := st.RelationLayer(slug, "user:owner", "库容"); layer != "" {
		t.Fatalf("user relation layer must be retired: %q", layer)
	}

	// 其他对象（他人/模组层）仍用卡片级字段，不因位置片改造丢内容。
	if _, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "third:小明", Display: "小明", Kind: "third",
		Relation: "同学", Feel: "友好",
		Facts: []RelationFact{{Key: "同桌", Source: "hub"}},
	}); err != nil {
		t.Fatal(err)
	}
	other := st.RelationLayer(slug, "third:小明", "小明")
	for _, want := range []string{"同学", "友好", "同桌"} {
		if !strings.Contains(other, want) {
			t.Fatalf("other-object layer missing %q: %q", want, other)
		}
	}
	if strings.Contains(other, "[BAB][对话]") {
		t.Fatalf("other-object layer should keep old shape (no local label): %q", other)
	}
}

func TestQueryObjectsListsObjectsWithPositions(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-query-objects"
	if _, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "third:pbab:demo:kurong", Display: "库容", Kind: "third",
		Slices: []RelationSlice{
			{Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction, Relation: "主人", LastSeenAt: "2026-12-23T10:00:00+08:00"},
			{Module: "QQ", Instance: "群聊:g1", Function: "群聊:g1", Relation: "熟人", LastSeenAt: "2026-12-22T10:00:00+08:00"},
		},
	}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"third:qq:g1:小明", "third:qq:g1:小明2"} {
		if _, err := st.UpsertRelationCard(slug, RelationCard{
			ID: id, Display: "小明", Kind: "third",
			Slices: []RelationSlice{{Module: "QQ", Instance: "群聊:g1", Function: "群聊:g1", Relation: "同学", LastSeenAt: "2026-12-21T10:00:00+08:00"}},
		}); err != nil {
			t.Fatal(err)
		}
	}
	got, ok := st.QueryObjects(slug)
	if !ok {
		t.Fatal("QueryObjects returned not ok")
	}
	for _, want := range []string{"共 3 个", "「库容」（第三方）", "[BAB][对话]", "[QQ][群聊:g1]", "「小明」（第三方）"} {
		if !strings.Contains(got, want) {
			t.Fatalf("QueryObjects missing %q:\n%s", want, got)
		}
	}
	if strings.Count(got, "「小明」") != 2 {
		t.Fatalf("same-name objects must be listed separately:\n%s", got)
	}
}

func TestQueryRelationReturnsPositionSlices(t *testing.T) {
	st := newRelationStore(t)
	slug := "agent-query-detail"
	if _, err := st.UpsertRelationCard(slug, RelationCard{
		ID: "third:pbab:demo:kurong", Display: "库容", Kind: "third",
		Slices: []RelationSlice{
			{
				Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
				Relation: "主人", Feel: "亲近",
				Facts:      []RelationFact{{Key: "喜欢", Value: "咖啡", Source: "local"}},
				LastSeenAt: "2026-12-23T10:00:00+08:00",
			},
			{
				Module: "QQ", Instance: "群聊:g1", Function: "群聊:g1",
				Relation: "群里的熟人", Feel: "放松",
				Facts:      []RelationFact{{Key: "群昵称", Value: "阿库", Source: "qq"}},
				LastSeenAt: "2026-12-22T10:00:00+08:00",
			},
		},
	}); err != nil {
		t.Fatal(err)
	}
	got, ok := st.QueryRelation(slug, "库容")
	if !ok {
		t.Fatal("QueryRelation by display failed")
	}
	for _, want := range []string{"「库容」（第三方）", "[BAB][对话]", "[QQ][群聊:g1]", "关系：主人", "关系：群里的熟人", "喜欢：咖啡", "群昵称：阿库", "2026-12-23", "2026-12-22"} {
		if !strings.Contains(got, want) {
			t.Fatalf("QueryRelation detail missing %q:\n%s", want, got)
		}
	}
	if got, ok := st.QueryRelation(slug, "咖啡"); !ok || !strings.Contains(got, "喜欢：咖啡") {
		t.Fatalf("QueryRelation by fact still required: %q %v", got, ok)
	}
}

func TestRelationQueryNaturalTwoStep(t *testing.T) {
	k := newTestKernel(t, "库容")
	st := &Store{Root: k.dataRoot}
	if _, err := st.UpsertRelationCard(k.slug, RelationCard{
		ID: "third:pbab:demo:kurong", Display: "库容", Kind: "third",
		Slices: []RelationSlice{{
			Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
			Relation: "主人", Feel: "亲近",
			Facts:      []RelationFact{{Key: "喜欢", Value: "咖啡", Source: "local"}},
			LastSeenAt: "2026-12-23T10:00:00+08:00",
		}},
	}); err != nil {
		t.Fatal(err)
	}
	resultEvent := func(id string) *HubEvent {
		for _, e := range k.hub.Recent(100) {
			if e.ID == id {
				cp := e
				return &cp
			}
		}
		return nil
	}
	t0 := time.Now()

	// 第一步：我认识哪些人 → 列出所有对象与位置。
	res := dispatchQuery(t, k, WindowMessage{Text: "我认识哪些人"}, t0)
	ev := resultEvent(res.ResultID)
	if ev == nil || !strings.Contains(ev.Text, "我认识的对象") || !strings.Contains(ev.Text, "库容") || !strings.Contains(ev.Text, "[BAB][对话]") {
		t.Fatalf("list step wrong: %+v", ev)
	}
	if ev.QueryKind != "objects" {
		t.Fatalf("list QueryKind = %q", ev.QueryKind)
	}

	// 第二步：裸名字 / 查一下X / 我对X的了解 → 对象的位置片详情。
	for i, q := range []string{"库容", "查一下库容", "我对库容的了解"} {
		res = dispatchQuery(t, k, WindowMessage{Text: q}, t0.Add(time.Duration(i+1)*time.Minute))
		ev = resultEvent(res.ResultID)
		if ev == nil || !strings.Contains(ev.Text, "[BAB][对话]") || !strings.Contains(ev.Text, "关系：主人") || !strings.Contains(ev.Text, "喜欢：咖啡") {
			t.Fatalf("detail step %q wrong: %+v", q, ev)
		}
		if ev.QueryKind != "object" {
			t.Fatalf("detail %q QueryKind = %q", q, ev.QueryKind)
		}
	}

	// 不命中：仍走未命中，不被对象查询抢走其它查询类型。
	res = dispatchQuery(t, k, WindowMessage{Text: "不存在的人"}, t0.Add(5*time.Minute))
	if ev = resultEvent(res.ResultID); ev == nil || !strings.Contains(ev.Text, "没有查到这样的功能") {
		t.Fatalf("unknown target should still miss as before: %+v", ev)
	}
}

// 本地 [对话] 也不再从关系网拉 user:owner；用户关系只用创建时的 relationBlock/人格。
func TestLocalChatDoesNotUseUserRelationCard(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("嗯。"))
	st := &Store{Root: k.dataRoot}
	if _, err := st.UpsertRelationCard(k.slug, RelationCard{
		ID: "user:owner", Display: k.agent.UserNickname, Kind: "user",
		Slices: []RelationSlice{{
			Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
			Relation: "主人", Feel: "亲近",
			Facts:      []RelationFact{{Key: "喜欢", Value: "咖啡", Source: "local"}},
			LastSeenAt: "2026-12-23T10:00:00+08:00",
		}},
	}); err != nil {
		t.Fatal(err)
	}
	reply, err := k.Chat(context.Background(), "你好")
	if err != nil {
		t.Fatalf("chat: %v", err)
	}
	finishReplyForTest(t, k, reply)
	if cap.count() == 0 {
		t.Fatal("no model request captured")
	}
	raw := cap.rawAt(0)
	if !strings.Contains(raw, "# 我和对方") {
		t.Fatalf("local chat should keep creation-time relation layer:\n%s", raw)
	}
	for _, unwanted := range []string{"# 我和这个对象", "喜欢：咖啡"} {
		if strings.Contains(raw, unwanted) {
			t.Fatalf("local chat system must not inject user relation card %q:\n%s", unwanted, raw)
		}
	}
}

// PromptPreview 同样不从关系网拉 user:owner；仍保留创建时 relation 层。
func TestPromptPreviewDoesNotUseUserRelationCard(t *testing.T) {
	k := newTestKernel(t, "库容")
	if p := k.PromptPreview(); containsLayer(p, "object") {
		t.Fatalf("no card should mean no object layer: %v", p.LayerIDs())
	}
	st := &Store{Root: k.dataRoot}
	if _, err := st.UpsertRelationCard(k.slug, RelationCard{
		ID: "user:owner", Display: "库容", Kind: "user",
		Slices: []RelationSlice{{
			Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
			Relation: "主人", Feel: "亲近",
			Facts:      []RelationFact{{Key: "喜欢", Value: "咖啡", Source: "local"}},
			LastSeenAt: "2026-12-23T10:00:00+08:00",
		}},
	}); err != nil {
		t.Fatal(err)
	}
	p := k.PromptPreview()
	if containsLayer(p, "object") {
		t.Fatalf("preview must not inject user relation object layer: %v", p.LayerIDs())
	}
	if !strings.Contains(p.System, "# 我和对方") {
		t.Fatalf("preview should keep creation-time relation layer:\n%s", p.System)
	}
	for _, unwanted := range []string{"# 我和这个对象", "喜欢：咖啡"} {
		if strings.Contains(p.System, unwanted) {
			t.Fatalf("preview must not inject user relation card %q:\n%s", unwanted, p.System)
		}
	}
}

// 模块回复不拉取 user:owner 关系网对象：用户身份/关系在创建时的系统、人格、
// 模组概览/关系提示词里，关系网只做非用户的功能对象。
func TestModuleReplySystemDoesNotCarryUserRelationObject(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("嗯。"))
	st := &Store{Root: k.dataRoot}
	if _, err := st.UpsertRelationCard(k.slug, RelationCard{
		ID: "user:owner", Display: k.agent.UserNickname, Kind: "user",
		Slices: []RelationSlice{{
			Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction,
			Relation: "主人", Feel: "亲近",
			Facts:      []RelationFact{{Key: "喜欢", Value: "咖啡", Source: "local"}},
			LastSeenAt: "2026-12-23T10:00:00+08:00",
		}},
	}); err != nil {
		t.Fatal(err)
	}
	body := `{"project":"PBAB","function":"聊天","window":"群聊:g1","instance":"g1","source":"qq","events":[{"id":"e1","actor":"小明","text":"在吗"}]}`
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", strings.NewReader(body))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("module reply: %d %s", rec.Code, rec.Body.String())
	}
	if cap.count() == 0 {
		t.Fatal("no model request captured")
	}
	raw := cap.rawAt(0)
	for _, unwanted := range []string{"# 我和这个对象", "[BAB][对话]", "关系：主人", "喜欢：咖啡"} {
		if strings.Contains(raw, unwanted) {
			t.Fatalf("module reply system 不应从关系网拉取用户对象 %q:\n%s", unwanted, raw)
		}
	}
}

// 模块回复的五段提示词顺序：系统 → 人格 → 创建时关系 → 模组概览 → 功能对象 content，
// 之后才是信息统筹/回复窗口清单。功能对象 content 与关系网同一份文本，不拉 user:owner。
func TestModuleReplyPromptLayersAndObjectContent(t *testing.T) {
	k, cap := newToolTestKernel(t, chatTextResponse("嗯。"))
	k.agent.Relation = "主人"
	k.agent.UserTitle = "主人"
	objectContent := "对象：库容\n\n结识于 2026-12-26，来自 [minichat][共处聊天]\n与关系是：熟人\n对其的感觉是：放松\n有关的事件有：\n  - 2026-12-26 00:24 库容：你好"
	body := map[string]any{
		"project": "demo", "function": "msg", "window": "演示群", "instance": "msg:g1",
		"source": "demo", "member": k.slug, "capabilities": []string{"replyable"},
		"overview": "演示概览", "objectRelation": objectContent,
		"events": []map[string]any{{"id": "e1", "kind": "user", "actor": "用户", "text": "在吗"}},
	}
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/reply", strings.NewReader(string(raw)))
	rec := httptest.NewRecorder()
	k.handleModuleReply(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("module reply status=%d body=%s", rec.Code, rec.Body.String())
	}
	if cap.count() == 0 {
		t.Fatal("no model request captured")
	}
	rawReq := cap.rawAt(0)
	var sys string
	for _, m := range requestMessages(t, cap.request(0)) {
		if m["role"] == "system" {
			sys = m["content"]
			break
		}
	}
	if sys == "" {
		t.Fatalf("no system message in %s", rawReq)
	}
	pos := func(s string) int { return strings.Index(sys, s) }
	markers := []string{"你是小兰", "# 我和对方", "演示概览", "对象：库容", "# 本轮可回复的功能窗口"}
	last := -1
	for _, m := range markers {
		i := pos(m)
		if i < 0 {
			t.Fatalf("module reply system missing %q:\n%s", m, sys)
		}
		if i <= last {
			t.Fatalf("module reply layer order wrong at %q (index=%d, prev=%d):\n%s", m, i, last, sys)
		}
		last = i
	}
	for _, want := range []string{"阿辰", "主人", objectContent} {
		if !strings.Contains(sys, want) {
			t.Fatalf("module reply system missing %q:\n%s", want, sys)
		}
	}
	if strings.Contains(sys, "user:owner") || strings.Contains(sys, "user:") {
		t.Fatalf("module reply must not pull user relation object:\n%s", sys)
	}
}
