package main

// archive.go — 存档格式 v2（新版整目录 + manifest）与 v1（旧 Python .babpak）导入。
//
// v2 打包一个智能体目录的必要部分：agent.json、avatar、entity/、modules/。
// 聊天记录只带走最近窗口（14 天 / 至少 200 条 / 最多 2000 条），只改包内副本。
// API Key 默认剔除，只有显式 IncludeKey 才带上。
//
// v1 是旧 Python 版的 entity/ 白名单包：人格、配置、分门记忆、自我档案、会话。
// 导入时把分门记忆合并成单线记忆（[YYYY-MM-DD][HH:MM][项目][功能][人物]：原文），情绪交给
// EmotionEngine 的旧单位兼容逻辑，聊天记录只取用户门、同样按窗口裁剪。

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

const (
	archiveFormatV2 = "bab-archive/2"
	archiveFormatV1 = "bab-archive/1"
	archiveExt      = ".babpak"

	archiveMaxMembers = 200_000
	archiveMaxRatio   = 1000
	archiveWarnBytes  = int64(2) << 30

	chatWindowDays = 14
	chatWindowMin  = 200
	chatWindowMax  = 2000
)

// ArchiveChatStat 是包内聊天记录的范围，给导入预检看。
type ArchiveChatStat struct {
	Lines   int    `json:"lines"`
	FirstAt string `json:"first_at,omitempty"`
	LastAt  string `json:"last_at,omitempty"`
}

// ArchiveMemoryStat 是包内记忆的规模（行数按事件行算，不含日期头）。
type ArchiveMemoryStat struct {
	Lines   int `json:"lines"`
	Days    int `json:"days"`
	Digests int `json:"digests"`
}

// ArchiveManifest 写在包内 manifest.json，导入前先读它。
type ArchiveManifest struct {
	Format     string             `json:"format"`
	App        string             `json:"app"`
	AppVersion string             `json:"app_version,omitempty"`
	Name       string             `json:"name"`
	Note       string             `json:"note,omitempty"`
	Created    string             `json:"created"`
	Files      int                `json:"files"`
	Bytes      int64              `json:"bytes"`
	HasAPIKey  bool               `json:"has_api_key"`
	Chat       *ArchiveChatStat   `json:"chat,omitempty"`
	Memory     *ArchiveMemoryStat `json:"memory,omitempty"`
	Sections   []string           `json:"sections,omitempty"`
	// SectionBytes 记录每组实际占多少字节（压缩前），导入端用来显示预算。
	SectionBytes map[string]int64 `json:"section_bytes,omitempty"`
	// Template 标记「可分发模板」；Blank 列出被留白的字段，导入端据此强制补全。
	Template bool     `json:"template,omitempty"`
	Blank    []string `json:"blank,omitempty"`
}

// ArchiveExportOptions 是导出开关。默认不含 Key。
type ArchiveExportOptions struct {
	IncludeKey bool
	// AsTemplate 导出成可分发模板：用户侧信息与名字留白，Key 一律剥离。
	AsTemplate bool
	// Groups 限定导出组（core/chat/observation/assets）；空表示全带。
	Groups []string
}

// ArchiveImportOptions 是导入开关。旧档带了 Key 也会被丢掉，这里只影响提示。
type ArchiveImportOptions struct {
	KeepLegacyKey bool // 保留旧档里的 Key（默认 false：旧档 Key 一律不落盘）
}

// ArchiveInfo 是导入前预检看到的东西。
type ArchiveInfo struct {
	Path       string             `json:"path"`
	Format     string             `json:"format"`
	Name       string             `json:"name"`
	AppVersion string             `json:"appVersion,omitempty"`
	Created    string             `json:"created,omitempty"`
	Files      int                `json:"files"`
	Bytes      int64              `json:"bytes"`
	Unpacked   int64              `json:"unpacked"`
	HasKey     bool               `json:"hasKey"`
	HasAvatar  bool               `json:"hasAvatar,omitempty"`
	Legacy     bool               `json:"legacy"`
	Chat       *ArchiveChatStat   `json:"chat,omitempty"`
	Memory     *ArchiveMemoryStat `json:"memory,omitempty"`
	Warning    string             `json:"warning,omitempty"`
	// Template/Blank 来自 manifest：模板包要强制补全，普通包不必。
	Template bool     `json:"template,omitempty"`
	Blank    []string `json:"blank,omitempty"`
	// NeedsSetup/Mandatory/Missing 供导入端决定要不要弹补全向导。
	NeedsSetup bool     `json:"needsSetup,omitempty"`
	Mandatory  bool     `json:"mandatory,omitempty"`
	Missing    []string `json:"missing,omitempty"`
	// Draft 供纸面导入向导预填；API Key 不在这里（只看 HasKey）。
	Draft *ArchiveDraft `json:"draft,omitempty"`
}

// ArchiveProgress 通过回调推给 UI（每处理一个文件一次）。
type ArchiveProgress struct {
	Phase string `json:"phase"`
	Done  int64  `json:"done"`
	Total int64  `json:"total"`
	Files int    `json:"files"`
	Note  string `json:"note,omitempty"`
}

// ImportReport 落到 entity/import-report.json，导入后可以回看做了什么。
type ImportReport struct {
	At          string         `json:"at"`
	Format      string         `json:"format"`
	Name        string         `json:"name"`
	Slug        string         `json:"slug"`
	Legacy      bool           `json:"legacy"`
	Persona     bool           `json:"persona"`
	ChatLines   int            `json:"chatLines"`
	ChatFirst   string         `json:"chatFirst,omitempty"`
	ChatLast    string         `json:"chatLast,omitempty"`
	ChatSession string         `json:"chatSession,omitempty"`
	MemoryLines int            `json:"memoryLines"`
	MemoryDays  int            `json:"memoryDays"`
	Digests     int            `json:"digests"`
	Missing     []string       `json:"missing,omitempty"`
	NeedsSetup  bool           `json:"needsSetup,omitempty"`
	Mandatory   bool           `json:"mandatory,omitempty"`
	SetupFields []string       `json:"setupFields,omitempty"`
	Doors       map[string]int `json:"doors,omitempty"`
	Skipped     map[string]int `json:"skipped,omitempty"`
	Warnings    []string       `json:"warnings,omitempty"`
}

type archiveEntry struct {
	name   string
	path   string
	data   []byte
	method uint16
	mod    time.Time
}

type archiveChatLine struct {
	Role    string `json:"role"`
	Content string `json:"content"`
	At      string `json:"at"`
}

// ---------- 目录与命名 ----------

// archiveDir 返回存档默认目录：C:\BetterAIBridge 存档。取不到 C 盘根目录时
// 退回 Documents\BetterAIBridge 存档 / 数据根下的 archives/；BAB_ARCHIVE_DIR
// 只给测试与便携场景用。
func (s *Store) archiveDir() string {
	if dir := strings.TrimSpace(os.Getenv("BAB_ARCHIVE_DIR")); dir != "" {
		if mkErr := os.MkdirAll(dir, 0o755); mkErr == nil {
			return dir
		}
	}
	if testing.Testing() {
		dir := filepath.Join(os.TempDir(), "BetterAIBridge 存档")
		if mkErr := os.MkdirAll(dir, 0o755); mkErr == nil {
			return dir
		}
	}
	dir := `C:\BetterAIBridge 存档`
	if mkErr := os.MkdirAll(dir, 0o755); mkErr == nil {
		return dir
	}
	home, err := os.UserHomeDir()
	if err == nil && strings.TrimSpace(home) != "" {
		base := filepath.Join(home, "Documents")
		if st, statErr := os.Stat(base); statErr != nil || !st.IsDir() {
			base = home
		}
		dir = filepath.Join(base, "BetterAIBridge 存档")
		if mkErr := os.MkdirAll(dir, 0o755); mkErr == nil {
			return dir
		}
	}
	dir = filepath.Join(s.Root, "archives")
	_ = os.MkdirAll(dir, 0o755)
	return dir
}

// sanitizeArchiveStem 去掉 Windows 文件名里不允许的字符。
func sanitizeArchiveStem(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return "智能体"
	}
	var b strings.Builder
	for _, r := range name {
		switch r {
		case '\\', '/', ':', '*', '?', '"', '<', '>', '|':
			continue
		}
		if r < 0x20 {
			continue
		}
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if out == "" {
		return "智能体"
	}
	return out
}

func archiveHumanBytes(n int64) string {
	if n < 0 {
		n = 0
	}
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(n)/float64(div), "KMGTPE"[exp])
}

func archiveCompression(name string) uint16 {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".bmp",
		".mp3", ".mp4", ".wav", ".ogg", ".flac", ".webm", ".zip", ".babpak":
		return zip.Store
	}
	return zip.Deflate
}

// ---------- 导出 ----------

// ExportAgent 保留旧签名：默认导出（不含 Key、含 modules）。
func (s *Store) ExportAgent(slug string) (string, error) {
	path, _, err := s.ExportAgentArchive(strings.TrimSpace(slug), ArchiveExportOptions{}, nil)
	return path, err
}

