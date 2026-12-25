package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func nannyTestWriteFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func newNannyReadFixture(t *testing.T) (programRoot, agentDir, outsideDir string, reader *nannyReader) {
	t.Helper()
	base := t.TempDir()
	programRoot = filepath.Join(base, "program")
	agentDir = filepath.Join(base, "agents", "nova")
	outsideDir = filepath.Join(base, "outside")

	nannyTestWriteFile(t, filepath.Join(programRoot, "docs", "guide.md"),
		"# Guide\n第一行 needle hello\nlast line\n")
	nannyTestWriteFile(t, filepath.Join(programRoot, "docs", "deep", "notes.txt"),
		"deep notes\nneedle deep\n")
	nannyTestWriteFile(t, filepath.Join(programRoot, "src", "main.go"),
		"package main\n\nfunc needle() {}\n")
	nannyTestWriteFile(t, filepath.Join(programRoot, "node_modules", "pkg", "index.js"),
		"// needle should not be searched\n")
	nannyTestWriteFile(t, filepath.Join(programRoot, ".git", "config"),
		"[core]\n\tneedle = hidden\n")
	nannyTestWriteFile(t, filepath.Join(programRoot, "bridge_token.json"),
		`{"token":"tok-very-secret-456"}`)
	nannyTestWriteFile(t, filepath.Join(programRoot, "leak.txt"),
		"the api key is sk-super-secret-123 and more\n")
	if err := os.MkdirAll(filepath.Join(programRoot, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(programRoot, "assets", "pic.png"), []byte{0x89, 'P', 'N', 'G', 0, 0, 1}, 0o644); err != nil {
		t.Fatal(err)
	}
	nannyTestWriteFile(t, filepath.Join(agentDir, "entity", "persona", "persona.md"),
		"你是小兰。\n本性温柔。\n")
	nannyTestWriteFile(t, filepath.Join(agentDir, "entity", "config", "llm.json"),
		"{\n  \"api_key\": \"sk-super-secret-123\",\n  \"base_url\": \"https://example.test/v1\",\n  \"model\": \"m\"\n}\n")
	nannyTestWriteFile(t, filepath.Join(agentDir, "entity", "state", "chat.jsonl"),
		`{"role":"user","content":"hello needle"}`+"\n")
	nannyTestWriteFile(t, filepath.Join(agentDir, "entity", "memory", "2026.12.26.txt"),
		"memory needle\n")
	nannyTestWriteFile(t, filepath.Join(outsideDir, "secret.txt"), "outside secret text\n")

	reader = newNannyReader(programRoot, agentDir, "sk-super-secret-123")
	return programRoot, agentDir, outsideDir, reader
}

func TestNannyReaderListsReadsAndSearches(t *testing.T) {
	ctx := context.Background()
	_, _, _, reader := newNannyReadFixture(t)

	list, err := reader.listDir(ctx, "program", 1)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(list, "docs/") || !strings.Contains(list, "src/") {
		t.Fatalf("根目录列表缺少 docs/ 或 src/：%s", list)
	}
	if strings.Contains(list, "node_modules") || strings.Contains(list, ".git") {
		t.Fatalf("列表不该展开缓存/依赖目录：%s", list)
	}
	deep, err := reader.listDir(ctx, "program/docs", 2)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(deep, "guide.md") || !strings.Contains(deep, "deep/") || !strings.Contains(deep, "notes.txt") {
		t.Fatalf("深度 2 的列表不对：%s", deep)
	}

	read, err := reader.readFile(ctx, "program/docs/guide.md", 1, 200)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(read, "文件 program/docs/guide.md（共 3 行）") || !strings.Contains(read, "第一行 needle hello") {
		t.Fatalf("读文件结果不对：%s", read)
	}
	persona, err := reader.readFile(ctx, "agent/entity/persona/persona.md", 1, 200)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(persona, "你是小兰") {
		t.Fatalf("读不到当前智能体的人格：%s", persona)
	}

	hits, err := reader.searchFiles(ctx, "program", "needle", 20)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(hits, "program/docs/guide.md:2: 第一行 needle hello") {
		t.Fatalf("搜索没返回带行号的命中：%s", hits)
	}
	if !strings.Contains(hits, "program/src/main.go:3:") {
		t.Fatalf("搜索漏了源码命中：%s", hits)
	}
	if strings.Contains(hits, "node_modules") || strings.Contains(hits, ".git") {
		t.Fatalf("搜索不该翻缓存/依赖目录：%s", hits)
	}
	agentHits, err := reader.searchFiles(ctx, "agent", "needle", 20)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(agentHits, "agent/entity/state/chat.jsonl:1:") {
		t.Fatalf("搜索当前智能体没命中聊天原文：%s", agentHits)
	}
}

func TestNannyReaderRedactsSecrets(t *testing.T) {
	ctx := context.Background()
	_, _, _, reader := newNannyReadFixture(t)

	cfg, err := reader.readFile(ctx, "agent/entity/config/llm.json", 1, 100)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(cfg, "sk-super-secret-123") {
		t.Fatalf("llm.json 的 api_key 原文漏出来了：%s", cfg)
	}
	if !strings.Contains(cfg, `"api_key": "[已隐藏]"`) || !strings.Contains(cfg, "https://example.test/v1") {
		t.Fatalf("llm.json 应只遮密钥、其余照读：%s", cfg)
	}
	leak, err := reader.readFile(ctx, "program/leak.txt", 1, 100)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(leak, "sk-super-secret-123") || !strings.Contains(leak, "[已隐藏]") {
		t.Fatalf("正文里的真实 Key 也要遮：%s", leak)
	}
	if _, err := reader.readFile(ctx, "program/bridge_token.json", 1, 20); err == nil || !strings.Contains(err.Error(), "密钥") {
		t.Fatalf("token 文件应整份拒读，拿到：%v", err)
	}
	if hits, err := reader.searchFiles(ctx, "program", "sk-super-secret-123", 10); err != nil || !strings.Contains(hits, "没找到") {
		t.Fatalf("搜索不该搜出 Key 原文：%s / %v", hits, err)
	}
	if hits, err := reader.searchFiles(ctx, "agent", "sk-super", 10); err != nil || !strings.Contains(hits, "没找到") {
		t.Fatalf("搜索 agent 不该搜出 Key：%s / %v", hits, err)
	}
}

func TestNannyReaderRejectsEscapesAndBinary(t *testing.T) {
	ctx := context.Background()
	programRoot, _, outsideDir, reader := newNannyReadFixture(t)
	bad := []string{
		"program/../outside/secret.txt",
		`program\..\outside\secret.txt`,
		filepath.ToSlash(filepath.Join(outsideDir, "secret.txt")),
		"../outside/secret.txt",
		"agent/../../outside/secret.txt",
		"data/outside/secret.txt",
	}
	for _, path := range bad {
		if out, err := reader.readFile(ctx, path, 1, 20); err == nil || strings.Contains(out, "outside secret") {
			t.Fatalf("越界路径 %q 没被拒：out=%q err=%v", path, out, err)
		}
	}
	if out, err := reader.listDir(ctx, "program/assets", 1); err != nil || !strings.Contains(out, "pic.png") {
		t.Fatalf("列目录应能看见二进制文件名：%s / %v", out, err)
	}
	if out, err := reader.readFile(ctx, "program/assets/pic.png", 1, 20); err == nil || !strings.Contains(err.Error(), "不是文本文件") {
		t.Fatalf("二进制应拒读：out=%q err=%v", out, err)
	}

	link := filepath.Join(programRoot, "docs", "escape.txt")
	if err := os.Symlink(filepath.Join(outsideDir, "secret.txt"), link); err != nil {
		t.Logf("跳过符号链接逃逸断言（本机不允许建链接）：%v", err)
		return
	}
	if out, err := reader.readFile(ctx, "program/docs/escape.txt", 1, 20); err == nil || strings.Contains(out, "outside secret") {
		t.Fatalf("符号链接逃逸没被拒：out=%q err=%v", out, err)
	}
}

func TestNannyReaderChunksLongFile(t *testing.T) {
	ctx := context.Background()
	programRoot, _, _, reader := newNannyReadFixture(t)
	var big strings.Builder
	for i := 1; i <= 350; i++ {
		big.WriteString("line-" + pad3(i) + " 这是第 " + pad3(i) + " 行\n")
	}
	nannyTestWriteFile(t, filepath.Join(programRoot, "docs", "big.txt"), big.String())

	part1, err := reader.readFile(ctx, "program/docs/big.txt", 1, 100)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(part1, "1| line-001") || !strings.Contains(part1, "100| line-100") ||
		!strings.Contains(part1, "还有 250 行，继续读请令 start_line=101") || strings.Contains(part1, "101| line-101") {
		t.Fatalf("第一段的分页不对：%s", part1)
	}
	part2, err := reader.readFile(ctx, "program/docs/big.txt", 101, 100)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(part2, "101| line-101") || !strings.Contains(part2, "200| line-200") ||
		!strings.Contains(part2, "start_line=201") {
		t.Fatalf("第二段的分页不对：%s", part2)
	}
	part3, err := reader.readFile(ctx, "program/docs/big.txt", 301, 500)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(part3, "350| line-350") || !strings.Contains(part3, "已到文件末尾") {
		t.Fatalf("末段应读到末尾：%s", part3)
	}
	if _, err := reader.readFile(ctx, "program/docs/big.txt", 999, 10); err == nil || !strings.Contains(err.Error(), "超过了总行数") {
		t.Fatalf("超出行数应给中文提示，拿到：%v", err)
	}
}

func pad3(n int) string {
	s := "000" + itoaSmall(n)
	return s[len(s)-3:]
}

func itoaSmall(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}

func TestNannyReadToolDispatch(t *testing.T) {
	ctx := context.Background()
	_, _, _, reader := newNannyReadFixture(t)
	defs := nannyReadToolDefs()
	names := map[string]bool{}
	for _, def := range defs {
		fn, _ := def["function"].(map[string]any)
		name, _ := fn["name"].(string)
		names[name] = true
	}
	for _, want := range []string{"list_dir", "read_file", "search_files"} {
		if !names[want] {
			t.Fatalf("工具声明缺 %s：%v", want, names)
		}
	}
	if out := callNannyReadTool(ctx, reader, "write_file", `{}`); !strings.Contains(out, "没有这个只读工具") {
		t.Fatalf("未知工具要给报错文本：%s", out)
	}
	if out := callNannyReadTool(ctx, reader, "read_file", `{bad json`); !strings.Contains(out, "读取失败") {
		t.Fatalf("坏参数要给报错文本：%s", out)
	}
	out := callNannyReadTool(ctx, reader, "search_files", `{"path":"program/docs","query":"needle","max_hits":2}`)
	if !strings.Contains(out, "guide.md:2:") || !strings.Contains(out, "notes.txt:2:") {
		t.Fatalf("分发后的搜索不对：%s", out)
	}
}
