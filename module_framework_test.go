package main

import (
	"os"
	"path/filepath"
	"testing"
)

func manifestWith(t string) ModuleManifest {
	return ModuleManifest{ID: "m", Name: "n", Framework: &ModuleFramework{Type: t}}
}

func TestClassDerivation(t *testing.T) {
	cases := []struct {
		name string
		m    ModuleManifest
		want ModuleClass
	}{
		{"bound", manifestWith("bound"), ClassBound},
		{"common", manifestWith("shared-common"), ClassSharedCommon},
		{"coexist", manifestWith("shared-coexist"), ClassSharedCoexist},
		{"unbound", manifestWith("unbound"), ClassUnbound},
		{"缺省按绑定", ModuleManifest{ID: "m"}, ClassBound},
		{"大写也认", manifestWith("Shared-Coexist"), ClassSharedCoexist},
	}
	for _, c := range cases {
		if got := c.m.Class(); got != c.want {
			t.Fatalf("%s: got %s want %s", c.name, got, c.want)
		}
	}
}

func TestDerivedDefaults(t *testing.T) {
	cases := []struct {
		class    ModuleClass
		menuSlot string
		scope    string
		stop     string
	}{
		{ClassBound, "owner", "private", "unbind"},
		{ClassSharedCommon, "eachMember", "pool+slice", "lastLeave"},
		{ClassSharedCoexist, "eachMember", "room+slice", "lastLeave"},
		{ClassUnbound, "abilityPage", "global", "never"},
	}
	for _, c := range cases {
		m := manifestWith(string(c.class))
		if got := m.MenuSlot(); got != c.menuSlot {
			t.Fatalf("%s MenuSlot=%s want %s", c.class, got, c.menuSlot)
		}
		if got := m.DataScope(); got != c.scope {
			t.Fatalf("%s DataScope=%s want %s", c.class, got, c.scope)
		}
		if got := m.StopCondition(); got != c.stop {
			t.Fatalf("%s StopCondition=%s want %s", c.class, got, c.stop)
		}
	}
}

func TestDerivedOverrides(t *testing.T) {
	m := ModuleManifest{ID: "m", Framework: &ModuleFramework{
		Type:      "shared-coexist",
		Menu:      FrameworkMenu{Slot: "owner"},
		Data:      FrameworkData{Scope: "global"},
		Lifecycle: FrameworkLifecycle{Stop: "never"},
	}}
	if m.MenuSlot() != "owner" || m.DataScope() != "global" || m.StopCondition() != "never" {
		t.Fatalf("声明覆盖未生效：%s %s %s", m.MenuSlot(), m.DataScope(), m.StopCondition())
	}
}

func TestCanSeeMenu(t *testing.T) {
	bound := manifestWith("bound")
	common := manifestWith("shared-common")
	coexist := manifestWith("shared-coexist")
	unbound := manifestWith("unbound")
	bBound := ModuleBinding{Agent: "A"}
	bMembers := ModuleBinding{Members: []string{"A", "B"}}

	if !bound.CanSeeMenu(bBound, "A") || bound.CanSeeMenu(bBound, "B") {
		t.Fatal("绑定类应只给主人")
	}
	for _, m := range []ModuleManifest{common, coexist} {
		if !m.CanSeeMenu(bMembers, "B") || m.CanSeeMenu(bMembers, "C") {
			t.Fatalf("%s 应给成员", m.Class())
		}
	}
	if unbound.CanSeeMenu(bMembers, "A") || unbound.CanSeeMenu(bBound, "A") {
		t.Fatal("非绑定类不进人菜单")
	}
	if bound.CanSeeMenu(bBound, "") {
		t.Fatal("空智能体不应看到菜单")
	}
}

func TestRecipients(t *testing.T) {
	bBound := ModuleBinding{Agent: "A"}
	bMembers := ModuleBinding{Members: []string{"A", "B", "C"}}

	if got := manifestWith("bound").Recipients(bBound, "", nil); len(got) != 1 || got[0] != "A" {
		t.Fatalf("bound recipients=%v", got)
	}
	common := manifestWith("shared-common")
	if got := common.Recipients(bMembers, "B", nil); len(got) != 1 || got[0] != "B" {
		t.Fatalf("common recipients=%v", got)
	}
	if got := common.Recipients(bMembers, "X", nil); len(got) != 0 {
		t.Fatalf("common 非成员不应有收件人：%v", got)
	}
	coexist := manifestWith("shared-coexist")
	if got := coexist.Recipients(bMembers, "", nil); len(got) != 3 {
		t.Fatalf("coexist 使用者=%v", got)
	}
	if got := coexist.Recipients(bMembers, "", []string{"A", "C"}); len(got) != 2 || got[0] != "A" || got[1] != "C" {
		t.Fatalf("coexist 按在场过滤=%v", got)
	}
	if got := manifestWith("unbound").Recipients(bMembers, "", nil); len(got) != 0 {
		t.Fatalf("unbound 不应写 hub：%v", got)
	}
}

func TestModuleDataDirByClass(t *testing.T) {
	s := &Store{Root: t.TempDir()}
	base := filepath.Join(s.ModuleDir("m"), "data")
	cases := []struct {
		m    ModuleManifest
		slug string
		want string
	}{
		{manifestWith("bound"), "A", base},
		{manifestWith("bound"), "", base},
		{manifestWith("shared-common"), "", filepath.Join(base, "pool")},
		{manifestWith("shared-common"), "A", filepath.Join(base, "members", "A")},
		{manifestWith("shared-coexist"), "", filepath.Join(base, "room")},
		{manifestWith("shared-coexist"), "B", filepath.Join(base, "members", "B")},
		{manifestWith("unbound"), "", base},
	}
	for _, c := range cases {
		if got := s.moduleDataDir(c.m, c.slug); got != c.want {
			t.Fatalf("%s/%q: got %s want %s", c.m.Class(), c.slug, got, c.want)
		}
	}
}

func TestReadManifestRejectsBadType(t *testing.T) {
	dir := t.TempDir()
	body := `{"id":"m","name":"n","version":"1","app":"` + appVersion + `","framework":{"type":"weird"}}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readManifest(dir); err == nil {
		t.Fatal("非法 framework.type 应被拒绝")
	}
}

func TestReadManifestAcceptsMissingFramework(t *testing.T) {
	dir := t.TempDir()
	body := `{"id":"m","name":"n","version":"1","app":"` + appVersion + `"}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	m, err := readManifest(dir)
	if err != nil {
		t.Fatalf("无 framework 应可读：%v", err)
	}
	if m.Class() != ClassBound {
		t.Fatalf("缺省应为绑定类：%s", m.Class())
	}
}
