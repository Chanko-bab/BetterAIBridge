package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// ArchiveDirStat 是导入存档第 2 页“目录详细”的一行（按顶层目录/entity 子目录汇总）。
type ArchiveDirStat struct {
	Path  string `json:"path"`
	Files int    `json:"files"`
	Bytes int64  `json:"bytes"`
}

// ArchiveDraft 是纸面导入向导从存档里预读出来的字段；不落盘、不改现有数据。
// API Key 不放进草稿（只给 HasKey 标志）：留空表示保留存档里的 Key，填写才替换。
type ArchiveDraft struct {
	UserNickname string `json:"userNickname,omitempty"`
	UserTitle    string `json:"userTitle,omitempty"`
	Relation     string `json:"relation,omitempty"`
	BaseURL      string `json:"baseUrl,omitempty"`
	Model        string `json:"model,omitempty"`

	Name          string `json:"name,omitempty"`
	Gender        string `json:"gender,omitempty"`
	Race          string `json:"race,omitempty"`
	Identity      string `json:"identity,omitempty"`
	SelfName      string `json:"selfName,omitempty"`
	SpeechFeature string `json:"speechFeature,omitempty"`
	Style         string `json:"style,omitempty"`
	CustomStyle   string `json:"customStyle,omitempty"`
	Personality   string `json:"personality,omitempty"`
	Age           string `json:"age,omitempty"`
	Height        string `json:"height,omitempty"`
	Weight        string `json:"weight,omitempty"`
	Likes         string `json:"likes,omitempty"`
	Supplement    string `json:"supplement,omitempty"`

	Persona string `json:"persona,omitempty"`
	Avatar  string `json:"avatar,omitempty"`
	Scene   string `json:"scene,omitempty"`

	MemoryLines   int              `json:"memoryLines,omitempty"`
	ChatLines     int              `json:"chatLines,omitempty"`
	RelationCount int              `json:"relationCount,omitempty"`
	NotebookCount int              `json:"notebookCount,omitempty"`
	FolderFiles   int              `json:"folderFiles,omitempty"`
	FolderBytes   int64            `json:"folderBytes,omitempty"`
	Directories   []ArchiveDirStat `json:"directories,omitempty"`
}

func archiveDirBucket(name string) string {
	name = strings.TrimPrefix(filepath.ToSlash(name), "./")
	if !strings.Contains(name, "/") {
		return "根目录"
	}
	parts := strings.Split(name, "/")
	if parts[0] == "entity" && len(parts) >= 3 {
		return "entity/" + parts[1]
	}
	return parts[0]
}

func sortedArchiveDirs(stats map[string]*ArchiveDirStat) []ArchiveDirStat {
	order := []string{
		"根目录", "entity/persona", "entity/config", "entity/memory", "entity/relation",
		"entity/notes", "entity/state", "entity/brain", "entity/drives", "entity/emotion",
		"entity/appearance", "files",
	}
	seen := map[string]bool{}
	out := make([]ArchiveDirStat, 0, len(stats))
	for _, p := range order {
		if s := stats[p]; s != nil {
			out = append(out, *s)
			seen[p] = true
		}
	}
	rest := make([]string, 0, len(stats))
	for p := range stats {
		if !seen[p] {
			rest = append(rest, p)
		}
	}
	sort.Strings(rest)
	for _, p := range rest {
		out = append(out, *stats[p])
	}
	return out
}

func archiveNotebookCount(raw []byte) int {
	n := 0
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var e DiaryEntry
		if json.Unmarshal([]byte(line), &e) == nil {
			n++
		}
	}
	return n
}

// archiveMemoryTimelineCount 统计新记忆 timeline.json 里的条目数（今天/最近等层数组）。
func archiveMemoryTimelineCount(raw []byte) int {
	if len(bytes.TrimSpace(raw)) == 0 {
		return 0
	}
	var doc struct {
		Layers map[string]json.RawMessage `json:"layers"`
	}
	if json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &doc) != nil {
		return 0
	}
	n := 0
	for _, layer := range doc.Layers {
		var items []json.RawMessage
		if json.Unmarshal(layer, &items) == nil {
			n += len(items)
		}
	}
	return n
}

func archiveRelationCount(raw []byte) int {
	if len(bytes.TrimSpace(raw)) == 0 {
		return 0
	}
	var rf relationFile
	if json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &rf) != nil {
		return 0
	}
	return len(rf.Objects)
}

