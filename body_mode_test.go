package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func countBodyHubEvents(k *Kernel) int {
	n := 0
	for _, e := range k.hub.Recent(50) {
		if e.Function == FuncBody {
			n++
		}
	}
	return n
}

func TestBodyModeDefaultPersistenceAndConditionPrompt(t *testing.T) {
	k := directorTestKernel(t)
	if got := k.BodyMode(); got != BodyModeAuto {
		t.Fatalf("默认应为 auto，got %q", got)
	}
	if got := k.BodyConditionPrompt(); got != "" {
		t.Fatalf("auto 不应有身体条件提示: %q", got)
	}

	actions := k.ActiveBodyActions()
	if len(actions) != 3 {
		t.Fatalf("应有 3 个当前可执行语义动作: %+v", actions)
	}
	names := map[string]string{}
	for _, a := range actions {
		if a.Action == "" || a.Action == "small_nod" || a.Action == "glance_left" || a.Action == "tilt_head_left" {
			t.Fatalf("Action 泄露了形 id 或为空: %+v", a)
		}
		if a.Description == "" {
			t.Fatalf("Description 不应为空: %+v", a)
		}
		names[a.Action] = a.Description
	}
	if names["轻点头"] != "应和" || names["歪头向左"] != "好奇/卖萌" || names["移开视线"] == "" {
		t.Fatalf("语义动作/说明映射不对: %+v", names)
	}

	if err := k.SetBodyMode("active"); err != nil {
		t.Fatalf("切主动机失败: %v", err)
	}
	if got := k.BodyMode(); got != BodyModeActive {
		t.Fatalf("切换后 mode=%q", got)
	}
	b, err := os.ReadFile(k.bodyModePath())
	if err != nil {
		t.Fatalf("应写入 body_mode.json: %v", err)
	}
	if !strings.Contains(string(b), `"active"`) {
		t.Fatalf("模式文件内容不对: %s", b)
	}
	prompt := k.BodyConditionPrompt()
	for _, want := range []string{"## 身体", "屏幕上的化身", "轻点头", "应和", "歪头向左", "好奇/卖萌", "body", "动作名", "不能代替你开口"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("主动机条件提示缺少 %q:\n%s", want, prompt)
		}
	}
	for _, banned := range []string{"small_nod", "glance_left", "tilt_head_left", "shape", "behavior", "档位"} {
		if strings.Contains(prompt, banned) {
			t.Fatalf("条件提示不应包含 %q:\n%s", banned, prompt)
		}
	}

	// 模式持久化：新内核实例（同一 agentDir）从 body_mode.json 恢复 active。
	k2 := &Kernel{agentDir: k.agentDir}
	if got := k2.BodyMode(); got != BodyModeActive {
		t.Fatalf("重启后应从文件恢复 active，got %q", got)
	}
	// 非法值不改变旧模式与文件。
	if err := k.SetBodyMode("off"); err == nil {
		t.Fatal("off 不是合法模式")
	}
	if got := k.BodyMode(); got != BodyModeActive {
		t.Fatalf("非法切换后应保持 active，got %q", got)
	}
	if err := k.SetBodyMode("auto"); err != nil {
		t.Fatalf("切回 auto 失败: %v", err)
	}
	if got := k.BodyConditionPrompt(); got != "" {
		t.Fatalf("切回 auto 后条件提示应消失: %q", got)
	}
}

func TestAppServiceBodyModeDelegatesToKernel(t *testing.T) {
	k := directorTestKernel(t)
	svc := &AppService{kernel: k}
	if got := svc.BodyMode(); got != BodyModeAuto {
		t.Fatalf("AppService 默认应为 auto，got %q", got)
	}
	if err := svc.SetBodyMode("active"); err != nil {
		t.Fatalf("AppService 切主动机失败: %v", err)
	}
	if got := svc.BodyMode(); got != BodyModeActive {
		t.Fatalf("AppService 读回 active 失败: %q", got)
	}
	empty := &AppService{}
	if got := empty.BodyMode(); got != BodyModeAuto {
		t.Fatalf("无内核窗口应回退 auto: %q", got)
	}
	if err := empty.SetBodyMode("active"); err == nil {
		t.Fatal("无内核窗口切换应返回错误")
	}
}

func TestSetBodyModeWriteFailureKeepsOldMode(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "entity"), 0o755); err != nil {
		t.Fatal(err)
	}
	// entity/config 是文件而不是目录，使 body_mode.json 的写入失败。
	if err := os.WriteFile(filepath.Join(root, "entity", "config"), []byte("blocked"), 0o644); err != nil {
		t.Fatal(err)
	}
	k := &Kernel{agentDir: root}
	if got := k.BodyMode(); got != BodyModeAuto {
		t.Fatalf("默认 auto，got %q", got)
	}
	if err := k.SetBodyMode(BodyModeActive); err == nil {
		t.Fatal("写入失败应返回错误")
	}
	if got := k.BodyMode(); got != BodyModeAuto {
		t.Fatalf("写失败不得切换内存模式，got %q", got)
	}
}

