package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestEmitFillsIntentFromFunction(t *testing.T) {
	h := NewHub(t.TempDir())
	cases := []struct {
		fn   string
		want string
	}{
		{FuncChat, IntentReply},
		{FuncRecall, IntentReply},
		{FuncBrain, IntentHint},
		{FuncSystem, IntentHint},
	}
	for _, c := range cases {
		e := HubEvent{Function: c.fn, Text: "测试"}
		if ok, err := h.Emit(e); err != nil || !ok {
			t.Fatalf("%s: emit failed %v", c.fn, err)
		}
	}
	events := h.Recent(10)
	if len(events) != len(cases) {
		t.Fatalf("想要 %d 条，实际 %d", len(cases), len(events))
	}
	for i, c := range cases {
		if events[i].Intent != c.want {
			t.Fatalf("%s 的 intent 想要 %s，实际 %s", c.fn, c.want, events[i].Intent)
		}
	}
}

func TestHintDegradesAndDebugNeverWritesMemory(t *testing.T) {
	h := NewHub(t.TempDir())
	// 纯提示事件：功能本来是 write，但没显式给 memory 时降成 digest。
	if ok, _ := h.Emit(HubEvent{Function: FuncChat, Text: "顺口一句提示", Intent: IntentHint}); !ok {
		t.Fatal("hint 事件没写进去")
	}
	// debug 可见性即使显式要求写记忆，也必须降成 skip。
	if ok, _ := h.Emit(HubEvent{Function: FuncChat, Text: "调试", Visibility: VisibilityDebug, Memory: MemoryWrite}); !ok {
		t.Fatal("debug 事件没写进去")
	}
	events := h.Recent(10)
	if events[0].Memory != MemoryDigest {
		t.Fatalf("hint 默认该降为 digest，实际 %s", events[0].Memory)
	}
	if events[1].Memory != MemorySkip || MemoryWorthy(events[1]) {
		t.Fatalf("debug 事件不该写记忆，实际 %s", events[1].Memory)
	}
}

func TestExplicitWriteOnHintIsHonoured(t *testing.T) {
	// 相遇行是先写进记忆文件、再记 hub 的事件，调用方显式标 write。
	h := NewHub(t.TempDir())
	if ok, _ := h.Emit(HubEvent{
		Function: FuncBrain, Text: "今天，我开始认识「阿辰」。",
		Intent: IntentHint, Memory: MemoryWrite, Cooldown: "meet",
	}); !ok {
		t.Fatal("相遇事件没写进去")
	}
	events := h.Recent(1)
	if events[0].Memory != MemoryWrite || !MemoryWorthy(events[0]) {
		t.Fatalf("显式 write 该保留，实际 %s", events[0].Memory)
	}
}

func TestEmitKeepsReferences(t *testing.T) {
	h := NewHub(t.TempDir())
	if ok, _ := h.Emit(HubEvent{
		Function:   FuncRecall,
		Text:       "关于昨天：你说想去看海。",
		References: []string{"20260101T120000-7"},
	}); !ok {
		t.Fatal("回忆事件没写进去")
	}
	events := h.Recent(1)
	if len(events[0].References) != 1 || events[0].References[0] != "20260101T120000-7" {
		t.Fatalf("引用没保存：%+v", events[0].References)
	}
}

func TestBuiltinFunctionCatalog(t *testing.T) {
	specs := BuiltinFunctions()
	if len(specs) != 9 {
		t.Fatalf("内置功能应有 9 个（现场已退场），实际 %d", len(specs))
	}
	byID := map[string]FunctionSpec{}
	for _, s := range specs {
		byID[s.ID] = s
		for _, c := range s.Capabilities {
			if !validCapability(c) {
				t.Fatalf("%s 声明了未知能力 %s", s.ID, c)
			}
		}
	}
	if byID[FuncChat].DefaultIntent != IntentReply || byID[FuncChat].Memory != MemoryWrite {
		t.Fatalf("聊天功能默认值不对：%+v", byID[FuncChat])
	}
	if byID[FuncBrain].DefaultIntent != IntentHint {
		t.Fatalf("大脑功能默认意图不对：%+v", byID[FuncBrain])
	}
	if byID[FuncSmallBrain].DefaultIntent != IntentHint || byID[FuncSmallBrain].Memory != MemorySkip {
		t.Fatalf("小脑功能默认值不对：%+v", byID[FuncSmallBrain])
	}
	if byID[FuncPresence].DefaultIntent != IntentHint || byID[FuncPresence].Memory != MemorySkip {
		t.Fatalf("状态功能默认值不对：%+v", byID[FuncPresence])
	}
	if byID[FuncDebug].DefaultIntent != IntentHint || byID[FuncDebug].Memory != MemorySkip {
		t.Fatalf("调试功能默认值不对：%+v", byID[FuncDebug])
	}
	if byID[FuncTool].DefaultIntent != IntentReply || byID[FuncTool].Memory != MemorySkip {
		t.Fatalf("关系网工具默认值不对：%+v", byID[FuncTool])
	}
	if _, ok := byID[FuncSystem]; ok {
		t.Fatalf("现场应已从内置功能目录退场：%+v", specs)
	}
	if e := (HubEvent{Function: FuncPresence, Text: "上线了"}); defaultIntent(e) != IntentHint || classifyMemory(e) != MemorySkip {
		t.Fatalf("状态事件应只作提示且不写记忆")
	}
	// 旧 [现场] 事件仍按原语义兼容读取（hint / 不写记忆），只是不再作为内置功能出现。
	if e := (HubEvent{Function: FuncSystem, Text: "场景：BAB → 家"}); defaultIntent(e) != IntentHint || classifyMemory(e) != MemorySkip {
		t.Fatalf("旧现场事件兼容语义变了")
	}
}

