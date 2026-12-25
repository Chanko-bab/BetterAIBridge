package main

import (
	"strings"
	"testing"
)

// 运行时补功能类型 + 对象幂等合并 + 对象增量更新 + 身份层生成。
func TestDynamicFunctionObjectsAndIdentity(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	writeModule(t, root, "dyn", `{"app":"0.7.0","id":"dyn","name":"动态框架","version":"1.0.0","registration":"auto","functions":[]}`, nil)
	// 清单没有声明 chatwin：运行时带完整声明也应能注册。
	decl := ModuleFunction{Key: "chatwin", Name: "群聊窗口", Description: "运行时后补", Endpoint: "run", Capabilities: []string{"callable", "replyable"}}
	inst, err := st.RegisterFunctionDynamic("dyn", decl, "g1", "示例群", []ModuleObject{
		{ID: "self", Display: "我", Kind: "self_account", Role: "agent_account"},
		{ID: "user:owner", Display: "用户QQ", Kind: "user_account", Role: "manager", HostRef: "user:owner", Manages: []string{"self"}},
	})
	if err != nil {
		t.Fatalf("register dynamic: %v", err)
	}
	if inst.ID != "chatwin:g1" || len(inst.Objects) != 2 {
		t.Fatalf("instance = %+v", inst)
	}
	if got, ok := st.declaredKind(ModuleManifest{ID: "dyn", Name: "动态框架"}, "chatwin"); !ok || got.Name != "群聊窗口" {
		t.Fatalf("runtime kind not found: %+v %v", got, ok)
	}
	view, err := st.ModuleFunctionsViewFor("dyn", "a")
	if err != nil || len(view.Instances) != 1 || view.Instances[0].Declared.Key != "chatwin" || len(view.Instances[0].Objects) != 2 {
		t.Fatalf("view = %+v err=%v", view, err)
	}
	// 再注册同实例：对象按 id 合并，不丢没提到的对象。
	if _, err := st.RegisterFunctionDynamic("dyn", decl, "g1", "", []ModuleObject{{ID: "member:a", Display: "群友A", Kind: "member_account", Role: "member", HostRef: "member:a"}}); err != nil {
		t.Fatal(err)
	}
	// 对象增量：add contact、update member 显示名、remove self。
	updated, err := st.UpdateFunctionObjects("dyn", "chatwin:g1",
		[]ModuleObject{{ID: "contact:c", Display: "联系人C", Role: "contact"}},
		[]ModuleObject{{ID: "member:a", Display: "群友A（更新）", Kind: "member_account", Role: "member", HostRef: "member:a"}},
		[]string{"self"})
	if err != nil {
		t.Fatalf("update objects: %v", err)
	}
	ids := map[string]ModuleObject{}
	for _, o := range updated.Objects {
		ids[o.ID] = o
	}
	if _, ok := ids["self"]; ok || ids["member:a"].Display != "群友A（更新）" || ids["contact:c"].Display != "联系人C" || ids["user:owner"].Role != "manager" {
		t.Fatalf("objects after update = %+v", updated.Objects)
	}
	// 事件 object 用稳定 id 解析；显示名兜底也可。
	if o, ok := resolveModuleObject(updated, "user:owner"); !ok || o.Display != "用户QQ" || o.Role != "manager" {
		t.Fatalf("resolve by id = %+v %v", o, ok)
	}
	if o, ok := resolveModuleObject(updated, "用户QQ"); !ok || o.ID != "user:owner" {
		t.Fatalf("resolve by display = %+v %v", o, ok)
	}
	// 身份层必须把管理号/宿主身份讲给智能体。
	block := moduleObjectsIdentityBlock(updated.Objects)
	for _, want := range []string{"用户QQ", "角色=manager", "宿主身份=user:owner", "管理=self", "群友A（更新）"} {
		if !strings.Contains(block, want) {
			t.Fatalf("identity block missing %q:\n%s", want, block)
		}
	}
	// 未声明、也无任何声明字段的 kind 仍应拒绝（兼容旧行为）。
	if _, err := st.RegisterFunctionDynamic("dyn", ModuleFunction{Key: "nope"}, "x", "", nil); err == nil {
		t.Fatal("unknown kind without declaration fields should fail")
	}
}

