package main

// 职责：保姆的只读文件能力——两个允许根的路径解析、密钥脱敏、列目录/读文本。
// 边界：不接模型、不写盘、不执行命令；只给保姆的只读工具调用使用。

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	nannyMaxFileBytes     = 4 << 20
	nannyReadMaxChars     = 8000
	nannyReadMaxLineChars = 1200
	nannyReadDefaultLines = 200
	nannyReadMaxLines     = 500
	nannyListMaxEntries   = 200
	nannyListMaxDepth     = 3
	nannySearchMaxFiles   = 3000
	nannySearchMaxHits    = 50
	nannySearchLineChars  = 200
)

// 缓存/依赖目录不是「程序文件」本身；列目录与搜索时跳过，避免展开 node_modules/.git。
var nannySkipDirs = map[string]bool{
	".git": true, ".cache": true, ".idea": true, ".mypy_cache": true,
	".venv": true, "__pycache__": true, "node_modules": true, "gocache": true, "gotmp": true,
}

// JSON/JSONL 里常见的密钥字段。字符串值整体替换；不改键名，方便模型知道这里本该有值。
var nannyJSONSecretRE = regexp.MustCompile(`(?i)"(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|authorization|cookie)"\s*:\s*"[^"]*"`)

// nannyReader 只认识两个虚拟根：program（BAB 程序树）与 agent（当前智能体目录）。
type nannyReader struct {
	program string
	agent   string
	secrets []string
}

func newNannyReader(programRoot, agentDir string, secrets ...string) *nannyReader {
	r := &nannyReader{program: nannyCanonicalDir(programRoot), agent: nannyCanonicalDir(agentDir)}
	for _, s := range secrets {
		s = strings.TrimSpace(s)
		if len([]rune(s)) >= 4 {
			r.secrets = append(r.secrets, s)
		}
	}
	return r
}

func nannyCanonicalDir(dir string) string {
	abs, err := filepath.Abs(strings.TrimSpace(dir))
	if err != nil {
		return strings.TrimSpace(dir)
	}
	if real, err := filepath.EvalSymlinks(abs); err == nil {
		return real
	}
	return abs
}

func nannyWithin(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func nannyVirtual(root, rel string) string {
	rel = strings.TrimPrefix(filepath.ToSlash(rel), "/")
	if rel == "" || rel == "." {
		return root
	}
	return root + "/" + rel
}

// resolve 把 program/... 或 agent/... 解析成磁盘路径；拒绝 ..、盘符、绝对路径与软链接逃逸。
func (r *nannyReader) resolve(virtual string) (abs, vpath string, err error) {
	raw := strings.TrimSpace(virtual)
	if raw == "" {
		return "", "", errors.New("路径不能为空：请用 program/... 或 agent/...")
	}
	raw = strings.ReplaceAll(raw, "\\", "/")
	if strings.IndexByte(raw, 0) >= 0 {
		return "", "", errors.New("路径不合法")
	}
	if strings.HasPrefix(raw, "/") || strings.Contains(raw, ":") {
		return "", "", fmt.Errorf("只能读两个根内的虚拟路径（program/... 或 agent/...），不能读：%s", virtual)
	}
	parts := strings.SplitN(raw, "/", 2)
	rootKey := strings.ToLower(parts[0])
	rest := ""
	if len(parts) == 2 {
		rest = parts[1]
	}
	var root string
	switch rootKey {
	case "program":
		root = r.program
	case "agent":
		root = r.agent
	default:
		return "", "", fmt.Errorf("只认 program/... 或 agent/... 两种虚拟路径，不认：%s", virtual)
	}
	for _, seg := range strings.Split(rest, "/") {
		if seg == ".." {
			return "", "", fmt.Errorf("路径不能跳出允许的根：%s", virtual)
		}
	}
	clean := path.Clean(rest)
	if clean == "." {
		clean = ""
	}
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return "", "", fmt.Errorf("路径不能跳出允许的根：%s", virtual)
	}
	target := filepath.Join(root, filepath.FromSlash(clean))
	vpath = nannyVirtual(rootKey, clean)
	if !nannyWithin(root, target) {
		return "", "", fmt.Errorf("路径不能跳出允许的根：%s", virtual)
	}
	if _, statErr := os.Stat(target); statErr != nil {
		if os.IsNotExist(statErr) {
			return "", "", fmt.Errorf("路径不存在：%s", vpath)
		}
		return "", "", fmt.Errorf("读不了 %s：%v", vpath, statErr)
	}
	real, err := filepath.EvalSymlinks(target)
	if err != nil {
		return "", "", fmt.Errorf("读不了 %s：%v", vpath, err)
	}
	if !nannyWithin(root, real) {
		return "", "", fmt.Errorf("%s 是指向允许范围外的链接，我不读。", vpath)
	}
	return real, vpath, nil
}

// nannySecretFile 是整份都不给模型看的文件。llm.json 例外：只读其余字段，api_key 脱敏。
func nannySecretFile(filePath string) bool {
	base := strings.ToLower(filepath.Base(filePath))
	if base == "llm.json" {
		return false
	}
	if base == ".env" || strings.HasPrefix(base, ".env.") {
		return true
	}
	switch filepath.Ext(base) {
	case ".key", ".pem", ".pfx", ".p12":
		return true
	}
	switch base {
	case "core_token", "bridge_token", "id_rsa", "id_ed25519":
		return true
	}
	if strings.Contains(base, "token") || strings.Contains(base, "secret") || strings.Contains(base, "credential") || strings.Contains(base, "password") {
		switch filepath.Ext(base) {
		case ".json", ".jsonl", ".toml", ".yaml", ".yml", ".ini", ".cfg", "":
			return true
		}
	}
	return false
}

