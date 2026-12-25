package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestModuleRelationObserverWritesOnlyObservedPositionSlice(t *testing.T) {
	content := `{"cards":[
		{"id":"third:pbab:bridge:friend-1","display":"模型乱改名","module":"bridge","instance":"invites:g1","function":"测试群","relation":"与我的关系","feel":"亲切","events":["一起聊猫"]},
		{"id":"third:pbab:bridge:friend-1","display":"串写","module":"other","instance":"x","function":"y","relation":"不应写入"},
		{"id":"user:owner","display":"串写","module":"bridge","instance":"invites:g1","function":"测试群","relation":"不应写入"}
	]}`
	srv, calls := fakeRelationServer(t, content)
	k, st, slug := observerKernel(t)
	cfg := KernelConfig{APIKey: "k", BaseURL: srv.URL, Model: "m", SmallModel: "small"}
	now := time.Now()
	// 观察器只写摘要；对象来源由入站登记先建立（这里预置一个 origin）。
	if _, err := st.UpsertRelationSlice(slug, "third:pbab:bridge:friend-1", "小明", "third", RelationSlice{
		Module: "bridge", Instance: "invites:g1", Function: "测试群",
		ObjectID: "friend-1", ObjectDisplay: "小明", FirstSeenAt: "2026-12-25T10:00:00+08:00",
	}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < relationObserveBatch; i++ {
		k.observeModuleRelationTurn(context.Background(), cfg, "bridge", "invites:g1", "测试群",
			"third:pbab:bridge:friend-1", "小明", "群里聊到猫", "我也喜欢猫", now.Add(time.Duration(i)*time.Second))
	}
	if callsCount := *calls; callsCount != 1 {
		t.Fatalf("model calls=%d want 1", callsCount)
	}
	card, ok, err := st.RelationCard(slug, "third:pbab:bridge:friend-1")
	if err != nil || !ok {
		t.Fatalf("应创建模组对象卡：ok=%v err=%v", ok, err)
	}
	if card.Display != "小明" {
		t.Fatalf("对象显示名应使用宿主观察到的昵称：%q", card.Display)
	}
	if card.Relation != "与我的关系" || card.Feel != "亲切" || len(card.Events) != 1 || card.Events[0] != "一起聊猫" {
		t.Fatalf("对象级简要摘要不对：%+v", card)
	}
	if len(card.Slices) != 1 {
		t.Fatalf("只应有本次观察的一个位置片，实际 %+v", card.Slices)
	}
	sl := card.Slices[0]
	if sl.Module != "bridge" || sl.Instance != "invites:g1" || sl.Function != "测试群" ||
		sl.ObjectID != "friend-1" || sl.ObjectDisplay != "小明" || sl.Relation != "" || len(sl.Facts) != 0 {
		t.Fatalf("位置片只应保留来源信息，不写关系摘要：%+v", sl)
	}
	// 模型试图写未知位置/本地 user:owner 均被丢弃。
	if _, ok, _ := st.RelationCard(slug, "user:owner"); ok {
		t.Fatal("模型返回 user:owner 不应被写入")
	}
	if got := relationObjectContent(card); !strings.Contains(got, "与关系是：与我的关系") || !strings.Contains(got, "对其的感觉是：亲切") || !strings.Contains(got, "有关的事件有：一起聊猫") {
		t.Fatalf("关系网/prompt 应使用对象级简短摘要：%q", got)
	}
}

func TestModuleRelationObserverBadJSONDoesNotWrite(t *testing.T) {
	srv, _ := fakeRelationServer(t, "不是 JSON")
	k, st, slug := observerKernel(t)
	cfg := KernelConfig{APIKey: "k", BaseURL: srv.URL, Model: "m", SmallModel: "small"}
	now := time.Now()
	for i := 0; i < relationObserveBatch; i++ {
		k.observeModuleRelationTurn(context.Background(), cfg, "bridge", "invites:g1", "测试群",
			"third:pbab:bridge:friend-1", "小明", "聊聊", "好", now.Add(time.Duration(i)*time.Second))
	}
	if cards, _ := st.RelationCards(slug); len(cards) != 0 {
		t.Fatalf("坏 JSON 不应写关系卡：%+v", cards)
	}
	k.mu.Lock()
	degraded := k.relationDegraded
	k.mu.Unlock()
	if degraded == "" {
		t.Fatal("坏 JSON 应记录 relationDegraded")
	}
}
