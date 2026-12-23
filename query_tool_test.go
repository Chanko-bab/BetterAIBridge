package main

import (
	"strings"
	"testing"
)

func TestExtractQuerySyntax(t *testing.T) {
	req, cleaned, ok := ExtractQuery("〔查询：对象 库容〕我在呢。")
	if !ok || req.Kind != "object" || req.Target != "库容" || cleaned != "我在呢。" {
		t.Fatalf("对象查询解析不对：%+v %q", req, cleaned)
	}
	req, _, ok = ExtractQuery("〔查询：功能 BAB〕")
	if !ok || req.Kind != "function" || req.Scope != "BAB" {
		t.Fatalf("BAB查询解析不对：%+v", req)
	}
	req, _, ok = ExtractQuery("〔查询：功能 模组:QQ 天气〕")
	if !ok || req.Scope != "模组:QQ" || req.Target != "天气" {
		t.Fatalf("模组查询解析不对：%+v", req)
	}
	req, _, ok = ExtractQuery("〔关系网：枫〕")
	if !ok || req.Kind != "object" || req.Target != "枫" {
		t.Fatalf("旧标记应兼容为对象查询：%+v", req)
	}
	if _, cleaned, ok := ExtractQuery("没有标记"); ok || cleaned != "没有标记" {
		t.Fatalf("无标记不该触发")
	}
}

func TestQueryBuiltinFunctions(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	got, ok := st.QueryFunctions("agent-x", "BAB")
	if !ok {
		t.Fatal("BAB功能应能列出")
	}
	for _, want := range []string{FuncChat, FuncRecall, FuncBrain, FuncSmallBrain, FuncEmotion, FuncPresence, FuncDebug} {
		if !strings.Contains(got, want) {
			t.Fatalf("BAB清单缺 %s：%s", want, got)
		}
	}
	if strings.Contains(got, FuncSystem) {
		t.Fatalf("现场已退场，BAB功能清单不应再列出：%s", got)
	}
	if strings.Contains(got, "callable") || strings.Contains(got, "replyable") {
		t.Fatalf("不该带能力标签：%s", got)
	}
	if legacy, ok := st.QueryFunctions("agent-x", "启动器"); !ok || legacy != got {
		t.Fatalf("旧称“启动器”应兼容映射到 BAB：%s", legacy)
	}
}

func TestQueryModuleFunctionsMissForUnknown(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	if _, ok := st.QueryFunctions("agent-x", "模组:不存在"); ok {
		t.Fatal("不存在的模组不该被列出")
	}
}

// 查询事件只用 Ask 三字段描述，结果不落库。
func TestQueryAskEventLine(t *testing.T) {
	e := HubEvent{At: "2026-12-13 18:00", Project: ProjectBAB, Function: FuncTool, Actor: ActorAgent,
		AskKind: "function", AskScope: "BAB"}
	if got := e.LineWith(Agent{Name: "库容"}); !strings.Contains(got, "[查询][我]：功能·BAB") {
		t.Fatalf("查询行渲染不对：%s", got)
	}
}
