package main

import (
	"strings"
	"testing"
)

func TestModuleObjectRelationIDMapping(t *testing.T) {
	cases := []struct {
		name   string
		ref    string
		id     string
		want   string
		usable bool
	}{
		{"self current", "agent:current", "me", "", false},
		{"self explicit", "agent:alice", "me", "", false},
		{"other agent", "agent:bob", "b", "agent:bob", true},
		{"member alias", "member:bob", "b", "agent:bob", true},
		// 用户不是模组功能对象：关系在创建智能体时已进人格/关系提示词，不进关系网。
		{"owner user", "user:owner", "u", "", false},
		{"paired user", "user:alice", "u", "", false},
		{"other user", "user:bob", "u", "", false},
		{"plain module object", "", "friend-1", "third:pbab:bridge:friend-1", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := moduleObjectRelationID("bridge", "alice", ModuleObject{ID: tc.id, HostRef: tc.ref})
			if got != tc.want || ok != tc.usable {
				t.Fatalf("got=%q ok=%v want=%q usable=%v", got, ok, tc.want, tc.usable)
			}
		})
	}
}

func TestModuleObjectEntersRelationAndIsInjectedOnlyAfterSecondEncounter(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	if _, err := st.InstallModuleWith(installBridgePack(t, root, "bridge-rel", "1.0.0", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	m, _ := st.getModule("bridge-rel")
	if _, err := st.SyncModuleSource("bridge-rel", "invites", []BridgeSourceItem{{
		ID: "g1", Name: "测试群",
		Objects: []ModuleObject{{ID: "friend-1", Display: "小明"}},
	}}); err != nil {
		t.Fatal(err)
	}
	if err := st.ApproveFunction("bridge-rel", "invites:g1", true, ""); err != nil {
		t.Fatal(err)
	}
	list, _ := st.loadFunctionInstances("bridge-rel")
	inst, _ := instanceByID(list, "invites:g1")
	obj, _ := resolveModuleObject(inst, "friend-1")
	relID, ok := moduleObjectRelationID(m.ID, a.Slug, obj)
	if !ok || relID != "third:pbab:bridge-rel:friend-1" {
		t.Fatalf("relation id=%q ok=%v", relID, ok)
	}

	// 第一次遇到：进入关系网，但还没有历史，注入为空。
	if err := st.observeModuleObject(m, inst, a.Slug, obj); err != nil {
		t.Fatal(err)
	}
	card, exists, err := st.RelationCard(a.Slug, relID)
	if err != nil || !exists || card.Display != "小明" || len(card.Slices) != 1 {
		t.Fatalf("首次遇到应建对象卡/位置片：%+v exists=%v err=%v", card, exists, err)
	}
	slice := card.Slices[0]
	if slice.Module != "bridge-rel" || slice.Instance != "invites:g1" || slice.Function != "测试群" {
		t.Fatalf("位置片不对：%+v", slice)
	}
	if got := st.moduleObjectRelationLayer(a.Slug, relID, "小明", m.ID, inst.ID, "测试群"); got != "" {
		t.Fatalf("首次遇到不应注入历史关系：%q", got)
	}

	// 第二次遇到：同一位置片 revision 变为 2，开始注入其关系提示；昵称仍是模组昵称。
	if err := st.observeModuleObject(m, inst, a.Slug, obj); err != nil {
		t.Fatal(err)
	}
	got := st.moduleObjectRelationLayer(a.Slug, relID, "小明", m.ID, inst.ID, "测试群")
	if !strings.Contains(got, "我对「小明」的印象（[bridge-rel][测试群]）") {
		t.Fatalf("第二次遇到应注入位置片：%q", got)
	}
	if strings.Contains(got, "friend-1") || strings.Contains(got, "third:pbab") {
		t.Fatalf("对象提示只应显示昵称，不暴露内部 ID：%q", got)
	}
}