func TestBuildBodyActionBindingsSkipsShapeIDsAndDuplicates(t *testing.T) {
	bindings := buildBodyActionBindings([]BodyVocabEntry{
		{Kind: "action", ID: "small_nod", Label: "small_nod"}, // 标签等于形 id：必须跳过
		{Kind: "action", ID: "nod_deep", Label: "深点头（郑重/致歉）"},
		{Kind: "action", ID: "nod_double", Label: "深点头（重复）"}, // 语义名重复：后者跳过
		{Kind: "action", ID: "tilt_head_left", Label: "歪头向左"},
	})
	if len(bindings) != 2 {
		t.Fatalf("应只保留 2 个语义动作，got %+v", bindings)
	}
	if bindings[0].Info.Action != "深点头" || bindings[0].Info.Description != "郑重/致歉" || bindings[0].ShapeID != "nod_deep" {
		t.Fatalf("首条映射不对: %+v", bindings[0])
	}
	if bindings[1].Info.Action != "歪头向左" || bindings[1].ShapeID != "tilt_head_left" || bindings[1].Info.Description == "" {
		t.Fatalf("无括号标签应整体作语义名: %+v", bindings[1])
	}
	for _, b := range bindings {
		if b.Info.Action == "small_nod" {
			t.Fatalf("形 id 不应成为语义动作: %+v", b)
		}
	}
}

func TestRunBodyActionActiveMapsSemanticActionToShape(t *testing.T) {
	k := directorTestKernel(t)
	sink := installBodyCommandSink(k)
	if err := k.SetBodyMode(BodyModeActive); err != nil {
		t.Fatalf("切主动机失败: %v", err)
	}
	d := k.bodyDirector
	var modelCalls int32
	d.chooseAction = func(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
		atomic.AddInt32(&modelCalls, 1)
		return BodyActionChoice{Action: "轻点头"}, true
	}
	beforeBodyEvents := countBodyHubEvents(k)

	res, err := k.RunBodyAction("轻点头")
	if err != nil {
		t.Fatalf("主动机执行语义动作失败: %v", err)
	}
	if !strings.Contains(res, "轻点头") || strings.Contains(res, "small_nod") {
		t.Fatalf("工具返回应只含语义名: %q", res)
	}
	cmds := sink.snapshot()
	if len(cmds) != 1 || cmds[0].Kind != "action" || cmds[0].ID != "small_nod" || cmds[0].Priority != 0 || cmds[0].Source != "active" {
		t.Fatalf("主动机命令映射不对: %+v", cmds)
	}
	// 完整 label 也可作为语义别名接受；内部形 id 绝不接受。
	if _, err := k.RunBodyAction("轻点头（应和）"); err != nil {
		t.Fatalf("完整语义 label 应可解析: %v", err)
	}
	if _, err := k.RunBodyAction("small_nod"); err == nil {
		t.Fatal("形 id 不能当作主动机动作")
	}
	if _, err := k.RunBodyAction("不存在的动作"); err == nil {
		t.Fatal("目录外动作应被拒绝")
	}
	if got := atomic.LoadInt32(&modelCalls); got != 0 {
		t.Fatalf("RunBodyAction 不应调用动作模型，got %d", got)
	}
	if got := countBodyHubEvents(k); got != beforeBodyEvents {
		t.Fatalf("RunBodyAction 自己不应写 [身体] 事件: before=%d after=%d", beforeBodyEvents, got)
	}
	if len(sink.snapshot()) != 2 {
		t.Fatalf("两次有效主动机动作应各派发一条命令: %+v", sink.snapshot())
	}

	// 自动机模式下主动机入口必须拒绝，且不派发。
	if err := k.SetBodyMode(BodyModeAuto); err != nil {
		t.Fatalf("切回 auto 失败: %v", err)
	}
	if _, err := k.RunBodyAction("轻点头"); err == nil {
		t.Fatal("auto 模式下 RunBodyAction 应失败")
	}
	if len(sink.snapshot()) != 2 {
		t.Fatalf("auto 模式不应再派发主动机命令: %+v", sink.snapshot())
	}
	if got := k.BodyConditionPrompt(); got != "" {
		t.Fatalf("auto 条件提示应为空: %q", got)
	}
}

func TestRunBodyActionRejectsWhenNoSemanticActions(t *testing.T) {
	k := newTestKernel(t, "阿辰") // 未收到 BodyReport：没有可用动作
	if err := k.SetBodyMode(BodyModeActive); err != nil {
		t.Fatalf("切主动机失败: %v", err)
	}
	if actions := k.ActiveBodyActions(); len(actions) != 0 {
		t.Fatalf("未加载词汇表时不应有动作: %+v", actions)
	}
	if _, err := k.RunBodyAction("轻点头"); err == nil {
		t.Fatal("无可用动作时应失败")
	}
	if p := k.BodyConditionPrompt(); !strings.Contains(p, "没有可用的身体动作") {
		t.Fatalf("主动机无动作时条件提示应说明没有可用动作: %q", p)
	}
}
