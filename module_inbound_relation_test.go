package main

import (
	"strings"
	"testing"
)

// 品类无关的通用对象登记测试：不叫 MiniChat 的模组，只要按信息统筹入站
// 约定提供 kind/slug 或声明对象 Object，就会写入目标智能体的关系网位置片。
func TestGenericModuleInboundRegistersRelationObjects(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("阿枫")
	b, _ := st.Create("库容")
	writeModule(t, st.Root, "objdemo", `{"app":"0.7.0","id":"objdemo","name":"对象示例","version":"1.0.0","registration":"auto","framework":{"type":"shared-coexist"},"functions":[]}`, nil)
	inst, err := st.RegisterFunctionDynamic("objdemo", ModuleFunction{
		Key: "chat", Name: "房间", Endpoint: "run", Capabilities: []string{"replyable"},
	}, "main", "房间", []ModuleObject{
		{ID: "self", Display: "智能体自己", HostRef: "agent:current"},
		{ID: "owner", Display: "主人", HostRef: "user:owner"},
		{ID: "friend", Display: "库容", HostRef: "agent:" + b.Slug},
		{ID: "passer", Display: "路人", Kind: "third"},
	})
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	events := []moduleReplyEvent{
		{ID: "m1", Kind: "user", Actor: "用户", Text: "用户原话"},
		{ID: "m2", Kind: "member", Slug: b.Slug, Name: b.Name, Actor: b.Name, Text: "库容说的话", At: "2026-12-26T01:00:00+08:00"},
		{ID: "m3", Kind: "member", Slug: a.Slug, Name: a.Name, Actor: a.Name, Text: "我自己的话"},
		{ID: "m4", Kind: "member", Object: "passer", ObjectDisplay: "路人", Actor: "路人", Text: "模组声明第三方的话", At: "2026-12-26T01:01:00+08:00"},
	}
	const window = "房间窗口" // 实际窗口名可以与功能名“房间”不同
	ids, err := k.ingestModuleEvents("objdemo", window, inst.ID, "pbab:objdemo", a.Slug, events)
	if err != nil {
		t.Fatal(err)
	}
	if ids["m1"] == "" {
		t.Fatalf("入站应返回 Hub id：%+v", ids)
	}
	cards, err := st.RelationCards(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]RelationCard{}
	for _, c := range cards {
		byID[c.ID] = c
	}
	for _, want := range []struct {
		id      string
		display string
	}{
		{"agent:" + b.Slug, b.Name},
		{"third:pbab:objdemo:passer", "路人"},
	} {
		card, ok := byID[want.id]
		if !ok {
			t.Fatalf("关系网缺少对象 %s（现有：%+v）", want.id, byID)
		}
		if want.display != "" && card.Display != want.display {
			t.Fatalf("%s 显示名=%q，应为 %q", want.id, card.Display, want.display)
		}
		found := false
		for _, sl := range card.Slices {
			if sl.Module == "objdemo" && sl.Instance == inst.ID && sl.Function == window {
				found = true
			}
		}
		if !found {
			t.Fatalf("%s 缺少 [objdemo][房间] 位置片：%+v", want.id, card.Slices)
		}
	}
	// 每个位置记录该位置上的本地对象信息（用于“与 [模组n][功能n] 下的「对象n」是同一个”），
	// 位置名用实际窗口名，结识于取入站消息时间。
	bCard := byID["agent:"+b.Slug]
	bSlice := bCard.Slices[0]
	if bSlice.ObjectID != b.Slug || bSlice.ObjectDisplay != b.Name {
		t.Fatalf("其他成员位置应带本地对象 ID/显示名：%+v", bSlice)
	}
	if !strings.HasPrefix(bSlice.FirstSeenAt, "2026-12-26T01:00") {
		t.Fatalf("结识于应取首次入站时间：first=%q last=%q", bSlice.FirstSeenAt, bSlice.LastSeenAt)
	}
	passer := byID["third:pbab:objdemo:passer"]
	if passer.Slices[0].ObjectID != "passer" || passer.Slices[0].ObjectDisplay != "路人" {
		t.Fatalf("显式模组对象应带本地对象信息：%+v", passer.Slices[0])
	}
	if _, ok := byID["agent:"+a.Slug]; ok {
		t.Fatal("自己的对象不应进关系网")
	}
	if _, ok := byID["user:owner"]; ok {
		t.Fatal("用户不应作为模组功能对象登记进关系网")
	}

	// 重复快照只走信息统筹去重，不应反复刷新关系片。
	before, _, _ := st.RelationCard(a.Slug, "agent:"+b.Slug)
	if _, err := k.ingestModuleEvents("objdemo", window, inst.ID, "pbab:objdemo", a.Slug, events); err != nil {
		t.Fatal(err)
	}
	after, _, _ := st.RelationCard(a.Slug, "agent:"+b.Slug)
	bRev := func(c RelationCard) int {
		for _, sl := range c.Slices {
			if sl.Module == "objdemo" && sl.Function == window {
				return sl.Revision
			}
		}
		return 0
	}
	if bRev(before) != bRev(after) {
		t.Fatalf("重复历史不应刷新关系片 Revision：%d → %d", bRev(before), bRev(after))
	}
	// 新事件再次遇到同一对象 → 同位置片 Revision 增加。
	events2 := []moduleReplyEvent{{ID: "m5", Kind: "member", Slug: b.Slug, Name: b.Name, Actor: b.Name, Text: "又见一面", At: "2026-12-26T01:02:00+08:00"}}
	if _, err := k.ingestModuleEvents("objdemo", window, inst.ID, "pbab:objdemo", a.Slug, events2); err != nil {
		t.Fatal(err)
	}
	again, _, _ := st.RelationCard(a.Slug, "agent:"+b.Slug)
	if bRev(again) <= bRev(before) {
		t.Fatalf("新事件再次遇到应推进 Revision：%d → %d", bRev(before), bRev(again))
	}
	againSlice := again.Slices[0]
	if !strings.HasPrefix(againSlice.FirstSeenAt, "2026-12-26T01:00") {
		t.Fatalf("新事件不应把结识于改晚：%q", againSlice.FirstSeenAt)
	}
}
