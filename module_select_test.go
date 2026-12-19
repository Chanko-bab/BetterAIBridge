package main

import "testing"

// 绑定/解绑只属于绑定类；共享类的“选中”走 SetModuleMembers。
func TestBindOnlyBoundClass(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "sel-bound", "bound"), false, "", nil); err != nil {
		t.Fatal(err)
	}
	if err := st.BindModule("sel-bound", a.Slug); err != nil {
		t.Fatalf("绑定类应能绑定：%v", err)
	}
	if err := st.UnbindModule("sel-bound"); err != nil {
		t.Fatalf("绑定类应能解绑：%v", err)
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "sel-common", "shared-common"), false, "", nil); err != nil {
		t.Fatalf("共享类应能不带成员安装：%v", err)
	}
	if err := st.BindModule("sel-common", a.Slug); err == nil {
		t.Fatal("共享类不该接受 BindModule，应走选中")
	}
	if err := st.UnbindModule("sel-common"); err == nil {
		t.Fatal("共享类不该接受解绑")
	}
}

// 装共享类 pbab 时成员可以为空；装完在 PBAB 页选中，可反复改、也可清空。
func TestSelectMembersAfterInstall(t *testing.T) {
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
	if _, err := st.InstallModuleWith(installPack(t, root, "sel-room", "shared-coexist"), false, "", nil); err != nil {
		t.Fatal(err)
	}
	if got := st.loadBindings()["sel-room"].Members; len(got) != 0 {
		t.Fatalf("装完应无成员：%v", got)
	}
	if err := st.SetModuleMembers("sel-room", []string{a.Slug, b.Slug}); err != nil {
		t.Fatal(err)
	}
	if got := st.loadBindings()["sel-room"].Members; len(got) != 2 {
		t.Fatalf("选中后应有两人：%v", got)
	}
	if err := st.SetModuleMembers("sel-room", nil); err != nil {
		t.Fatalf("清空选中应成功：%v", err)
	}
	if got := st.loadBindings()["sel-room"].Members; len(got) != 0 {
		t.Fatalf("清空后应为空：%v", got)
	}
}
