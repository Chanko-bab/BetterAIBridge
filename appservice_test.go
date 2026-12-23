package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCreateAgentReturnsFreshView(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	view, err := svc.CreateAgent("Nova", "安静", "搭档", "20", "165", "50")
	if err != nil {
		t.Fatal(err)
	}
	if view.Agent.Name != "Nova" || view.Running ||
		view.Agent.Personality != "安静" || view.Agent.Relation != "搭档" ||
		view.Agent.Age != "20" || view.Agent.Height != "165" || view.Agent.Weight != "50" {
		t.Fatalf("unexpected view: %+v", view)
	}
	agents, err := st.Agents()
	if err != nil {
		t.Fatal(err)
	}
	if len(agents) != 1 || agents[0].Slug != view.Agent.Slug {
		t.Fatalf("agent not persisted: %+v", agents)
	}
}

func TestProfileSyncsGeneratedPersona(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	personaPath := filepath.Join(st.AgentDir(a.Slug), "entity", "persona", "persona.md")
	raw, err := os.ReadFile(personaPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), personaMarker) || !strings.Contains(string(raw), "Nova") {
		t.Fatalf("create did not write generated persona: %s", raw)
	}
	if _, err := st.UpdateProfile(a.Slug, "Nova", "安静", "搭档", "20", "165", "50"); err != nil {
		t.Fatal(err)
	}
	raw, _ = os.ReadFile(personaPath)
	for _, want := range []string{"安静", "搭档", "年龄：20", "身高：165", "体重：50"} {
		if !strings.Contains(string(raw), want) {
			t.Fatalf("persona missing %q: %s", want, raw)
		}
	}
	// A hand-written persona without the marker must survive profile edits.
	if err := os.WriteFile(personaPath, []byte("# 手写人格\n\n不要覆盖。\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateProfile(a.Slug, "Nova2", "外向", "", "", "", ""); err != nil {
		t.Fatal(err)
	}
	raw, _ = os.ReadFile(personaPath)
	if !strings.Contains(string(raw), "不要覆盖") || strings.Contains(string(raw), "Nova2") {
		t.Fatalf("hand-written persona was overwritten: %s", raw)
	}
}

func TestExportAndDeleteAgent(t *testing.T) {
	t.Setenv("BAB_ARCHIVE_DIR", t.TempDir())
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(st.AgentDir(a.Slug), "note.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	zipPath, err := st.ExportAgent(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(zipPath); err != nil || info.Size() == 0 {
		t.Fatalf("export missing: %v %v", zipPath, err)
	}
	if err := st.DeleteAgent(a.Slug); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Get(a.Slug); err == nil {
		t.Fatal("agent still in index after delete")
	}
	if _, err := os.Stat(st.AgentDir(a.Slug)); !os.IsNotExist(err) {
		t.Fatalf("agent directory still exists: %v", err)
	}
}

func TestCannotDeleteRunningAgent(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.MarkRunning(a.Slug); err != nil {
		t.Fatal(err)
	}
	defer st.ClearRunning(a.Slug)
	if err := st.DeleteAgent(a.Slug); err == nil {
		t.Fatal("running agent should not be deleted")
	}
}