// ExportAgentArchive 打包一个智能体，返回 .babpak 路径与写入的清单。
func (s *Store) ExportAgentArchive(slug string, opts ArchiveExportOptions, progress func(ArchiveProgress)) (string, ArchiveManifest, error) {
	empty := ArchiveManifest{}
	a, err := s.Get(strings.TrimSpace(slug))
	if err != nil {
		return "", empty, err
	}
	dir := s.AgentDir(a.Slug)
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return "", empty, fmt.Errorf("智能体目录不存在：%s", a.Slug)
	}
	if err := writeAgentFile(dir, a); err != nil {
		return "", empty, err
	}
	if opts.AsTemplate {
		// 模板是给别人用的：Key 一律不带，用户侧信息与名字留白。
		opts.IncludeKey = false
		if err := checkTemplatePersona(dir); err != nil {
			return "", empty, err
		}
	}
	now := time.Now()
	entries, chat, mem, total, err := s.collectExportEntries(dir, opts, now)
	if err != nil {
		return "", empty, err
	}
	if len(entries) == 0 {
		return "", empty, errors.New("没有可存档的内容")
	}
	sectionBytes := map[string]int64{}
	for _, e := range entries {
		sectionBytes[archiveSectionOf(e.name)] += e.size()
	}
	hasKey := false
	if opts.IncludeKey {
		hasKey = s.agentHasKey(dir)
	}
	sections := []string{"persona", "config", "memory", "relation", "notes", "state", "emotion", "appearance"}
	manifest := ArchiveManifest{
		Format:     archiveFormatV2,
		App:        "BetterAIBridge",
		AppVersion: appVersion,
		Name:       a.Name,
		Created:    now.Format(time.RFC3339),
		Files:      len(entries) + 1,
		Bytes:      total,
		HasAPIKey:  hasKey,
		Chat:       chat,
		Memory:     mem,
		Sections:   sections,
	}
	manifest.SectionBytes = sectionBytes
	if opts.AsTemplate {
		manifest.Name = ""
		manifest.Template = true
		manifest.Blank = append([]string(nil), archiveBlankFields...)
	}
	manifestBytes, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return "", empty, err
	}
	manifestBytes = append(manifestBytes, '\n')

	outDir := s.archiveDir()
	need := total*6/10 + 1<<20
	if free, err := archiveFreeBytes(outDir); err == nil && int64(free) < need {
		return "", empty, fmt.Errorf("磁盘空间不足：这次大约要 %s，%s 只剩 %s", archiveHumanBytes(need), outDir, archiveHumanBytes(int64(free)))
	}
	stem := sanitizeArchiveStem(a.Name)
	if opts.AsTemplate || strings.TrimSpace(stem) == "" {
		stem = "BAB-模板"
	}
	out := filepath.Join(outDir, fmt.Sprintf("存档-%s-%s%s", stem, now.Format("20060102-1504"), archiveExt))
	part := out + ".part"
	f, err := os.Create(part)
	if err != nil {
		return "", empty, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = f.Close()
			_ = os.Remove(part)
		}
	}()
	zw := zip.NewWriter(f)
	zw.RegisterCompressor(zip.Deflate, func(out io.Writer) (io.WriteCloser, error) {
		return flate.NewWriter(out, flate.BestSpeed)
	})
	if err := writeArchiveEntry(zw, archiveEntry{name: "manifest.json", data: manifestBytes, method: zip.Deflate, mod: now}); err != nil {
		_ = zw.Close()
		return "", empty, err
	}
	var done int64
	for i, e := range entries {
		if err := writeArchiveEntry(zw, e); err != nil {
			_ = zw.Close()
			return "", empty, err
		}
		done += e.size()
		if progress != nil {
			progress(ArchiveProgress{Phase: "write", Done: done, Total: total, Files: i + 2, Note: e.name})
		}
	}
	if err := zw.Close(); err != nil {
		return "", empty, err
	}
	if err := f.Close(); err != nil {
		return "", empty, err
	}
	if err := os.Rename(part, out); err != nil {
		return "", empty, err
	}
	ok = true
	if progress != nil {
		progress(ArchiveProgress{Phase: "done", Done: total, Total: total, Files: len(entries) + 1, Note: out})
	}
	return out, manifest, nil
}

func (e archiveEntry) size() int64 {
	if e.data != nil {
		return int64(len(e.data))
	}
	if st, err := os.Stat(e.path); err == nil {
		return st.Size()
	}
	return 0
}

func writeArchiveEntry(zw *zip.Writer, e archiveEntry) error {
	h := &zip.FileHeader{Name: filepath.ToSlash(e.name), Method: e.method}
	if !e.mod.IsZero() {
		h.Modified = e.mod
	}
	h.SetMode(0o644)
	w, err := zw.CreateHeader(h)
	if err != nil {
		return err
	}
	if e.data != nil {
		_, err = w.Write(e.data)
		return err
	}
	src, err := os.Open(e.path)
	if err != nil {
		return err
	}
	defer src.Close()
	_, err = io.Copy(w, src)
	return err
}

// collectExportEntries 按白名单收文件，并把 chat.jsonl / llm.json 换成包内版本。
func (s *Store) collectExportEntries(agentDir string, opts ArchiveExportOptions, now time.Time) ([]archiveEntry, *ArchiveChatStat, *ArchiveMemoryStat, int64, error) {
	var entries []archiveEntry
	var chat *ArchiveChatStat
	var total int64
	skipDir := map[string]bool{
		"logs": true, "log": true, "node_modules": true, "__pycache__": true,
		".git": true, ".venv": true, "venv": true, "cache": true, ".cache": true,
		"tmp": true, ".tmp": true,
	}
	keepVersions := s.versionKeepSet(agentDir, 5)
	err := filepath.WalkDir(agentDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, relErr := filepath.Rel(agentDir, path)
		if relErr != nil {
			return relErr
		}
		rel = filepath.ToSlash(rel)
		if rel == "." {
			return nil
		}
		top := strings.SplitN(rel, "/", 2)[0]
		if d.IsDir() {
			if skipDir[strings.ToLower(d.Name())] {
				return filepath.SkipDir
			}
			if !strings.Contains(rel, "/") {
				switch top {
				case "agent.json", "avatar":
					return nil
				case "entity":
					return nil
				case "modules":
					// 模组装在 <数据根>/modules/，全局一份，属于启动器而不是某个智能体，
					// 所以永远不进存档。
					return filepath.SkipDir
				case "files":
					// 存档是完整备份：文件夹也随包复制一份；原目录不动、不删、不移。
					return nil
				default:
					return filepath.SkipDir
				}
			}
			return nil
		}
		if !strings.Contains(rel, "/") && rel != "agent.json" && !strings.HasPrefix(rel, "avatar") {
			// 智能体根目录只允许 agent.json 与头像进入存档；旧包留下的 manifest.json
			// 之类残留文件若带进去，会在 zip 里形成第二个 manifest，预检会读到旧名字。
			return nil
		}
		if rel == "entity/config/window.json" {
			// 窗口尺寸与位置是「这台机器 + 这个显示器」的偏好，换电脑没有意义。
			return nil
		}
		if !archiveGroupSelected(opts.Groups, archiveSectionOf(rel)) {
			return nil
		}
		if strings.HasPrefix(rel, "entity/self/versions/") && !keepVersions[rel] {
			return nil
		}
		lower := strings.ToLower(rel)
		if strings.HasSuffix(lower, ".log") || strings.HasSuffix(lower, ".tmp") ||
			strings.HasSuffix(lower, ".part") || strings.HasSuffix(lower, ".syso") ||
			strings.HasSuffix(lower, ".bak") || strings.HasSuffix(lower, ".new") {
			return nil
		}
		if strings.HasPrefix(rel, "entity/state/") && strings.HasSuffix(rel, ".tmp") {
			return nil
		}
		info, statErr := d.Info()
		if statErr != nil {
			return statErr
		}
		entry := archiveEntry{name: rel, path: path, method: archiveCompression(rel), mod: info.ModTime()}
		switch rel {
		case "entity/state/chat.jsonl":
			raw, readErr := os.ReadFile(path)
			if readErr != nil {
				return readErr
			}
			filtered, stat, winErr := windowChatJSONL(raw, now)
			if winErr != nil {
				return winErr
			}
			entry.data = filtered
			chat = stat
		case "entity/state/message_hub.jsonl":
			raw, readErr := os.ReadFile(path)
			if readErr != nil {
				return readErr
			}
			// 观测面只留最近 7 天；旧事件对重建人格没有价值。
			entry.data = windowJSONLAge(raw, now.AddDate(0, 0, -7))
		case "entity/state/braineval.jsonl":
			raw, readErr := os.ReadFile(path)
			if readErr != nil {
				return readErr
			}
			// 评测只保最近 500 轮。
			entry.data = keepLastJSONLines(raw, 500)
		case "entity/memory/mine.jsonl":
			raw, readErr := os.ReadFile(path)
			if readErr != nil {
				return readErr
			}
			// 我的记忆（主观条目）留一年。
			entry.data = windowJSONLAge(raw, now.AddDate(-1, 0, 0))
		case "entity/config/llm.json":
			raw, readErr := os.ReadFile(path)
			if readErr != nil {
				return readErr
			}
			if !opts.IncludeKey {
				stripped, err := stripAPIKey(raw)
				if err != nil {
					return err
				}
				entry.data = stripped
			}
		case "agent.json":
			if opts.AsTemplate {
				raw, readErr := os.ReadFile(path)
				if readErr != nil {
					return readErr
				}
				blanked, err := blankAgentJSON(raw)
				if err != nil {
					return err
				}
				entry.data = blanked
			}
		}
		entries = append(entries, entry)
		total += entry.size()
		return nil
	})
	if err != nil {
		return nil, nil, nil, 0, err
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].name < entries[j].name })
	mem := memoryStatOf(agentDir)
	if chat != nil {
		total = 0
		for _, e := range entries {
			total += e.size()
		}
	}
	return entries, chat, mem, total, nil
}

