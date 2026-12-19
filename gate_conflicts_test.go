package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestGateConflictsSingleHeldByOther single 门被别的已装模组占着 → 一条冲突，带对方名字。
func TestGateConflictsSingleHeldByOther(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	holder := writeGateModule(t, src, "gate-a", []string{"tts"}, "unbound")
	if _, err := st.InstallModule(holder, false); err != nil {
		t.Fatal(err)
	}
	if err := st.OccupyGate("tts", "gate-a", 1); err != nil {
		t.Fatal(err)
	}
	conflicts, err := st.GateConflicts(ModuleManifest{ID: "gate-b", Framework: &ModuleFramework{Type: "gate"}, Gates: []GateClaim{{Name: "tts", Version: 1}}})
	if err != nil {
		t.Fatalf("GateConflicts: %v", err)
	}
	if len(conflicts) != 1 {
		t.Fatalf("conflicts = %+v, want 1", conflicts)
	}
	c := conflicts[0]
	if c.Gate != "tts" || c.Holder != "gate-a" || c.Multi {
		t.Fatalf("conflict = %+v", c)
	}
	if !strings.Contains(c.HolderName, "门模组") {
		t.Errorf("holderName = %q", c.HolderName)
	}
	if !strings.Contains(c.text(), "已被") {
		t.Errorf("text = %q", c.text())
	}
}

// TestGateConflictsMultiHeldByOther multi 门也报，但文案说明 multi。
func TestGateConflictsMultiHeldByOther(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := st.OccupyGate("memory.write", "gate-a", 1); err != nil {
		t.Fatal(err)
	}
	m := ModuleManifest{ID: "gate-b", Framework: &ModuleFramework{Type: "gate"}, Gates: []GateClaim{{Name: "memory.write"}}}
	conflicts, err := st.GateConflicts(m)
	if err != nil {
		t.Fatalf("GateConflicts: %v", err)
	}
	if len(conflicts) != 1 || !conflicts[0].Multi {
		t.Fatalf("conflicts = %+v", conflicts)
	}
	if !strings.Contains(conflicts[0].text(), "多实现门") {
		t.Errorf("text = %q", conflicts[0].text())
	}
}

// TestGateConflictsOwnGateIsNotConflict 自己占的（重装/自检）不算冲突。
func TestGateConflictsOwnGateIsNotConflict(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := st.OccupyGate("tts", "gate-b", 1); err != nil {
		t.Fatal(err)
	}
	m := ModuleManifest{ID: "gate-b", Framework: &ModuleFramework{Type: "gate"}, Gates: []GateClaim{{Name: "tts"}}}
	if conflicts, err := st.GateConflicts(m); err != nil || len(conflicts) != 0 {
		t.Fatalf("conflicts = %+v err=%v", conflicts, err)
	}
}

// TestGateConflictsRejectsInvalidClaims 非法声明直接返回错误（未知门/绑定类）。
func TestGateConflictsRejectsInvalidClaims(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.GateConflicts(ModuleManifest{ID: "x", Framework: &ModuleFramework{Type: "gate"}, Gates: []GateClaim{{Name: "nope"}}}); err == nil {
		t.Fatal("unknown gate should error")
	}
	if _, err := st.GateConflicts(ModuleManifest{ID: "x", Gates: []GateClaim{{Name: "tts"}}}); err == nil {
		t.Fatal("bound class should error")
	}
}

// TestCheckModuleSourceShowsGateConflicts 预检报冲突，但安装仍允许（v1 语义）。
func TestCheckModuleSourceShowsGateConflicts(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	holder := writeGateModule(t, src, "gate-a", []string{"tts"}, "unbound")
	if _, err := st.InstallModule(holder, false); err != nil {
		t.Fatal(err)
	}
	if err := st.OccupyGate("tts", "gate-a", 1); err != nil {
		t.Fatal(err)
	}
	newer := writeGateModule(t, src, "gate-c", []string{"tts"}, "unbound")
	check, err := st.CheckModuleSource(newer)
	if err != nil {
		t.Fatal(err)
	}
	if !check.OK {
		t.Fatalf("install must stay allowed: %s", check.summary())
	}
	if len(check.GateConflicts) != 1 || check.GateConflicts[0].Holder != "gate-a" {
		t.Fatalf("gateConflicts = %+v", check.GateConflicts)
	}
	if _, err := st.InstallModuleWith(newer, false, "", nil); err != nil {
		t.Fatalf("install with conflicting gate should pass: %v", err)
	}
}

// TestGateViewDeclaredListsOtherClaimants 门总览的「其他声明者」。
func TestGateViewDeclaredListsOtherClaimants(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	holder := writeGateModule(t, src, "gate-a", []string{"tts"}, "unbound")
	if _, err := st.InstallModule(holder, false); err != nil {
		t.Fatal(err)
	}
	other := writeGateModule(t, src, "gate-b", []string{"tts"}, "unbound")
	if _, err := st.InstallModule(other, false); err != nil {
		t.Fatal(err)
	}
	if err := st.OccupyGate("tts", "gate-a", 1); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st}
	views, err := svc.Gates()
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range views {
		if v.Name != "tts" {
			continue
		}
		if v.Owner != "gate-a" {
			t.Fatalf("owner = %q", v.Owner)
		}
		if len(v.Declared) != 1 || !strings.Contains(v.Declared[0], "门模组") {
			t.Fatalf("declared = %+v", v.Declared)
		}
		return
	}
	t.Fatal("tts view not found")
}

func TestGateConflictsNoGatesIsEmpty(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	got, err := st.GateConflicts(ModuleManifest{ID: "x"})
	if err != nil || got != nil {
		t.Fatalf("got = %+v err=%v", got, err)
	}
	_ = os.RemoveAll(filepath.Join(st.Root, "none"))
}
