package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUnbindStopsRunningAndDisables(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	b, _ := st.Create("小枫")
	if _, err := st.InstallModuleWith(installPack(t, root, "stop-unbind", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("stop-unbind", true, a.Slug); err != nil {
		t.Fatal(err)
	}
	v, err := st.StartModule("stop-unbind", a.Slug)
	if err != nil || !v.Running || v.PID <= 0 {
		t.Fatalf("旧版本应能启动：%+v err=%v", v, err)
	}
	oldPID := v.PID
	if err := st.UnbindModule("stop-unbind"); err != nil {
		t.Fatal(err)
	}
	bnd := st.loadBindings()["stop-unbind"]
	if bnd.Agent != "" || bnd.Enabled || bnd.Permissions != nil {
		t.Fatalf("解绑应清归属/启用/权限：%+v", bnd)
	}
	if pidAlive(oldPID) {
		t.Fatalf("解绑后旧进程仍在运行：pid=%d", oldPID)
	}
	// 绑给另一位并重新启用，必须是新进程，不能接回旧归属的进程。
	if err := st.BindModule("stop-unbind", b.Slug); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("stop-unbind", true, b.Slug); err != nil {
		t.Fatal(err)
	}
	v2, err := st.StartModule("stop-unbind", b.Slug)
	if err != nil || v2.PID == oldPID {
		t.Fatalf("重绑后应启动新进程：old=%d new=%+v err=%v", oldPID, v2, err)
	}
	_ = st.StopModule("stop-unbind")
}

func TestLastMemberRemovedStopsAndDisables(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	b, _ := st.Create("小枫")
	if _, err := st.InstallModuleWith(installPack(t, root, "stop-members", "shared-common"), false, "", []string{a.Slug, b.Slug}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("stop-members", true, a.Slug); err != nil {
		t.Fatal(err)
	}
	v, err := st.StartModule("stop-members", a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	// 还有合法成员：移除部分成员不停止。
	if err := st.SetModuleMembers("stop-members", []string{a.Slug}); err != nil {
		t.Fatal(err)
	}
	if bnd := st.loadBindings()["stop-members"]; !bnd.Enabled || !pidAlive(v.PID) {
		t.Fatalf("仍有成员时不应停：%+v", bnd)
	}
	if err := st.SetModuleMembers("stop-members", nil); err != nil {
		t.Fatal(err)
	}
	if bnd := st.loadBindings()["stop-members"]; bnd.Enabled {
		t.Fatalf("最后一名成员移除后应回到未启用：%+v", bnd)
	}
	if pidAlive(v.PID) {
		t.Fatalf("最后一名成员移除后进程仍活着：%d", v.PID)
	}
}

func TestDeleteAgentCleansModuleReferences(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	b, _ := st.Create("小枫")
	if _, err := st.InstallModuleWith(installPack(t, root, "del-bound", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installPack(t, root, "del-members", "shared-common"), false, "", []string{a.Slug, b.Slug}); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteAgent(a.Slug); err != nil {
		t.Fatal(err)
	}
	bindings := st.loadBindings()
	if b := bindings["del-bound"]; b.Agent != "" || b.Enabled {
		t.Fatalf("删除智能体应清绑定：%+v", b)
	}
	if got := bindings["del-members"].Members; len(got) != 1 || got[0] != b.Slug {
		t.Fatalf("删除智能体应剪掉成员引用：%v", got)
	}
}

func TestUpgradeModulePreservesStateAndPermissions(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	if _, err := st.InstallModuleWith(installBridgePack(t, root, "up-preserve", "1.0.0", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SyncModuleIdentities("up-preserve", []ModuleIdentity{{ID: "self", Nickname: "小Q", HostRef: "agent:" + a.Slug}}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SyncModuleSource("up-preserve", "invites", []BridgeSourceItem{{ID: "g1", Name: "群", Objects: []ModuleObject{{ID: "u", Display: "小明"}}}}); err != nil {
		t.Fatal(err)
	}
	if err := st.ApproveFunction("up-preserve", "invites:g1", true, ""); err != nil {
		t.Fatal(err)
	}
	if err := st.SetFunctionPermission("up-preserve", "profile:fixed", "context", true); err != nil {
		t.Fatal(err)
	}
	dataFile := filepath.Join(st.ModuleStateDir("up-preserve"), "data", "keep.txt")
	if err := os.MkdirAll(filepath.Dir(dataFile), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dataFile, []byte("不要丢"), 0o644); err != nil {
		t.Fatal(err)
	}
	// v2 新增一个固定功能并改版本；同 id 应走升级而不是“已安装”报错。
	v2 := installBridgePack(t, root, "up-preserve", "2.0.0", "bound")
	manifest := `{"protocol":2,"id":"up-preserve","name":"测试桥","version":"2.0.0","app":"` + appVersion + `","author":{"name":"桥作者"},"entry":"run.cmd","registration":"approval","framework":{"type":"bound"},"functions":[{"key":"profile","name":"我的资料"},{"key":"extra","name":"新增固定功能"}],"sources":[{"key":"invites","name":"收到的邀请"}]}`
	if err := os.WriteFile(filepath.Join(v2, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModulePackage(v2); err != nil {
		t.Fatalf("同 id 应作为升级成功：%v", err)
	}
	m, err := st.getModule("up-preserve")
	if err != nil || m.Version != "2.0.0" {
		t.Fatalf("版本未升级：%+v err=%v", m, err)
	}
	if b := st.loadBindings()["up-preserve"]; b.Agent != a.Slug || !b.Permissions["profile:fixed"].Context {
		t.Fatalf("绑定/权限应保留：%+v", b)
	}
	if got, _ := os.ReadFile(dataFile); string(got) != "不要丢" {
		t.Fatalf("业务数据应保留：%q", got)
	}
	if ids := st.loadModuleIdentities("up-preserve"); len(ids) != 1 || ids[0].Nickname != "小Q" {
		t.Fatalf("身份绑定应保留：%+v", ids)
	}
	inst, ok := instanceByID(mustInstances(t, st, "up-preserve"), "invites:g1")
	if !ok || inst.Status != FunctionActive || inst.Objects[0].Display != "小明" {
		t.Fatalf("动态功能与决定应保留：%+v", inst)
	}
	v, err := st.ModuleFunctionsViewFor("up-preserve", a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	foundProfile, foundExtra := false, false
	for _, it := range v.Instances {
		if it.ID == "profile:fixed" && it.Status == FunctionActive {
			foundProfile = true
		}
		if it.ID == "extra:fixed" && it.Status == FunctionActive {
			foundExtra = true
		}
	}
	if !foundProfile || !foundExtra {
		t.Fatalf("升级应保留并补齐固定功能：profile=%v extra=%v", foundProfile, foundExtra)
	}
}

func TestUpgradeStartFailureRollsBackOldPackageAndBinding(t *testing.T) {
	oldTimeout := moduleReadyTimeout
	moduleReadyTimeout = 250 * time.Millisecond
	defer func() { moduleReadyTimeout = oldTimeout }()
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	if _, err := st.InstallModuleWith(installPack(t, root, "up-rollback", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("up-rollback", true, a.Slug); err != nil {
		t.Fatal(err)
	}
	if _, err := st.StartModule("up-rollback", a.Slug); err != nil {
		t.Fatal(err)
	}
	v2 := installBridgePack(t, root, "up-rollback", "2.0.0", "bound")
	// Protocol 2 启动后立即退出，health 永远不会 200。
	if err := os.WriteFile(filepath.Join(v2, "run.cmd"), []byte("@echo off\r\nexit /b 0\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModulePackage(v2); err == nil {
		t.Fatal("新版本未通过 health，应报错并回滚")
	}
	m, err := st.getModule("up-rollback")
	if err != nil {
		t.Fatal(err)
	}
	if m.Protocol == 2 {
		t.Fatalf("应恢复旧程序，实际仍是新程序：%+v", m)
	}
	if b := st.loadBindings()["up-rollback"]; b.Agent != a.Slug || !b.Enabled {
		t.Fatalf("失败回滚应恢复绑定：%+v", b)
	}
	pid, ok := st.moduleRunningPID("up-rollback")
	if !ok || pid <= 0 {
		t.Fatalf("回滚后旧版本应重新运行，pid=%d ok=%v", pid, ok)
	}
	_ = st.StopModule("up-rollback")
}
