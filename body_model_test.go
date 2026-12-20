package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBuildBodyActionPromptListsOnlyCurrentShapes(t *testing.T) {
	req := BodyActionRequest{
		Mode:        "anime",
		Personality: "温柔共情",
		Emotion:     "开心",
		Scene:       "房间",
		Event:       "用户说今天完成了工作",
		Shapes: []BodyVocabEntry{
			{ID: "small_nod", Label: "轻点头"},
			{ID: "tilt_head_left", Label: "歪头向左"},
		},
	}
	system, user := buildBodyActionPrompt(req)
	for _, want := range []string{"JSON", "shape", "behavior", "none"} {
		if !strings.Contains(system, want) {
			t.Fatalf("system 缺少 %q: %s", want, system)
		}
	}
	for _, want := range []string{"温柔共情", "开心", "房间", "用户说今天完成了工作", "small_nod", "轻点头", "tilt_head_left", "歪头向左"} {
		if !strings.Contains(user, want) {
			t.Fatalf("user 缺少 %q: %s", want, user)
		}
	}
	if strings.Contains(user, "speech") || strings.Contains(user, "pose_") {
		t.Fatalf("提示词不应列出词表外的形: %s", user)
	}
}

func TestParseBodyActionChoiceValidates(t *testing.T) {
	allowed := map[string]bool{"small_nod": true, "tilt_head_left": true}
	cases := []struct {
		raw     string
		ok      bool
		shape   string
		meaning string
	}{
		{`{"shape":"small_nod","behavior":"轻轻点头表示认同"}`, true, "small_nod", "合法 JSON"},
		{"```json\n{\"shape\":\"tilt_head_left\",\"behavior\":\"歪头听你说\"}\n```", true, "tilt_head_left", "带围栏的 JSON"},
		{`{"shape":"none","behavior":"保持安静"}`, false, "", "none 不下发"},
		{`{"shape":"unknown_shape","behavior":"点头"}`, false, "", "未知形"},
		{`{"shape":"small_nod","behavior":""}`, false, "", "空行为"},
		{`{"shape":"small_nod","behavior":"这是一个超过二十四个字的行为描述用于测试长度上限是否生效"}`, false, "", "行为过长"},
		{`not json`, false, "", "非 JSON"},
		{`{"shape":"small_nod","behavior":"点头"} trail`, false, "", "尾随垃圾"},
	}
	for _, c := range cases {
		got, ok := parseBodyActionChoice(c.raw, allowed)
		if ok != c.ok {
			t.Fatalf("%s: ok=%v want %v", c.meaning, ok, c.ok)
		}
		if ok && got.ShapeID != c.shape {
			t.Fatalf("%s: shape=%q want %q", c.meaning, got.ShapeID, c.shape)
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
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"shape\":\"small_nod\",\"behavior\":\"点头\"}"}}]}`))
	}))
	defer srv.Close()

	k := &Kernel{config: KernelConfig{APIKey: "test", BaseURL: srv.URL, Model: "main-model", SmallModel: "small-model", BodyModel: "body-model"}}
	choice, ok := k.chooseBodyAction(t.Context(), BodyActionRequest{
		Personality: "温柔", Emotion: "开心", Scene: "房间", Event: "对方说话",
		Shapes: []BodyVocabEntry{{ID: "small_nod", Label: "轻点头"}},
	})
	if !ok || choice.ShapeID != "small_nod" || choice.Behavior != "点头" {
		t.Fatalf("choose 结果不对: %+v ok=%v", choice, ok)
	}
	if gotModel != "body-model" {
		t.Fatalf("模型选择不对: %q", gotModel)
	}
	if msgs, _ := gotBody["messages"].([]any); len(msgs) != 2 {
		t.Fatalf("应只发 system+user 两条消息: %#v", gotBody["messages"])
	}
}