func (s *Store) agentHasKey(agentDir string) bool {
	b, err := os.ReadFile(filepath.Join(agentDir, "entity", "config", "llm.json"))
	if err != nil {
		return false
	}
	var cfg KernelConfig
	if json.Unmarshal(bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF}), &cfg) != nil {
		return false
	}
	return strings.TrimSpace(cfg.APIKey) != ""
}

// archiveSectionOf 把文件归到四个预算组：core / chat / observation / assets。
func archiveSectionOf(rel string) string {
	switch {
	case rel == "entity/state/chat.jsonl":
		return "chat"
	case rel == "entity/state/message_hub.jsonl",
		rel == "entity/state/braineval.jsonl",
		rel == "entity/memory/mine.jsonl",
		strings.HasPrefix(rel, "entity/self/versions/"):
		return "observation"
	case rel == "avatar",
		strings.HasPrefix(rel, "entity/persona/face."),
		strings.HasPrefix(rel, "entity/live2d/"),
		strings.HasPrefix(rel, "files/"):
		return "assets"
	default:
		return "core"
	}
}

func archiveGroupSelected(groups []string, section string) bool {
	if len(groups) == 0 {
		return true
	}
	for _, g := range groups {
		if strings.TrimSpace(g) == section {
			return true
		}
	}
	return false
}

// windowJSONLAge 保留 at 字段不早于 cutoff 的行；没有 at 的行保留。
func windowJSONLAge(raw []byte, cutoff time.Time) []byte {
	lines := strings.Split(string(raw), "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var row struct {
			At string `json:"at"`
		}
		if json.Unmarshal([]byte(line), &row) == nil && row.At != "" {
			if at, err := time.Parse(time.RFC3339, row.At); err == nil && at.Before(cutoff) {
				continue
			}
		}
		out = append(out, line)
	}
	if len(out) == 0 {
		return nil
	}
	return []byte(strings.Join(out, "\n") + "\n")
}

// keepLastJSONLines 只留最后 n 行。
func keepLastJSONLines(raw []byte, n int) []byte {
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	out := strings.Join(lines, "\n")
	if out == "" {
		return nil
	}
	return []byte(out + "\n")
}

// versionKeepSet 返回要保留的版本文件相对路径：按修改时间倒序取前 keep 个。
func (s *Store) versionKeepSet(agentDir string, keep int) map[string]bool {
	out := map[string]bool{}
	dir := filepath.Join(agentDir, "entity", "self", "versions")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return out
	}
	type item struct {
		name string
		mod  time.Time
	}
	items := make([]item, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		items = append(items, item{name: e.Name(), mod: info.ModTime()})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].mod.After(items[j].mod) })
	for i, it := range items {
		if i >= keep {
			break
		}
		out["entity/self/versions/"+it.name] = true
	}
	return out
}

// archiveMissingFields 找出导入后必须补的字段：名字、用户昵称/称呼、关系、人格、Key。
func archiveMissingFields(agentJSON, persona, llm []byte, template bool) []string {
	var a map[string]any
	_ = json.Unmarshal(bytes.TrimPrefix(agentJSON, []byte{0xEF, 0xBB, 0xBF}), &a)
	str := func(k string) string {
		v, _ := a[k].(string)
		return strings.TrimSpace(v)
	}
	var out []string
	if str("name") == "" {
		out = append(out, "agentName")
	}
	if str("userNickname") == "" {
		out = append(out, "userNickname")
	}
	if str("userTitle") == "" {
		out = append(out, "userTitle")
	}
	if str("relation") == "" {
		out = append(out, "relation")
	}
	text := strings.TrimSpace(strings.TrimPrefix(string(persona), "\xef\xbb\xbf"))
	if utf8.RuneCountInString(text) < 20 {
		out = append(out, "persona")
	}
	var cfg KernelConfig
	if len(bytes.TrimSpace(llm)) == 0 {
		out = append(out, "apiKey")
	} else if json.Unmarshal(bytes.TrimPrefix(llm, []byte{0xEF, 0xBB, 0xBF}), &cfg) == nil && strings.TrimSpace(cfg.APIKey) == "" {
		out = append(out, "apiKey")
	}
	_ = template
	return out
}

// checkTemplatePersona 要求模板包带一份可用的人格，至少 20 字。
func checkTemplatePersona(agentDir string) error {
	raw, err := os.ReadFile(filepath.Join(agentDir, "entity", "persona", "persona.md"))
	if err != nil {
		return fmt.Errorf("模板必须包含人格（entity/persona/persona.md）")
	}
	text := strings.TrimSpace(strings.TrimPrefix(string(raw), "\xef\xbb\xbf"))
	if utf8.RuneCountInString(text) < 20 {
		return fmt.Errorf("模板人格太短：至少 20 字，当前 %d 字", utf8.RuneCountInString(text))
	}
	return nil
}

// blankAgentJSON 把模板包里属于「接收者」的字段清空：名字、用户昵称/称呼、关系。
// 人格、性格、自称等作者创作部分保留。
func blankAgentJSON(raw []byte) ([]byte, error) {
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	var a map[string]any
	if err := json.Unmarshal(raw, &a); err != nil {
		return nil, fmt.Errorf("agent.json 解析失败: %w", err)
	}
	for _, k := range []string{"name", "userNickname", "userTitle", "relation"} {
		a[k] = ""
	}
	out, err := json.MarshalIndent(a, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(out, '\n'), nil
}

// archiveBlankFields 是模板包声明留白的字段名，导入端据此强制补全。
var archiveBlankFields = []string{"agentName", "userNickname", "userTitle", "relation"}

func stripAPIKey(raw []byte) ([]byte, error) {
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	var cfg map[string]any
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("llm.json 解析失败: %w", err)
	}
	delete(cfg, "api_key")
	out, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(out, '\n'), nil
}

// memoryStatOf 数记忆文件：事件行、天数、摘要份数。
func memoryStatOf(agentDir string) *ArchiveMemoryStat {
	mem := &ArchiveMemoryStat{}
	dir := filepath.Join(agentDir, "entity", "memory")
	_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		rel := filepath.ToSlash(strings.TrimPrefix(path, dir+string(os.PathSeparator)))
		lower := strings.ToLower(rel)
		if strings.HasPrefix(rel, "_summary/") {
			if strings.HasSuffix(lower, ".md") {
				mem.Digests++
			}
			return nil
		}
		if strings.HasSuffix(lower, ".txt") && !strings.Contains(rel, "/") {
			mem.Days++
			mem.Lines += countMemoryLines(path)
		}
		return nil
	})
	return mem
}

func countMemoryLines(path string) int {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	n := 0
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || !strings.HasPrefix(line, "[") {
			continue
		}
		n++
	}
	return n
}

// ---------- 聊天窗口 ----------

func windowChatJSONL(raw []byte, now time.Time) ([]byte, *ArchiveChatStat, error) {
	var lines []archiveChatLine
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var msg archiveChatLine
		if err := json.Unmarshal([]byte(line), &msg); err != nil {
			continue
		}
		if strings.TrimSpace(msg.Content) == "" {
			continue
		}
		lines = append(lines, msg)
	}
	filtered := filterChatWindow(lines, now)
	var buf bytes.Buffer
	for _, msg := range filtered {
		b, err := json.Marshal(msg)
		if err != nil {
			return nil, nil, err
		}
		buf.Write(b)
		buf.WriteByte('\n')
	}
	return buf.Bytes(), chatStatOf(filtered), nil
}

func filterChatWindow(lines []archiveChatLine, now time.Time) []archiveChatLine {
	if len(lines) == 0 {
		return nil
	}
	cutoff := now.AddDate(0, 0, -chatWindowDays)
	start := 0
	for start < len(lines) {
		t, ok := parseArchiveTime(lines[start].At)
		if ok && t.Before(cutoff) {
			start++
			continue
		}
		break
	}
	if len(lines)-start < chatWindowMin {
		start = len(lines) - chatWindowMin
		if start < 0 {
			start = 0
		}
	}
	if len(lines)-start > chatWindowMax {
		start = len(lines) - chatWindowMax
	}
	out := append([]archiveChatLine(nil), lines[start:]...)
	return out
}