func TestStoreUpdateProfileAndRuntime(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: a.Slug}
	updated, err := st.UpdateProfile(a.Slug, "新名字", "安静", "搭档", "20", "165", "50")
	if err != nil {
		t.Fatal(err)
	}
	if updated.Name != "新名字" || updated.Personality != "安静" || updated.Relation != "搭档" {
		t.Fatalf("profile not updated: %+v", updated)
	}
	info := svc.RuntimeInfo()
	if info.Mode != "agent" || info.AgentRoot != st.AgentDir(a.Slug) || info.PID <= 0 {
		t.Fatalf("bad runtime info: %+v", info)
	}
	if err := os.WriteFile(filepath.Join(st.Root, "debug.log"), []byte("a\nb\nc\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	lines, err := svc.ReadLog(2)
	if err != nil || len(lines) != 2 || lines[1] != "c" {
		t.Fatalf("log tail: %#v %v", lines, err)
	}
	if _, err := st.UpdateProfile(a.Slug, " ", "", "", "", "", ""); err == nil {
		t.Fatal("empty name should fail")
	}
}

func TestSetAvatarStoresAndReturnsDataURL(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII="
	svc := &AppService{store: st, mode: "selector"}
	view, err := svc.SetAvatar(a.Slug, "data:image/png;base64,"+png1x1)
	if err != nil {
		t.Fatal(err)
	}
	if view.Avatar != "avatar" || !strings.HasPrefix(view.AvatarData, "data:image/png;base64,") {
		t.Fatalf("bad avatar view: %+v", view)
	}
	got, err := st.Get(a.Slug)
	if err != nil || got.Avatar != "avatar" {
		t.Fatalf("avatar not stored: %+v %v", got, err)
	}
	if _, err := svc.SetAvatar(a.Slug, "not-a-data-url"); err == nil {
		t.Fatal("invalid avatar should fail")
	}
}

func TestSelectorMutexIsExclusive(t *testing.T) {
	if !acquireSelectorMutex() {
		t.Skip("BAB主页互斥量被正在运行的实例占用：测试环境已有BAB在跑")
	}
	if acquireSelectorMutex() {
		t.Fatal("second acquire should fail")
	}
}

func TestImportAgentArchiveCreatesFreshCopy(t *testing.T) {
	t.Setenv("BAB_ARCHIVE_DIR", t.TempDir())
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateProfile(a.Slug, "Nova", "安静", "搭档", "20", "165", "50"); err != nil {
		t.Fatal(err)
	}
	path, err := st.ExportAgent(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	imported, err := st.ImportAgentArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	if imported.Slug == a.Slug || imported.Name != "Nova" || imported.Personality != "安静" {
		t.Fatalf("bad import: %+v", imported)
	}
	agents, err := st.Agents()
	if err != nil || len(agents) != 2 {
		t.Fatalf("agents after import: %#v %v", agents, err)
	}
	if _, err := os.Stat(filepath.Join(st.AgentDir(imported.Slug), "entity", "config")); err != nil {
		t.Fatalf("entity not restored: %v", err)
	}
}

func TestAboutReportsPortableAndRefusesUninstall(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	info := svc.About()
	if info.Version == "" || info.DataRoot != st.Root || info.Installed {
		t.Fatalf("bad about: %+v", info)
	}
	if err := svc.Uninstall(); err == nil {
		t.Fatal("portable build should not offer uninstall")
	}
}

func TestGetAgentBySlugIncludesDataRoot(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "selector"}
	view, err := svc.GetAgentBySlug(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if view.Slug != a.Slug || view.DataRoot != st.Root {
		t.Fatalf("unexpected view: %+v", view)
	}
	if _, err := svc.GetAgentBySlug("missing"); err == nil {
		t.Fatal("missing slug should fail")
	}
}

func TestLaunchRunningAgentRequestsShow(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.MarkRunning(a.Slug); err != nil {
		t.Fatal(err)
	}
	defer st.ClearRunning(a.Slug)

	svc := &AppService{store: st, mode: "selector"}
	result, err := svc.LaunchAgent(a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if result != "focused" {
		t.Fatalf("result = %q, want focused", result)
	}
	if !st.ConsumeShow(a.Slug) {
		t.Fatal("show request was not written for running agent")
	}
}

func TestQuitControlOnlyFromAgentAndCallsHook(t *testing.T) {
	called := false
	svc := &AppService{mode: "agent", quit: func() { called = true }}
	if err := svc.QuitControl(); err != nil {
		t.Fatal(err)
	}
	if !called {
		t.Fatal("quit hook was not called")
	}
	if err := (&AppService{mode: "selector"}).QuitControl(); err == nil {
		t.Fatal("selector should not be allowed to quit an agent")
	}
}

func TestCreateWindowHooksAreOptional(t *testing.T) {
	svc := &AppService{mode: "selector"}
	if err := svc.CloseCreateWindow(); err != nil {
		t.Fatalf("close without hook: %v", err)
	}
	if err := svc.OpenCreateWindow(); err == nil {
		t.Fatal("expected error when selector has no create hook")
	}
}
