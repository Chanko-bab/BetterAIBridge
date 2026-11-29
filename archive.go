package main

// archive.go — 存档格式 v2（新版整目录 + manifest）与 v1（旧 Python .babpak）导入。
//
// v2 打包一个智能体目录的必要部分：agent.json、avatar、entity/、modules/。
// 聊天记录只带走最近窗口（14 天 / 至少 200 条 / 最多 2000 条），只改包内副本。
// API Key 默认剔除，只有显式 IncludeKey 才带上。
//
// v1 是旧 Python 版的 entity/ 白名单包：人格、配置、分门记忆、自我档案、会话。
// 导入时把分门记忆合并成单线记忆（[HH:MM][项目][功能][人物]：原文），情绪交给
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
	"time"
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
}

// ArchiveExportOptions 是导出开关。默认不含 Key。
type ArchiveExportOptions struct {
	IncludeKey bool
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

// archiveDir 返回存档默认目录：Documents\BetterAIBridge 存档；取不到文档目录
// 时退回数据根下的 archives/。
func (s *Store) archiveDir() string {
	// 存档目录默认落在「文档」下；BAB_ARCHIVE_DIR 只给测试与便携场景用。
	if dir := strings.TrimSpace(os.Getenv("BAB_ARCHIVE_DIR")); dir != "" {
		if mkErr := os.MkdirAll(dir, 0o755); mkErr == nil {
			return dir
		}
	}
	home, err := os.UserHomeDir()
	if err == nil && strings.TrimSpace(home) != "" {
		base := filepath.Join(home, "Documents")
		if st, statErr := os.Stat(base); statErr != nil || !st.IsDir() {
			base = home
		}
		dir := filepath.Join(base, "BetterAIBridge 存档")
		if mkErr := os.MkdirAll(dir, 0o755); mkErr == nil {
			return dir
		}
	}
	dir := filepath.Join(s.Root, "archives")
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
	now := time.Now()
	entries, chat, mem, total, err := s.collectExportEntries(dir, opts, now)
	if err != nil {
		return "", empty, err
	}
	if len(entries) == 0 {
		return "", empty, errors.New("没有可存档的内容")
	}
	hasKey := false
	if opts.IncludeKey {
		hasKey = s.agentHasKey(dir)
	}
	sections := []string{"persona", "config", "memory", "state", "emotion"}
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
	out := filepath.Join(outDir, fmt.Sprintf("存档-%s-%s%s", sanitizeArchiveStem(a.Name), now.Format("20060102-1504"), archiveExt))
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
				default:
					return filepath.SkipDir
				}
			}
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
	memDays := map[string]bool{}
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		info.Files++
		info.Unpacked += int64(f.UncompressedSize64)
		name := filepath.ToSlash(f.Name)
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
		case name == "avatar",
			name == "entity/persona/face.png",
			name == "entity/config/face.png",
			name == "entity/face.png":
			info.HasAvatar = true
		case name == "entity/persona/persona.md":
			hasPersona = true
			personaBytes, _ = readZipEntry(f, 4<<20)
		case name == "entity/state/chat.jsonl":
			chatBytes, _ = readZipEntry(f, 64<<20)
		case name == "entity/state/sessions.json":
			sessionsBytes, _ = readZipEntry(f, 128<<20)
		case name == "entity/config/llm.json":
			llmBytes, _ = readZipEntry(f, 4<<20)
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
	if info.Unpacked > archiveWarnBytes {
		info.Warning = fmt.Sprintf("解压后约 %s，导入要占同样多的磁盘空间", archiveHumanBytes(info.Unpacked))
	}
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
	return s.importArchiveV2(path, opts, progress)
}

func (s *Store) importArchiveV2(path string, opts ArchiveImportOptions, progress func(ArchiveProgress)) (Agent, ImportReport, error) {
	report := ImportReport{At: time.Now().Format(time.RFC3339), Format: archiveFormatV2}
	tmp, err := os.MkdirTemp(s.Root, ".import-")
	if err != nil {
		return Agent{}, report, err
	}
	defer os.RemoveAll(tmp)
	if _, err := extractArchive(path, tmp, progress); err != nil {
		return Agent{}, report, err
	}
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
	a.UserTitle = meta.UserTitle
	a.Gender = meta.Gender
	a.SelfName = meta.SelfName
	a.Age = meta.Age
	a.Height = meta.Height
	a.Weight = meta.Weight
	a.Avatar = meta.Avatar
	a.Style = meta.Style
	a.CustomStyle = meta.CustomStyle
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
	_ = writeImportReport(s.AgentDir(a.Slug), report)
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
		cfg.BaseURL = "https://api.deepseek.com/v1"
	}
	if cfg.Model == "" {
		cfg.Model = "deepseek-chat"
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
	if rel == "" {
		return ""
	}
	return "陌生"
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
// 新版行是 `[09:10][BAB][聊天][用户]：…`，两种都按「一条事件」计数。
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
// 新版 `[09:10][BAB][聊天][用户]：…` 都算一条。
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
