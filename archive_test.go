package main

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

func newArchiveStore(t *testing.T) *Store {
	t.Helper()
	t.Setenv("BAB_ARCHIVE_DIR", t.TempDir())
	resetArchiveExportGateForTest()
	t.Cleanup(resetArchiveExportGateForTest)
	s, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// clearArchiveExportMemoryForTest 只清进程内占位（模拟重启BAB主页）：不动数据根
// 里的 archive_export_gate.json，也不动 fake clock。
func clearArchiveExportMemoryForTest() {
	archiveExportGate.Lock()
	archiveExportGate.last = map[string]time.Time{}
	archiveExportGate.Unlock()
}

// resetArchiveExportGateForTest 清掉 5 分钟导出冷却的进程内状态，并恢复真实时钟。
func resetArchiveExportGateForTest() {
	clearArchiveExportMemoryForTest()
	archiveExportClock = time.Now
}

// useFakeArchiveClock 固定/推进导出冷却用的时钟，返回可修改的当前时间指针。
func useFakeArchiveClock(t *testing.T, start time.Time) *time.Time {
	t.Helper()
	cur := start
	old := archiveExportClock
	archiveExportClock = func() time.Time { return cur }
	t.Cleanup(func() { archiveExportClock = old })
	return &cur
}

// stubArchiveKeyProbe 替换导入前的 Key 探针，避免测试真的访问互联网。
func stubArchiveKeyProbe(t *testing.T, fn func(KernelConfig) error) {
	t.Helper()
	old := archiveKeyProbe
	archiveKeyProbe = fn
	t.Cleanup(func() { archiveKeyProbe = old })
}

// newArchiveProbeServer 模拟 OpenAI 兼容的 /chat/completions：只接受 wantKey。
func newArchiveProbeServer(t *testing.T, wantKey string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chat/completions" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+wantKey {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"Authentication Fails, Your api key is invalid"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"可以"}}]}`))
	}))
	t.Cleanup(srv.Close)
	return srv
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

// writeZipFromStrings 从名字 → 文本的映射写出一个 zip（测试里手搓旧模板包/旧版包用）。
func writeZipFromStrings(t *testing.T, path string, files map[string]string) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(files[name])); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func writeLegacyV1Zip(t *testing.T, llm string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "legacy-v1.babpak")
	writeZipFromStrings(t, path, map[string]string{
		"manifest.json":                                   `{"format":"bab-archive/1","app":"BetterAIBridge","version":"0.6.5"}`,
		"entity/persona/persona.md":                       "# 旧档\n\n我安静，喜欢听人说话，也会认真记事。\n",
		"entity/config/llm.json":                          llm,
		"entity/memory/internal/web_owner/2026.11.20.txt": "2026.11.20\n\n09:10 我：今天出门\n09:12 我：风很大\n",
	})
	return path
}

func countAgentDirs(t *testing.T, st *Store) int {
	t.Helper()
	ents, err := os.ReadDir(filepath.Join(st.Root, "agents"))
	if err != nil {
		if os.IsNotExist(err) {
			return 0
		}
		t.Fatal(err)
	}
	n := 0
	for _, e := range ents {
		if e.IsDir() {
			n++
		}
	}
	return n
}