func chatStatOf(lines []archiveChatLine) *ArchiveChatStat {
	if len(lines) == 0 {
		return &ArchiveChatStat{}
	}
	st := &ArchiveChatStat{Lines: len(lines)}
	for _, l := range lines {
		if strings.TrimSpace(l.At) != "" {
			st.FirstAt = l.At
			break
		}
	}
	for i := len(lines) - 1; i >= 0; i-- {
		if strings.TrimSpace(lines[i].At) != "" {
			st.LastAt = lines[i].At
			break
		}
	}
	return st
}

func parseArchiveTime(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02 15:04", "2006-01-02"} {
		if t, err := time.ParseInLocation(layout, s, time.Local); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// ---------- 预检 ----------

// InspectArchive 读清单与文件表，不动磁盘。
func (s *Store) InspectArchive(path string) (ArchiveInfo, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return ArchiveInfo{}, errors.New("没有选择存档")
	}
	st, err := os.Stat(path)
	if err != nil {
		return ArchiveInfo{}, fmt.Errorf("找不到存档：%s", path)
	}
	zr, err := zip.OpenReader(path)
	if err != nil {
		return ArchiveInfo{}, fmt.Errorf("这不是有效的存档：%w", err)
	}
	defer zr.Close()
	info := ArchiveInfo{Path: path, Bytes: st.Size()}
	var manifest ArchiveManifest
	hasManifest := false
	hasAgent := false
	hasPersona := false
	var chatBytes []byte
	var sessionsBytes []byte
	var personaBytes []byte
	var llmBytes []byte
	var agentBytes []byte
	memDays := map[string]bool{}
	var avatarBytes, relationBytes, sceneBytes []byte
	noteCount := 0
	dirStats := map[string]*ArchiveDirStat{}
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		info.Files++
		info.Unpacked += int64(f.UncompressedSize64)
		name := filepath.ToSlash(f.Name)
		bucket := archiveDirBucket(name)
		ds := dirStats[bucket]
		if ds == nil {
			ds = &ArchiveDirStat{Path: bucket}
			dirStats[bucket] = ds
		}
		ds.Files++
		ds.Bytes += int64(f.UncompressedSize64)
		switch {
		case name == "manifest.json":
			if rc, err := f.Open(); err == nil {
				if json.NewDecoder(rc).Decode(&manifest) == nil {
					hasManifest = true
				}
				rc.Close()
			}
		case name == "agent.json":
			hasAgent = true
			agentBytes, _ = readZipEntry(f, 2<<20)
		case name == "avatar",
			name == "entity/persona/face.png",
			name == "entity/config/face.png",
			name == "entity/face.png":
			info.HasAvatar = true
			avatarBytes, _ = readZipEntry(f, 3<<20)
		case name == "entity/persona/persona.md":
			hasPersona = true
			personaBytes, _ = readZipEntry(f, 4<<20)
		case name == "entity/state/chat.jsonl":
			chatBytes, _ = readZipEntry(f, 64<<20)
		case name == "entity/state/sessions.json":
			sessionsBytes, _ = readZipEntry(f, 128<<20)
		case name == "entity/config/llm.json":
			llmBytes, _ = readZipEntry(f, 4<<20)
		case name == "entity/relation/objects.json":
			relationBytes, _ = readZipEntry(f, 32<<20)
		case name == "entity/state/scene.json":
			sceneBytes, _ = readZipEntry(f, 1<<20)
		case strings.HasPrefix(name, "entity/notes/diary-") && strings.HasSuffix(strings.ToLower(name), ".jsonl"):
			if raw, rerr := readZipEntry(f, 64<<20); rerr == nil {
				noteCount += archiveNotebookCount(raw)
			}
		case name == "entity/memory/timeline.json":
			if raw, rerr := readZipEntry(f, 32<<20); rerr == nil {
				if n := archiveMemoryTimelineCount(raw); n > 0 {
					if info.Memory == nil {
						info.Memory = &ArchiveMemoryStat{}
					}
					if n > info.Memory.Lines {
						info.Memory.Lines = n
					}
				}
			}
		case strings.HasPrefix(name, "entity/memory/"):
			lower := strings.ToLower(name)
			rel := strings.TrimPrefix(name, "entity/memory/")
			if strings.HasPrefix(rel, "_summary/") && strings.HasSuffix(lower, ".md") {
				if info.Memory == nil {
					info.Memory = &ArchiveMemoryStat{}
				}
				info.Memory.Digests++
			} else if strings.HasSuffix(lower, ".txt") &&
				!strings.HasPrefix(rel, "_summary/") &&
				!strings.HasPrefix(rel, "_archive/") &&
				!strings.HasPrefix(rel, "_legacy/") {
				if info.Memory == nil {
					info.Memory = &ArchiveMemoryStat{}
				}
				if day := legacyDayFromName(filepath.Base(rel)); day != "" {
					memDays[day] = true
				}
				if raw, rerr := readZipEntry(f, 32<<20); rerr == nil {
					info.Memory.Lines += countArchiveMemoryBytes(raw)
				}
			}
		}
	}
	if info.Memory != nil {
		info.Memory.Days = len(memDays)
	}
	info.Name = manifest.Name
	info.Template = manifest.Template
	info.Blank = append([]string(nil), manifest.Blank...)

	info.AppVersion = manifest.AppVersion
	info.Created = manifest.Created
	info.HasKey = manifest.HasAPIKey
	if !info.HasKey {
		for _, f := range zr.File {
			if filepath.ToSlash(f.Name) == "entity/config/llm.json" {
				if raw, err := readZipEntry(f, 4<<20); err == nil {
					var cfg KernelConfig
					if json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &cfg) == nil {
						info.HasKey = strings.TrimSpace(cfg.APIKey) != ""
					}
				}
				break
			}
		}
	}
	info.Format = manifest.Format
	info.Legacy = strings.HasPrefix(info.Format, "bab-archive/1") || (!hasManifest && hasPersona && !hasAgent)
	if strings.TrimSpace(info.Name) == "" && info.Legacy {
		// 旧包 manifest 里没有名字：先看 llm.json 的 entity_name，再看人格标题。
		var cfg KernelConfig
		if json.Unmarshal(bytes.TrimPrefix(llmBytes, []byte{0xEF, 0xBB, 0xBF}), &cfg) == nil {
			info.Name = strings.TrimSpace(cfg.EntityName)
		}
		if strings.TrimSpace(info.Name) == "" {
			info.Name = legacyPersonaName(personaBytes)
		}
	}
	if info.Legacy {
		info.Format = archiveFormatV1
		if info.Memory == nil {
			info.Memory = &ArchiveMemoryStat{}
		}
		if len(sessionsBytes) > 0 {
			info.Chat = legacySessionsStat(sessionsBytes)
		}
	} else {
		info.Format = archiveFormatV2
		if len(chatBytes) > 0 {
			info.Chat = chatJSONLStat(chatBytes)
		}
	}
	if !hasPersona && !hasAgent {
		return ArchiveInfo{}, errors.New("存档里既没有人物也没有智能体记录")
	}
	if !info.Legacy {
		info.Missing = archiveMissingFields(agentBytes, personaBytes, llmBytes, manifest.Template)
		info.NeedsSetup = len(info.Missing) > 0 || manifest.Template
		info.Mandatory = manifest.Template
	}
	if info.Unpacked > archiveWarnBytes {
		info.Warning = fmt.Sprintf("解压后约 %s，导入要占同样多的磁盘空间", archiveHumanBytes(info.Unpacked))
	}
	info.Draft = archiveDraftFromRaw(&info, agentBytes, personaBytes, llmBytes, avatarBytes, relationBytes, sceneBytes, noteCount, sortedArchiveDirs(dirStats))
	return info, nil
}

func readZipEntry(f *zip.File, limit int64) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	var buf bytes.Buffer
	if _, err := io.CopyN(&buf, rc, limit+1); err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	if int64(buf.Len()) > limit {
		return nil, errors.New("文件太大")
	}
	return buf.Bytes(), nil
}

func countZipLines(f *zip.File) int {
	rc, err := f.Open()
	if err != nil {
		return 0
	}
	defer rc.Close()
	buf := make([]byte, 64<<10)
	var n, carry int
	atLineStart := true
	for {
		k, err := rc.Read(buf)
		for i := 0; i < k; i++ {
			c := buf[i]
			if atLineStart && c == '[' {
				n++
			}
			atLineStart = c == '\n'
			if !atLineStart {
				carry = 1
			} else {
				carry = 0
			}
		}
		if err != nil {
			break
		}
	}
	_ = carry
	return n
}

