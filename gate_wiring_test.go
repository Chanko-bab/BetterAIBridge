package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeGateModule 造一个声明了门的门模组目录（class 用 framework.type=gate）。
func writeGateModule(t *testing.T, root, id string, gates []string, frameworkType string) string {
	t.Helper()
	dir := filepath.Join(root, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	claims := make([]GateClaim, 0, len(gates))
	for _, name := range gates {
		claims = append(claims, GateClaim{Name: name, Version: 1})
	}
	raw, err := json.Marshal(claims)
	if err != nil {
		t.Fatal(err)
	}
	manifest := fmt.Sprintf(`{
  "app": "0.7.0", "id": %q, "name": "门模组", "version": "0.1.0",
  "kind": "exec", "entry": "run.cmd",
  "framework": {"type": %q},
  "gates": %s
}`, id, frameworkType, raw)
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "run.cmd"), []byte("@echo off\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestGateModuleInstallEnableDisable(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	dir := writeGateModule(t, src, "gate-tts", []string{"tts"}, "unbound")
	if _, err := st.InstallModule(dir, false); err != nil {
		t.Fatalf("门模组应能安装：%v", err)
	}
	if _, ok := st.GateOccupant("tts"); ok {
		t.Fatal("安装不该占门（占门发生在启用/启动）")
	}
	if err := st.SetModuleEnabled("gate-tts", true, ""); err != nil {
		t.Fatalf("启用门模组失败：%v", err)
	}
	occ, ok := st.GateOccupant("tts")
	if !ok || occ.Module != "gate-tts" {
		t.Fatalf("启用后应占门，实际 %+v ok=%v", occ, ok)
	}
	if err := st.SetModuleEnabled("gate-tts", false, ""); err != nil {
		t.Fatal(err)
	}
	if _, ok := st.GateOccupant("tts"); ok {
		t.Fatal("停用后应释放门")
	}
}

func TestGateModuleInstallRejectsUnknownGate(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	dir := writeGateModule(t, src, "gate-x", []string{"nope.gate"}, "unbound")
	_, err = st.InstallModule(dir, false)
	if err == nil || !strings.Contains(err.Error(), "未知的门") {
		t.Fatalf("未知门应拒绝安装：%v", err)
	}
}

func TestGateModuleMustBeUnbound(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	dir := writeGateModule(t, src, "gate-bound", []string{"tts"}, "bound")
	_, err = st.InstallModule(dir, false)
	if err == nil || !strings.Contains(err.Error(), "非绑定类") {
		t.Fatalf("绑定类声明门应拒绝：%v", err)
	}
}

func TestGateModuleView(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	src := t.TempDir()
	dir := writeGateModule(t, src, "gate-tts", []string{"tts"}, "unbound")
	if _, err := st.InstallModule(dir, false); err != nil {
		t.Fatal(err)
	}
	agent, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetGateAdopters("tts", []string{agent.Slug}); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: agent.Slug}
	views, err := svc.ModuleGates("gate-tts")
	if err != nil {
		t.Fatal(err)
	}
	if len(views) != 1 || views[0].Name != "tts" || len(views[0].Adopted) != 1 {
		t.Fatalf("门视图不对：%+v", views)
	}
}