// assertNoSetupState 断言整个数据根里都没有 setup.json / 待补全残留 / 解包临时目录。
func assertNoSetupState(t *testing.T, st *Store) {
	t.Helper()
	_ = filepath.WalkDir(st.Root, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if strings.HasPrefix(d.Name(), ".import-") {
				t.Fatalf("导入失败后留下了临时目录：%s", path)
			}
			return nil
		}
		if d.Name() == "setup.json" {
			t.Fatalf("不应生成 setup.json：%s", path)
		}
		return nil
	})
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
	if m.Template || len(m.Blank) != 0 {
		t.Fatalf("新导出不应再带模板标记: %#v", m)
	}
	if strings.Contains(string(readZipJSON(t, path, "agent.json")), "sk-secret") {
		t.Fatal("agent.json 里不应带 Key")
	}
	for _, s := range m.Sections {
		if s == "files" {
			t.Fatal("没有 files/ 的包不应该在 sections 里写 files")
		}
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

func TestExportManifestSectionsIncludesFiles(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	writeFile(t, filepath.Join(st.AgentDir(a.Slug), "files", "资料", "note.txt"), "文件夹里的资料")
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var m ArchiveManifest
	if err := json.Unmarshal(readZipJSON(t, path, "manifest.json"), &m); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, s := range m.Sections {
		if s == "files" {
			found = true
		}
	}
	if !found {
		t.Fatalf("manifest.Sections 应补上 files: %v", m.Sections)
	}
	members := strings.Join(zipMembers(t, path), "\n")
	if !strings.Contains(members, "files/资料/note.txt") {
		t.Fatalf("files/ 没有进包: %v", members)
	}
}

func TestExportCooldownEnforcedByAppService(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	svc := &AppService{store: st}
	clock := useFakeArchiveClock(t, time.Date(2026, 12, 23, 10, 0, 0, 0, time.Local))

	first, err := svc.ExportAgentArchive(a.Slug, false)
	if err != nil {
		t.Fatalf("第一次导出应成功: %v", err)
	}
	if _, err := os.Stat(first); err != nil {
		t.Fatalf("导出的文件不存在: %v", err)
	}

	_, err = svc.ExportAgentArchive(a.Slug, false)
	if err == nil {
		t.Fatal("5 分钟内第二次导出应被拒绝")
	}
	if !strings.Contains(err.Error(), "5 分钟") || !strings.Contains(err.Error(), "不能重复导出") {
		t.Fatalf("冷却错误不够可读: %v", err)
	}
	if got := svc.ArchiveProgress().Phase; got != "error" {
		t.Fatalf("冷却拒绝后进度应为 error，得到 %q", got)
	}

	*clock = clock.Add(4*time.Minute + 59*time.Second)
	if _, err := svc.ExportAgentArchive(a.Slug, false); err == nil || !strings.Contains(err.Error(), "1 秒") {
		t.Fatalf("差 1 秒仍应被拒绝并显示剩余时间: %v", err)
	}

	*clock = clock.Add(time.Second)
	if _, err := svc.ExportAgentArchive(a.Slug, false); err != nil {
		t.Fatalf("满 5 分钟后应允许再次导出: %v", err)
	}

	// 冷却只在 AppService（用户实际入口）上强制：直接调 Store 不受影响。
	if _, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil); err != nil {
		t.Fatalf("Store 层导出不应被冷却误伤: %v", err)
	}
	if _, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil); err != nil {
		t.Fatalf("Store 层连续导出不应被冷却误伤: %v", err)
	}
}

func TestExportCooldownIsPerAgent(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	b, err := st.CreateWithProfile(Agent{Name: "小梅", UserNickname: "阿迟", Relation: "朋友"},
		"# 小梅\n\n我是小梅，安静，喜欢听人说话，也会认真记事。\n",
		"sk-secret-2", "https://api.deepseek.com/v1", "deepseek-chat")
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st}
	useFakeArchiveClock(t, time.Date(2026, 12, 23, 10, 0, 0, 0, time.Local))
	if _, err := svc.ExportAgentArchive(a.Slug, false); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ExportAgentArchive(b.Slug, false); err != nil {
		t.Fatalf("冷却应按智能体隔离，另一个智能体应能导出: %v", err)
	}
}

