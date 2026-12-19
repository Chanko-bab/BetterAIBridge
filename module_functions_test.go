package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeFunctionModule(t *testing.T, root, id, registration string) string {
	t.Helper()
	dir := filepath.Join(root, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	reg := ""
	if registration != "" {
		reg = `"registration": "` + registration + `",`
	}
	manifest := `{
  "app": "0.7.0", "id": "` + id + `", "name": "演示 PBAB", "version": "0.2.0",
  "description": "演示功能层",
  "author": {"name": "开发者"},
  ` + reg + `
  "functions": [
    {"key": "msg", "name": "发消息", "description": "往会话里发一条", "agentPrompt": "用户说发消息时用这个功能",
     "capabilities": ["replyable"], "aggregate": {"windowMs": 5000, "maxBatch": 20}},
    {"key": "notice", "name": "通知", "capabilities": ["hint_only"]}
  ],
  "views": [{"key": "stats", "title": "统计", "kind": "table"}],
  "page": [{"slot": "functions"}, {"slot": "view", "key": "stats"}, {"slot": "config"}, {"slot": "log"}]
}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func installFunctionModule(t *testing.T, st *Store, registration string) {
	t.Helper()
	src := t.TempDir()
	dir := writeFunctionModule(t, src, "fpm", registration)
	if _, err := st.InstallModule(dir, false); err != nil {
		t.Fatal(err)
	}
}

func TestFunctionRegisterApproveFlow(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	installFunctionModule(t, st, "approval")

	it, err := st.RegisterFunction("fpm", "msg", "12345", "群 12345")
	if err != nil {
		t.Fatal(err)
	}
	if it.Status != FunctionPending || it.ID != "msg:12345" {
		t.Fatalf("unexpected instance: %+v", it)
	}
	// 幂等：同一实例再注册不再产生第二条。
	if again, err := st.RegisterFunction("fpm", "msg", "12345", ""); err != nil || again.ID != it.ID {
		t.Fatalf("idempotent register failed: %v %+v", err, again)
	}
	if err := st.ApproveFunction("fpm", it.ID, true, ""); err != nil {
		t.Fatal(err)
	}
	view, err := st.ModuleFunctionsViewFor("fpm", "agent-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Instances) != 1 || view.Instances[0].Status != FunctionActive {
		t.Fatalf("approve did not activate: %+v", view)
	}
	if view.Instances[0].Declared.AgentPrompt == "" {
		t.Fatal("declared agent prompt missing in view")
	}
	if err := st.ApproveFunction("fpm", it.ID, true, ""); err == nil {
		t.Fatal("approving an active instance should fail")
	}
}

func TestFunctionRejectCooldownAndRevive(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	installFunctionModule(t, st, "approval")
	it, err := st.RegisterFunction("fpm", "notice", "qq-group", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.ApproveFunction("fpm", it.ID, false, "不需要"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RegisterFunction("fpm", "notice", "qq-group", ""); err == nil {
		t.Fatal("re-register within cooldown should fail")
	}
	// 手动把冷却时间拨回冷却期外，模拟“十分钟后再试”。
	list, err := st.loadFunctionInstances("fpm")
	if err != nil {
		t.Fatal(err)
	}
	list[0].UpdatedAt = "2020-01-01T00:00:00Z"
	list[0].RetryAfter = "2020-01-01T00:00:00Z"
	if err := st.saveFunctionInstances("fpm", list); err != nil {
		t.Fatal(err)
	}
	again, err := st.RegisterFunction("fpm", "notice", "qq-group", "")
	if err != nil {
		t.Fatal(err)
	}
	if again.Status != FunctionPending {
		t.Fatalf("retry should go back to pending: %+v", again)
	}
	// 注销后同 local 再注册应恢复原实例 id。
	if err := st.UnregisterFunction("fpm", it.ID, "关掉"); err != nil {
		t.Fatal(err)
	}
	revived, err := st.RegisterFunction("fpm", "notice", "qq-group", "")
	if err != nil {
		t.Fatal(err)
	}
	if revived.ID != it.ID || revived.RegisteredAt != it.RegisteredAt {
		t.Fatalf("revive should keep identity: %+v vs %+v", revived, it)
	}
}

// TestFunctionRejectTripleStrike 锁住三振：连续被拒 3 次后不许自动重试，手动重置才回到待审批。
func TestFunctionRejectTripleStrike(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	installFunctionModule(t, st, "approval")
	it, err := st.RegisterFunction("fpm", "msg", "g9", "")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		// 每轮先把冷却拨到过期，模拟时间流逝。
		list, err := st.loadFunctionInstances("fpm")
		if err != nil {
			t.Fatal(err)
		}
		list[0].UpdatedAt = "2020-01-01T00:00:00Z"
		list[0].RetryAfter = "2020-01-01T00:00:00Z"
		if err := st.saveFunctionInstances("fpm", list); err != nil {
			t.Fatal(err)
		}
		if _, err := st.RegisterFunction("fpm", "msg", "g9", ""); err != nil {
			t.Fatalf("第 %d 轮重试应允许：%v", i+1, err)
		}
		if err := st.ApproveFunction("fpm", it.ID, false, "不同意"); err != nil {
			t.Fatalf("第 %d 轮拒绝失败：%v", i+1, err)
		}
	}
	list, _ := st.loadFunctionInstances("fpm")
	if list[0].RejectCount != 3 || list[0].RetryAfter == "" {
		t.Fatalf("三次拒绝后应记满并带冷却：%+v", list[0])
	}
	list[0].UpdatedAt = "2020-01-01T00:00:00Z"
	list[0].RetryAfter = "2020-01-01T00:00:00Z"
	_ = st.saveFunctionInstances("fpm", list)
	if _, err := st.RegisterFunction("fpm", "msg", "g9", ""); err == nil || !strings.Contains(err.Error(), "手动重置") {
		t.Fatalf("三振后应要求手动重置：%v", err)
	}
	if err := st.ResetFunctionRejection("fpm", it.ID); err != nil {
		t.Fatal(err)
	}
	view, err := st.ModuleFunctionsViewFor("fpm", "agent-1")
	if err != nil {
		t.Fatal(err)
	}
	if view.Instances[0].Status != FunctionPending || view.Instances[0].RejectCount != 0 || view.Instances[0].RetryAfter != "" {
		t.Fatalf("重置后应回待审批并清零：%+v", view.Instances[0])
	}
}

func TestFunctionPermissionsPersist(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	installFunctionModule(t, st, "auto")
	it, err := st.RegisterFunction("fpm", "msg", "dm", "")
	if err != nil {
		t.Fatal(err)
	}
	if it.Status != FunctionActive {
		t.Fatalf("auto registration should be active: %+v", it)
	}
	for _, perm := range []string{"context", "memory", "emotion"} {
		if err := st.SetFunctionPermission("fpm", it.ID, perm, true); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetFunctionPermission("fpm", it.ID, "memory", false); err != nil {
		t.Fatal(err)
	}
	view, err := st.ModuleFunctionsViewFor("fpm", "agent-1")
	if err != nil {
		t.Fatal(err)
	}
	p := view.Instances[0].Permissions
	if !p.Context || p.Memory || !p.Emotion {
		t.Fatalf("permissions not persisted: %+v", p)
	}
	if err := st.UnregisterFunction("fpm", it.ID, ""); err != nil {
		t.Fatal(err)
	}
	view, _ = st.ModuleFunctionsViewFor("fpm", "agent-1")
	if view.Instances[0].Permissions != (FunctionPermission{}) {
		t.Fatalf("permissions should be cleared on unregister: %+v", view.Instances[0].Permissions)
	}
}

func TestBindingsMigrateV1ToV2(t *testing.T) {
	data := t.TempDir()
	st, err := openStore(data)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.saveBindings(map[string]ModuleBinding{"old": {Agent: "a1", Enabled: true, Permissions: map[string]FunctionPermission{"msg:1": {Context: true}}}}); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(data, "bindings.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"agent": "a1"`) || !strings.Contains(string(raw), `"context": true`) {
		t.Fatalf("v2 shape not written: %s", raw)
	}
	// 反写回 v1（只存 slug），读取时应迁移成 agent 字段。
	if err := os.WriteFile(filepath.Join(data, "bindings.json"), []byte(`{"old":"a2"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := st.loadBindings()["old"].Agent; got != "a2" {
		t.Fatalf("v1 migration lost agent: %q", got)
	}
}

func TestManifestValidationRejectsBadCapabilityAndView(t *testing.T) {
	dir := t.TempDir()
	write := func(body string) error {
		p := filepath.Join(dir, "module.json")
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		_, err := readManifest(dir)
		return err
	}
	bad := `{"id":"x","name":"x","version":"1","functions":[{"key":"a","name":"a","capabilities":["write_memory"]}]}`
	if err := write(bad); err == nil || !strings.Contains(err.Error(), "capability") {
		t.Fatalf("bad capability accepted: %v", err)
	}
	badView := `{"id":"x","name":"x","version":"1","page":[{"slot":"view","key":"nope"}]}`
	if err := write(badView); err == nil || !strings.Contains(err.Error(), "未知 key") {
		t.Fatalf("dangling view accepted: %v", err)
	}
	ok := `{"id":"x","name":"x","version":"1","registration":"auto","views":[{"key":"s","title":"统计"}],"page":[{"slot":"view","key":"s"}]}`
	if err := write(ok); err != nil {
		t.Fatalf("valid manifest rejected: %v", err)
	}
}
