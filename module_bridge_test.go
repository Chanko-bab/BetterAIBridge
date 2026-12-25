package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func installBridgePack(t *testing.T, root, id, version, class string) string {
	t.Helper()
	dir := filepath.Join(root, "packs", id+"-"+version)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{
		"protocol":2,"id":"` + id + `","name":"测试桥","version":"` + version + `","app":"` + appVersion + `",
		"description":"面向用户的测试说明","agentPrompt":"在这里你是{{self}}，用户是{{user}}，关系是{{relation}}。",
		"author":{"name":"桥作者"},"kind":"exec","entry":"run.cmd","registration":"approval",
		"framework":{"type":"` + class + `"},
		"functions":[{"key":"profile","name":"我的资料","description":"固定资料","agentPrompt":"这是固定资料功能。"}],
		"sources":[{"key":"invites","name":"收到的邀请","description":"谁邀请了我","agentPrompt":"这是来源功能。"}]
	}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\nping -n 10 127.0.0.1 >nul\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestBridgeStaticFunctionExistsAtInstall(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", UserNickname: "阿辰", Relation: "搭档"}, "persona", "test-key", "http://127.0.0.1:1/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installBridgePack(t, root, "bridge-demo", "1.0.0", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	// 进程从未注册任何东西；固定功能必须已经存在且生效。
	v, err := st.ModuleFunctionsViewFor("bridge-demo", a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, it := range v.Instances {
		if it.ID == "profile:fixed" {
			found = true
			if it.Status != FunctionActive || it.Origin != "fixed" || it.Name != "我的资料" {
				t.Fatalf("固定功能状态不对：%+v", it)
			}
		}
	}
	if !found {
		t.Fatalf("安装后应已有固定功能：%+v", v.Instances)
	}
	if _, err := os.Stat(filepath.Join(st.ModuleStateDir("bridge-demo"), "functions.json")); err != nil {
		t.Fatalf("协议 2 功能状态应在 module_state：%v", err)
	}
}

func TestBridgeSourcePendingApproveObjectsLiveAndRejoin(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installBridgePack(t, root, "bridge-source", "1.0.0", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	item := BridgeSourceItem{ID: "g1", Name: "编程群", Objects: []ModuleObject{{ID: "u1", Display: "小明"}}}
	if _, err := st.SyncModuleSource("bridge-source", "invites", []BridgeSourceItem{item}); err != nil {
		t.Fatal(err)
	}
	inst, ok := instanceByID(mustInstances(t, st, "bridge-source"), "invites:g1")
	if !ok || inst.Status != FunctionPending || inst.Origin != "source" {
		t.Fatalf("新来源条目应待批准：%+v", inst)
	}
	if err := st.ApproveFunction("bridge-source", "invites:g1", true, ""); err != nil {
		t.Fatal(err)
	}
	item.Objects = []ModuleObject{{ID: "u1", Display: "小明改"}, {ID: "u2", Display: "小美"}}
	if _, err := st.SyncModuleSource("bridge-source", "invites", []BridgeSourceItem{item}); err != nil {
		t.Fatal(err)
	}
	inst, _ = instanceByID(mustInstances(t, st, "bridge-source"), "invites:g1")
	if inst.Status != FunctionActive || len(inst.Objects) != 2 || inst.Objects[0].Display != "小明改" {
		t.Fatalf("对象应实时整份更新且保留批准：%+v", inst)
	}
	// 来源移出 → 注销；同一稳定条目再出现 → 沿用已经批准的决定。
	if _, err := st.SyncModuleSource("bridge-source", "invites", nil); err != nil {
		t.Fatal(err)
	}
	inst, _ = instanceByID(mustInstances(t, st, "bridge-source"), "invites:g1")
	if inst.Status != FunctionRemoved {
		t.Fatalf("来源移出后应注销：%+v", inst)
	}
	if _, err := st.SyncModuleSource("bridge-source", "invites", []BridgeSourceItem{{ID: "g1", Name: "编程群"}}); err != nil {
		t.Fatal(err)
	}
	inst, _ = instanceByID(mustInstances(t, st, "bridge-source"), "invites:g1")
	if inst.Status != FunctionActive {
		t.Fatalf("同一稳定条目再现应沿用批准决定：%+v", inst)
	}
}

func mustInstances(t *testing.T, st *Store, id string) []FunctionInstance {
	t.Helper()
	list, err := st.loadFunctionInstances(id)
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func TestBridgeIdentityBindingAndVerifiedPrompt(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", UserNickname: "阿辰", Relation: "搭档"}, "persona", "test-key", "http://127.0.0.1:1/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installBridgePack(t, root, "bridge-id", "1.0.0", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	// 不属于本模组的宿主身份必须被拒绝。
	if err := st.SyncModuleIdentities("bridge-id", []ModuleIdentity{{ID: "bad", Nickname: "X", HostRef: "agent:not-here"}}); err == nil {
		t.Fatal("未知宿主身份应被拒绝")
	}
	if err := st.SyncModuleIdentities("bridge-id", []ModuleIdentity{
		{ID: "self", Nickname: "小Q", HostRef: "agent:" + a.Slug},
		{ID: "user", Nickname: "QQ阿辰", HostRef: "user:" + a.Slug},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SyncModuleSource("bridge-id", "invites", []BridgeSourceItem{{
		ID: "g1", Name: "编程群",
		Objects: []ModuleObject{
			{ID: "me", Display: "群名片小Q", HostRef: "agent:" + a.Slug},
			{ID: "u", Display: "群名片阿辰", HostRef: "user:" + a.Slug},
			{ID: "x", Display: "路人甲"},
		},
	}}); err != nil {
		t.Fatal(err)
	}
	// 尚未批准的来源功能不进入概览；只列当前生效的固定功能。
	beforeApprove := st.modulePromptContext("bridge-id", "invites:g1", a.Slug)
	if !strings.Contains(beforeApprove, "[功能]有「我的资料」") || strings.Contains(beforeApprove, "编程群") {
		t.Fatalf("只能列当前生效的功能：%s", beforeApprove)
	}
	if err := st.ApproveFunction("bridge-id", "invites:g1", true, ""); err != nil {
		t.Fatal(err)
	}
	prompt := st.modulePromptContext("bridge-id", "invites:g1", a.Slug)
	if !strings.HasPrefix(prompt, "模组ID是「bridge-id」，[功能]有「我的资料」、「编程群」；") {
		t.Fatalf("概览句开头/生效功能清单不对：%s", prompt)
	}
	if !strings.Contains(prompt, "「我的资料」是什么、可以做什么：这是固定资料功能；") ||
		!strings.Contains(prompt, "「编程群」是什么、可以做什么：这是来源功能；") {
		t.Fatalf("每个功能都应取面向智能体的提示词：%s", prompt)
	}
	if !strings.HasSuffix(prompt, "你在这里的名字是「小Q」，“用户”在这里的名字是「QQ阿辰」。") {
		t.Fatalf("身份句不对：%s", prompt)
	}
	// 对象不进模组概览；对象提示由关系网在遇到对象时提供。
	for _, leak := range []string{"群名片", "路人甲", "谁邀请了我", "在这里你是", "agent:", "user:", "role=", "hostRef"} {
		if strings.Contains(prompt, leak) {
			t.Fatalf("模组提示词不应包含 %q：%s", leak, prompt)
		}
	}
	_, agents, err := st.hostContextAgents("bridge-id")
	if err != nil || len(agents) != 1 || agents[0].UserNickname != "阿辰" || agents[0].Relation != "搭档" {
		t.Fatalf("宿主资料上下文不对：%+v err=%v", agents, err)
	}
}

func TestBridgeCallModuleReplySendsVerifiedContext(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", UserNickname: "阿辰", Relation: "搭档"}, "persona", "test-key", "http://127.0.0.1:1/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(installBridgePack(t, root, "bridge-call", "1.0.0", "bound"), false, a.Slug, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.SyncModuleIdentities("bridge-call", []ModuleIdentity{
		{ID: "self", Nickname: "小Q", HostRef: "agent:" + a.Slug},
		{ID: "user", Nickname: "QQ阿辰", HostRef: "user:" + a.Slug},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SyncModuleSource("bridge-call", "invites", []BridgeSourceItem{{
		ID: "g1", Name: "编程群", Objects: []ModuleObject{{ID: "x", Display: "路人甲"}},
	}}); err != nil {
		t.Fatal(err)
	}
	if err := st.ApproveFunction("bridge-call", "invites:g1", true, ""); err != nil {
		t.Fatal(err)
	}
	var got moduleReplyBody
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"reply":"收到","id":"hub-1","refs":1}`))
	}))
	defer srv.Close()
	st.SetKernelURL(srv.URL)
	batch := &aggBatch{
		key:     aggKey{Module: "bridge-call", Instance: "invites:g1", Member: a.Slug},
		project: "调用方缓存的旧显示名", function: "invites", window: "编程群",
	}
	// 同一模组对象第二次被遇到后，回复带它在 [bridge-call][编程群] 的关系位置片；
	// 该提示与模组概览分开，不能把对象名单写回模组概览。
	list, _ := st.loadFunctionInstances("bridge-call")
	inst, _ := instanceByID(list, "invites:g1")
	obj, _ := resolveModuleObject(inst, "x")
	m, _ := st.getModule("bridge-call")
	if err := st.observeModuleObject(m, inst, a.Slug, obj); err != nil {
		t.Fatal(err)
	}
	if err := st.observeModuleObject(m, inst, a.Slug, obj); err != nil {
		t.Fatal(err)
	}
	events := []aggEvent{{ID: "e1", Actor: "用户", Text: "你好", ObjectID: "x", ObjectDisplay: "路人甲"}}
	reply, id, refs, err := st.callModuleReply(batch, events)
	if err != nil || reply != "收到" || id != "hub-1" || refs != 1 {
		t.Fatalf("reply=%q id=%q refs=%d err=%v", reply, id, refs, err)
	}
	if got.Project != "bridge-call" {
		t.Fatalf("[模组] 槽应为模组 ID，实际 %q", got.Project)
	}
	if !strings.Contains(got.Overview, "模组ID是「bridge-call」") ||
		!strings.Contains(got.Overview, "「编程群」是什么、可以做什么：这是来源功能；") ||
		!strings.Contains(got.Overview, "你在这里的名字是「小Q」，“用户”在这里的名字是「QQ阿辰」。") {
		t.Fatalf("概览句不完整：%q", got.Overview)
	}
	for _, forbidden := range []string{"路人甲", "群名片"} {
		if strings.Contains(got.Overview, forbidden) {
			t.Fatalf("对象不应进入模组概览：%s", got.Overview)
		}
	}
	if got.ModulePrompt != "" || got.Description != "" || got.Prompt != "" || got.Identity != "" {
		t.Fatalf("桥模型不应再拼接旧的分段字段：%+v", got)
	}
	if got.Member != a.Slug || got.Function != "invites" || got.Instance != "invites:g1" {
		t.Fatalf("批次字段不对：%+v", got)
	}
	if !strings.Contains(got.ObjectRelation, "对象：路人甲") || !strings.Contains(got.ObjectRelation, "来自 [bridge-call][编程群]") {
		t.Fatalf("再次遇到对象应注入其关系位置片：%q", got.ObjectRelation)
	}
	if len(got.Objects) != 1 || got.Objects[0].ID != "third:pbab:bridge-call:x" || got.Objects[0].Display != "路人甲" {
		t.Fatalf("回复请求应带宿主映射后的观察对象：%+v", got.Objects)
	}
}

func TestBridgeReplySystemUsesOneOverviewSentence(t *testing.T) {
	overview := "模组ID是「bridge-call」，[功能]有「我的资料」、「编程群」；「我的资料」是什么、可以做什么：读取资料；「编程群」是什么、可以做什么：在群里回应；你在这里的名字是「小Q」，“用户”在这里的名字是「QQ阿辰」。"
	sys := moduleReplySystemForBridge("BASE", overview, "编程群", "我对「小明」的印象（[bridge-call][编程群]）\n- 最近一次：2026-12-25", []moduleReplyEvent{{ID: "e1", Actor: "用户", Text: "你好"}})
	for _, want := range []string{
		overview,
		"当前回复的[功能]是「编程群」。",
		"# 我和这个对象\n我对「小明」的印象（[bridge-call][编程群]）",
	} {
		if !strings.Contains(sys, want) {
			t.Fatalf("回复系统提示缺少 %q：%s", want, sys)
		}
	}
	for _, old := range []string{"# 关于这个模组", "# 你在模组里的身份", "功能给你定的说法"} {
		if strings.Contains(sys, old) {
			t.Fatalf("桥模型不应再拼旧分段 %q：%s", old, sys)
		}
	}
	if strings.Contains(sys, "1. [用户]：你好") {
		t.Fatalf("房间正文应由信息统筹提供，不应再拼 events 正文块：%s", sys)
	}
}