func TestBridgeRegisterValidates(t *testing.T) {
	reg := &bridgeRegistry{}
	good := ModuleRegistration{
		ModuleID:    "qq",
		ProjectID:   "QQ",
		DisplayName: "QQ 桥",
		Functions: []FunctionSpec{{
			ID: "qq_chat", DisplayName: "QQ 聊天",
			Capabilities:  []string{CapReplyable},
			DefaultIntent: IntentReply,
			Memory:        MemoryWrite,
		}},
	}
	if issues := reg.Register(good); len(issues) != 0 {
		t.Fatalf("合法注册被拒：%+v", issues)
	}
	if len(reg.List()) != 1 {
		t.Fatal("注册后列表为空")
	}

	bad := ModuleRegistration{ModuleID: "bad", ProjectID: "bad", DisplayName: "坏模块", Functions: []FunctionSpec{
		{ID: "f1", Capabilities: []string{"telepathy"}, DefaultIntent: "shout", Memory: "maybe"},
		{ID: "f1", Capabilities: []string{CapHintOnly}, DefaultIntent: IntentHint},
	}}
	issues := reg.Register(bad)
	if len(issues) < 4 {
		t.Fatalf("非法注册至少该报 4 条，实际 %d：%+v", len(issues), issues)
	}
	if len(reg.List()) != 1 {
		t.Fatal("非法注册不该进列表")
	}
}

func TestBridgeProjectIDMustBeUnique(t *testing.T) {
	reg := &bridgeRegistry{}
	first := ModuleRegistration{ModuleID: "a", ProjectID: "SAME", DisplayName: "A", Functions: []FunctionSpec{
		{ID: "af", Capabilities: []string{CapReplyable}, DefaultIntent: IntentReply},
	}}
	if issues := reg.Register(first); len(issues) != 0 {
		t.Fatalf("第一个注册失败：%+v", issues)
	}
	second := ModuleRegistration{ModuleID: "b", ProjectID: "SAME", DisplayName: "B", Functions: []FunctionSpec{
		{ID: "bf", Capabilities: []string{CapReplyable}, DefaultIntent: IntentReply},
	}}
	issues := reg.Register(second)
	if len(issues) == 0 || issues[0].Field != "project_id" {
		t.Fatalf("重复 project_id 没被拦住：%+v", issues)
	}
}

func TestLoadBridgeRegistrationsFromModulesDir(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "qq")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := map[string]any{
		"id": "qq", "name": "QQ", "version": "0.6.5",
		"bridge": map[string]any{
			"project_id":   "QQ",
			"display_name": "QQ 模组",
			"introduction": "把 QQ 消息接进来",
			"functions": []map[string]any{{
				"id": "qq_chat", "displayName": "QQ 聊天",
				"capabilities":  []string{"replyable"},
				"defaultIntent": "reply",
				"memory":        "write",
			}},
		},
	}
	b, _ := json.Marshal(manifest)
	if err := os.WriteFile(filepath.Join(dir, "module.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	modules, issues := LoadBridgeRegistrations(root)
	if len(issues) != 0 {
		t.Fatalf("不该有校验问题：%+v", issues)
	}
	if len(modules) != 1 || modules[0].ProjectID != "QQ" || len(modules[0].Functions) != 1 {
		t.Fatalf("解析结果不对：%+v", modules)
	}
	// 没有 modules 目录时应当是安静的空列表，不是错误。
	modules, issues = LoadBridgeRegistrations(filepath.Join(root, "nope"))
	if len(modules) != 0 || len(issues) != 0 {
		t.Fatal("缺失目录应当返回空")
	}
}