func chatJSONLStat(raw []byte) *ArchiveChatStat {
	var lines []archiveChatLine
	for _, line := range strings.Split(string(raw), "\n") {
		var msg archiveChatLine
		if json.Unmarshal([]byte(strings.TrimSpace(line)), &msg) == nil && strings.TrimSpace(msg.Content) != "" {
			lines = append(lines, msg)
		}
	}
	return chatStatOf(lines)
}

// ---------- 导入 ----------

// ImportAgentArchive 保留旧签名。
func (s *Store) ImportAgentArchive(path string) (Agent, error) {
	a, _, err := s.ImportArchiveFile(path, ArchiveImportOptions{}, nil)
	return a, err
}

// ImportArchiveFile 识别 v1 / v2 后导入，返回新智能体与报告。
func (s *Store) ImportArchiveFile(path string, opts ArchiveImportOptions, progress func(ArchiveProgress)) (Agent, ImportReport, error) {
	info, err := s.InspectArchive(path)
	if err != nil {
		return Agent{}, ImportReport{}, err
	}
	if info.Legacy {
		return s.importArchiveV1(path, opts, progress)
	}
	// 解压前先看盘：导入会解出同样大小的数据，空间不够直接拒绝，别留半截目录。
	if info.Unpacked > 0 {
		need := info.Unpacked + info.Unpacked/10 + 8<<20
		if free, err := archiveFreeBytes(s.Root); err == nil && int64(free) < need {
			return Agent{}, ImportReport{}, fmt.Errorf("磁盘空间不足：解压要 %s，%s 只剩 %s", archiveHumanBytes(need), s.Root, archiveHumanBytes(int64(free)))
		}
	}
	return s.importArchiveV2(path, opts, progress, info.Template)
}

func (s *Store) importArchiveV2(path string, opts ArchiveImportOptions, progress func(ArchiveProgress), template bool) (Agent, ImportReport, error) {
	report := ImportReport{At: time.Now().Format(time.RFC3339), Format: archiveFormatV2}
	tmp, err := os.MkdirTemp(s.Root, ".import-")
	if err != nil {
		return Agent{}, report, err
	}
	defer os.RemoveAll(tmp)
	if _, err := extractArchive(path, tmp, progress); err != nil {
		return Agent{}, report, err
	}
	pruneImportedEntries(tmp)
	var meta Agent
	if raw, err := os.ReadFile(filepath.Join(tmp, "agent.json")); err == nil {
		raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
		if json.Unmarshal(raw, &meta) == nil {
			report.Name = meta.Name
		}
	}
	name := strings.TrimSpace(meta.Name)
	if name == "" {
		name = "导入的智能体"
	}
	a, err := s.Create(name)
	if err != nil {
		return Agent{}, report, err
	}
	if err := copyTree(tmp, s.AgentDir(a.Slug)); err != nil {
		s.rollbackImport(a.Slug)
		return Agent{}, report, fmt.Errorf("写入导入文件失败: %w", err)
	}
	a.Personality = meta.Personality
	a.Relation = meta.Relation
	a.UserNickname = meta.UserNickname
	a.UserTitle = meta.UserTitle
	a.Gender = meta.Gender
	a.Race = meta.Race
	a.Identity = meta.Identity
	a.SelfName = meta.SelfName
	// 说话特征随 v2 包的 agent.json 一起走；旧包没有这个键，读出来是空，
	// 以后导入预填/再次生成时走旧的 种族·身份 回退。
	a.SpeechFeature = meta.SpeechFeature
	a.Age = meta.Age
	a.Height = meta.Height
	a.Weight = meta.Weight
	a.Likes = meta.Likes
	a.Supplement = meta.Supplement
	a.Avatar = meta.Avatar
	a.Style = meta.Style
	a.CustomStyle = meta.CustomStyle
	a.Voice = meta.Voice
	a.Created = meta.Created
	a.IsNew = true
	report.Name = a.Name
	report.Slug = a.Slug
	if _, err := os.Stat(filepath.Join(s.AgentDir(a.Slug), "entity", "persona", "persona.md")); err == nil {
		report.Persona = true
	}
	if err := s.persistImportedAgent(a); err != nil {
		s.rollbackImport(a.Slug)
		return Agent{}, report, err
	}
	mem := memoryStatOf(s.AgentDir(a.Slug))
	report.MemoryLines, report.MemoryDays, report.Digests = mem.Lines, mem.Days, mem.Digests
	if raw, err := os.ReadFile(filepath.Join(s.AgentDir(a.Slug), "entity", "state", "chat.jsonl")); err == nil {
		st := chatJSONLStat(raw)
		report.ChatLines, report.ChatFirst, report.ChatLast = st.Lines, st.FirstAt, st.LastAt
	}
	dir := s.AgentDir(a.Slug)
	agentRaw, _ := os.ReadFile(filepath.Join(dir, "agent.json"))
	personaRaw, _ := os.ReadFile(filepath.Join(dir, "entity", "persona", "persona.md"))
	llmRaw, _ := os.ReadFile(filepath.Join(dir, "entity", "config", "llm.json"))
	if fields := archiveMissingFields(agentRaw, personaRaw, llmRaw, template); template || len(fields) > 0 {
		report.NeedsSetup = true
		report.Mandatory = template
		report.SetupFields = fields
		_ = writeSetupState(dir, fields, template)
	}
	_ = writeImportReport(dir, report)
	if progress != nil {
		progress(ArchiveProgress{Phase: "done", Done: 1, Total: 1, Note: outNameSafe(path)})
	}
	return a, report, nil
}

func (s *Store) persistImportedAgent(a Agent) error {
	raw, err := json.MarshalIndent(a, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(s.AgentDir(a.Slug), "agent.json"), append(raw, '\n'), 0o644); err != nil {
		return err
	}
	s.mu.Lock()
	agents, err := s.load()
	if err != nil {
		s.mu.Unlock()
		return err
	}
	for i := range agents {
		if agents[i].Slug == a.Slug {
			agents[i] = a
			break
		}
	}
	err = s.save(agents)
	s.mu.Unlock()
	return err
}

func outNameSafe(path string) string { return filepath.Base(path) }

func writeImportReport(agentDir string, report ImportReport) error {
	raw, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(agentDir, "entity", "import-report.json"), append(raw, '\n'), 0o644)
}

// ---------- 导入后补全 ----------

// ArchiveProfilePatch 是导入后补全向导提交的字段；只收白名单。
type ArchiveProfilePatch struct {
	Name         string `json:"name"`
	UserNickname string `json:"userNickname"`
	UserTitle    string `json:"userTitle"`
	Relation     string `json:"relation"`
	Personality  string `json:"personality"`
	APIKey       string `json:"apiKey"`
	BaseURL      string `json:"baseUrl"`
	Model        string `json:"model"`
}

func writeSetupState(agentDir string, fields []string, mandatory bool) error {
	state := map[string]any{"fields": fields, "mandatory": mandatory, "at": time.Now().Format(time.RFC3339)}
	raw, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(agentDir, "entity", "config", "setup.json"), append(raw, '\n'), 0o644)
}

// SetupState 读 entity/config/setup.json；没有这个文件表示已补全。
func (s *Store) SetupState(slug string) ([]string, bool) {
	raw, err := os.ReadFile(filepath.Join(s.AgentDir(slug), "entity", "config", "setup.json"))
	if err != nil {
		return nil, false
	}
	var st struct {
		Fields    []string `json:"fields"`
		Mandatory bool     `json:"mandatory"`
	}
	if err := json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &st); err != nil {
		return nil, false
	}
	return st.Fields, st.Mandatory
}

// CompleteImportedAgent 补全导入时留白的字段，并清掉待补状态。
func (s *Store) CompleteImportedAgent(slug string, patch ArchiveProfilePatch) (Agent, error) {
	name := strings.TrimSpace(patch.Name)
	if name == "" {
		return Agent{}, errors.New("名字不能为空")
	}
	slug = strings.TrimSpace(slug)
	s.mu.Lock()
	agents, err := s.load()
	if err != nil {
		s.mu.Unlock()
		return Agent{}, err
	}
	idx := -1
	for i := range agents {
		if agents[i].Slug == slug {
			idx = i
			break
		}
	}
	if idx < 0 {
		s.mu.Unlock()
		return Agent{}, fmt.Errorf("找不到智能体：%s", slug)
	}
	a := agents[idx]
	a.Name = name
	a.UserNickname = strings.TrimSpace(patch.UserNickname)
	a.UserTitle = strings.TrimSpace(patch.UserTitle)
	a.Relation = strings.TrimSpace(patch.Relation)
	if v := strings.TrimSpace(patch.Personality); v != "" {
		a.Personality = v
	}
	agents[idx] = a
	agentRaw, err := json.MarshalIndent(a, "", "  ")
	if err != nil {
		s.mu.Unlock()
		return Agent{}, err
	}
	dir := s.AgentDir(a.Slug)
	if err := os.WriteFile(filepath.Join(dir, "agent.json"), append(agentRaw, '\n'), 0o644); err != nil {
		s.mu.Unlock()
		return Agent{}, err
	}
	err = s.save(agents)
	s.mu.Unlock()
	if err != nil {
		return Agent{}, err
	}
	if key := strings.TrimSpace(patch.APIKey); key != "" || strings.TrimSpace(patch.BaseURL) != "" || strings.TrimSpace(patch.Model) != "" {
		cfgPath := filepath.Join(dir, "entity", "config", "llm.json")
		cfg := map[string]any{}
		if raw, err := os.ReadFile(cfgPath); err == nil {
			_ = json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &cfg)
		}
		if key != "" {
			cfg["api_key"] = key
		}
		if v := strings.TrimSpace(patch.BaseURL); v != "" {
			cfg["base_url"] = v
		}
		if v := strings.TrimSpace(patch.Model); v != "" {
			cfg["model"] = v
		}
		cfg["entity_name"] = name
		raw, err := json.MarshalIndent(cfg, "", "  ")
		if err != nil {
			return Agent{}, err
		}
		if err := os.WriteFile(cfgPath, append(raw, '\n'), 0o644); err != nil {
			return Agent{}, err
		}
	}
	_ = os.Remove(filepath.Join(dir, "entity", "config", "setup.json"))
	return a, nil
}

