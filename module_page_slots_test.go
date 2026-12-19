package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestModulePageSlotsLifecycle(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	writeFunctionModule(t, st.modulesRoot(), "slots", "auto")

	slots, err := st.ModulePageSlots("slots")
	if err != nil || len(slots) != 0 {
		t.Fatalf("空时应为空表：%+v err=%v", slots, err)
	}

	a, err := st.AddModulePageSlot("slots", "第一栏")
	if err != nil || a.ID != "slot-1" {
		t.Fatalf("add1：%+v err=%v", a, err)
	}
	b, err := st.AddModulePageSlot("slots", "第二栏")
	if err != nil || b.ID != "slot-2" {
		t.Fatalf("add2：%+v err=%v", b, err)
	}

	// 删中间再加：复用空位。
	if err := st.RemoveModulePageSlot("slots", "slot-1"); err != nil {
		t.Fatal(err)
	}
	c, err := st.AddModulePageSlot("slots", "补位栏")
	if err != nil || c.ID != "slot-1" {
		t.Fatalf("复用空位：%+v err=%v", c, err)
	}

	// 重启后仍读得到。
	st2 := &Store{Root: root}
	slots, err = st2.ModulePageSlots("slots")
	if err != nil || len(slots) != 2 {
		t.Fatalf("重启读回：%+v err=%v", slots, err)
	}
	if slots[0].ID != "slot-1" || slots[0].Title != "补位栏" {
		t.Fatalf("顺序/内容不对：%+v", slots)
	}

	// 上限 20。
	for i := len(slots); i < modulePageSlotsMax; i++ {
		if _, err := st.AddModulePageSlot("slots", "填充"); err != nil {
			t.Fatalf("第 %d 栏失败：%v", i+1, err)
		}
	}
	if _, err := st.AddModulePageSlot("slots", "超限"); err == nil || !strings.Contains(err.Error(), "上限") {
		t.Fatalf("超限应报错：%v", err)
	}

	// 标题必填。
	if _, err := st.AddModulePageSlot("slots", "  "); err == nil {
		t.Fatal("空标题应报错")
	}
	// 删不存在的栏报错。
	if err := st.RemoveModulePageSlot("slots", "slot-99"); err == nil {
		t.Fatal("删不存在应报错")
	}

	// 坏文件按空表处理。
	if err := os.WriteFile(filepath.Join(st.ModuleDir("slots"), "page.json"), []byte("{bad"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := st.ModulePageSlots("slots"); err != nil || len(got) != 0 {
		t.Fatalf("坏文件应退回空表：%+v err=%v", got, err)
	}
}
