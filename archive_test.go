package main

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newArchiveStore(t *testing.T) *Store {
	t.Helper()
	t.Setenv("BAB_ARCHIVE_DIR", t.TempDir())
	s, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func makeChat(t *testing.T, agentDir string, n int, last time.Time) {
	t.Helper()
	var b strings.Builder
	for i := 0; i < n; i++ {
		at := last.Add(-time.Duration(n-i) * time.Minute).Format(time.RFC3339)
		line, _ := json.Marshal(map[string]any{
			"at": at, "role": "user", "text": fmt.Sprintf("第 %d 条", i),
		})
		b.Write(line)
		b.WriteByte('\n')
	}
	writeFile(t, filepath.Join(agentDir, "entity", "message_hub.jsonl"), b.String())
}

func readZipJSON(t *testing.T, path, name string) []byte {
	t.Helper()
	z, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	for _, f := range z.File {
		if f.Name != name {
			continue
		}
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		defer r.Close()
		raw, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	t.Fatalf("zip 里没有 %s", name)
	return nil
}

func zipMembers(t *testing.T, path string) []string {
	t.Helper()
	z, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	out := make([]string, 0, len(z.File))
	for _, f := range z.File {
		out = append(out, f.Name)
	}
	return out
}

func mustRead(t *testing.T, path string) []byte {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func newTestAgent(t *testing.T, st *Store) Agent {
	t.Helper()
	a, err := st.CreateWithProfile(
		Agent{Name: "小兰", UserNickname: "阿迟", UserTitle: "主人", Relation: "主人"},
		"# 小兰\n\n我是小兰，温柔，喜欢陪人说话，也会认真记事。\n",
		"sk-secret", "https://api.deepseek.com/v1", "deepseek-chat",
	)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestExportArchiveStripsKeyAndWritesManifest(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var m ArchiveManifest
	if err := json.Unmarshal(readZipJSON(t, path, "manifest.json"), &m); err != nil {
		t.Fatal(err)
	}
	if m.Format != "bab-archive/2" || m.HasAPIKey {
		t.Fatalf("manifest = %#v", m)
	}
	if strings.Contains(string(readZipJSON(t, path, "agent.json")), "sk-secret") {
		t.Fatal("agent.json 里不应带 Key")
	}
}

func TestExportArchiveKeepsKeyWhenAsked(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{IncludeKey: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var m ArchiveManifest
	if err := json.Unmarshal(readZipJSON(t, path, "manifest.json"), &m); err != nil {
		t.Fatal(err)
	}
	if !m.HasAPIKey {
		t.Fatal("选了带 Key，manifest 应标记 has_api_key")
	}
	if !strings.Contains(string(readZipJSON(t, path, "entity/config/llm.json")), "sk-secret") {
		t.Fatal("llm.json 应带 Key")
	}
}

func TestExportTemplateBlanksUserFields(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{AsTemplate: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var m ArchiveManifest
	if err := json.Unmarshal(readZipJSON(t, path, "manifest.json"), &m); err != nil {
		t.Fatal(err)
	}
	if !m.Template || m.Name != "" || m.HasAPIKey {
		t.Fatalf("manifest = %#v", m)
	}
	body := string(readZipJSON(t, path, "agent.json"))
	for _, bad := range []string{"阿迟", "主人", "sk-secret"} {
		if strings.Contains(body, bad) {
			t.Fatalf("模板 agent.json 仍含 %q", bad)
		}
	}
}

func TestImportTemplateThenComplete(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{AsTemplate: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	imported, report, err := st.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !report.NeedsSetup || !report.Mandatory || len(report.SetupFields) == 0 {
		t.Fatalf("report = %#v", report)
	}
	fields, mandatory := st.SetupState(imported.Slug)
	if len(fields) == 0 || !mandatory {
		t.Fatalf("SetupState = %v %v", fields, mandatory)
	}
	meta, err := st.CompleteImportedAgent(imported.Slug, ArchiveProfilePatch{
		Name: "新名字", UserNickname: "阿景", UserTitle: "主人", Relation: "朋友", APIKey: "sk-new",
	})
	if err != nil {
		t.Fatal(err)
	}
	if meta.Name != "新名字" || meta.Relation != "朋友" {
		t.Fatalf("agent = %#v", meta)
	}
	if fields, _ := st.SetupState(imported.Slug); len(fields) != 0 {
		t.Fatalf("补全后 SetupState 应为空，得到 %v", fields)
	}
	if _, err := os.Stat(filepath.Join(st.AgentDir(imported.Slug), "entity", "config", "setup.json")); !os.IsNotExist(err) {
		t.Fatalf("setup.json 应删除，err=%v", err)
	}
	if !strings.Contains(string(mustRead(t, filepath.Join(st.AgentDir(imported.Slug), "entity", "config", "llm.json"))), "sk-new") {
		t.Fatal("补全的 Key 应写入 llm.json")
	}
}

func TestImportArchivesBatchReturnsPerPack(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{AsTemplate: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st}
	res, err := svc.ImportArchives([]string{path, path})
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[0].Agent.Slug == res[1].Agent.Slug {
		t.Fatalf("results = %#v", res)
	}
	for i, r := range res {
		if !r.Report.NeedsSetup || !r.Report.Mandatory {
			t.Fatalf("result %d report = %#v", i, r.Report)
		}
	}
}

func TestInspectOrdinaryArchiveMissingKeyNotMandatory(t *testing.T) {
	st := newArchiveStore(t)
	a, err := st.CreateWithProfile(Agent{Name: "无键包"}, "# 无键包\n\n我安静，喜欢听人说话。\n", "sk-x", "https://api.deepseek.com/v1", "deepseek-chat")
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(st.AgentDir(a.Slug), "entity", "config", "llm.json"),
		`{"base_url":"https://api.deepseek.com/v1","model":"deepseek-chat"}`)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	info, err := st.InspectArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Template || info.Mandatory || !info.NeedsSetup {
		t.Fatalf("info = %#v", info)
	}
	found := false
	for _, k := range info.Missing {
		if k == "apiKey" {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing = %v", info.Missing)
	}
}

func TestDeleteAgentMovesToTrash(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	if err := st.DeleteAgent(a.Slug); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(st.AgentDir(a.Slug)); !os.IsNotExist(err) {
		t.Fatalf("目录应被移走，err=%v", err)
	}
	entries, err := os.ReadDir(filepath.Join(st.Root, ".trash"))
	if err != nil || len(entries) == 0 {
		t.Fatalf("回收目录 = %v, err=%v", entries, err)
	}
}

func TestImportV2RoundTripKeepsData(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	makeChat(t, st.AgentDir(a.Slug), 20, time.Now())
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	imported, report, err := st.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if imported.Name != a.Name || report.Format != "bab-archive/2" {
		t.Fatalf("imported=%#v report=%#v", imported, report)
	}
	if !report.Persona {
		t.Fatalf("人格应随包导入 = %#v", report)
	}
}

func TestImportLegacyV1Fixture(t *testing.T) {
	st := newArchiveStore(t)
	path := filepath.Join("testdata", "legacy-v1.babpak")
	imported, report, err := st.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if imported.Slug == "" {
		t.Fatal("没有导入出智能体")
	}
	if !report.Legacy {
		t.Fatalf("fixture 应识别为旧格式，report=%#v", report)
	}
}

func TestAgentViewReportsNeedsSetup(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{AsTemplate: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	imported, _, err := st.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st}
	views, err := svc.ListAgents()
	if err != nil {
		t.Fatal(err)
	}
	var found *AgentView
	for i := range views {
		if views[i].Slug == imported.Slug {
			found = &views[i]
		}
	}
	if found == nil || !found.NeedsSetup || !found.Mandatory || len(found.SetupFields) == 0 {
		t.Fatalf("view = %#v", found)
	}
}
