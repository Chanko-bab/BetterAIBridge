package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// newArchiveStore 建一个临时数据根，并把导出目录指到临时目录，避免碰到真实「文档」。
func newArchiveStore(t *testing.T) *Store {
	t.Helper()
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("BAB_ARCHIVE_DIR", filepath.Join(root, "out"))
	return st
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
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		line, _ := json.Marshal(map[string]string{"role": role, "content": "第" + strconv.Itoa(i) + "条", "at": at})
		b.Write(line)
		b.WriteString("\n")
	}
	writeFile(t, filepath.Join(agentDir, "entity", "state", "chat.jsonl"), b.String())
}

func readZipJSON(t *testing.T, path, name string) []byte {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	for _, f := range zr.File {
		if f.Name != name {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		defer rc.Close()
		var b bytes.Buffer
		if _, err := b.ReadFrom(rc); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	return nil
}

func zipMembers(t *testing.T, path string) []string {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	out := make([]string, 0, len(zr.File))
	for _, f := range zr.File {
		out = append(out, f.Name)
	}
	return out
}

func TestExportArchiveStripsKeyAndWritesManifest(t *testing.T) {
	st := newArchiveStore(t)
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	dir := st.AgentDir(a.Slug)
	writeFile(t, filepath.Join(dir, "entity", "persona", "persona.md"), "# 小兰\n\n## 我是谁\n温柔。\n")
	writeFile(t, filepath.Join(dir, "entity", "config", "llm.json"), `{"base_url":"https://api.deepseek.com/v1","model":"deepseek-chat","api_key":"sk-secret"}`)
	writeFile(t, filepath.Join(dir, "avatar"), "PNGDATA")
	writeFile(t, filepath.Join(dir, "entity", "memory", "2026.11.29.txt"), "2026.11.29\n\n[10:00][BAB][聊天][用户]：你好\n[10:01][BAB][聊天][智能体]：在呢\n")
	makeChat(t, dir, 250, time.Now())

	path, manifest, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{IncludeKey: false}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(path, ".babpak") {
		t.Fatalf("path = %s", path)
	}
	if manifest.Format != archiveFormatV2 || manifest.HasAPIKey {
		t.Fatalf("manifest = %#v", manifest)
	}
	if manifest.Chat == nil || manifest.Chat.Lines != 250 {
		t.Fatalf("chat stat = %#v", manifest.Chat)
	}
	if manifest.Memory == nil || manifest.Memory.Lines != 2 || manifest.Memory.Days != 1 {
		t.Fatalf("memory stat = %#v", manifest.Memory)
	}
	llm := string(readZipJSON(t, path, "entity/config/llm.json"))
	if strings.Contains(llm, "sk-secret") {
		t.Fatalf("api key leaked: %s", llm)
	}
	if man := readZipJSON(t, path, "manifest.json"); !bytes.Contains(man, []byte(`"format": "bab-archive/2"`)) {
		t.Fatalf("manifest.json = %s", man)
	}
	members := strings.Join(zipMembers(t, path), ",")
	for _, want := range []string{"agent.json", "avatar", "entity/persona/persona.md", "entity/state/chat.jsonl"} {
		if !strings.Contains(members, want) {
			t.Fatalf("members missing %s: %s", want, members)
		}
	}

	info, err := st.InspectArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Legacy || info.HasKey || info.Chat == nil || info.Chat.Lines != 250 {
		t.Fatalf("info = %#v", info)
	}
}

func TestExportArchiveKeepsKeyWhenAsked(t *testing.T) {
	st := newArchiveStore(t)
	a, _ := st.Create("阿辰")
	dir := st.AgentDir(a.Slug)
	writeFile(t, filepath.Join(dir, "entity", "config", "llm.json"), `{"base_url":"https://api.deepseek.com/v1","model":"deepseek-chat","api_key":"sk-secret"}`)

	path, manifest, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{IncludeKey: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !manifest.HasAPIKey {
		t.Fatalf("manifest = %#v", manifest)
	}
	if llm := string(readZipJSON(t, path, "entity/config/llm.json")); !strings.Contains(llm, "sk-secret") {
		t.Fatalf("api key missing: %s", llm)
	}
}

func TestChatWindowKeepsRecentAndAtLeastMin(t *testing.T) {
	now := time.Now()
	mk := func(n int, last time.Time) []byte {
		var b strings.Builder
		for i := 0; i < n; i++ {
			at := last.Add(-time.Duration(n-i) * time.Minute).Format(time.RFC3339)
			line, _ := json.Marshal(map[string]string{"role": "user", "content": "c" + strconv.Itoa(i), "at": at})
			b.Write(line)
			b.WriteString("\n")
		}
		return []byte(b.String())
	}

	// 300 条都早于 14 天：窗口为空，按「至少 200 条」回填到 200。
	old := mk(300, now.AddDate(0, 0, -60))
	out, stat, err := windowChatJSONL(old, now)
	if err != nil {
		t.Fatal(err)
	}
	if lines := strings.Count(string(out), "\n"); lines != 200 {
		t.Fatalf("old lines = %d, want 200", lines)
	}
	if stat == nil || stat.Lines != 200 {
		t.Fatalf("stat = %#v", stat)
	}

	// 2500 条都在最近：封顶 2000，保留最新的。
	recent := mk(2500, now)
	out, stat, err = windowChatJSONL(recent, now)
	if err != nil {
		t.Fatal(err)
	}
	if lines := strings.Count(string(out), "\n"); lines != 2000 {
		t.Fatalf("recent lines = %d, want 2000", lines)
	}
	if !strings.Contains(string(out), `"c2499"`) {
		t.Fatal("newest line missing")
	}
	if strings.Contains(string(out), `"c0"`) {
		t.Fatal("oldest line kept")
	}
	if stat == nil || stat.Lines != 2000 {
		t.Fatalf("stat = %#v", stat)
	}
}

func TestImportV2RoundTrip(t *testing.T) {
	st := newArchiveStore(t)
	a, _ := st.Create("小兰")
	dir := st.AgentDir(a.Slug)
	writeFile(t, filepath.Join(dir, "entity", "persona", "persona.md"), "# 小兰\n\n## 我是谁\n温柔。\n")
	writeFile(t, filepath.Join(dir, "entity", "config", "llm.json"), `{"base_url":"https://api.deepseek.com/v1","model":"deepseek-chat","api_key":"sk-secret"}`)
	writeFile(t, filepath.Join(dir, "entity", "memory", "2026.11.29.txt"), "2026.11.29\n\n[10:00][BAB][聊天][用户]：你好\n")
	makeChat(t, dir, 210, time.Now())

	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	got, report, err := st.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if report.Legacy || report.MemoryLines != 1 || report.ChatLines != 210 {
		t.Fatalf("report = %#v", report)
	}
	newDir := st.AgentDir(got.Slug)
	if got.Slug == a.Slug {
		t.Fatal("import reused slug")
	}
	llm := string(mustRead(t, filepath.Join(newDir, "entity", "config", "llm.json")))
	if strings.Contains(llm, "sk-secret") {
		t.Fatalf("api key leaked into imported agent: %s", llm)
	}
	if got := string(mustRead(t, filepath.Join(newDir, "entity", "persona", "persona.md"))); !strings.Contains(got, "温柔") {
		t.Fatalf("persona = %q", got)
	}
	if _, err := os.Stat(filepath.Join(newDir, "entity", "import-report.json")); err != nil {
		t.Fatalf("import report missing: %v", err)
	}
}

func mustRead(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// writeLegacyArchive 造一个旧版 bab-archive/1 包。
func writeLegacyArchive(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "old.babpak")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	add := func(name, body string) {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	add("manifest.json", `{"format":"bab-archive/1","app":"BetterAIBridge","version":"0.6.5"}`)
	add("entity/persona/persona.md", "# 阿辰\n\n## 身份\n旧版的人。\n")
	add("entity/config/llm.json", `{"api_key":"sk-old","api_base":"https://api.deepseek.com/v1","model":"deepseek-chat","entity_name":"阿辰","relation":"主人","user_title":"阿辰","style":"温柔共情","gender":"女"}`)
	add("entity/memory/internal/web_owner/2026.11.20.txt", "2026.11.20\n\n## 上午\n09:10 我：早\n09:12 我：今天出门\n")
	add("entity/memory/internal/qq_group_123/2026.11.20.txt", "2026.11.20\n\n## 下午\n14:00 我：群里说一句\n")
	add("entity/memory/external/program_qq/QQ/2026.11.20.txt", "2026.11.20\n\n## 夜晚\n21:00 我：私聊一句\n")
	add("entity/memory/_summary/web_owner/2026-11.md", "## 2026.11.20\n- 早\n")
	add("entity/state/sessions.json", `{"web:owner":[{"role":"user","content":"你好","ts":"2026-11-20T10:00:00"},{"role":"assistant","content":"在","ts":"2026-11-20T10:00:05"}],"qq:group:123":[{"role":"user","content":"群消息","ts":"2026-11-20T11:00:00"}]}`)
	add("entity/emotion/state.json", `{"unit":"act1000","values":{"joy":6000,"calm":30}}`)
	add("entity/face.png", "PNGDATA")
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestImportLegacyV1MergesMemoryAndChats(t *testing.T) {
	st := newArchiveStore(t)
	path := writeLegacyArchive(t)

	info, err := st.InspectArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	if !info.Legacy || !info.HasKey {
		t.Fatalf("info = %#v", info)
	}
	if info.Name != "阿辰" {
		t.Fatalf("legacy name = %q", info.Name)
	}
	if info.Chat == nil || info.Chat.Lines != 2 {
		t.Fatalf("chat stat = %#v", info.Chat)
	}

	got, report, err := st.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !report.Legacy || !report.Persona || report.MemoryLines < 3 {
		t.Fatalf("report = %#v", report)
	}
	if report.ChatLines != 2 {
		t.Fatalf("chat lines = %d, want 2 (user door only)", report.ChatLines)
	}
	if report.ChatSession != "web:owner" {
		t.Fatalf("chat session = %q", report.ChatSession)
	}
	if got.Relation != "主人" || got.UserTitle != "阿辰" || got.Gender != "女" || got.Style != "温柔共情" {
		t.Fatalf("agent = %#v", got)
	}
	dir := st.AgentDir(got.Slug)
	llm := string(mustRead(t, filepath.Join(dir, "entity", "config", "llm.json")))
	if strings.Contains(llm, "sk-old") {
		t.Fatalf("legacy key kept: %s", llm)
	}
	if _, err := os.Stat(filepath.Join(dir, "avatar")); err != nil {
		t.Fatalf("avatar missing: %v", err)
	}
	mem := string(mustRead(t, filepath.Join(dir, "entity", "memory", "2026.11.20.txt")))
	for _, want := range []string{"[BAB][聊天][用户]", "[QQ][群聊][第三方]", "[QQ][QQ][第三方]"} {
		if !strings.Contains(mem, want) {
			t.Fatalf("memory missing %s:\n%s", want, mem)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "entity", "memory", "_summary")); err != nil {
		t.Fatalf("digest missing: %v", err)
	}
	chat := string(mustRead(t, filepath.Join(dir, "entity", "state", "chat.jsonl")))
	if strings.Contains(chat, "群消息") {
		t.Fatalf("group chat leaked into chat.jsonl: %s", chat)
	}
	if !strings.Contains(chat, "你好") {
		t.Fatalf("user chat missing: %s", chat)
	}
	if _, err := os.Stat(filepath.Join(dir, "entity", "emotion", "state.json")); err != nil {
		t.Fatalf("emotion missing: %v", err)
	}
}

func TestLegacyImportWithoutUserSessionWarns(t *testing.T) {
	st := newArchiveStore(t)
	path := filepath.Join(t.TempDir(), "old2.babpak")
	f, _ := os.Create(path)
	zw := zip.NewWriter(f)
	add := func(name, body string) {
		w, _ := zw.Create(name)
		_, _ = w.Write([]byte(body))
	}
	add("entity/persona/persona.md", "# 无主\n")
	add("entity/state/sessions.json", `{"qq:group:9":[{"role":"user","content":"群","ts":"2026-11-20T11:00:00"}]}`)
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	_, report, err := st.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if report.ChatSession != "qq:group:9" || len(report.Warnings) == 0 {
		t.Fatalf("report = %#v", report)
	}
}

func TestExtractRejectsUnsafePaths(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "evil.zip")
	f, _ := os.Create(path)
	zw := zip.NewWriter(f)
	w, _ := zw.Create("../evil.txt")
	_, _ = w.Write([]byte("x"))
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	if _, err := extractArchive(path, filepath.Join(dir, "out"), nil); err == nil || !strings.Contains(err.Error(), "路径") {
		t.Fatalf("err = %v", err)
	}
}

func TestExtractRejectsInvalidZip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "fake.babpak")
	if err := os.WriteFile(path, []byte("not a zip"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := extractArchive(path, filepath.Join(dir, "out"), nil); err == nil || !strings.Contains(err.Error(), "有效的存档") {
		t.Fatalf("err = %v", err)
	}
}

func TestLegacyTargetMapsDoors(t *testing.T) {
	cases := []struct {
		rel                      string
		project, function, actor string
		ok                       bool
	}{
		{"internal/web_owner", "BAB", "聊天", "用户", true},
		{"internal/owner", "BAB", "聊天", "用户", true},
		{"internal/qq_owner", "QQ", "私聊", "用户", true},
		{"internal/bili_owner", "B站", "私信", "用户", true},
		{"internal/qq_group_42", "QQ", "群聊", "第三方", true},
		{"internal/qq_friend_9", "QQ", "私聊", "第三方", true},
		{"internal/bili_other_7", "B站", "私信", "第三方", true},
		{"external/program_qq/QQ", "QQ", "QQ", "第三方", true},
		{"external/program_bilibili/B站", "B站", "B站", "第三方", true},
		{"internal/whatever", "BAB", "聊天", "第三方", true},
	}
	for _, c := range cases {
		project, function, actor, ok := legacyTarget(c.rel)
		if ok != c.ok || project != c.project || function != c.function || actor != c.actor {
			t.Fatalf("%s => %s/%s/%s/%v", c.rel, project, function, actor, ok)
		}
	}
}

func TestExportArchiveSkipsModules(t *testing.T) {
	st := newArchiveStore(t)
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	dir := st.AgentDir(a.Slug)
	writeFile(t, filepath.Join(dir, "entity", "persona", "persona.md"), "# 小兰\n\n## 我是谁\n温柔。\n")
	// 模组是全局的，智能体目录里就算有 modules/ 也不该进存档。
	writeFile(t, filepath.Join(dir, "modules", "demo", "module.json"), `{"id":"demo"}`)
	path, manifest, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, section := range manifest.Sections {
		if section == "modules" {
			t.Fatalf("manifest sections must not mention modules: %v", manifest.Sections)
		}
	}
	for _, name := range zipMembers(t, path) {
		if strings.HasPrefix(name, "modules/") {
			t.Fatalf("module file leaked into archive: %s", name)
		}
	}
}

func TestLegacyImportReportsMissingAvatarAndSummary(t *testing.T) {
	st := newArchiveStore(t)
	path := filepath.Join(t.TempDir(), "bare.babpak")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	add := func(name, body string) {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	add("manifest.json", `{"format":"bab-archive/1"}`)
	add("entity/persona/persona.md", "# 旧人\n\n## 我是谁\n旧的。\n")
	add("entity/memory/internal/web_owner/2026.11.20.txt", "2026.11.20\n\n## 上午\n09:10 我：早\n")
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	info, err := st.InspectArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.HasAvatar {
		t.Fatal("legacy archive without face.png should report no avatar")
	}
	_, report, err := st.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(report.Missing, ",")
	if !strings.Contains(joined, "avatar") || !strings.Contains(joined, "summary") {
		t.Fatalf("missing = %v", report.Missing)
	}
	// 报告要落盘，方便用户事后查看。
	raw := string(mustRead(t, filepath.Join(st.AgentDir(report.Slug), "entity", "import-report.json")))
	if !strings.Contains(raw, "avatar") {
		t.Fatalf("import-report.json = %s", raw)
	}
}