// 模组页的上下文卡：只列本模组实例，走同一 InfoStore 规则与灰化逻辑。
func TestModuleContextSettingsSameLogicAsLogs(t *testing.T) {
	k, _ := newToolTestKernel(t, chatTextResponse("好。"))
	writeModule(t, k.store.Root, "ctx-demo", `{"app":"0.7.0","id":"ctx-demo","name":"上下文示例","version":"1.0.0","registration":"auto","functions":[]}`, nil)
	inst, err := k.store.RegisterFunctionDynamic("ctx-demo", ModuleFunction{Key: "clock", Name: "钟表", Endpoint: "run"}, "main", "主窗口", nil)
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: k.store, kernel: k, slug: k.slug}
	rows, err := svc.ModuleInfoContextSettings("ctx-demo")
	if err != nil || len(rows) != 1 || rows[0].Function != "主窗口" || rows[0].DisplayName != "主窗口" || !rows[0].Include || rows[0].Max != 60 {
		t.Fatalf("initial module context rows = %+v err=%v", rows, err)
	}
	if err := svc.SetModuleInfoContext("ctx-demo", rows[0].Function, false, 2); err != nil {
		t.Fatalf("set module context: %v", err)
	}
	rows, _ = svc.ModuleInfoContextSettings("ctx-demo")
	if rows[0].Include || rows[0].Max != 2 {
		t.Fatalf("saved rows = %+v", rows)
	}
	m, _ := k.store.getModule("ctx-demo")
	rule := k.info.ruleFor(HubEvent{Source: "pbab:ctx-demo", Project: m.Name, Function: "主窗口"})
	if rule.Include || rule.Max != 2 {
		t.Fatalf("InfoStore rule not applied: %+v", rule)
	}
	// 内置列表不被污染：仍只有内置功能。
	for _, r := range k.info.Settings() {
		if r.Function == "主窗口" {
			t.Fatalf("module function leaked into logs builtin settings: %+v", r)
		}
	}
	if err := svc.SetModuleInfoContext("ctx-demo", "not-a-window", true, 3); err == nil {
		t.Fatal("unknown module window should be rejected")
	}
	_ = inst
}

// gateUse：single+system 只看 adopters；placeholder/multi 同样按选中的使用者；普通 unbound 不是门。
func TestGateUseForAgentMenu(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	b, _ := st.Create("小北")
	writeModule(t, root, "gate-only", `{"app":"0.7.0","id":"gate-only","name":"单门","version":"1.0.0","framework":{"type":"unbound"},"gates":[{"name":"stt","version":1}]}`, nil)
	writeModule(t, root, "gate-global", `{"app":"0.7.0","id":"gate-global","name":"占位门","version":"1.0.0","framework":{"type":"unbound"},"gates":[{"name":"tools.web","version":0}]}`, nil)
	writeModule(t, root, "plain-unbound", `{"app":"0.7.0","id":"plain-unbound","name":"普通前置","version":"1.0.0","framework":{"type":"unbound"}}`, nil)
	for _, id := range []string{"gate-only", "gate-global", "plain-unbound"} {
		if err := st.SetModuleEnabled(id, true, ""); err != nil {
			t.Fatalf("enable %s: %v", id, err)
		}
	}
	if err := st.SetGateAdopters("stt", []string{a.Slug}); err != nil {
		t.Fatal(err)
	}
	find := func(svc *AppService, id string) ModuleView {
		mods, err := svc.ListModules()
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range mods {
			if m.ID == id {
				return m
			}
		}
		t.Fatalf("module %s not listed", id)
		return ModuleView{}
	}
	sa := &AppService{store: st, slug: a.Slug}
	sb := &AppService{store: st, slug: b.Slug}
	if m := find(sa, "gate-only"); !m.IsGate || !m.GateUse || !m.Enabled {
		t.Fatalf("adopter A should use single gate: %+v", m)
	}
	if m := find(sb, "gate-only"); m.GateUse {
		t.Fatalf("non-adopter B should not use single gate: %+v", m)
	}
	// 占位门也只给选中的使用者。
	if m := find(sb, "gate-global"); m.GateUse {
		t.Fatalf("placeholder gate without adopter should not be used: %+v", m)
	}
	if err := st.SetGateAdopters("tools.web", []string{b.Slug}); err != nil {
		t.Fatal(err)
	}
	if m := find(sb, "gate-global"); !m.GateUse {
		t.Fatalf("placeholder gate should be used by selected agent: %+v", m)
	}
	if m := find(sa, "plain-unbound"); m.IsGate || m.GateUse {
		t.Fatalf("ordinary unbound must not be treated as gate: %+v", m)
	}
	if m := find(sa, "gate-only"); len(m.GateViews) == 0 || m.GateViews[0].Name != "stt" {
		t.Fatalf("gate views missing for module page info: %+v", m.GateViews)
	}
}

// 启用只接体系；启动只拉进程；停止保持启用；未启用不能启动。
func TestEnableAndStartSeparated(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	dir := installPack(t, root, "sep-bound", "bound")
	if _, err := st.InstallModuleWith(dir, false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled("sep-bound", true, a.Slug); err != nil {
		t.Fatal(err)
	}
	if _, ok := st.moduleRunningPID("sep-bound"); ok {
		t.Fatal("启用不应自动拉起进程")
	}
	v, err := st.StartModule("sep-bound", a.Slug)
	if err != nil || !v.Running {
		t.Fatalf("start after enable: %+v %v", v, err)
	}
	defer func() { _ = st.StopModule("sep-bound") }()
	if err := st.StopModule("sep-bound"); err != nil {
		t.Fatal(err)
	}
	if !st.loadBindings()["sep-bound"].Enabled {
		t.Fatal("停止只停进程，不应把启用关掉")
	}
	// 停用后不能启动；启动前必须在模组页启用（启停开关在模组页，不在 PBAB）。
	if err := st.SetModuleEnabled("sep-bound", false, a.Slug); err != nil {
		t.Fatal(err)
	}
	if _, err := st.StartModule("sep-bound", a.Slug); err == nil || !strings.Contains(err.Error(), "还没启用") {
		t.Fatalf("未启用不应能启动：%v", err)
	}
}
