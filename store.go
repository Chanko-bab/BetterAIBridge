package main

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Agent is the persistent identity record. Everything that belongs to an agent
// lives under <data-root>/agents/<slug>/; this file only keeps the index.
type Agent struct {
	Slug         string `json:"slug"`
	Name         string `json:"name"`
	Avatar       string `json:"avatar,omitempty"`
	Personality  string `json:"personality,omitempty"`
	Relation     string `json:"relation,omitempty"`
	Gender       string `json:"gender,omitempty"`
	SelfName     string `json:"selfName,omitempty"`
	UserTitle    string `json:"userTitle,omitempty"`
	Age          string `json:"age,omitempty"`
	Height       string `json:"height,omitempty"`
	Weight       string `json:"weight,omitempty"`
	Likes        string `json:"likes,omitempty"`
	Supplement   string `json:"supplement,omitempty"`
	UserNickname string `json:"userNickname,omitempty"`
	Style        string `json:"style,omitempty"`
	CustomStyle  string `json:"customStyle,omitempty"`
	Voice        string `json:"voice,omitempty"`
	IsNew        bool   `json:"isNew"`
	LastUsed     string `json:"lastUsed,omitempty"`
	Created      string `json:"created,omitempty"`

	// legacyTitle records that this record was read from an old file that still
	// used ownerTitle. load() rewrites such a file once, in the new spelling.
	legacyTitle bool
}

// UnmarshalJSON keeps old agent.json files readable: ownerTitle is mapped onto
// UserTitle on the way in, and save() only ever writes the new key.
func (a *Agent) UnmarshalJSON(data []byte) error {
	type plain Agent
	var raw struct {
		*plain
		OwnerTitle string `json:"ownerTitle,omitempty"`
	}
	raw.plain = (*plain)(a)
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if strings.TrimSpace(a.UserTitle) == "" && strings.TrimSpace(raw.OwnerTitle) != "" {
		a.UserTitle = raw.OwnerTitle
		a.legacyTitle = true
	}
	return nil
}

// AgentView is what the selector renders, including live state.
type AgentView struct {
	Agent
	Running    bool   `json:"running"`
	DataRoot   string `json:"dataRoot,omitempty"`
	AvatarData string `json:"avatarData,omitempty"`
}

type runningRecord struct {
	PID     int    `json:"pid"`
	Started string `json:"started"`
}

// Store owns the small local control-plane files. L0 is deliberately file-based:
// it is easy to inspect, survives crashes, and does not need a daemon.
type Store struct {
	Root string
	mu   sync.Mutex
}

func dataRoot() string {
	if v := strings.TrimSpace(os.Getenv("BAB_DATA_ROOT")); v != "" {
		return v
	}
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		base, _ = os.UserConfigDir()
	}
	if base == "" {
		base = "."
	}
	return filepath.Join(base, "BetterAIBridgeNext")
}

func openStore(root string) (*Store, error) {
	if strings.TrimSpace(root) == "" {
		root = dataRoot()
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	s := &Store{Root: root}
	for _, d := range []string{"agents", "running", "show", "locks"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			return nil, err
		}
	}
	return s, nil
}

func (s *Store) indexPath() string { return filepath.Join(s.Root, "agents.json") }

