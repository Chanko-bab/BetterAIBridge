package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func pageSlotsEqual(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func TestResolvedPageSlotsDefault(t *testing.T) {
	got := resolvedPageSlots(ModuleManifest{})
	if !pageSlotsEqual(got, defaultPageSlots) {
		t.Fatalf("无 page 应给默认顺序：%v", got)
	}
}

func TestResolvedPageSlotsDeclaredOrder(t *testing.T) {
	m := ModuleManifest{Page: []PageSlot{{Slot: "log"}, {Slot: "functions"}, {Slot: "config"}}}
	got := resolvedPageSlots(m)
	want := []string{"log", "functions", "config", "binding", "context", "conversations", "actions", "audit", "rpc"}
	if !pageSlotsEqual(got, want) {
		t.Fatalf("声明顺序应在前、其余按默认补后：%v", got)
	}
	// 重复声明只出一次；identity 与空 slot 被忽略。
	m.Page = append(m.Page, PageSlot{Slot: "log"}, PageSlot{Slot: "identity"}, PageSlot{Slot: ""})
	if got := resolvedPageSlots(m); len(got) != len(want) {
		t.Fatalf("去重后应仍是 %d 栏：%v", len(want), got)
	}
}

func TestValidateModulePage(t *testing.T) {
	ok := ModuleManifest{
		Page:  []PageSlot{{Slot: "functions"}, {Slot: "config", Hidden: true}},
		Views: []ModuleViewSlot{{Key: "board", Title: "看板"}},
	}
	if issues := validateModulePage(ok); len(issues) != 0 {
		t.Fatalf("合法声明不应报错：%+v", issues)
	}

	cases := []struct {
		name  string
		m     ModuleManifest
		field string
		want  string
	}{
		{"identity", ModuleManifest{Page: []PageSlot{{Slot: "identity"}}}, "page[0]", "第 1 栏"},
		{"未知栏", ModuleManifest{Page: []PageSlot{{Slot: "nope"}}}, "page[0]", "未知栏"},
		{"空 slot", ModuleManifest{Page: []PageSlot{{Slot: " "}}}, "page[0]", "slot 为空"},
		{"重复栏", ModuleManifest{Page: []PageSlot{{Slot: "log"}, {Slot: "log"}}}, "page[1]", "重复声明"},
		{"未声明视图", ModuleManifest{Page: []PageSlot{{Slot: "view-board"}}}, "page[0]", "未知 key"},
		{"重复视图", ModuleManifest{
			Page:  []PageSlot{{Slot: "view-board"}, {Slot: "view-board"}},
			Views: []ModuleViewSlot{{Key: "board"}},
		}, "page[1]", "重复声明"},
	}
	for _, c := range cases {
		issues := validateModulePage(c.m)
		if len(issues) == 0 {
			t.Fatalf("%s：应报错", c.name)
		}
		found := false
		for _, is := range issues {
			if is.Field == c.field && strings.Contains(is.Message, c.want) {
				found = true
			}
		}
		if !found {
			t.Fatalf("%s：期望 %s 含 %q，实际 %+v", c.name, c.field, c.want, issues)
		}
	}

	// 21 栏 → 超限。
	tooMany := ModuleManifest{}
	for i := 0; i < 21; i++ {
		tooMany.Page = append(tooMany.Page, PageSlot{Slot: "log"})
	}
	issues := validateModulePage(tooMany)
	hit := false
	for _, is := range issues {
		if is.Field == "page" && strings.Contains(is.Message, "超过 20") {
			hit = true
		}
	}
	if !hit {
		t.Fatalf("21 栏应报超限：%+v", issues)
	}
}

func TestInstallRejectsBadPage(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	dir := filepath.Join(st.modulesRoot(), "pagebad")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `{"app": "` + appVersion + `", "id": "pagebad", "name": "坏栏", "version": "0.1.0",
  "entry": "run.cmd",
  "page": [{"slot": "identity"}]}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	check := checkModuleDir(dir)
	if check.OK {
		t.Fatalf("identity 栏应让校验失败：%+v", check)
	}
}