// ---------- v1 旧档 ----------

type legacyEntity struct {
	root       string
	persona    []byte
	llm        map[string]any
	memoryDir  string
	selfDir    string
	sessions   []byte
	emotionRaw []byte
	face       []byte
}

func (s *Store) importArchiveV1(path string, opts ArchiveImportOptions, progress func(ArchiveProgress)) (Agent, ImportReport, error) {
	report := ImportReport{
		At:      time.Now().Format(time.RFC3339),
		Format:  archiveFormatV1,
		Legacy:  true,
		Doors:   map[string]int{},
		Skipped: map[string]int{},
	}
	tmp, err := os.MkdirTemp(s.Root, ".import-")
	if err != nil {
		return Agent{}, report, err
	}
	defer os.RemoveAll(tmp)
	if _, err := extractArchive(path, tmp, progress); err != nil {
		return Agent{}, report, err
	}
	pruneImportedEntries(tmp)
	ent, err := loadLegacyEntity(tmp)
	if err != nil {
		return Agent{}, report, err
	}
	report.Persona = len(bytes.TrimSpace(ent.persona)) > 0
	if !report.Persona {
		return Agent{}, report, errors.New("旧存档里没有 persona/persona.md，无法导入")
	}
	name := strings.TrimSpace(legacyString(ent.llm, "entity_name"))
	if name == "" {
		name = legacyPersonaName(ent.persona)
	}
	if name == "" {
		name = "导入的智能体"
	}
	a, err := s.Create(name)
	if err != nil {
		return Agent{}, report, err
	}
	agentDir := s.AgentDir(a.Slug)
	report.Name, report.Slug = a.Name, a.Slug
	fail := func(err error) (Agent, ImportReport, error) {
		s.rollbackImport(a.Slug)
		return Agent{}, report, err
	}

	personaPath := filepath.Join(agentDir, "entity", "persona", "persona.md")
	if err := os.WriteFile(personaPath, ent.persona, 0o644); err != nil {
		return fail(err)
	}
	// llm.json：只搬地址/模型，Key 一律不落盘。
	cfg := KernelConfig{
		BaseURL:    legacyString(ent.llm, "api_base"),
		Model:      legacyString(ent.llm, "model"),
		EntityName: name,
	}
	if cfg.BaseURL == "" {
		cfg.BaseURL = defaultDeepSeekBaseURL
	}
	if cfg.Model == "" {
		cfg.Model = defaultDeepSeekModel
	}
	rawCfg, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fail(err)
	}
	if err := os.WriteFile(filepath.Join(agentDir, "entity", "config", "llm.json"), append(rawCfg, '\n'), 0o644); err != nil {
		return fail(err)
	}
	// 人格字段：关系、称呼、性别、性格。
	a.Relation = normalizeLegacyRelation(legacyString(ent.llm, "relation"))
	a.UserTitle = strings.TrimSpace(legacyString(ent.llm, "user_title"))
	a.Gender = strings.TrimSpace(legacyString(ent.llm, "gender"))
	style := strings.TrimSpace(legacyString(ent.llm, "style"))
	if style != "" && legacyStyleExists(style) {
		a.Style = style
	} else if style != "" {
		a.Personality = style
	}
	if legacyKeyExists(ent.llm) {
		report.Warnings = append(report.Warnings, "旧存档带了 API Key，已按规则丢弃；需要时请在设置里重填。")
	}

	// 记忆合并。
	memStats, doors, skipped, memWarn, err := s.importLegacyMemory(ent, agentDir)
	if err != nil {
		return fail(err)
	}
	report.MemoryLines, report.MemoryDays = memStats.Lines, memStats.Days
	report.Doors = doors
	report.Skipped = skipped
	report.Warnings = append(report.Warnings, memWarn...)

	// 摘要。
	dg, err := copyLegacyDigests(ent.memoryDir, agentDir)
	if err != nil {
		report.Warnings = append(report.Warnings, "摘要复制失败："+err.Error())
	}
	report.Digests = dg

	// 自我档案。
	if ent.selfDir != "" {
		_ = copyTree(ent.selfDir, filepath.Join(agentDir, "entity", "self"))
	}
	// 情绪：原样落盘，EmotionEngine 读到旧 act1000 + calm 会自动换算。
	if len(ent.emotionRaw) > 0 {
		dst := filepath.Join(agentDir, "entity", "emotion", "state.json")
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err == nil {
			if err := os.WriteFile(dst, ent.emotionRaw, 0o600); err != nil {
				report.Warnings = append(report.Warnings, "情绪状态写入失败："+err.Error())
			}
		}
	}
	// 头像。
	if len(ent.face) > 0 {
		if err := os.WriteFile(filepath.Join(agentDir, "avatar"), ent.face, 0o644); err == nil {
			a.Avatar = "avatar"
		}
	} else {
		report.Missing = append(report.Missing, "avatar")
	}
	if report.Digests == 0 {
		report.Missing = append(report.Missing, "summary")
	}
	// 聊天记录。
	chatLines, chatStat, chatSession, chatWarn := s.importLegacyChat(ent.sessions, agentDir)
	report.ChatLines, report.ChatFirst, report.ChatLast = chatLines, chatStat.FirstAt, chatStat.LastAt
	report.ChatSession = chatSession
	if chatWarn != "" {
		report.Warnings = append(report.Warnings, chatWarn)
	}
	a.IsNew = true
	if err := s.persistImportedAgent(a); err != nil {
		return fail(err)
	}
	if err := writeImportReport(agentDir, report); err != nil {
		return fail(err)
	}
	if progress != nil {
		progress(ArchiveProgress{Phase: "done", Done: 1, Total: 1, Note: outNameSafe(path)})
	}
	return a, report, nil
}

func loadLegacyEntity(tmp string) (legacyEntity, error) {
	root := ""
	candidates := []string{tmp, filepath.Join(tmp, "entity")}
	for _, c := range candidates {
		if _, err := os.Stat(filepath.Join(c, "entity", "persona", "persona.md")); err == nil {
			root = c
			break
		}
	}
	if root == "" {
		entries, _ := os.ReadDir(tmp)
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			c := filepath.Join(tmp, e.Name())
			if _, err := os.Stat(filepath.Join(c, "entity", "persona", "persona.md")); err == nil {
				root = c
				break
			}
		}
	}
	if root == "" {
		return legacyEntity{}, errors.New("旧存档里找不到 entity/persona/persona.md")
	}
	ent := legacyEntity{root: root}
	ent.persona, _ = os.ReadFile(filepath.Join(root, "entity", "persona", "persona.md"))
	if b, err := os.ReadFile(filepath.Join(root, "entity", "config", "llm.json")); err == nil {
		b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
		_ = json.Unmarshal(b, &ent.llm)
	}
	ent.memoryDir = filepath.Join(root, "entity", "memory")
	if st, err := os.Stat(filepath.Join(root, "entity", "self")); err == nil && st.IsDir() {
		ent.selfDir = filepath.Join(root, "entity", "self")
	}
	ent.sessions, _ = os.ReadFile(filepath.Join(root, "entity", "state", "sessions.json"))
	ent.emotionRaw, _ = os.ReadFile(filepath.Join(root, "entity", "emotion", "state.json"))
	for _, name := range []string{"face.png", filepath.Join("persona", "face.png"), filepath.Join("config", "face.png")} {
		if b, err := os.ReadFile(filepath.Join(root, "entity", name)); err == nil && len(b) > 0 {
			ent.face = b
			break
		}
	}
	return ent, nil
}

