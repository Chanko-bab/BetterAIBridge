package main

import (
	"strings"
	"testing"
)

func TestGateBookOccupyConflictRelease(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.OccupyGate("tts", "gate-a", 1); err != nil {
		t.Fatalf("首次占用失败：%v", err)
	}
	if err := st.OccupyGate("tts", "gate-a", 1); err != nil {
		t.Fatalf("重复占用同一扇门应幂等：%v", err)
	}
	err = st.OccupyGate("tts", "gate-b", 1)
	if err == nil || !strings.Contains(err.Error(), "已被 gate-a 占用") {
		t.Fatalf("冲突文案不对：%v", err)
	}
	// 别人释放不动我的门。
	st.ReleaseGate("tts", "gate-b")
	if _, ok := st.GateOccupant("tts"); !ok {
		t.Fatal("非占用者释放不应清门")
	}
	st.ReleaseGate("tts", "gate-a")
	if _, ok := st.GateOccupant("tts"); ok {
		t.Fatal("占用者释放后门应为空")
	}
}

func TestGateBookVersionRules(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	err = st.OccupyGate("tts", "gate-a", 2)
	if err == nil || !strings.Contains(err.Error(), "契约 v1") {
		t.Fatalf("system 门版本不符应拒绝：%v", err)
	}
	// 占位门契约未冻结：任意版本都收。
	if err := st.OccupyGate("tools.web", "gate-web", 3); err != nil {
		t.Fatalf("占位门不该校验版本：%v", err)
	}
	if _, ok := st.GateOccupant("tools.web"); !ok {
		t.Fatal("占位门应登记占有人")
	}
	if err := st.OccupyGate("nope", "gate-x", 1); err == nil {
		t.Fatal("未知门应拒绝")
	}
}
