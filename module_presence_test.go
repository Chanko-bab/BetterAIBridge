package main

import (
	"os"
	"testing"
)

func TestSetModuleMembersByClass(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "prz-bound", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleMembers("prz-bound", []string{a.Slug}); err == nil {
		t.Fatal("绑定类不该能选成员")
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "prz-common", "shared-common"), false, "", []string{a.Slug}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleMembers("prz-common", []string{a.Slug, a.Slug, b.Slug}); err != nil {
		t.Fatal(err)
	}
	if got := st.loadBindings()["prz-common"].Members; len(got) != 2 {
		t.Fatalf("成员应去重：%v", got)
	}
	if err := st.SetModuleMembers("prz-common", []string{"ghost"}); err == nil {
		t.Fatal("不存在的智能体不应能加入")
	}
}

func TestPresenceJoinLeave(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "prz-room", "shared-coexist"), false, "", []string{a.Slug, b.Slug}); err != nil {
		t.Fatal(err)
	}
	got, err := st.ModulePresence("prz-room")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != a.Slug || got[1] != b.Slug {
		t.Fatalf("初始在场应等于成员：%v", got)
	}
	// 离开，重复离开幂等。
	if err := st.LeaveModule("prz-room", a.Slug); err != nil {
		t.Fatal(err)
	}
	if err := st.LeaveModule("prz-room", a.Slug); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.ModulePresence("prz-room"); len(got) != 1 || got[0] != b.Slug {
		t.Fatalf("离开后在场：%v", got)
	}
	// 重新进入，重复进入幂等。
	if err := st.JoinModule("prz-room", a.Slug); err != nil {
		t.Fatal(err)
	}
	if err := st.JoinModule("prz-room", a.Slug); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.ModulePresence("prz-room"); len(got) != 2 {
		t.Fatalf("重新进入后在场：%v", got)
	}
	// 非成员不能进。
	if err := st.JoinModule("prz-room", "ghost"); err == nil {
		t.Fatal("非成员不应能加入")
	}
	// 落盘可读。
	if _, err := os.Stat(st.presencePath("prz-room")); err != nil {
		t.Fatal("presence 应落盘")
	}
}

func TestCommonHasNoPresence(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "prz-pool", "shared-common"), false, "", []string{a.Slug}); err != nil {
		t.Fatal(err)
	}
	if got, err := st.ModulePresence("prz-pool"); err != nil || len(got) != 1 || got[0] != a.Slug {
		t.Fatalf("共用类的在场就是成员：%v %v", got, err)
	}
	if err := st.JoinModule("prz-pool", a.Slug); err == nil {
		t.Fatal("共用类不该有 join")
	}
}

func TestMembersZeroStopsModule(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "prz-stop", "shared-coexist"), false, "", []string{a.Slug}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("prz-stop", true, ""); err != nil {
		t.Fatal(err)
	}
	// 清零成员：触发停止条件（没在跑也不报错），绑定保留 enabled 位由停用管。
	if err := st.SetModuleMembers("prz-stop", nil); err != nil {
		t.Fatal(err)
	}
	b := st.loadBindings()["prz-stop"]
	if len(b.Members) != 0 {
		t.Fatalf("成员应清空：%v", b.Members)
	}
	if got, _ := st.ModulePresence("prz-stop"); len(got) != 0 {
		t.Fatalf("在场应随成员清空：%v", got)
	}
}