// 冷却时间戳落盘在数据根：换一个 Store / AppService（模拟重启BAB主页）仍被拦住。
func TestExportCooldownPersistsAcrossStoreReopen(t *testing.T) {
	root := t.TempDir()
	t.Setenv("BAB_ARCHIVE_DIR", t.TempDir())
	resetArchiveExportGateForTest()
	t.Cleanup(resetArchiveExportGateForTest)
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a := newTestAgent(t, st)
	svc := &AppService{store: st}
	clock := useFakeArchiveClock(t, time.Date(2026, 12, 23, 10, 0, 0, 0, time.Local))

	first, err := svc.ExportAgentArchive(a.Slug, false)
	if err != nil {
		t.Fatalf("第一次导出应成功: %v", err)
	}

	// 时间戳在数据根（agent 目录之外），不能进 agent 目录，也不能进存档包。
	gatePath := archiveExportGatePath(root)
	raw, err := os.ReadFile(gatePath)
	if err != nil {
		t.Fatalf("成功导出后冷却时间戳应写入数据根 %s: %v", gatePath, err)
	}
	if !strings.Contains(string(raw), a.Slug) {
		t.Fatalf("冷却文件里应记录 %q: %s", a.Slug, raw)
	}
	if _, err := os.Stat(filepath.Join(st.AgentDir(a.Slug), archiveExportGateFile)); !os.IsNotExist(err) {
		t.Fatalf("冷却文件绝不能写进 agent 目录: %v", err)
	}
	for _, member := range zipMembers(t, first) {
		if strings.Contains(member, "archive_export_gate") {
			t.Fatalf("冷却文件被收进了存档: %s", member)
		}
	}

	// 模拟重启：清空进程内占位，用同一个数据根重开 Store + 新 AppService。
	clearArchiveExportMemoryForTest()
	st2, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	svc2 := &AppService{store: st2}
	_, err = svc2.ExportAgentArchive(a.Slug, false)
	if err == nil {
		t.Fatal("重开 Store 后 5 分钟内仍应被拦住")
	}
	if !strings.Contains(err.Error(), "5 分钟") || !strings.Contains(err.Error(), "不能重复导出") {
		t.Fatalf("重启后的冷却错误不够可读: %v", err)
	}
	*clock = clock.Add(4*time.Minute + 59*time.Second)
	if _, err := svc2.ExportAgentArchive(a.Slug, false); err == nil || !strings.Contains(err.Error(), "1 秒") {
		t.Fatalf("重启后差 1 秒仍应被拦住并显示剩余时间: %v", err)
	}
	*clock = clock.Add(time.Second)
	if _, err := svc2.ExportAgentArchive(a.Slug, false); err != nil {
		t.Fatalf("重启后满 5 分钟应允许导出: %v", err)
	}
}

// 失败的导出不消耗冷却：不写盘；同一时刻可立即重试；成功后才落盘并跨重启生效。
func TestExportFailureDoesNotPersistCooldown(t *testing.T) {
	root := t.TempDir()
	t.Setenv("BAB_ARCHIVE_DIR", t.TempDir())
	resetArchiveExportGateForTest()
	t.Cleanup(resetArchiveExportGateForTest)
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a := newTestAgent(t, st)
	svc := &AppService{store: st}
	useFakeArchiveClock(t, time.Date(2026, 12, 23, 10, 0, 0, 0, time.Local))

	// 把 agent 目录临时挪走，让打包在写盘前失败。
	dir := st.AgentDir(a.Slug)
	bak := dir + ".bak"
	if err := os.Rename(dir, bak); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ExportAgentArchive(a.Slug, false); err == nil {
		t.Fatal("agent 目录不存在时导出应失败")
	}
	if _, err := os.Stat(archiveExportGatePath(root)); !os.IsNotExist(err) {
		t.Fatalf("失败的导出不应写入冷却时间戳: %v", err)
	}
	if err := os.Rename(bak, dir); err != nil {
		t.Fatal(err)
	}

	// 同一时刻重试：失败不消耗冷却；成功后写入数据根。
	if _, err := svc.ExportAgentArchive(a.Slug, false); err != nil {
		t.Fatalf("导出失败后同一时刻应可立即重试: %v", err)
	}
	if _, err := os.Stat(archiveExportGatePath(root)); err != nil {
		t.Fatalf("成功导出后应写入冷却时间戳: %v", err)
	}
	// 成功后清掉进程内占位（模拟重启），新 AppService 仍应按盘上的时间戳拦住。
	clearArchiveExportMemoryForTest()
	if _, err := (&AppService{store: st}).ExportAgentArchive(a.Slug, false); err == nil || !strings.Contains(err.Error(), "不能重复导出") {
		t.Fatalf("成功导出后重启应仍被冷却拦住: %v", err)
	}
}