func (s *Store) load() ([]Agent, error) {
	b, err := os.ReadFile(s.indexPath())
	if errors.Is(err, os.ErrNotExist) {
		return []Agent{}, nil
	}
	if err != nil {
		return nil, err
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var agents []Agent
	if err := json.Unmarshal(b, &agents); err != nil {
		return nil, fmt.Errorf("agents.json: %w", err)
	}
	// Read old, write new: the first time an index still carrying ownerTitle is
	// loaded it is rewritten in the new spelling, so the legacy key cannot
	// spread any further. A failed rewrite is harmless and retried next load.
	for i := range agents {
		if agents[i].legacyTitle {
			_ = s.save(agents)
			break
		}
	}
	return agents, nil
}

func (s *Store) save(agents []Agent) error {
	sort.SliceStable(agents, func(i, j int) bool { return agents[i].LastUsed > agents[j].LastUsed })
	b, err := json.MarshalIndent(agents, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.indexPath(), append(b, '\n'), 0o644)
}

func (s *Store) Agents() ([]Agent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.load()
}

func (s *Store) Get(slug string) (Agent, error) {
	agents, err := s.Agents()
	if err != nil {
		return Agent{}, err
	}
	for _, a := range agents {
		if a.Slug == slug {
			return a, nil
		}
	}
	return Agent{}, fmt.Errorf("找不到智能体 %q", slug)
}

// SetAvatar stores a small data URL as the agent's avatar file. The browser
// sends a data URL, so the launcher never has to expose an arbitrary local path.
func (s *Store) SetAvatar(slug, dataURL string) (Agent, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return Agent{}, errors.New("slug 为空")
	}
	const prefix = "data:image/"
	comma := strings.Index(dataURL, ",")
	if !strings.HasPrefix(dataURL, prefix) || comma < 0 {
		return Agent{}, errors.New("头像格式不对，需要图片 data URL")
	}
	raw, err := base64.StdEncoding.DecodeString(dataURL[comma+1:])
	if err != nil {
		return Agent{}, fmt.Errorf("头像 base64 解析失败: %w", err)
	}
	if len(raw) == 0 {
		return Agent{}, errors.New("头像为空")
	}
	if len(raw) > 3<<20 {
		return Agent{}, errors.New("头像太大，不能超过 3 MB")
	}
	if mime := http.DetectContentType(raw); !strings.HasPrefix(mime, "image/") {
		return Agent{}, errors.New("这个文件不是图片")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil {
		return Agent{}, err
	}
	for i := range agents {
		if agents[i].Slug != slug {
			continue
		}
		dir := s.AgentDir(slug)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return Agent{}, err
		}
		if err := os.WriteFile(filepath.Join(dir, "avatar"), raw, 0o644); err != nil {
			return Agent{}, err
		}
		agents[i].Avatar = "avatar"
		if err := s.save(agents); err != nil {
			return Agent{}, err
		}
		return agents[i], nil
	}
	return Agent{}, fmt.Errorf("找不到智能体 %q", slug)
}

// AvatarDataURL returns a self-contained image URL for the frontend. It is
// intentionally omitted when no avatar has been chosen.
func (s *Store) AvatarDataURL(a Agent) string {
	if strings.TrimSpace(a.Avatar) == "" {
		return ""
	}
	raw, err := os.ReadFile(filepath.Join(s.AgentDir(a.Slug), "avatar"))
	if err != nil || len(raw) == 0 {
		return ""
	}
	mime := http.DetectContentType(raw)
	if !strings.HasPrefix(mime, "image/") {
		return ""
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
}

func slugify(name string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(name) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			lastDash = false
		default:
			if !lastDash && b.Len() > 0 {
				b.WriteByte('-')
				lastDash = true
			}
		}
	}
	out := strings.Trim(b.String(), "-")
	if len(out) > 32 {
		out = out[:32]
	}
	if out == "" {
		out = fmt.Sprintf("agent-%d", time.Now().UnixNano())
	}
	return out
}

// CreateWithProfile creates an agent only after the wizard has a confirmed
// persona. The API key is written here, never during the draft steps.
func (s *Store) CreateWithProfile(a Agent, persona, apiKey, baseURL, model string) (Agent, error) {
	name := strings.TrimSpace(a.Name)
	if name == "" {
		return Agent{}, fmt.Errorf("名字不能为空")
	}
	if strings.TrimSpace(persona) == "" {
		return Agent{}, fmt.Errorf("人格内容为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil {
		return Agent{}, err
	}
	base := slugify(name)
	slug := base
	for i := 2; ; i++ {
		exists := false
		for _, item := range agents {
			if item.Slug == slug {
				exists = true
				break
			}
		}
		if !exists {
			break
		}
		slug = fmt.Sprintf("%s-%d", base, i)
	}
	now := time.Now().Format(time.RFC3339)
	a.Slug = slug
	a.Name = name
	a.IsNew = true
	a.Created = now
	a.LastUsed = now
	agentDir := filepath.Join(s.Root, "agents", slug)
	for _, dir := range []string{
		filepath.Join(agentDir, "entity", "config"),
		filepath.Join(agentDir, "entity", "persona"),
		filepath.Join(agentDir, "entity", "state"),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return Agent{}, err
		}
	}
	cleanup := func() { _ = os.RemoveAll(agentDir) }
	if err := writeAgentFile(agentDir, a); err != nil {
		cleanup()
		return Agent{}, err
	}
	personaPath := filepath.Join(agentDir, "entity", "persona", "persona.md")
	if err := os.WriteFile(personaPath, []byte(strings.TrimSpace(persona)+"\n"), 0o644); err != nil {
		cleanup()
		return Agent{}, err
	}
	if strings.TrimSpace(apiKey) == "" {
		cleanup()
		return Agent{}, fmt.Errorf("API Key 不能为空")
	}
	cfg := KernelConfig{
		APIKey:     strings.TrimSpace(apiKey),
		BaseURL:    strings.TrimSpace(baseURL),
		Model:      strings.TrimSpace(model),
		EntityName: name,
	}
	if cfg.BaseURL == "" {
		cfg.BaseURL = "https://api.deepseek.com/v1"
	}
	if cfg.Model == "" {
		cfg.Model = "deepseek-chat"
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		cleanup()
		return Agent{}, err
	}
	if err := os.WriteFile(filepath.Join(agentDir, "entity", "config", "llm.json"), append(raw, '\n'), 0o644); err != nil {
		cleanup()
		return Agent{}, err
	}
	agents = append(agents, a)
	if err := s.save(agents); err != nil {
		cleanup()
		return Agent{}, err
	}
	return a, nil
}