func (r *nannyReader) redact(text string) string {
	for _, secret := range r.secrets {
		text = strings.ReplaceAll(text, secret, "[已隐藏]")
	}
	return nannyJSONSecretRE.ReplaceAllStringFunc(text, func(match string) string {
		sub := nannyJSONSecretRE.FindStringSubmatch(match)
		if len(sub) > 1 {
			return `"` + sub[1] + `": "[已隐藏]"`
		}
		return `"[已隐藏]"`
	})
}

func (r *nannyReader) readText(abs string) (string, error) {
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if info.Size() > nannyMaxFileBytes {
		return "", fmt.Errorf("文件太大（%d 字节，上限 %d），先不读", info.Size(), nannyMaxFileBytes)
	}
	raw, err := os.ReadFile(abs)
	if err != nil {
		return "", err
	}
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	if !utf8.Valid(raw) || bytes.IndexByte(raw, 0) >= 0 {
		return "", errors.New("不是文本文件（二进制不读）")
	}
	return r.redact(string(raw)), nil
}

func (r *nannyReader) listDir(ctx context.Context, virtual string, depth int) (string, error) {
	abs, vpath, err := r.resolve(virtual)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%s 不是目录，请用 read_file 读它。", vpath)
	}
	if depth < 1 {
		depth = 1
	}
	if depth > nannyListMaxDepth {
		depth = nannyListMaxDepth
	}
	rootAbs := r.program
	if strings.HasPrefix(vpath, "agent") {
		rootAbs = r.agent
	}
	lines := make([]string, 0, 64)
	truncated := false
	var walk func(dir string, level int)
	walk = func(dir string, level int) {
		if truncated || ctx.Err() != nil {
			return
		}
		entries, readErr := os.ReadDir(dir)
		if readErr != nil {
			lines = append(lines, fmt.Sprintf("%s（读不了：%v）", strings.Repeat("  ", level-1)+filepath.Base(dir), readErr))
			return
		}
		for _, entry := range entries {
			if ctx.Err() != nil {
				return
			}
			name := entry.Name()
			link := entry.Type()&os.ModeSymlink != 0
			isDir := entry.IsDir() && !link
			if isDir && nannySkipDirs[strings.ToLower(name)] {
				continue
			}
			if len(lines) >= nannyListMaxEntries {
				truncated = true
				return
			}
			suffix := ""
			if link {
				suffix = "@"
			} else if isDir {
				suffix = "/"
			}
			lines = append(lines, strings.Repeat("  ", level-1)+name+suffix)
			if isDir && level < depth {
				child := filepath.Join(dir, name)
				// 防 junction/符号链接把孩子带出根；只有真在根内才继续展开。
				realChild, linkErr := filepath.EvalSymlinks(child)
				if linkErr == nil && nannyWithin(rootAbs, realChild) {
					walk(child, level+1)
				}
			}
		}
	}
	walk(abs, 1)
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if len(lines) == 0 {
		return fmt.Sprintf("目录 %s 是空的。", vpath), nil
	}
	var b strings.Builder
	fmt.Fprintf(&b, "目录 %s（深度 %d，共 %d 项；@ 是链接，/ 是目录）：\n", vpath, depth, len(lines))
	b.WriteString(strings.Join(lines, "\n"))
	if truncated {
		b.WriteString("\n（已达条目上限；更多内容请缩小子目录再列。）")
	}
	return b.String(), nil
}

func (r *nannyReader) readFile(ctx context.Context, virtual string, startLine, maxLines int) (string, error) {
	abs, vpath, err := r.resolve(virtual)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if info.IsDir() {
		return "", fmt.Errorf("%s 是目录，请用 list_dir 列它。", vpath)
	}
	if nannySecretFile(abs) {
		return "", fmt.Errorf("（%s 里可能有密钥，我不读）", vpath)
	}
	text, err := r.readText(abs)
	if err != nil {
		return "", fmt.Errorf("%s：%w", vpath, err)
	}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	lines := strings.Split(text, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) == 0 {
		return fmt.Sprintf("文件 %s 是空的。", vpath), nil
	}
	if startLine <= 0 {
		startLine = 1
	}
	if maxLines <= 0 {
		maxLines = nannyReadDefaultLines
	}
	if maxLines > nannyReadMaxLines {
		maxLines = nannyReadMaxLines
	}
	if startLine > len(lines) {
		return "", fmt.Errorf("start_line=%d 超过了总行数 %d（文件 %s）", startLine, len(lines), vpath)
	}
	var b strings.Builder
	fmt.Fprintf(&b, "文件 %s（共 %d 行）：\n", vpath, len(lines))
	used := 0
	printed := 0
	last := startLine - 1
	longLineCut := false
	for i := startLine - 1; i < len(lines) && printed < maxLines; i++ {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		line := lines[i]
		if utf8.RuneCountInString(line) > nannyReadMaxLineChars {
			line = string([]rune(line)[:nannyReadMaxLineChars]) + " …（本行已截断）"
			longLineCut = true
		}
		numbered := fmt.Sprintf("%5d| %s\n", i+1, line)
		n := utf8.RuneCountInString(numbered)
		if printed > 0 && used+n > nannyReadMaxChars {
			break
		}
		b.WriteString(numbered)
		used += n
		printed++
		last = i + 1
	}
	b.WriteString(fmt.Sprintf("（本次输出第 %d–%d 行，共 %d 行；", startLine, last, len(lines)))
	if last < len(lines) {
		b.WriteString(fmt.Sprintf("还有 %d 行，继续读请令 start_line=%d。）", len(lines)-last, last+1))
	} else {
		b.WriteString("已到文件末尾。）")
	}
	if longLineCut {
		b.WriteString("\n（个别超长行被截断到 1200 字。）")
	}
	return b.String(), nil
}