// 冷却按数据根隔离：各自 temp store 互不串；同一数据根内换 AppService 仍共享。
func TestExportCooldownIsolatedPerDataRoot(t *testing.T) {
	st1 := newArchiveStore(t)
	a := newTestAgent(t, st1)
	if _, err := (&AppService{store: st1}).ExportAgentArchive(a.Slug, false); err != nil {
		t.Fatalf("第一个数据根导出应成功: %v", err)
	}

	// 第二个数据根里放一个同 slug 的智能体（直接复制目录与索引，不重置进程内冷却），
	// 在相同 fake 时间下导出：不能受第一个数据根的冷却文件/占位影响。
	st2, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := copyTree(st1.AgentDir(a.Slug), st2.AgentDir(a.Slug)); err != nil {
		t.Fatal(err)
	}
	agents, err := st2.Agents()
	if err != nil {
		t.Fatal(err)
	}
	if err := st2.save(append(agents, a)); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BAB_ARCHIVE_DIR", t.TempDir())
	svc2 := &AppService{store: st2}
	if _, err := svc2.ExportAgentArchive(a.Slug, false); err != nil {
		t.Fatalf("不同数据根不应共用冷却: %v", err)
	}
	if _, err := (&AppService{store: st2}).ExportAgentArchive(a.Slug, false); err == nil || !strings.Contains(err.Error(), "不能重复导出") {
		t.Fatalf("同一数据根内新 AppService 应仍被冷却拦住: %v", err)
	}
}

func TestImportRejectsKeylessArchive(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	probeCalls := 0
	stubArchiveKeyProbe(t, func(KernelConfig) error {
		probeCalls++
		return nil
	})
	svc := &AppService{store: st}
	_, err = svc.ImportArchiveWithDraft(path, nil)
	if err == nil || !strings.Contains(err.Error(), "没有可用的 API Key") {
		t.Fatalf("无 Key 存档应拒绝导入，得到 %v", err)
	}
	if probeCalls != 0 {
		t.Fatalf("无 Key 时不应发起探针，实际 %d 次", probeCalls)
	}
	if n := countAgentDirs(t, st); n != 1 {
		t.Fatalf("失败的导入不应创建智能体，agent 目录数 = %d", n)
	}
	assertNoSetupState(t, st)
}

func TestImportRejectsInvalidKey(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	srv := newArchiveProbeServer(t, "sk-right")
	svc := &AppService{store: st}
	_, err = svc.ImportArchiveWithDraft(path, map[string]string{
		"apiKey": "sk-wrong", "baseUrl": srv.URL, "model": "mock-model",
	})
	if err == nil {
		t.Fatal("API Key 无效时导入应失败")
	}
	for _, want := range []string{"API Key 验证失败", "401", "没有创建智能体"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("错误信息应包含 %q: %v", want, err)
		}
	}
	if n := countAgentDirs(t, st); n != 1 {
		t.Fatalf("Key 无效时不应创建智能体，agent 目录数 = %d", n)
	}
	if got := svc.ArchiveProgress().Phase; got != "error" {
		t.Fatalf("导入失败后进度应为 error，得到 %q", got)
	}
	assertNoSetupState(t, st)
}