func (s *Store) Create(name string) (Agent, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		name = "新智能体"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil {
		return Agent{}, err
	}
	base := slugify(name)
	slug := base
	for i := 2; ; i++ {
		exists := false
		for _, a := range agents {
			if a.Slug == slug {
				exists = true
				break
			}
		}
		if !exists {
			break
		}
		slug = fmt.Sprintf("%s-%d", base, i)
	}
	now := time.Now().Format(time.RFC3339)
	a := Agent{Slug: slug, Name: name, IsNew: true, Created: now, LastUsed: now}
	agentDir := filepath.Join(s.Root, "agents", slug)
	for _, dir := range []string{
		filepath.Join(agentDir, "entity", "config"),
		filepath.Join(agentDir, "entity", "persona"),
		filepath.Join(agentDir, "entity", "state"),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return Agent{}, err
		}
	}
	if err := writeGeneratedPersona(agentDir, a); err != nil {
		return Agent{}, err
	}
	agents = append(agents, a)
	if err := s.save(agents); err != nil {
		return Agent{}, err
	}
	return a, nil
}

func writeAgentFile(agentDir string, a Agent) error {
	b, err := json.MarshalIndent(a, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(agentDir, "agent.json"), append(b, '\n'), 0o644)
}

const personaMarker = "<!-- bab:generated-persona -->"

