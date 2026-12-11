package main

import (
	"testing"
)

// TestApplyRegisterSuggestions 是 P5 的验收核心：动作响应里的 register 建议
// 按清单 registration 落成实例（approval → 待审批；auto → 直接生效），且幂等。
func TestApplyRegisterSuggestions(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	writeFunctionModule(t, st.modulesRoot(), "act", "approval")

	out := map[string]any{
		"ok": true,
		"register": []any{
			map[string]any{"kind": "msg", "local": "12345", "name": "家人群"},
		},
	}
	ids := st.applyRegisterSuggestions("act", out)
	if len(ids) != 1 || ids[0] != "msg:12345" {
		t.Fatalf("应注册 msg:12345，得到 %v", ids)
	}
	inst, err := st.RegisterFunction("act", "msg", "12345", "家人群")
	if err != nil {
		t.Fatal(err)
	}
	if inst.Status != FunctionPending {
		t.Fatalf("approval 下应待审批，得到 %s", inst.Status)
	}

	// 同一建议再来一次应是同一个实例，不产生重复。
	ids2 := st.applyRegisterSuggestions("act", out)
	if len(ids2) != 1 || ids2[0] != "msg:12345" {
		t.Fatalf("重复建议应幂等：%v", ids2)
	}

	// auto 的模组直接生效。
	writeFunctionModule(t, st.modulesRoot(), "auto", "auto")
	ids3 := st.applyRegisterSuggestions("auto", map[string]any{
		"register": []any{map[string]any{"kind": "notice", "local": "dm", "name": "私聊"}},
	})
	if len(ids3) != 1 {
		t.Fatalf("auto 应注册：%v", ids3)
	}
	inst3, err := st.RegisterFunction("auto", "notice", "dm", "私聊")
	if err != nil {
		t.Fatal(err)
	}
	if inst3.Status != FunctionActive {
		t.Fatalf("auto 下应 active，得到 %s", inst3.Status)
	}

	// 缺字段的建议被跳过，不 panic。
	if got := st.applyRegisterSuggestions("act", map[string]any{
		"register": []any{map[string]any{"kind": "msg"}},
	}); len(got) != 0 {
		t.Fatalf("缺 local 应跳过：%v", got)
	}
}