func legacyString(doc map[string]any, key string) string {
	if doc == nil {
		return ""
	}
	if v, ok := doc[key]; ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

func legacyKeyExists(doc map[string]any) bool {
	return strings.TrimSpace(legacyString(doc, "api_key")) != ""
}

func legacyPersonaName(persona []byte) string {
	for _, line := range strings.Split(string(persona), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "# ") {
			name := strings.TrimSpace(strings.TrimPrefix(line, "# "))
			if name != "" && len([]rune(name)) <= 24 && !strings.Contains(name, " ") {
				return name
			}
			break
		}
	}
	return ""
}

func normalizeLegacyRelation(rel string) string {
	rel = strings.TrimSpace(rel)
	switch rel {
	case "主人", "朋友", "家人", "恋人", "搭档", "老师":
		return rel
	}
	return ""
}

func legacyStyleExists(name string) bool {
	if err := loadStyleTable(); err != nil || styleTable == nil {
		return false
	}
	_, ok := styleTable[name]
	return ok
}

// legacyTarget 把旧门名/外部目录映射成新事件四段。返回 false 表示这行没法归类。
func legacyTarget(rel string) (project, function, actor string, ok bool) {
	rel = filepath.ToSlash(rel)
	parts := strings.Split(rel, "/")
	if len(parts) < 2 {
		return "", "", "", false
	}
	switch parts[0] {
	case "internal":
		door := parts[1]
		if door == ".raw" {
			if len(parts) < 3 {
				return "", "", "", false
			}
			door = parts[2]
		}
		switch {
		case door == "owner", door == "web_owner":
			return ProjectBAB, FuncChat, ActorUser, true
		case door == "qq_owner":
			return "QQ", "私聊", ActorUser, true
		case door == "bili_owner":
			return "B站", "私信", ActorUser, true
		case strings.HasPrefix(door, "qq_group_"):
			return "QQ", "群聊", ActorGuest, true
		case strings.HasPrefix(door, "qq_friend"):
			return "QQ", "私聊", ActorGuest, true
		case strings.HasPrefix(door, "bili_other"):
			return "B站", "私信", ActorGuest, true
		default:
			return ProjectBAB, FuncChat, ActorGuest, true
		}
	case "external":
		if len(parts) < 3 {
			return "", "", "", false
		}
		program := parts[1]
		category := parts[2]
		switch {
		case program == "program_qq":
			return "QQ", category, ActorGuest, true
		case program == "program_bilibili":
			return "B站", category, ActorGuest, true
		default:
			label := strings.TrimPrefix(program, "program_")
			if label == "" {
				label = "外部"
			}
			return label, category, ActorGuest, true
		}
	}
	return "", "", "", false
}

type legacyMemEntry struct {
	day      string
	clock    string
	order    int
	project  string
	function string
	actor    string
	text     string
}

func (s *Store) importLegacyMemory(ent legacyEntity, agentDir string) (ArchiveMemoryStat, map[string]int, map[string]int, []string, error) {
	stat := ArchiveMemoryStat{}
	doors := map[string]int{}
	skipped := map[string]int{}
	var warnings []string
	if ent.memoryDir == "" {
		return stat, doors, skipped, warnings, nil
	}
	var entries []legacyMemEntry
	order := 0
	seen := map[string]bool{}
	_ = filepath.WalkDir(ent.memoryDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		rel, relErr := filepath.Rel(ent.memoryDir, path)
		if relErr != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		base := filepath.Base(rel)
		lower := strings.ToLower(base)
		if strings.HasSuffix(lower, ".part") || strings.HasSuffix(lower, ".tmp") || strings.HasPrefix(base, ".") {
			return nil
		}
		if strings.HasPrefix(base, "_") {
			return nil
		}
		dirRel := filepath.ToSlash(filepath.Dir(rel))
		if dirRel == "_summary" || strings.HasPrefix(dirRel, "_summary/") || dirRel == "_archive" || dirRel == "_legacy" {
			return nil
		}
		if dirRel == "." {
			// 记忆根目录只放索引/令牌一类的杂项，不算记忆。
			return nil
		}
		project, function, actor, ok := legacyTarget(dirRel)
		if !ok {
			skipped["未知目录"]++
			return nil
		}
		day := legacyDayFromName(base)
		switch {
		case strings.HasSuffix(lower, ".txt"):
			if day == "" {
				skipped["坏文件名"]++
				return nil
			}
			lines := parseLegacyMemoryText(path)
			for _, ln := range lines {
				key := day + "|" + actor + "|" + ln.text
				if seen[key] {
					skipped["重复"]++
					continue
				}
				seen[key] = true
				order++
				entries = append(entries, legacyMemEntry{day: day, clock: ln.clock, order: order, project: project, function: function, actor: actor, text: ln.text})
			}
			doors[dirRel]++
		case strings.HasSuffix(lower, ".jsonl") && strings.Contains(rel, ".raw"):
			if day == "" {
				skipped["坏文件名"]++
				return nil
			}
			// .raw 只在同一天没有 .txt 时用来补空缺，避免重复。
			if legacyDayHasText(ent.memoryDir, rel, day) {
				return nil
			}
			lines := parseLegacyRaw(path)
			for _, ln := range lines {
				key := day + "|" + ln.actor + "|" + ln.text
				if seen[key] {
					skipped["重复"]++
					continue
				}
				seen[key] = true
				order++
				entries = append(entries, legacyMemEntry{day: day, clock: ln.clock, order: order, project: project, function: function, actor: ln.actor, text: ln.text})
			}
		}
		return nil
	})
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].day != entries[j].day {
			return entries[i].day < entries[j].day
		}
		if entries[i].clock != entries[j].clock {
			return entries[i].clock < entries[j].clock
		}
		return entries[i].order < entries[j].order
	})
	mem := NewMemStore(agentDir)
	days := map[string]bool{}
	for _, e := range entries {
		at, err := legacyMoment(e.day, e.clock)
		if err != nil {
			skipped["坏日期"]++
			continue
		}
		if err := mem.Append(at, e.project, e.function, e.actor, e.text); err != nil {
			return stat, doors, skipped, warnings, err
		}
		stat.Lines++
		days[e.day] = true
	}
	stat.Days = len(days)
	if stat.Lines == 0 {
		warnings = append(warnings, "旧存档里的记忆没有可导入的行（可能只有空文件或坏编码）。")
	}
	return stat, doors, skipped, warnings, nil
}

func legacyDayFromName(name string) string {
	base := strings.TrimSuffix(name, filepath.Ext(name))
	base = strings.TrimSuffix(base, ".txt")
	if t, err := time.ParseInLocation("2006.01.02", base, time.Local); err == nil {
		return t.Format("2006.01.02")
	}
	return ""
}

func legacyDayHasText(memoryDir, rawRel, day string) bool {
	// internal/.raw/<door>/<day>.jsonl 同级再上一层的 <door>/<day>.txt
	parts := strings.Split(filepath.ToSlash(rawRel), "/")
	if len(parts) < 4 {
		return false
	}
	door := parts[2]
	cand := filepath.Join(memoryDir, "internal", door, day+".txt")
	if st, err := os.Stat(cand); err == nil && st.Size() > 0 {
		return true
	}
	return false
}

type legacyLine struct {
	clock string
	text  string
}

func parseLegacyMemoryText(path string) []legacyLine {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	return parseLegacyMemoryBytes(b)
}

// parseLegacyMemoryBytes 同时服务导入与「导入前预检」：旧版行是 `09:10 我：…`，
// 新版行是 `[2026-12-15][09:10][BAB][对话][用户]：…`，两种都按「一条事件」计数。
func parseLegacyMemoryBytes(b []byte) []legacyLine {
	text := legacyDecode(b)
	var out []legacyLine
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if isLegacyHeader(line) {
			continue
		}
		line = strings.TrimLeft(line, "-—·、 ")
		clock, body, ok := splitClock(line)
		if !ok {
			continue
		}
		body = strings.TrimSpace(body)
		if body == "" || strings.HasPrefix(body, "词") {
			continue
		}
		out = append(out, legacyLine{clock: clock, text: body})
	}
	return out
}

// countArchiveMemoryBytes 统计一份记忆里的事件行数：旧版 `09:10 我：…` 与
// 新版 `[2026-12-15][09:10][BAB][对话][用户]：…` 都算一条。
func countArchiveMemoryBytes(b []byte) int {
	n := len(parseLegacyMemoryBytes(b))
	for _, line := range strings.Split(legacyDecode(b), "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "[") {
			n++
		}
	}
	return n
}

func isLegacyHeader(line string) bool {
	switch line {
	case "凌晨", "上午", "中午", "下午", "傍晚", "夜晚":
		return true
	}
	if len(line) == 10 && line[4] == '.' && line[7] == '.' {
		return true
	}
	return false
}

func splitClock(s string) (string, string, bool) {
	if len(s) < 5 || s[2] != ':' {
		return "", "", false
	}
	h, m := s[0], s[1]
	if h < '0' || h > '9' || m < '0' || m > '9' {
		return "", "", false
	}
	if s[3] < '0' || s[3] > '9' || s[4] < '0' || s[4] > '9' {
		return "", "", false
	}
	return s[:5], s[5:], true
}

