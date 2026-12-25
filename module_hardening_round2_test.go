package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRunningRecordRejectsReusedProcessIdentity(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(st.moduleRunningPath("stale")), 0o755); err != nil {
		t.Fatal(err)
	}
	// 当前测试进程确实活着；但创建时刻故意不匹配，相当于 PID 已被别的进程复用。
	raw, _ := json.Marshal(moduleRunning{PID: os.Getpid(), CreatedAt: 1, Started: time.Now().Format(time.RFC3339)})
	if err := os.WriteFile(st.moduleRunningPath("stale"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok := st.moduleRunningPID("stale"); ok {
		t.Fatal("创建时刻不匹配的旧记录不应被认作模组进程")
	}
	if _, err := os.Stat(st.moduleRunningPath("stale")); !os.IsNotExist(err) {
		t.Fatal("失效记录应被清理")
	}
}

func TestStopFailureKeepsRunningRecordAndGate(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	pkg := writeGatePack(t, root, "stop-fail")
	if _, err := st.InstallModuleWith(pkg, false, "", nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("stop-fail", true, a.Slug); err != nil {
		t.Fatal(err)
	}
	v, err := st.StartModule("stop-fail", a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if pid, ok := st.moduleRunningPID("stop-fail"); !ok || pid != v.PID {
		t.Fatalf("启动后应有运行记录 pid=%d ok=%v", pid, ok)
	}
	oldKill := stopModuleProcessTree
	stopModuleProcessTree = func(pid int) error { return errors.New("taskkill denied") }
	defer func() { stopModuleProcessTree = oldKill }()
	if err := st.StopModule("stop-fail"); err == nil {
		t.Fatal("taskkill 失败且进程仍活着时 StopModule 必须报错")
	}
	if _, err := os.Stat(st.moduleRunningPath("stop-fail")); err != nil {
		t.Fatalf("停止失败不应删除运行记录：%v", err)
	}
	if !gateOccupiedByForTest(st, "tts", "stop-fail") {
		t.Fatal("停止失败不应释放门占用")
	}
	// 使用真实 taskkill 收尾，避免测试留下进程。
	stopModuleProcessTree = oldKill
	if err := st.StopModule("stop-fail"); err != nil {
		t.Fatalf("收尾停止失败：%v", err)
	}
}

func TestStoreLifecycleLockIsShared(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	u1, err := st.lockLifecycle()
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan struct{})
	go func() {
		u2, _ := st.lockLifecycle()
		close(got)
		if u2 != nil {
			u2()
		}
	}()
	select {
	case <-got:
		u1()
		t.Fatal("第一个持有者未释放前，第二个 Store.lockLifecycle 不应进入")
	case <-time.After(80 * time.Millisecond):
	}
	u1()
	select {
	case <-got:
	case <-time.After(time.Second):
		t.Fatal("释放后第二个生命周期操作应可进入")
	}
}

func TestUninstallFailureRestoresPackageStateAndBindings(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	if _, err := st.InstallModuleWith(installBridgePack(t, root, "un-rollback", "1.0.0", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetFunctionPermission("un-rollback", "profile:fixed", "context", true); err != nil {
		t.Fatal(err)
	}
	if err := st.SyncModuleIdentities("un-rollback", []ModuleIdentity{{ID: "self", Nickname: "小Q", HostRef: "agent:" + a.Slug}}); err != nil {
		t.Fatal(err)
	}
	dataFile := filepath.Join(st.ModuleStateDir("un-rollback"), "data", "keep.txt")
	if err := os.WriteFile(dataFile, []byte("重要数据"), 0o644); err != nil {
		t.Fatal(err)
	}
	oldSave := uninstallSaveBindings
	uninstallSaveBindings = func(*Store, map[string]ModuleBinding) error { return errors.New("磁盘只读") }
	defer func() { uninstallSaveBindings = oldSave }()
	if _, err := st.UninstallModule("un-rollback"); err == nil {
		t.Fatal("绑定保存失败时卸载应返回错误")
	}
	if _, err := os.Stat(filepath.Join(st.ModuleDir("un-rollback"), "module.json")); err != nil {
		t.Fatalf("回滚应恢复程序包：%v", err)
	}
	if raw, err := os.ReadFile(dataFile); err != nil || string(raw) != "重要数据" {
		t.Fatalf("回滚应恢复状态/数据：%q err=%v", raw, err)
	}
	if b := st.loadBindings()["un-rollback"]; b.Agent != a.Slug || !b.Permissions["profile:fixed"].Context {
		t.Fatalf("回滚应恢复绑定与权限：%+v", b)
	}
	if ids := st.loadModuleIdentities("un-rollback"); len(ids) != 1 || ids[0].Nickname != "小Q" {
		t.Fatalf("回滚应恢复身份绑定：%+v", ids)
	}

	uninstallSaveBindings = oldSave
	res, err := st.UninstallModule("un-rollback")
	if err != nil {
		t.Fatalf("恢复后正常卸载应成功：%v", err)
	}
	if _, err := os.Stat(st.ModuleDir("un-rollback")); !os.IsNotExist(err) {
		t.Fatal("成功卸载后程序目录应移除")
	}
	if raw, err := os.ReadFile(filepath.Join(res.DataDir, "data", "keep.txt")); err != nil || string(raw) != "重要数据" {
		t.Fatalf("卸载归档应保留状态数据：%q err=%v", raw, err)
	}
}

func writeGatePack(t *testing.T, root, id string) string {
	t.Helper()
	dir := filepath.Join(root, "packs", id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"id":"` + id + `","name":"` + id + `","version":"1.0.0","app":"` + appVersion + `","registration":"auto","kind":"exec","entry":"run.cmd","framework":{"type":"unbound"},"gates":[{"name":"tts","version":1}]}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\nping -n 10 127.0.0.1 >nul\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func gateOccupiedByForTest(st *Store, gate, id string) bool {
	occ, ok := st.GateOccupant(gate)
	return ok && occ.Module == id
}