func TestImportRejectsUnverifiableKey(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	// 网络不通 / 超时也不能放行：导入必须验证通过。
	stubArchiveKeyProbe(t, func(KernelConfig) error {
		return &modelError{Code: genCodeNetwork, Err: errors.New("dial tcp 127.0.0.1:1: connectex: No connection could be made")}
	})
	svc := &AppService{store: st}
	_, err = svc.ImportArchiveWithDraft(path, map[string]string{"apiKey": "sk-x", "baseUrl": "http://127.0.0.1:1/v1"})
	if err == nil || !strings.Contains(err.Error(), "API Key 验证失败") || !strings.Contains(err.Error(), "网络没连上") {
		t.Fatalf("无法验证 Key 时应拒绝导入，得到 %v", err)
	}
	if n := countAgentDirs(t, st); n != 1 {
		t.Fatalf("验证失败不应创建智能体，agent 目录数 = %d", n)
	}
	assertNoSetupState(t, st)
}

func TestImportUsesArchivedKeyAndDoesNotEchoIt(t *testing.T) {
	st := newArchiveStore(t)
	srv := newArchiveProbeServer(t, "sk-embedded")
	a, err := st.CreateWithProfile(
		Agent{Name: "自带钥匙", UserNickname: "阿迟", UserTitle: "主人", Relation: "主人"},
		"# 自带钥匙\n\n我安静，喜欢听人说话，也会认真记事。\n",
		"sk-embedded", srv.URL, "mock-model",
	)
	if err != nil {
		t.Fatal(err)
	}
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{IncludeKey: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	info, err := st.InspectArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	if !info.HasKey {
		t.Fatal("带 Key 的存档预检应报告 hasKey")
	}
	// 存档自带的 Key 只能留在后端：预检结果 / 草稿都不能回显。
	infoRaw, _ := json.Marshal(info)
	if strings.Contains(string(infoRaw), "sk-embedded") {
		t.Fatalf("预检结果回显了 API Key: %s", infoRaw)
	}
	if info.Draft == nil || strings.Contains(fmt.Sprintf("%+v", *info.Draft), "sk-embedded") {
		t.Fatalf("草稿回显了 API Key: %+v", info.Draft)
	}

	svc := &AppService{store: st}
	res, err := svc.ImportArchiveWithDraft(path, nil)
	if err != nil {
		t.Fatalf("自带有效 Key 的存档应能导入: %v", err)
	}
	cfg := readLLMConfigForTest(t, st.AgentDir(res.Agent.Slug))
	if cfg.APIKey != "sk-embedded" || cfg.BaseURL != srv.URL {
		t.Fatalf("导入后应沿用验证通过的连接，得到 key=%q base=%q", cfg.APIKey, cfg.BaseURL)
	}
	resRaw, _ := json.Marshal(res)
	if strings.Contains(string(resRaw), "sk-embedded") {
		t.Fatalf("导入结果回显了 API Key: %s", resRaw)
	}
	if res.Agent.NeedsSetup {
		t.Fatalf("导入结果不应是待补全: %+v", res.Agent)
	}
	assertNoSetupState(t, st)
}

func TestImportAcceptsWizardKeyWhenArchiveHasNoKey(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	srv := newArchiveProbeServer(t, "sk-wizard")
	svc := &AppService{store: st}
	res, err := svc.ImportArchiveWithDraft(path, map[string]string{
		"name": "改名导入", "apiKey": "sk-wizard", "baseUrl": srv.URL, "model": "mock-model", "age": "20",
	})
	if err != nil {
		t.Fatalf("向导填了有效 Key 应能导入: %v", err)
	}
	newDir := st.AgentDir(res.Agent.Slug)
	cfg := readLLMConfigForTest(t, newDir)
	if cfg.APIKey != "sk-wizard" || cfg.BaseURL != srv.URL || cfg.Model != "mock-model" {
		t.Fatalf("向导里的连接未写入: key=%q base=%q model=%q", cfg.APIKey, cfg.BaseURL, cfg.Model)
	}
	if res.Agent.Name != "改名导入" || res.Agent.Age != "20" {
		t.Fatalf("向导修改未写入: %+v", res.Agent)
	}
	if cfg.EntityName != "改名导入" {
		t.Fatalf("改名后 entity_name 应同步: %q", cfg.EntityName)
	}
	if res.Agent.NeedsSetup {
		t.Fatalf("导入结果不应是待补全: %+v", res.Agent)
	}
	assertNoSetupState(t, st)
}

func TestImportMissingOptionalFieldsNeverNeedsSetup(t *testing.T) {
	st := newArchiveStore(t)
	srv := newArchiveProbeServer(t, "sk-k")
	a, err := st.CreateWithProfile(
		Agent{Name: "缺字段", UserNickname: "阿迟"}, // 关系、称呼等留空
		"# 缺字段\n\n我安静，喜欢听人说话，也会认真记事。\n",
		"sk-k", srv.URL, "mock-model",
	)
	if err != nil {
		t.Fatal(err)
	}
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{IncludeKey: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	info, err := st.InspectArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	foundMissing := false
	for _, k := range info.Missing {
		if k == "userTitle" || k == "relation" {
			foundMissing = true
		}
	}
	if !foundMissing {
		t.Fatalf("预检应提示缺字段（只做提示）: %v", info.Missing)
	}
	svc := &AppService{store: st}
	res, err := svc.ImportArchiveWithDraft(path, nil)
	if err != nil {
		t.Fatalf("缺可选字段不应阻断导入: %v", err)
	}
	if res.Agent.NeedsSetup {
		t.Fatalf("缺可选字段也不应生成待补全: %+v", res.Agent)
	}
	assertNoSetupState(t, st)
}

func TestOldTemplateArchiveStillReadsButNeverCreatesSetup(t *testing.T) {
	st := newArchiveStore(t)
	srv := newArchiveProbeServer(t, "sk-template")
	pack := filepath.Join(t.TempDir(), "old-template.babpak")
	writeZipFromStrings(t, pack, map[string]string{
		"manifest.json":             `{"format":"bab-archive/2","app":"BetterAIBridge","app_version":"0.7.0","created":"2026-12-01T10:00:00+08:00","template":true,"blank":["agentName","userNickname","userTitle","relation"]}`,
		"agent.json":                `{"name":"","userNickname":"","userTitle":"","relation":""}`,
		"entity/persona/persona.md": "# 模板\n\n我是一个安静温和、喜欢听人说话、会认真记事的人。\n",
		"entity/config/llm.json":    fmt.Sprintf(`{"api_key":"sk-template","base_url":%q,"model":"mock-model"}`, srv.URL),
	})
	info, err := st.InspectArchive(pack)
	if err != nil {
		t.Fatalf("旧模板包应仍能被读取: %v", err)
	}
	if !info.Template || len(info.Blank) == 0 {
		t.Fatalf("旧模板包的 template/blank 兼容读取丢失: %+v", info)
	}
	svc := &AppService{store: st}
	res, err := svc.ImportArchiveWithDraft(pack, map[string]string{"name": "模板新名"})
	if err != nil {
		t.Fatalf("旧模板包自带有效 Key 时应能导入: %v", err)
	}
	if res.Agent.Name != "模板新名" || res.Agent.NeedsSetup {
		t.Fatalf("旧模板导入后不应是待补全: %+v", res.Agent)
	}
	assertNoSetupState(t, st)
}

func TestImportRollsBackWhenPatchInvalid(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{IncludeKey: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	stubArchiveKeyProbe(t, func(KernelConfig) error { return nil })
	svc := &AppService{store: st}
	_, err = svc.ImportArchiveWithDraft(path, map[string]string{"avatarData": "not-a-data-url"})
	if err == nil || !strings.Contains(err.Error(), "已取消导入") {
		t.Fatalf("无效的向导修改应让导入失败并回滚，得到 %v", err)
	}
	if n := countAgentDirs(t, st); n != 1 {
		t.Fatalf("回滚后不应留下新智能体，agent 目录数 = %d", n)
	}
	assertNoSetupState(t, st)
}

func TestInspectKeylessArchiveReportsMissingKey(t *testing.T) {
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
	if info.HasKey || info.Template {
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
	if info.Draft == nil {
		t.Fatal("预检应带纸面向导草稿")
	}
	assertNoSetupState(t, st)
}

func TestImportLegacyV1UsesValidatedKey(t *testing.T) {
	st := newArchiveStore(t)
	srv := newArchiveProbeServer(t, "sk-old-valid")
	pack := writeLegacyV1Zip(t, fmt.Sprintf(`{"api_key":"sk-old-valid","api_base":%q,"model":"mock-model","entity_name":"旧档","relation":"朋友","user_title":"阿迟"}`, srv.URL))
	svc := &AppService{store: st}
	res, err := svc.ImportArchiveWithDraft(pack, nil)
	if err != nil {
		t.Fatalf("旧档自带有效 Key 时应能导入: %v", err)
	}
	dir := st.AgentDir(res.Agent.Slug)
	cfg := readLLMConfigForTest(t, dir)
	if cfg.APIKey != "sk-old-valid" || cfg.BaseURL != srv.URL || cfg.Model != "mock-model" {
		t.Fatalf("验证通过的旧档连接未落盘: %+v", cfg)
	}
	if res.Agent.NeedsSetup {
		t.Fatalf("旧档导入后不应是待补全: %+v", res.Agent)
	}
	// 旧档嵌套目录里的日记忆也走同一个 MemoryTotals 口径。
	if res.Report.MemoryLines != 2 || res.Report.MemoryDays != 1 {
		t.Fatalf("旧档导入报告记忆数不对: %+v", res.Report)
	}
	if got := MemoryTotalsFromDir(dir); got.Entries != res.Report.MemoryLines || got.Days != res.Report.MemoryDays {
		t.Fatalf("导入报告与 MemoryTotalsFromDir 口径不一致: report=%d/%d totals=%+v", res.Report.MemoryLines, res.Report.MemoryDays, got)
	}
	assertNoSetupState(t, st)
}

func TestImportLegacyV1WithoutKeyFails(t *testing.T) {
	st := newArchiveStore(t)
	pack := writeLegacyV1Zip(t, `{"api_base":"https://api.deepseek.com/v1","model":"deepseek-chat","entity_name":"旧档"}`)
	probeCalls := 0
	stubArchiveKeyProbe(t, func(KernelConfig) error {
		probeCalls++
		return nil
	})
	svc := &AppService{store: st}
	_, err := svc.ImportArchiveWithDraft(pack, nil)
	if err == nil || !strings.Contains(err.Error(), "没有可用的 API Key") {
		t.Fatalf("无 Key 旧档应拒绝导入，得到 %v", err)
	}
	if probeCalls != 0 {
		t.Fatalf("无 Key 时不应发起探针，实际 %d 次", probeCalls)
	}
	if n := countAgentDirs(t, st); n != 0 {
		t.Fatalf("失败的旧档导入不应创建智能体，agent 目录数 = %d", n)
	}
	assertNoSetupState(t, st)
}

func TestMemoryStatsUnifiedAcrossArchiveViews(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	dir := st.AgentDir(a.Slug)
	writeFile(t, filepath.Join(dir, "entity", "memory", "timeline.json"),
		`{"schema":1,"layers":{"今天":[{"id":"m1","at":"2026-12-23 10:00","text":"一"},{"id":"m2","at":"2026-12-23 10:01","text":"二"}],"最近":[{"id":"m3","at":"2026-12-22 09:00","text":"三"}]}}`)
	writeFile(t, filepath.Join(dir, "entity", "memory", "2026.12.20.txt"),
		"2026.12.20\n\n[2026-12-20][09:00][BAB][对话][用户]：甲\n09:10 我：乙\n")
	writeFile(t, filepath.Join(dir, "entity", "memory", "_summary", "s1.md"), "# 摘要\n")
	writeFile(t, filepath.Join(dir, "entity", "memory", "_summary", "s2.md"), "# 摘要 2\n")
	want := ArchiveMemoryStat{Lines: 5, Days: 3, Digests: 2}

	tot := MemoryTotalsFromDir(dir)
	if tot.Entries != want.Lines || tot.Days != want.Days || tot.Digests != want.Digests {
		t.Fatalf("MemoryTotalsFromDir = %+v, want %+v", tot, want)
	}

	path, manifest, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{IncludeKey: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if manifest.Memory == nil || *manifest.Memory != want {
		t.Fatalf("导出 manifest.Memory = %+v, want %+v", manifest.Memory, want)
	}

	info, err := st.InspectArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Memory == nil || *info.Memory != want {
		t.Fatalf("ArchiveInfo.Memory = %+v, want %+v", info.Memory, want)
	}
	if info.Draft == nil || info.Draft.MemoryLines != want.Lines {
		t.Fatalf("ArchiveDraft.MemoryLines 应等于统一条数 %d: %+v", want.Lines, info.Draft)
	}

	stubArchiveKeyProbe(t, func(KernelConfig) error { return nil })
	svc := &AppService{store: st}
	res, err := svc.ImportArchiveWithDraft(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.Report.MemoryLines != want.Lines || res.Report.MemoryDays != want.Days || res.Report.Digests != want.Digests {
		t.Fatalf("ImportReport 记忆数 = %d/%d/%d, want %d/%d/%d", res.Report.MemoryLines, res.Report.MemoryDays, res.Report.Digests, want.Lines, want.Days, want.Digests)
	}
	var onDisk ImportReport
	if err := json.Unmarshal(mustRead(t, filepath.Join(st.AgentDir(res.Agent.Slug), "entity", "import-report.json")), &onDisk); err != nil {
		t.Fatal(err)
	}
	if onDisk.MemoryLines != want.Lines || onDisk.MemoryDays != want.Days || onDisk.Digests != want.Digests {
		t.Fatalf("import-report.json 记忆数 = %+v, want %+v", onDisk, want)
	}
	assertNoSetupState(t, st)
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
	assertNoSetupState(t, st)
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
	if n := countAgentDirs(t, st); n != 1 {
		t.Fatalf("旧档导入应只创建一个智能体，得到 %d", n)
	}
	if report.MemoryLines != 2 || report.MemoryDays != 1 || report.Digests != 1 {
		t.Fatalf("旧档报告记忆数应由 MemoryTotals 统一得出: %+v", report)
	}
	assertNoSetupState(t, st)
}

// 旧数据里已经标了 setup.json 的智能体仍能被读出来并补全；新导入不会再写它。
func TestLegacySetupMarkerStillReadable(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	writeSetupState(st.AgentDir(a.Slug), []string{"apiKey"}, true)
	svc := &AppService{store: st}
	views, err := svc.ListAgents()
	if err != nil {
		t.Fatal(err)
	}
	var found *AgentView
	for i := range views {
		if views[i].Slug == a.Slug {
			found = &views[i]
		}
	}
	if found == nil || !found.NeedsSetup || !found.Mandatory || len(found.SetupFields) == 0 {
		t.Fatalf("旧 setup.json 的兼容读取丢失: %#v", found)
	}
	if _, err := svc.CompleteArchiveSetup(a.Slug, ArchiveProfilePatch{
		Name: a.Name, UserNickname: "阿迟", UserTitle: "主人", Relation: "主人", APIKey: "sk-new",
	}); err != nil {
		t.Fatal(err)
	}
	if fields, _ := st.SetupState(a.Slug); len(fields) != 0 {
		t.Fatalf("旧智能体补全后应清掉 setup.json，得到 %v", fields)
	}
}
