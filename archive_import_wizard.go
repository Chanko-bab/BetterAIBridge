package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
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

// ---------- 导入前的 API Key 强制验证 ----------

// archiveImportConnection 是一次导入实际会使用的 API 连接。
type archiveImportConnection struct {
	APIKey  string
	BaseURL string
	Model   string
}

// readArchiveConnection 读取包内 entity/config/llm.json 的连接信息。
// 旧版 v1 包用 api_base，新版 v2 用 base_url；Key 可能来自「包含 API Key」的导出。
// 只给后端校验用，返回值不会回传给前端（ArchiveDraft 里没有 Key）。
func readArchiveConnection(path string) (archiveImportConnection, error) {
	zr, err := zip.OpenReader(path)
	if err != nil {
		return archiveImportConnection{}, fmt.Errorf("这不是有效的存档：%w", err)
	}
	defer zr.Close()
	var out archiveImportConnection
	for _, f := range zr.File {
		if filepath.ToSlash(f.Name) != "entity/config/llm.json" {
			continue
		}
		raw, rerr := readZipEntry(f, 4<<20)
		if rerr != nil {
			return archiveImportConnection{}, fmt.Errorf("读取存档里的 API 配置失败：%w", rerr)
		}
		var doc map[string]any
		if json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &doc) != nil {
			break
		}
		str := func(keys ...string) string {
			for _, k := range keys {
				if v, ok := doc[k].(string); ok && strings.TrimSpace(v) != "" {
					return strings.TrimSpace(v)
				}
			}
			return ""
		}
		out.APIKey = str("api_key")
		out.BaseURL = str("base_url", "api_base")
		out.Model = str("model")
		break
	}
	return out, nil
}

// archiveEffectiveConnection 用向导里改过的连接覆盖存档自带的连接。
func archiveEffectiveConnection(archived archiveImportConnection, patch map[string]string) archiveImportConnection {
	eff := archived
	if v := strings.TrimSpace(patch["apiKey"]); v != "" {
		eff.APIKey = v
	}
	if v := strings.TrimSpace(patch["baseUrl"]); v != "" {
		eff.BaseURL = v
	}
	if v := strings.TrimSpace(patch["model"]); v != "" {
		eff.Model = v
	}
	if eff.BaseURL == "" {
		eff.BaseURL = defaultDeepSeekBaseURL
	}
	if eff.Model == "" {
		// 与运行时读配置的回退保持同向：DeepSeek 地址用 Flash，其它
		// OpenAI 兼容第三方地址沿用 gpt-4o-mini（见 kernel.go 的通用路径）。
		if strings.Contains(strings.ToLower(eff.BaseURL), "deepseek") {
			eff.Model = defaultDeepSeekModel
		} else {
			eff.Model = "gpt-4o-mini"
		}
	}
	return eff
}

// archiveKeyProbeTimeout 限制一次 Key 验证最多等多久。
const archiveKeyProbeTimeout = 20 * time.Second

// archiveKeyProbe 发一条最小请求验证 Key/地址/模型；测试里可以替换成假探针。
var archiveKeyProbe = func(cfg KernelConfig) error {
	ctx, cancel := context.WithTimeout(context.Background(), archiveKeyProbeTimeout)
	defer cancel()
	reply, err := callChatCompletion(ctx, cfg,
		"你是连通性测试。只回复两个字：可以。",
		[]ChatMessage{{Role: "user", Content: "ping"}})
	if err != nil {
		return err
	}
	if strings.TrimSpace(reply) == "" {
		return errors.New("模型没有返回内容")
	}
	return nil
}

// archiveKeyFailureReason 把探针错误翻译成一句可读的原因。
func archiveKeyFailureReason(err error) string {
	code, _ := classifyModelErr(err)
	reason := map[string]string{
		genCodeInvalidKey: "API Key 无效（接口返回 401/403）",
		genCodeQuota:      "接口返回 402，额度用完了",
		genCodeRate:       "接口返回 429，请求太密",
		genCodeServer:     "接口返回 5xx，服务端暂时不可用",
		genCodeTimeout:    "接口一直没有回应",
		genCodeNetwork:    "网络没连上，检查一下 API 地址",
		genCodeEmpty:      "模型返回了空内容",
		genCodeHTTP:       "接口返回了意外的状态码",
	}[code]
	if reason == "" {
		reason = "接口返回异常"
	}
	return reason
}

