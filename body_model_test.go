package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBuildBodyActionPromptUsesSessionWindowAndSemanticActions(t *testing.T) {
	req := BodyActionRequest{
		Window: []BodyActionLine{
			{Role: "user", Text: "今天完成了工作"},
			{Role: "assistant", Text: "辛苦啦，要不要休息一下？"},
			{Role: "user", Text: "好累啊"},
		},
		Actions: []BodyActionInfo{
			{Action: "轻点头", Description: "应和"},
			{Action: "歪头向左", Description: "好奇/卖萌"},
		},
	}
	system, user := buildBodyActionPrompt(req)
	all := system + "\n" + user
	for _, want := range []string{
		"JSON", "action", "none", "轻点头", "应和", "歪头向左", "好奇/卖萌",
		"对方", "智能体", "今天完成了工作", "辛苦啦，要不要休息一下？", "好累啊",
	} {
		if !strings.Contains(all, want) {
			t.Fatalf("prompt 缺少 %q:\n%s", want, all)
		}
	}
	for _, banned := range []string{
		"small_nod", "tilt_head_left", "shape", "behavior", "档位", "性格：", "情绪：", "触发事件", `"active"`, `"auto"`,
	} {
		if strings.Contains(all, banned) {
			t.Fatalf("prompt 不应包含 %q:\n%s", banned, all)
		}
	}
}

func TestParseBodyActionChoiceValidates(t *testing.T) {
	allowed := map[string]bool{"轻点头": true, "歪头向左": true}
	cases := []struct {
		raw     string
		ok      bool
		action  string
		meaning string
	}{
		{`{"action":"轻点头"}`, true, "轻点头", "合法语义动作"},
		{"```json\n{\"action\":\"歪头向左\"}\n```", true, "歪头向左", "带围栏的 JSON"},
		{`{"action":"none"}`, true, "none", "none 是正常无动作"},
		{`{"action":"small_nod"}`, false, "", "形/模板 id 不是可选动作"},
		{`{"shape":"small_nod","behavior":"点头"}`, false, "", "旧 shape/behavior 协议"},
		{`{"action":"轻点头","reason":"应和"}`, false, "", "未知字段"},
		{`{"action":""}`, false, "", "空动作"},
		{`{"action":"不存在"}`, false, "", "目录外动作"},
		{`not json`, false, "", "非 JSON"},
		{`{"action":"轻点头"} trail`, false, "", "尾随垃圾"},
		{`好的：{"action":"轻点头"}`, false, "", "前置解释文字"},
		{`{"action":"轻点头"}{"action":"歪头向左"}`, false, "", "第二个对象"},
	}
	for _, c := range cases {
		got, ok := parseBodyActionChoice(c.raw, allowed, nil)
		if ok != c.ok {
			t.Fatalf("%s: ok=%v want %v", c.meaning, ok, c.ok)
		}
		if ok && got.Action != c.action {
			t.Fatalf("%s: action=%q want %q", c.meaning, got.Action, c.action)
		}
	}
}

func TestBodyModelFallsBackInOrder(t *testing.T) {
	if got := bodyModelFor(KernelConfig{BodyModel: "b", SmallModel: "s", Model: "m"}); got != "b" {
		t.Fatalf("BodyModel 优先失败: %q", got)
	}
	if got := bodyModelFor(KernelConfig{SmallModel: "s", Model: "m"}); got != "s" {
		t.Fatalf("SmallModel 回退失败: %q", got)
	}
	if got := bodyModelFor(KernelConfig{Model: "m"}); got != "m" {
		t.Fatalf("Model 回退失败: %q", got)
	}
	if got := bodyModelFor(KernelConfig{BodyModel: "  ", SmallModel: " s ", Model: "m"}); got != "s" {
		t.Fatalf("空白 BodyModel 回退失败: %q", got)
	}
}

func TestChooseBodyActionUsesModelAndRejectsUnknown(t *testing.T) {
	// 用一个本地 HTTP 服务模拟 Chat Completions，不产生真实外网调用。
	var gotModel string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		gotModel, _ = gotBody["model"].(string)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"action\":\"轻点头\"}"}}]}`))
	}))
	defer srv.Close()

	k := &Kernel{config: KernelConfig{APIKey: "test", BaseURL: srv.URL, Model: "main-model", SmallModel: "small-model", BodyModel: "body-model"}}
	choice, ok := k.chooseBodyAction(t.Context(), BodyActionRequest{
		Window:  []BodyActionLine{{Role: "user", Text: "对方点了点头"}},
		Actions: []BodyActionInfo{{Action: "轻点头", Description: "应和"}},
	})
	if !ok || choice.Action != "轻点头" {
		t.Fatalf("choose 结果不对: %+v ok=%v", choice, ok)
	}
	if gotModel != "body-model" {
		t.Fatalf("模型选择不对: %q", gotModel)
	}
	msgs, _ := gotBody["messages"].([]any)
	if len(msgs) != 2 {
		t.Fatalf("应只发 system+user 两条消息: %#v", gotBody["messages"])
	}
	raw, _ := json.Marshal(gotBody["messages"])
	for _, banned := range []string{"small_nod", "shape", "behavior", "档位"} {
		if strings.Contains(string(raw), banned) {
			t.Fatalf("模型请求不应包含 %q: %s", banned, raw)
		}
	}
	// 旧协议返回值不是合法的新协议输出。
	oldRaw := `{"shape":"small_nod","behavior":"点头"}`
	if _, ok := parseBodyActionChoice(oldRaw, map[string]bool{"轻点头": true}, nil); ok {
		t.Fatal("旧 shape/behavior 输出应被拒绝")
	}
}