func archiveAvatarDataURL(raw []byte) string {
	if len(raw) == 0 {
		return ""
	}
	mime := http.DetectContentType(raw)
	if !strings.HasPrefix(mime, "image/") {
		return ""
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
}

// archiveDraftFromRaw 把预读到的存档字节转成纸面向导草稿；读不到的部分留空。
func archiveDraftFromRaw(info *ArchiveInfo, agentBytes, personaBytes, llmBytes, avatarBytes, relationBytes, sceneBytes []byte, noteCount int, dirs []ArchiveDirStat) *ArchiveDraft {
	d := &ArchiveDraft{
		Persona:       strings.TrimSpace(strings.TrimPrefix(string(personaBytes), "\xef\xbb\xbf")),
		Avatar:        archiveAvatarDataURL(avatarBytes),
		RelationCount: archiveRelationCount(relationBytes),
		NotebookCount: noteCount,
		Directories:   dirs,
		Scene:         "BAB",
	}
	if info.Memory != nil {
		d.MemoryLines = info.Memory.Lines
	}
	if info.Chat != nil {
		d.ChatLines = info.Chat.Lines
	}
	for _, s := range dirs {
		if s.Path == "files" {
			d.FolderFiles = s.Files
			d.FolderBytes = s.Bytes
		}
	}
	var meta Agent
	if len(bytes.TrimSpace(agentBytes)) > 0 {
		_ = json.Unmarshal(bytes.TrimPrefix(agentBytes, []byte{0xEF, 0xBB, 0xBF}), &meta)
	}
	var cfg KernelConfig
	if len(bytes.TrimSpace(llmBytes)) > 0 {
		_ = json.Unmarshal(bytes.TrimPrefix(llmBytes, []byte{0xEF, 0xBB, 0xBF}), &cfg)
	}
	d.UserNickname = meta.UserNickname
	d.UserTitle = meta.UserTitle
	d.Relation = meta.Relation
	d.BaseURL = cfg.BaseURL
	d.Model = cfg.Model
	d.Name = strings.TrimSpace(meta.Name)
	if d.Name == "" {
		d.Name = strings.TrimSpace(info.Name)
	}
	d.Gender = meta.Gender
	d.Race = meta.Race
	d.Identity = meta.Identity
	d.SelfName = meta.SelfName
	d.SpeechFeature = meta.SpeechFeature
	d.Style = meta.Style
	d.CustomStyle = meta.CustomStyle
	d.Personality = meta.Personality
	d.Age = meta.Age
	d.Height = meta.Height
	d.Weight = meta.Weight
	d.Likes = meta.Likes
	d.Supplement = meta.Supplement
	if len(bytes.TrimSpace(sceneBytes)) > 0 {
		var st SceneState
		if json.Unmarshal(bytes.TrimPrefix(sceneBytes, []byte{0xEF, 0xBB, 0xBF}), &st) == nil && strings.TrimSpace(st.Current) != "" {
			d.Scene = strings.TrimSpace(st.Current)
		}
	}
	return d
}

// ArchiveExportDir 返回真实导出目录，供导出弹窗把完整路径写给用户。
func (s *AppService) ArchiveExportDir() string {
	return s.store.archiveDir()
}

// ImportArchiveWithDraft 导入存档，并在用户于纸面向导里改过字段时只应用改动过的键。
// patch 的键是 camelCase（name/gender/race/.../apiKey/avatarData 等）；空 patch 等于普通导入。
func (s *AppService) ImportArchiveWithDraft(path string, patch map[string]string) (ImportResult, error) {
	res, err := s.ImportArchive(path)
	if err != nil {
		return ImportResult{}, err
	}
	if len(patch) > 0 {
		a, err := s.store.ApplyArchiveImportPatch(res.Agent.Slug, patch)
		if err != nil {
			return res, err
		}
		res.Agent = s.agentView(a)
	}
	return res, nil
}

// ApplyArchiveImportPatch 把纸面导入中修改过的字段写进刚导入的智能体。
// 只收白名单键；不会重写存档里的人格原文（即使名字/性别等被改过）。
func (s *Store) ApplyArchiveImportPatch(slug string, patch map[string]string) (Agent, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return Agent{}, errors.New("slug 为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil {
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
		return Agent{}, fmt.Errorf("找不到智能体 %q", slug)
	}
	a := agents[idx]
	dir := s.AgentDir(slug)
	get := func(key string) (string, bool) {
		v, ok := patch[key]
		return strings.TrimSpace(v), ok
	}
	if v, ok := get("name"); ok {
		if v == "" {
			return Agent{}, errors.New("名字不能为空")
		}
		a.Name = v
	}
	if v, ok := get("gender"); ok {
		a.Gender = v
	}
	if v, ok := get("race"); ok {
		a.Race = v
	}
	if v, ok := get("identity"); ok {
		a.Identity = v
	}
	if v, ok := get("selfName"); ok {
		a.SelfName = v
	}
	if v, ok := get("speechFeature"); ok {
		a.SpeechFeature = v
	}
	if v, ok := get("style"); ok {
		a.Style = v
	}
	if v, ok := get("customStyle"); ok {
		a.CustomStyle = v
	}
	if v, ok := get("personality"); ok {
		a.Personality = v
	}
	if v, ok := get("age"); ok {
		a.Age = v
	}
	if v, ok := get("height"); ok {
		a.Height = v
	}
	if v, ok := get("weight"); ok {
		a.Weight = v
	}
	if v, ok := get("likes"); ok {
		a.Likes = v
	}
	if v, ok := get("supplement"); ok {
		a.Supplement = v
	}
	if v, ok := get("userNickname"); ok {
		a.UserNickname = v
	}
	if v, ok := get("userTitle"); ok {
		a.UserTitle = v
	}
	if v, ok := get("relation"); ok {
		a.Relation = v
	}

	if rawAvatar, ok := patch["avatarData"]; ok {
		rawAvatar = strings.TrimSpace(rawAvatar)
		if rawAvatar == "" {
			a.Avatar = ""
			_ = os.Remove(filepath.Join(dir, "avatar"))
		} else {
			const prefix = "data:image/"
			comma := strings.Index(rawAvatar, ",")
			if !strings.HasPrefix(rawAvatar, prefix) || comma < 0 {
				return Agent{}, errors.New("头像格式不对，需要图片 data URL")
			}
			raw, derr := base64.StdEncoding.DecodeString(rawAvatar[comma+1:])
			if derr != nil {
				return Agent{}, fmt.Errorf("头像 base64 解析失败: %w", derr)
			}
			if len(raw) == 0 || len(raw) > 3<<20 {
				return Agent{}, errors.New("头像为空或超过 3 MB")
			}
			if mime := http.DetectContentType(raw); !strings.HasPrefix(mime, "image/") {
				return Agent{}, errors.New("这个文件不是图片")
			}
			if werr := os.WriteFile(filepath.Join(dir, "avatar"), raw, 0o644); werr != nil {
				return Agent{}, werr
			}
			a.Avatar = "avatar"
		}
	}

	_, hasKey := patch["apiKey"]
	_, hasBase := patch["baseUrl"]
	_, hasModel := patch["model"]
	if _, hasName := patch["name"]; hasName || hasKey || hasBase || hasModel {
		cfgPath := filepath.Join(dir, "entity", "config", "llm.json")
		cfg := map[string]any{}
		if raw, rerr := os.ReadFile(cfgPath); rerr == nil {
			_ = json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &cfg)
		}
		if hasKey {
			cfg["api_key"] = strings.TrimSpace(patch["apiKey"])
		}
		if hasBase {
			cfg["base_url"] = strings.TrimSpace(patch["baseUrl"])
		}
		if hasModel {
			cfg["model"] = strings.TrimSpace(patch["model"])
		}
		cfg["entity_name"] = a.Name
		if raw, merr := json.MarshalIndent(cfg, "", "  "); merr == nil {
			if werr := os.WriteFile(cfgPath, append(raw, '\n'), 0o644); werr != nil {
				return Agent{}, werr
			}
		}
	}

	if werr := writeAgentFile(dir, a); werr != nil {
		return Agent{}, werr
	}
	// 向导已经给了名字/身份/密钥：能补的缺失项已补上；若人格仍不足，保留待补状态。
	agentRaw, _ := os.ReadFile(filepath.Join(dir, "agent.json"))
	personaRaw, _ := os.ReadFile(filepath.Join(dir, "entity", "persona", "persona.md"))
	llmRaw, _ := os.ReadFile(filepath.Join(dir, "entity", "config", "llm.json"))
	if fields := archiveMissingFields(agentRaw, personaRaw, llmRaw, false); len(fields) == 0 {
		_ = os.Remove(filepath.Join(dir, "entity", "config", "setup.json"))
	} else {
		_ = writeSetupState(dir, fields, false)
	}
	agents[idx] = a
	if serr := s.save(agents); serr != nil {
		return Agent{}, serr
	}
	return a, nil
}