// validateArchiveConnection 强制验证导入要用的 API Key：空 Key 直接拒绝；探针
// 失败（无效/额度/网络/超时）也一律拒绝——导入必须验证通过才落盘。
func validateArchiveConnection(eff archiveImportConnection) error {
	if strings.TrimSpace(eff.APIKey) == "" {
		return errors.New("这个存档没有可用的 API Key，请先填写有效的 API Key 再导入；导入已取消，没有创建智能体")
	}
	err := archiveKeyProbe(KernelConfig{APIKey: eff.APIKey, BaseURL: eff.BaseURL, Model: eff.Model})
	if err != nil {
		return fmt.Errorf("API Key 验证失败：%s。导入已取消，没有创建智能体", archiveKeyFailureReason(err))
	}
	return nil
}

// importArchiveValidated 是正式导入入口的共同实现：先验证 Key，再导入并应用向导改动。
// 任何一步失败都不会留下新智能体或 setup.json。
func (s *AppService) importArchiveValidated(path string, patch map[string]string) (ImportResult, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return ImportResult{}, errors.New("没有选择存档")
	}
	archived, err := readArchiveConnection(path)
	if err != nil {
		return ImportResult{}, err
	}
	eff := archiveEffectiveConnection(archived, patch)
	if err := validateArchiveConnection(eff); err != nil {
		setArchiveProgress(ArchiveProgress{Phase: "error"})
		return ImportResult{}, err
	}
	// 人格修正是“应用向导改动”的一部分：先拿存档草稿里的旧人格与旧身份值，
	// 等导入/字段补丁落盘后再用保姆的修正分支（只修正受影响处，不重写整篇）。
	// 草稿读取失败不阻断导入；没有身份字段改动时 CorrectPersonaForImport 会直接返回。
	var draft *ArchiveDraft
	if info, ierr := s.store.InspectArchive(path); ierr == nil {
		draft = info.Draft
	}
	setArchiveProgress(ArchiveProgress{Phase: "start", Total: 1})
	opts := ArchiveImportOptions{APIKey: eff.APIKey, BaseURL: eff.BaseURL, Model: eff.Model}
	a, report, err := s.store.ImportArchiveFile(path, opts, setArchiveProgress)
	if err != nil {
		setArchiveProgress(ArchiveProgress{Phase: "error"})
		return ImportResult{}, err
	}
	res := ImportResult{Agent: s.agentView(a), Report: report}
	if len(patch) > 0 {
		patched, perr := s.store.ApplyArchiveImportPatch(res.Agent.Slug, patch)
		if perr != nil {
			s.store.rollbackImport(res.Agent.Slug)
			setArchiveProgress(ArchiveProgress{Phase: "error"})
			return ImportResult{}, fmt.Errorf("应用导入修改失败，已取消导入：%w", perr)
		}
		res.Agent = s.agentView(patched)
	}
	if draft != nil && len(patch) > 0 && strings.TrimSpace(draft.Persona) != "" {
		corr, cerr := s.CorrectPersonaForImport(draft, patch, KernelConfig{
			APIKey: eff.APIKey, BaseURL: eff.BaseURL, Model: eff.Model,
		})
		if cerr == nil {
			res.PersonaCorrection = &corr
			if corr.Changed {
				personaPath := filepath.Join(s.store.AgentDir(res.Agent.Slug), "entity", "persona", "persona.md")
				if werr := os.WriteFile(personaPath, []byte(strings.TrimRight(corr.Persona, "\n")+"\n"), 0o644); werr != nil {
					s.store.rollbackImport(res.Agent.Slug)
					setArchiveProgress(ArchiveProgress{Phase: "error"})
					return ImportResult{}, fmt.Errorf("人格修正写回失败，已取消导入：%w", werr)
				}
				if updated, gerr := s.store.Get(res.Agent.Slug); gerr == nil {
					res.Agent = s.agentView(updated)
				}
			}
		}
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
		// 空值不覆盖已经验证过的连接：Key 永远不能被一次清空补丁抹掉。
		if hasKey {
			if key := strings.TrimSpace(patch["apiKey"]); key != "" {
				cfg["api_key"] = key
			}
		}
		if hasBase {
			if base := strings.TrimSpace(patch["baseUrl"]); base != "" {
				cfg["base_url"] = base
			}
		}
		if hasModel {
			if model := strings.TrimSpace(patch["model"]); model != "" {
				cfg["model"] = model
			}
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
	agents[idx] = a
	if serr := s.save(agents); serr != nil {
		return Agent{}, serr
	}
	return a, nil
}