// writeGeneratedPersona keeps a basic persona.md in sync with agent.json.
// A persona without the marker is treated as hand-written and never replaced.
func writeGeneratedPersona(agentDir string, a Agent) error {
	path := filepath.Join(agentDir, "entity", "persona", "persona.md")
	if b, err := os.ReadFile(path); err == nil {
		if !strings.Contains(string(b), personaMarker) {
			return nil
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	value := func(v, fallback string) string {
		v = strings.TrimSpace(v)
		if v == "" {
			return fallback
		}
		return v
	}
	var b strings.Builder
	b.WriteString(personaMarker + "\n\n")
	b.WriteString("# 我是谁\n\n我叫" + value(a.Name, "智能体") + "。\n\n")
	b.WriteString("# 我的性格\n\n" + value(a.Personality, "还没写。") + "\n\n")
	// A stranger relation means the two have not met: the generated persona must
	// not claim a relationship the user never chose.
	if rel := strings.TrimSpace(a.Relation); rel != "" && rel != RelationStranger {
		b.WriteString("# 我和你的关系\n\n" + rel + "\n\n")
	}
	b.WriteString("# 资料\n\n")
	wrote := false
	for _, row := range [][2]string{{"年龄", a.Age}, {"身高", a.Height}, {"体重", a.Weight}} {
		if v := strings.TrimSpace(row[1]); v != "" {
			b.WriteString("- " + row[0] + "：" + v + "\n")
			wrote = true
		}
	}
	if !wrote {
		b.WriteString("- 还没写。\n")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(b.String()), 0o644)
}

// UpdateProfile edits the identity card of one agent. Empty optional fields are
// allowed; the name is the only required value.
func (s *Store) UpdateProfile(slug, name, personality, relation, age, height, weight string) (Agent, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Agent{}, fmt.Errorf("名字不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil {
		return Agent{}, err
	}
	for i := range agents {
		if agents[i].Slug != slug {
			continue
		}
		agents[i].Name = name
		agents[i].Personality = strings.TrimSpace(personality)
		agents[i].Relation = strings.TrimSpace(relation)
		agents[i].Age = strings.TrimSpace(age)
		agents[i].Height = strings.TrimSpace(height)
		agents[i].Weight = strings.TrimSpace(weight)
		if err := writeGeneratedPersona(s.AgentDir(slug), agents[i]); err != nil {
			return Agent{}, err
		}
		if err := s.save(agents); err != nil {
			return Agent{}, err
		}
		return agents[i], nil
	}
	return Agent{}, fmt.Errorf("找不到智能体 %q", slug)
}

func (s *Store) Touch(slug string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil {
		return err
	}
	for i := range agents {
		if agents[i].Slug == slug {
			agents[i].LastUsed = time.Now().Format(time.RFC3339)
			agents[i].IsNew = false
			return s.save(agents)
		}
	}
	return fmt.Errorf("找不到智能体 %q", slug)
}

func (s *Store) EnsureDemo() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil || len(agents) > 0 {
		return err
	}
	names := []string{"小琛", "小岚", "小禾"}
	slugs := []string{"xiaochen", "xiaolan", "xiaohe"}
	for i, n := range names {
		slug := slugs[i]
		now := time.Now().Format(time.RFC3339)
		agents = append(agents, Agent{Slug: slug, Name: n, IsNew: true, Created: now, LastUsed: now})
		if err := os.MkdirAll(filepath.Join(s.Root, "agents", slug), 0o755); err != nil {
			return err
		}
	}
	return s.save(agents)
}

func (s *Store) runningPath(slug string) string {
	return filepath.Join(s.Root, "running", slug+".json")
}

func (s *Store) Running(slug string) bool {
	b, err := os.ReadFile(s.runningPath(slug))
	if err != nil {
		return false
	}
	var r runningRecord
	if json.Unmarshal(b, &r) != nil || !pidIsOurs(r.PID) {
		_ = os.Remove(s.runningPath(slug))
		return false
	}
	return true
}

func (s *Store) MarkRunning(slug string) error {
	r := runningRecord{PID: os.Getpid(), Started: time.Now().Format(time.RFC3339)}
	b, _ := json.Marshal(r)
	return os.WriteFile(s.runningPath(slug), b, 0o644)
}

func (s *Store) ClearRunning(slug string) { _ = os.Remove(s.runningPath(slug)) }

func (s *Store) AgentDir(slug string) string {
	return filepath.Join(s.Root, "agents", slug)
}

// ExportAgent writes a portable zip of one agent's directory into exports/.
// It deliberately does not include running/show/lock state.
func (s *Store) ExportAgent(slug string) (string, error) {
	a, err := s.Get(slug)
	if err != nil {
		return "", err
	}
	dir := s.AgentDir(slug)
	if err := writeAgentFile(dir, a); err != nil {
		return "", err
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return "", fmt.Errorf("智能体目录不存在：%s", slug)
	}
	outDir := filepath.Join(s.Root, "exports")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return "", err
	}
	name := fmt.Sprintf("%s-%s.zip", slug, time.Now().Format("20060102-150405"))
	out := filepath.Join(outDir, name)
	f, err := os.Create(out)
	if err != nil {
		return "", err
	}
	zw := zip.NewWriter(f)
	walkErr := filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		w, err := zw.Create(filepath.ToSlash(rel))
		if err != nil {
			return err
		}
		src, err := os.Open(path)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(w, src)
		closeErr := src.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	})
	if walkErr != nil {
		_ = zw.Close()
		_ = f.Close()
		_ = os.Remove(out)
		return "", walkErr
	}
	if err := zw.Close(); err != nil {
		_ = f.Close()
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	return out, nil
}