type legacyRawLine struct {
	clock string
	actor string
	text  string
}

func parseLegacyRaw(path string) []legacyRawLine {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var out []legacyRawLine
	for _, line := range strings.Split(legacyDecode(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var rec struct {
			TS    string `json:"ts"`
			Role  string `json:"role"`
			Text  string `json:"text"`
			Who   string `json:"who"`
			Clock string `json:"clock"`
		}
		if json.Unmarshal([]byte(line), &rec) != nil {
			continue
		}
		clock := strings.TrimSpace(rec.Clock)
		if clock == "" {
			if t, ok := parseArchiveTime(rec.TS); ok {
				clock = t.Format("15:04")
			}
		}
		text := strings.TrimSpace(rec.Text)
		if clock == "" || text == "" {
			continue
		}
		actor := ActorGuest
		if rec.Role == "user" {
			actor = ActorUser
		} else if rec.Role == "assistant" {
			actor = ActorAgent
		}
		out = append(out, legacyRawLine{clock: clock, actor: actor, text: text})
	}
	return out
}

func legacyDecode(b []byte) string {
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	b = bytes.TrimPrefix(b, []byte{0xFF, 0xFE})
	b = bytes.TrimPrefix(b, []byte{0xFE, 0xFF})
	return decodeLogText(b)
}

func legacyMoment(day, clock string) (time.Time, error) {
	base, err := time.ParseInLocation("2006.01.02", day, time.Local)
	if err != nil {
		return time.Time{}, err
	}
	if clock == "" {
		clock = "00:00"
	}
	t, err := time.ParseInLocation("15:04", clock, time.Local)
	if err != nil {
		return base, nil
	}
	return time.Date(base.Year(), base.Month(), base.Day(), t.Hour(), t.Minute(), 0, 0, time.Local), nil
}

func copyLegacyDigests(memoryDir, agentDir string) (int, error) {
	if memoryDir == "" {
		return 0, nil
	}
	srcDir := filepath.Join(memoryDir, "_summary")
	if st, err := os.Stat(srcDir); err != nil || !st.IsDir() {
		return 0, nil
	}
	n := 0
	err := filepath.WalkDir(srcDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		rel, relErr := filepath.Rel(srcDir, path)
		if relErr != nil {
			return nil
		}
		dst := filepath.Join(agentDir, "entity", "memory", "_summary", rel)
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		if err := copyFile(path, dst); err != nil {
			return err
		}
		if strings.HasSuffix(strings.ToLower(rel), ".md") {
			n++
		}
		return nil
	})
	return n, err
}

func (s *Store) importLegacyChat(raw []byte, agentDir string) (int, *ArchiveChatStat, string, string) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return 0, &ArchiveChatStat{}, "", ""
	}
	var sessions map[string][]struct {
		Role    string `json:"role"`
		Content string `json:"content"`
		TS      string `json:"ts"`
	}
	if err := json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &sessions); err != nil {
		return 0, &ArchiveChatStat{}, "", "旧存档的 sessions.json 解析失败，聊天记录没有导入。"
	}
	preferred := []string{"web:owner", "qq:owner", "bili:owner"}
	chosen := ""
	for _, key := range preferred {
		if len(sessions[key]) > 0 {
			chosen = key
			break
		}
	}
	warn := ""
	if chosen == "" {
		best := 0
		for key, turns := range sessions {
			if len(turns) > best {
				best, chosen = len(turns), key
			}
		}
		if chosen != "" {
			warn = fmt.Sprintf("旧存档没有用户门，导入了条数最多的会话「%s」（%d 条）。", chosen, best)
		}
	}
	if chosen == "" {
		return 0, &ArchiveChatStat{}, "", warn
	}
	var lines []archiveChatLine
	for _, turn := range sessions[chosen] {
		content := strings.TrimSpace(turn.Content)
		if content == "" || (turn.Role != "user" && turn.Role != "assistant") {
			continue
		}
		at := ""
		if t, ok := parseArchiveTime(turn.TS); ok {
			at = t.Format(time.RFC3339)
		}
		lines = append(lines, archiveChatLine{Role: turn.Role, Content: content, At: at})
	}
	// 相邻重复去重。
	dedup := lines[:0]
	for _, l := range lines {
		if n := len(dedup); n > 0 && dedup[n-1].Role == l.Role && dedup[n-1].Content == l.Content {
			continue
		}
		dedup = append(dedup, l)
	}
	windowed := filterChatWindow(dedup, time.Now())
	if len(windowed) == 0 {
		return 0, &ArchiveChatStat{}, chosen, warn
	}
	var buf bytes.Buffer
	for _, l := range windowed {
		b, err := json.Marshal(l)
		if err != nil {
			continue
		}
		buf.Write(b)
		buf.WriteByte('\n')
	}
	dst := filepath.Join(agentDir, "entity", "state", "chat.jsonl")
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return 0, &ArchiveChatStat{}, chosen, warn
	}
	if err := os.WriteFile(dst, buf.Bytes(), 0o644); err != nil {
		return 0, &ArchiveChatStat{}, chosen, warn
	}
	return len(windowed), chatStatOf(windowed), chosen, warn
}

func legacySessionsStat(raw []byte) *ArchiveChatStat {
	var sessions map[string][]struct {
		Content string `json:"content"`
		TS      string `json:"ts"`
	}
	if err := json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &sessions); err != nil {
		return &ArchiveChatStat{}
	}
	best := 0
	for _, turns := range sessions {
		if len(turns) > best {
			best = len(turns)
		}
	}
	st := &ArchiveChatStat{Lines: best}
	for _, key := range []string{"web:owner", "qq:owner", "bili:owner"} {
		if turns, ok := sessions[key]; ok && len(turns) > 0 {
			st.FirstAt = turns[0].TS
			st.LastAt = turns[len(turns)-1].TS
			break
		}
	}
	return st
}

// ---------- 解包 ----------

// pruneImportedEntries 只留 v2 白名单（agent.json / avatar / entity/ / files/），
// 防止旧包或手工改过的包把模组等非本智能体数据灌进智能体目录。
func pruneImportedEntries(root string) {
	keep := map[string]bool{"agent.json": true, "avatar": true, "entity": true, "files": true}
	ents, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, e := range ents {
		if keep[e.Name()] {
			continue
		}
		_ = os.RemoveAll(filepath.Join(root, e.Name()))
	}
	// 窗口尺寸是导出那台机器的偏好，导进来沿用本机当前值。
	_ = os.Remove(filepath.Join(root, "entity", "config", "window.json"))
}

// extractArchive 解包并做体积/数量/压缩比保护，返回解压总量。
func extractArchive(path, dst string, progress func(ArchiveProgress)) (int64, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return 0, errors.New("没有选择存档")
	}
	zr, err := zip.OpenReader(path)
	if err != nil {
		return 0, fmt.Errorf("这不是有效的存档：%w", err)
	}
	defer zr.Close()
	if len(zr.File) > archiveMaxMembers {
		return 0, fmt.Errorf("存档里的文件太多（%d），拒绝导入", len(zr.File))
	}
	var total int64
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		if f.Mode()&os.ModeSymlink != 0 {
			continue
		}
		if f.UncompressedSize64 > 256<<20 && f.CompressedSize64 > 0 {
			if f.UncompressedSize64/f.CompressedSize64 > archiveMaxRatio {
				return 0, fmt.Errorf("存档里有可疑的高压缩比文件：%s", f.Name)
			}
		}
		total += int64(f.UncompressedSize64)
	}
	if free, err := archiveFreeBytes(dst); err == nil && int64(free) < total*9/10 {
		return 0, fmt.Errorf("磁盘空间不足：解压后约 %s，目标盘只剩 %s", archiveHumanBytes(total), archiveHumanBytes(int64(free)))
	}
	base, err := filepath.Abs(dst)
	if err != nil {
		return 0, err
	}
	var done int64
	files := 0
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		if f.Mode()&os.ModeSymlink != 0 {
			continue
		}
		name := filepath.Clean(filepath.FromSlash(f.Name))
		if name == "." || strings.Contains(name, "..") || filepath.IsAbs(name) || filepath.VolumeName(name) != "" {
			return 0, fmt.Errorf("存档里的路径不安全：%s", f.Name)
		}
		target := filepath.Join(base, name)
		if !strings.HasPrefix(target, base+string(os.PathSeparator)) && target != base {
			return 0, fmt.Errorf("存档里的路径越界：%s", f.Name)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return 0, err
		}
		rc, err := f.Open()
		if err != nil {
			return 0, err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
		if err != nil {
			rc.Close()
			return 0, err
		}
		n, copyErr := io.Copy(out, rc)
		rc.Close()
		closeErr := out.Close()
		if copyErr != nil {
			return 0, copyErr
		}
		if closeErr != nil {
			return 0, closeErr
		}
		done += n
		files++
		if progress != nil {
			progress(ArchiveProgress{Phase: "extract", Done: done, Total: total, Files: files, Note: f.Name})
		}
	}
	return done, nil
}