// ImportAgentArchive restores a zip produced by ExportAgent. The archive's
// agent.json supplies the profile; the restored copy always gets a fresh slug so
// importing the same backup twice never overwrites the original agent.
func (s *Store) ImportAgentArchive(path string) (Agent, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return Agent{}, errors.New("没有选择存档")
	}
	tmp, err := os.MkdirTemp(s.Root, ".import-")
	if err != nil {
		return Agent{}, err
	}
	defer os.RemoveAll(tmp)
	if err := unzipSafe(path, tmp); err != nil {
		return Agent{}, fmt.Errorf("读取存档失败: %w", err)
	}
	metaPath := filepath.Join(tmp, "agent.json")
	b, err := os.ReadFile(metaPath)
	if err != nil {
		return Agent{}, errors.New("存档里没有 agent.json")
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var meta Agent
	if err := json.Unmarshal(b, &meta); err != nil {
		return Agent{}, fmt.Errorf("agent.json 解析失败: %w", err)
	}
	name := strings.TrimSpace(meta.Name)
	if name == "" {
		name = "导入的智能体"
	}
	a, err := s.Create(name)
	if err != nil {
		return Agent{}, err
	}
	if err := copyTree(tmp, s.AgentDir(a.Slug)); err != nil {
		s.rollbackImport(a.Slug)
		return Agent{}, fmt.Errorf("写入导入文件失败: %w", err)
	}
	a.Personality = meta.Personality
	a.Relation = meta.Relation
	a.Age = meta.Age
	a.Height = meta.Height
	a.Weight = meta.Weight
	a.Avatar = meta.Avatar
	a.IsNew = true
	origJSON, _ := json.MarshalIndent(a, "", "  ")
	if err := os.WriteFile(filepath.Join(s.AgentDir(a.Slug), "agent.json"), append(origJSON, '\n'), 0o644); err != nil {
		s.rollbackImport(a.Slug)
		return Agent{}, err
	}
	s.mu.Lock()
	agents, err := s.load()
	if err != nil {
		s.mu.Unlock()
		s.rollbackImport(a.Slug)
		return Agent{}, err
	}
	for i := range agents {
		if agents[i].Slug == a.Slug {
			agents[i] = a
			break
		}
	}
	if err := s.save(agents); err != nil {
		s.mu.Unlock()
		s.rollbackImport(a.Slug)
		return Agent{}, err
	}
	s.mu.Unlock()
	return a, nil
}

// rollbackImport removes a half-created agent after a failed archive import.
func (s *Store) rollbackImport(slug string) {
	_ = os.RemoveAll(s.AgentDir(slug))
	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil {
		return
	}
	kept := agents[:0]
	for _, a := range agents {
		if a.Slug != slug {
			kept = append(kept, a)
		}
	}
	_ = s.save(kept)
}

// DeleteAgent moves the agent out of the live index into .trash. It refuses to
// touch a running agent; the selector must quit that process first.
func (s *Store) DeleteAgent(slug string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	agents, err := s.load()
	if err != nil {
		return err
	}
	idx := -1
	for i := range agents {
		if agents[i].Slug == slug {
			idx = i
			break
		}
	}
	if idx < 0 {
		return fmt.Errorf("找不到智能体 %q", slug)
	}
	if s.Running(slug) {
		return fmt.Errorf("「%s」正在运行，先退出它的控制面板", agents[idx].Name)
	}
	trash := filepath.Join(s.Root, ".trash")
	if err := os.MkdirAll(trash, 0o755); err != nil {
		return err
	}
	dest := filepath.Join(trash, fmt.Sprintf("%s-%s", slug, time.Now().Format("20060102-150405")))
	if err := os.Rename(s.AgentDir(slug), dest); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	agents = append(agents[:idx], agents[idx+1:]...)
	if err := s.save(agents); err != nil {
		// Best effort rollback so the index and disk do not diverge.
		_ = os.Rename(dest, s.AgentDir(slug))
		return err
	}
	return nil
}

func (s *Store) showPath(slug string) string { return filepath.Join(s.Root, "show", slug+".req") }

func (s *Store) RequestShow(slug string) error {
	return os.WriteFile(s.showPath(slug), []byte(time.Now().Format(time.RFC3339Nano)), 0o644)
}

func (s *Store) ConsumeShow(slug string) bool {
	p := s.showPath(slug)
	if _, err := os.Stat(p); err != nil {
		return false
	}
	if err := os.Remove(p); err != nil {
		return false
	}
	return true
}

// AcquireAgentLock makes sure only one control process runs per agent. If the
// lock is stale (dead pid) it is removed and the caller gets the lock.
func (s *Store) AcquireAgentLock(slug string) (release func(), already bool, err error) {
	p := filepath.Join(s.Root, "locks", slug+".lock")
	for attempt := 0; attempt < 2; attempt++ {
		f, e := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
		if e == nil {
			_, _ = fmt.Fprintf(f, "%d\n", os.Getpid())
			return func() { _ = f.Close(); _ = os.Remove(p) }, false, nil
		}
		if !errors.Is(e, os.ErrExist) {
			return nil, false, e
		}
		b, _ := os.ReadFile(p)
		var pid int
		_, _ = fmt.Sscanf(strings.TrimSpace(string(b)), "%d", &pid)
		if pid > 0 && pidIsOurs(pid) {
			return nil, true, nil
		}
		_ = os.Remove(p)
	}
	return nil, false, fmt.Errorf("无法取得 %s 的运行锁", slug)
}
