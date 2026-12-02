package main

// packs.go —— 统一下载器。
//
// 只做五件事：列出有哪些包、下载（可续传）、校验 sha256、解压安装、删除。
// 语音离线包、识别包、以后模组的依赖包，都走这一条通道；不允许各处自己写下载逻辑。
//
// 安全边界：只允许 https；哈希写死在 packs.json 里，不采信服务器；解压拒绝 ../、绝对路径、
// 盘符；下载完不自动执行，只在用户启用对应引擎或启动模组时才运行。

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed packs.json
var packsCatalogJSON []byte

const (
	packPhaseIdle      = "idle"
	packPhaseDownload  = "download"
	packPhaseVerify    = "verify"
	packPhaseExtract   = "extract"
	packPhaseDone      = "done"
	packPhaseFailed    = "failed"
	packStatusNotReady = "not-installed"
	packStatusReady    = "installed"
	packStatusBusy     = "downloading"
	packMaxFileBytes   = int64(2) << 30
	packMaxTotalBytes  = int64(6) << 30
	packProgressEvery  = 150 * time.Millisecond
)

// PackFile 是包里的一个文件：引擎压缩包（解压）或模型文件（原样落盘）。
type PackFile struct {
	Name    string   `json:"name"`
	URL     string   `json:"url"`
	URLs    []string `json:"urls,omitempty"`
	Bytes   int64    `json:"bytes"`
	SHA256  string   `json:"sha256"`
	Extract bool     `json:"extract,omitempty"`
}

// sources 返回这个文件的候选地址：显式 urls 优先，其次 url；顺序就是重试顺序。
// 只认 https；本机回环地址额外放行，方便测试与本地镜像。
func (f PackFile) sources() []string {
	out := make([]string, 0, len(f.URLs)+1)
	seen := map[string]bool{}
	for _, u := range append(append([]string{}, f.URLs...), f.URL) {
		u = strings.TrimSpace(u)
		if u == "" || seen[u] || !packSourceAllowed(u) {
			continue
		}
		seen[u] = true
		out = append(out, u)
	}
	return out
}

func packSourceAllowed(u string) bool {
	if strings.HasPrefix(u, "https://") {
		return true
	}
	for _, prefix := range []string{"http://127.0.0.1", "http://localhost", "http://[::1]"} {
		if strings.HasPrefix(u, prefix) {
			return true
		}
	}
	return false
}

// PackSpec 是一个可下载的包；目录来自内嵌的 packs.json（可被数据根里的覆盖）。
type PackSpec struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Version  string `json:"version"`
	Page     string `json:"page"`
	Homepage string `json:"homepage,omitempty"`
	License  string `json:"license,omitempty"`
	Note     string `json:"note"`
	// UnpackedBytes 是解压后大致的落盘体积，只用于下载前的磁盘检查。
	UnpackedBytes int64 `json:"unpackedBytes,omitempty"`
	// Required 是手动导入时必须在文件夹里找到的文件（相对包目录的路径或文件名）。
	Required []string   `json:"required,omitempty"`
	Files    []PackFile `json:"files"`
}

// packManifestFile 是装好之后写在 pack.json 里的一个文件记录。
type packManifestFile struct {
	Name   string `json:"name"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256,omitempty"`
}

// packManifest 是安装标记：版本、来源、每个文件的哈希，以及是否没固定哈希。
type packManifest struct {
	ID       string             `json:"id"`
	Version  string             `json:"version"`
	Kind     string             `json:"kind"`
	At       string             `json:"at"`
	Source   string             `json:"source,omitempty"`
	Unpinned []string           `json:"unpinned,omitempty"`
	Files    []packManifestFile `json:"files,omitempty"`
}

type packCatalog struct {
	Version int        `json:"version"`
	Packs   []PackSpec `json:"packs"`
}

type packInstall struct {
	Version string `json:"version"`
	At      string `json:"at"`
	Bytes   int64  `json:"bytes"`
}

type packsState struct {
	Version   int                    `json:"version"`
	Installed map[string]packInstall `json:"installed"`
}

// PackProgress 是给界面轮询的运行时进度。
type PackProgress struct {
	ID    string `json:"id"`
	Phase string `json:"phase"`
	Done  int64  `json:"done"`
	Total int64  `json:"total"`
	Speed int64  `json:"speed"`
	Err   string `json:"err"`
}

var packsRT = &packsRuntime{
	http: &http.Client{Transport: &http.Transport{Proxy: http.ProxyFromEnvironment}},
}

type packsRuntime struct {
	mu      sync.Mutex
	root    string
	catalog []PackSpec
	prog    PackProgress
	cancel  context.CancelFunc
	busyID  string
	http    *http.Client
}

func packsSetRoot(root string) {
	packsRT.mu.Lock()
	defer packsRT.mu.Unlock()
	packsRT.root = root
}

// packsLoadCatalog 读内嵌目录；测试与没有数据根的场景用它。
func packsLoadCatalog() []PackSpec {
	return packsCatalogFor("")
}

// packsCatalogFor 读目录：优先 <root>/packs/catalog.json（离线手放、热修目录），
// 读不到或解析失败时回落内嵌的 packs.json。坏文件不会让下载器整体失效。
func packsCatalogFor(root string) []PackSpec {
	raw := packsCatalogJSON
	if strings.TrimSpace(root) != "" {
		p := filepath.Join(root, "packs", "catalog.json")
		if b, err := os.ReadFile(p); err == nil && len(bytes.TrimSpace(b)) > 0 {
			if looksLikePackCatalog(b) {
				raw = b
			}
		}
	}
	var c packCatalog
	if err := json.Unmarshal(raw, &c); err != nil {
		if len(raw) != len(packsCatalogJSON) {
			var fallback packCatalog
			if json.Unmarshal(packsCatalogJSON, &fallback) == nil {
				return fallback.Packs
			}
		}
		return nil
	}
	return c.Packs
}

func looksLikePackCatalog(b []byte) bool {
	var probe struct {
		Packs []json.RawMessage `json:"packs"`
	}
	return json.Unmarshal(b, &probe) == nil && len(probe.Packs) > 0
}

func packsFind(root, id string) *PackSpec {
	for _, p := range packsCatalogFor(root) {
		if p.ID == id {
			cp := p
			return &cp
		}
	}
	return nil
}

func (rt *packsRuntime) packDir(root, id string) string {
	return filepath.Join(root, "packs", id)
}

func (rt *packsRuntime) statePath(root string) string {
	return filepath.Join(root, "packs", "state.json")
}

func (rt *packsRuntime) loadState(root string) packsState {
	var st packsState
	b, err := os.ReadFile(rt.statePath(root))
	if err == nil {
		_ = json.Unmarshal(b, &st)
	}
	if st.Installed == nil {
		st.Installed = map[string]packInstall{}
	}
	return st
}

func (rt *packsRuntime) saveState(root string, st packsState) error {
	return writeFileAtomic(rt.statePath(root), mustJSON(st), 0o644)
}

// packInstalled 检查某个包是否已经装好（有安装标记且目录存在）。
func packInstalled(root, id string) bool {
	if strings.TrimSpace(root) == "" || strings.TrimSpace(id) == "" {
		return false
	}
	if _, err := os.Stat(filepath.Join(root, "packs", id, "pack.json")); err != nil {
		return false
	}
	return true
}

// packInstalledGlobal 用当前数据根判断；语音引擎可用性检查走这里。
func packInstalledGlobal(id string) bool {
	packsRT.mu.Lock()
	root := packsRT.root
	packsRT.mu.Unlock()
	return packInstalled(root, id)
}

// Packs 返回给界面的包列表：目录信息 + 安装状态。
func (s *AppService) Packs() []map[string]any {
	root := s.store.Root
	packsRT.mu.Lock()
	packsRT.root = root
	prog := packsRT.prog
	busy := packsRT.busyID
	packsRT.mu.Unlock()

	st := packsRT.loadState(root)
	out := []map[string]any{}
	for _, p := range packsCatalogFor(root) {
		var total int64
		for _, f := range p.Files {
			total += f.Bytes
		}
		item := map[string]any{
			"id":            p.ID,
			"kind":          p.Kind,
			"name":          p.Name,
			"version":       p.Version,
			"page":          p.Page,
			"homepage":      p.Homepage,
			"license":       p.License,
			"note":          p.Note,
			"bytes":         total,
			"unpackedBytes": p.UnpackedBytes,
			"installed":     false,
			"status":        packStatusNotReady,
			"label":         "未下载",
		}
		if ins, ok := st.Installed[p.ID]; ok && packInstalled(root, p.ID) {
			item["installed"] = true
			item["status"] = packStatusReady
			item["label"] = "已安装"
			item["version"] = ins.Version
			item["installedAt"] = ins.At
			if m, err := readPackManifest(root, p.ID); err == nil && len(m.Unpinned) > 0 {
				item["unpinned"] = true
			}
		}
		if busy == p.ID && (prog.Phase == packPhaseDownload || prog.Phase == packPhaseVerify || prog.Phase == packPhaseExtract) {
			item["status"] = packStatusBusy
			item["label"] = "下载中"
			item["progress"] = prog
		}
		if prog.ID == p.ID && prog.Phase == packPhaseFailed {
			item["status"] = "failed"
			item["label"] = "下载失败"
			item["progress"] = prog
		}
		out = append(out, item)
	}
	return out
}

// readPackManifest 读安装标记；坏文件按「没有标记」处理。
func readPackManifest(root, id string) (packManifest, error) {
	var m packManifest
	b, err := os.ReadFile(filepath.Join(root, "packs", id, "pack.json"))
	if err != nil {
		return m, err
	}
	err = json.Unmarshal(b, &m)
	return m, err
}

// EnsurePack is the "this feature needs a pack" entry: it starts the download
// only when the pack is missing and nothing else is running, and reports what
// happened so the caller can show a toast or open the downloader.
func (s *AppService) EnsurePack(id string) (string, error) {
	root := s.store.Root
	if packInstalled(root, id) {
		return "installed", nil
	}
	packsRT.mu.Lock()
	busy := packsRT.busyID
	packsRT.mu.Unlock()
	if busy == id {
		return "downloading", nil
	}
	if busy != "" {
		return "busy", fmt.Errorf("正在下载别的包，等它完成再试")
	}
	if _, err := s.StartPack(id); err != nil {
		return "error", err
	}
	return "started", nil
}

// PackProgress 返回当前下载进度（没有下载时是 idle）。
func (s *AppService) PackProgress() PackProgress {
	packsRT.mu.Lock()
	defer packsRT.mu.Unlock()
	return packsRT.prog
}

// StartPack 开始下载一个包；同一时间只允许一个。
func (s *AppService) StartPack(id string) (map[string]any, error) {
	root := s.store.Root
	spec := packsFind(root, id)
	if spec == nil {
		return nil, fmt.Errorf("没有这个包：%s", id)
	}
	if packInstalled(root, id) {
		return map[string]any{"ok": true, "already": true}, nil
	}
	// 下载前先看盘：压缩大小 + 解压后体积，不够就别开始。
	if err := ensurePackSpace(root, *spec); err != nil {
		return nil, err
	}

	packsRT.mu.Lock()
	if packsRT.busyID != "" {
		busy := packsRT.busyID
		packsRT.mu.Unlock()
		return nil, fmt.Errorf("正在下载另一个包（%s），等它结束再试", busy)
	}
	ctx, cancel := context.WithCancel(context.Background())
	packsRT.root = root
	packsRT.busyID = id
	packsRT.cancel = cancel
	var total int64
	for _, f := range spec.Files {
		total += f.Bytes
	}
	packsRT.prog = PackProgress{ID: id, Phase: packPhaseDownload, Total: total}
	packsRT.mu.Unlock()

	go func() {
		err := runPackInstall(ctx, root, *spec)
		packsRT.mu.Lock()
		packsRT.cancel = nil
		packsRT.busyID = ""
		if err != nil {
			if ctx.Err() != nil {
				packsRT.prog = PackProgress{ID: id, Phase: packPhaseIdle}
				packsRT.mu.Unlock()
				s.NotifyNanny()
				return
			}
			packsRT.prog.Phase = packPhaseFailed
			packsRT.prog.Err = err.Error()
			packsRT.mu.Unlock()
			s.NotifyNanny()
			return
		}
		packsRT.prog.Phase = packPhaseDone
		packsRT.prog.Done = packsRT.prog.Total
		packsRT.mu.Unlock()
		s.NotifyNanny()
	}()
	return map[string]any{"ok": true, "started": true}, nil
}

// CancelPack 取消正在进行的下载；已下载的部分留在 .tmp 里，下次续传。
func (s *AppService) CancelPack(id string) (map[string]any, error) {
	packsRT.mu.Lock()
	defer packsRT.mu.Unlock()
	if packsRT.busyID != id || packsRT.cancel == nil {
		return map[string]any{"ok": true, "idle": true}, nil
	}
	packsRT.cancel()
	return map[string]any{"ok": true, "cancelled": true}, nil
}

// RemovePack 删除已安装的包（连同模型文件）。
func (s *AppService) RemovePack(id string) (map[string]any, error) {
	root := s.store.Root
	packsRT.mu.Lock()
	busy := packsRT.busyID
	packsRT.mu.Unlock()
	if busy == id {
		return nil, errors.New("这个包正在下载，先取消再删")
	}
	if users := packInUseBy(root, id); len(users) > 0 {
		return nil, fmt.Errorf("「%s」正在用这个包，先在语音设置里换回系统引擎再删", users[0])
	}
	if err := os.RemoveAll(filepath.Join(root, "packs", id)); err != nil {
		return nil, err
	}
	st := packsRT.loadState(root)
	delete(st.Installed, id)
	_ = packsRT.saveState(root, st)
	s.NotifyNanny()
	return map[string]any{"ok": true}, nil
}

// packInUseBy 扫一遍所有智能体的语音配置，找出正在用离线语音的（返回智能体目录名）。
// 现在只有 tts 包；以后识别包接进来时按 kind 再细分。
func packInUseBy(root, id string) []string {
	if id != "piper-zh" {
		return nil
	}
	base := filepath.Join(root, "agents")
	entries, err := os.ReadDir(base)
	if err != nil {
		return nil
	}
	var users []string
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		cfg := loadVoiceConfig(filepath.Join(base, e.Name()))
		if cfg.TTS.Engine == ttsEngineLocal {
			users = append(users, e.Name())
		}
	}
	return users
}

// ImportPackDialog 让用户选一个已经解压好的包文件夹并安装。
func (s *AppService) ImportPackDialog(id string) (map[string]any, error) {
	if s.pickPackFolder == nil {
		return nil, errors.New("当前窗口不能导入离线包")
	}
	dir, err := s.pickPackFolder()
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(dir) == "" {
		return nil, errors.New("没有选择文件夹")
	}
	return s.ImportPackFolder(id, dir)
}

// ImportPackFolder 把用户自己解压好的文件夹认成已安装的包：先按目录里的 required
// 找文件、有哈希就核对，再整体复制到 packs/<id>/，最后写安装标记。
func (s *AppService) ImportPackFolder(id, dir string) (map[string]any, error) {
	root := s.store.Root
	spec := packsFind(root, id)
	if spec == nil {
		return nil, fmt.Errorf("没有这个包：%s", id)
	}
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return nil, errors.New("没有选择文件夹")
	}
	fi, err := os.Stat(dir)
	if err != nil || !fi.IsDir() {
		return nil, errors.New("那个路径不是文件夹")
	}
	if packInstalled(root, id) {
		return nil, errors.New("这个包已经装好了；要换成本地文件夹先删掉再导入")
	}
	packsRT.mu.Lock()
	busy := packsRT.busyID
	packsRT.mu.Unlock()
	if busy != "" {
		return nil, errors.New("正在下载，等它结束再导入")
	}

	found, err := resolvePackRequired(dir, *spec)
	if err != nil {
		return nil, err
	}
	packsRT.mu.Lock()
	packsRT.prog = PackProgress{ID: id, Phase: packPhaseVerify}
	packsRT.mu.Unlock()
	defer func() {
		packsRT.mu.Lock()
		packsRT.prog = PackProgress{ID: id, Phase: packPhaseIdle}
		packsRT.mu.Unlock()
	}()

	// 有固定哈希的文件先核对，避免把改过的文件当成离线包。
	for _, f := range spec.Files {
		if strings.TrimSpace(f.SHA256) == "" {
			continue
		}
		p := found[f.Name]
		if p == "" {
			continue
		}
		if err := verifySHA256(p, f.SHA256); err != nil {
			return nil, fmt.Errorf("%s 和目录里的哈希对不上：%v", filepath.Base(p), err)
		}
	}

	target := filepath.Join(root, "packs", id)
	tmp := filepath.Join(root, "packs", ".import", id)
	_ = os.RemoveAll(tmp)
	if err := copyTree(dir, tmp); err != nil {
		_ = os.RemoveAll(tmp)
		return nil, fmt.Errorf("复制文件夹失败：%v", err)
	}
	_ = os.RemoveAll(target)
	if err := os.Rename(tmp, target); err != nil {
		_ = os.RemoveAll(tmp)
		return nil, fmt.Errorf("安装失败：%v", err)
	}

	m := packManifest{
		ID: id, Version: spec.Version, Kind: spec.Kind,
		At: time.Now().Format("2006-01-02 15:04:05"), Source: "local-folder",
	}
	seen := map[string]bool{}
	for _, f := range spec.Files {
		p := found[f.Name]
		if p == "" {
			continue
		}
		size, sum := fileSizeAndHash(p)
		m.Files = append(m.Files, packManifestFile{Name: f.Name, Bytes: size, SHA256: sum})
		seen[f.Name] = true
		if strings.TrimSpace(f.SHA256) == "" {
			m.Unpinned = append(m.Unpinned, f.Name)
		}
	}
	// 清单里只固定了下载件（引擎 zip）的哈希，解压后的文件（piper.exe 等）没有固定值：
	// 记下它们的实际大小与哈希，至少让用户能在 pack.json 里看到装了什么。
	for _, want := range spec.Required {
		if seen[want] {
			continue
		}
		p := found[want]
		if p == "" {
			continue
		}
		size, sum := fileSizeAndHash(p)
		m.Files = append(m.Files, packManifestFile{Name: want, Bytes: size, SHA256: sum})
		seen[want] = true
		pinned := false
		for _, f := range spec.Files {
			if f.Name == want && strings.TrimSpace(f.SHA256) != "" {
				pinned = true
			}
		}
		if !pinned {
			m.Unpinned = append(m.Unpinned, want)
		}
	}
	// 文件夹导入装的是整棵树，体积按实际占用算，别只算清单里点名的几个文件。
	total := treeBytes(target)
	_ = os.RemoveAll(filepath.Join(root, "packs", ".import"))
	if err := writeFileAtomic(filepath.Join(target, "pack.json"), mustJSON(m), 0o644); err != nil {
		return nil, err
	}
	st := packsRT.loadState(root)
	st.Installed[id] = packInstall{Version: spec.Version, At: m.At, Bytes: total}
	if err := packsRT.saveState(root, st); err != nil {
		return nil, err
	}
	s.NotifyNanny()
	return map[string]any{"ok": true, "id": id, "files": len(m.Files), "bytes": total}, nil
}

// resolvePackRequired 在目录里按名字找 required 文件（不区分大小写、允许在子目录里）。
func resolvePackRequired(dir string, spec PackSpec) (map[string]string, error) {
	found := map[string]string{}
	if len(spec.Required) == 0 {
		return found, nil
	}
	have := map[string]string{}
	_ = filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		have[strings.ToLower(d.Name())] = path
		return nil
	})
	var missing []string
	for _, want := range spec.Required {
		base := strings.ToLower(filepath.Base(want))
		if p, ok := have[base]; ok {
			found[want] = p
			continue
		}
		missing = append(missing, filepath.Base(want))
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("文件夹里缺少：%s", strings.Join(missing, "、"))
	}
	return found, nil
}

func fileSizeAndHash(path string) (int64, string) {
	f, err := os.Open(path)
	if err != nil {
		return 0, ""
	}
	defer f.Close()
	h := sha256.New()
	n, _ := io.Copy(h, f)
	return n, hex.EncodeToString(h.Sum(nil))
}

// treeBytes 数一个目录里所有普通文件的字节数。
func treeBytes(dir string) int64 {
	var total int64
	_ = filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, err := d.Info(); err == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}

// ensurePackSpace 检查数据根所在磁盘的剩余空间：压缩体积 + 解压后体积 + 10%。
func ensurePackSpace(root string, spec PackSpec) error {
	var total int64
	for _, f := range spec.Files {
		total += f.Bytes
	}
	if total <= 0 {
		return nil
	}
	need := total + spec.UnpackedBytes
	need += need / 10
	free, err := diskFreeBytes(root)
	if err != nil || free <= 0 {
		return nil // 查不到就不拦，交给下载失败处理
	}
	if free < need {
		return fmt.Errorf("磁盘空间不够：要 %s，剩 %s", packHumanBytes(need), packHumanBytes(free))
	}
	return nil
}

func runPackInstall(ctx context.Context, root string, spec PackSpec) error {
	tmp := filepath.Join(root, "packs", ".tmp", spec.ID)
	if err := os.MkdirAll(tmp, 0o755); err != nil {
		return err
	}
	target := filepath.Join(root, "packs", spec.ID)
	if err := os.MkdirAll(target, 0o755); err != nil {
		return err
	}

	var baseDone int64
	var unpinned []string
	manifest := packManifest{
		ID: spec.ID, Version: spec.Version, Kind: spec.Kind,
		At: time.Now().Format("2006-01-02 15:04:05"),
	}
	for _, f := range spec.Files {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("已取消")
		}
		rel := filepath.FromSlash(f.Name)
		part := filepath.Join(tmp, rel+".part")
		dest := filepath.Join(tmp, rel)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		used, err := downloadPackFile(ctx, packsRT.http, f.sources(), part, dest, f.Bytes, baseDone)
		if err != nil {
			return err
		}
		if manifest.Source == "" {
			manifest.Source = used
		}
		setPackPhase(packPhaseVerify, f.Name)
		size, sum := fileSizeAndHash(dest)
		if strings.TrimSpace(f.SHA256) == "" {
			// 目录里还没固定哈希（开发版）：跳过校验，但在 pack.json 里记一笔。
			unpinned = append(unpinned, f.Name)
		} else if err := verifySHA256(dest, f.SHA256); err != nil {
			_ = os.Remove(dest)
			return fmt.Errorf("%s 校验失败：%v", f.Name, err)
		}
		manifest.Files = append(manifest.Files, packManifestFile{Name: f.Name, Bytes: size, SHA256: sum})
		if f.Extract {
			setPackPhase(packPhaseExtract, f.Name)
			if err := unzipPack(dest, target); err != nil {
				return fmt.Errorf("%s 解压失败：%v", f.Name, err)
			}
			_ = os.Remove(dest)
		} else {
			dst := filepath.Join(target, rel)
			if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
				return err
			}
			if err := os.Rename(dest, dst); err != nil {
				return err
			}
		}
		baseDone += f.Bytes
	}

	manifest.Unpinned = unpinned
	if err := writeFileAtomic(filepath.Join(target, "pack.json"), mustJSON(manifest), 0o644); err != nil {
		return err
	}
	_ = os.RemoveAll(tmp)

	st := packsRT.loadState(root)
	var total int64
	for _, f := range spec.Files {
		total += f.Bytes
	}
	st.Installed[spec.ID] = packInstall{Version: spec.Version, At: time.Now().Format("2006-01-02 15:04:05"), Bytes: total}
	return packsRT.saveState(root, st)
}

func setPackPhase(phase, note string) {
	packsRT.mu.Lock()
	defer packsRT.mu.Unlock()
	packsRT.prog.Phase = phase
	if note != "" {
		packsRT.prog.Err = ""
	}
}

// downloadPackFile 按候选地址依次尝试，返回最后成功的地址；全部失败时返回最后一个错误。
func downloadPackFile(ctx context.Context, c *http.Client, urls []string, part, dest string, want int64, baseDone int64) (string, error) {
	if len(urls) == 0 {
		return "", fmt.Errorf("没有可用的下载地址")
	}
	var lastErr error
	for i, u := range urls {
		if err := ctx.Err(); err != nil {
			return "", fmt.Errorf("已取消")
		}
		err := downloadPackFileOnce(ctx, c, u, part, dest, want, baseDone)
		if err == nil {
			return u, nil
		}
		lastErr = fmt.Errorf("第 %d 个地址失败：%w", i+1, err)
		if ctx.Err() != nil {
			return "", fmt.Errorf("已取消")
		}
	}
	return "", lastErr
}

// downloadPackFileOnce 支持断点续传：先看 .part 大小，再发 Range 请求；服务器不支持就从头下。
func downloadPackFileOnce(ctx context.Context, c *http.Client, url, part, dest string, want int64, baseDone int64) error {
	var have int64
	if fi, err := os.Stat(part); err == nil {
		have = fi.Size()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	if have > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", have))
	}
	resp, err := c.Do(req)
	if err != nil {
		return fmt.Errorf("下载失败：%w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		return fmt.Errorf("下载失败：HTTP %d", resp.StatusCode)
	}
	flags := os.O_CREATE | os.O_WRONLY
	if resp.StatusCode == http.StatusPartialContent && have > 0 {
		flags |= os.O_APPEND
	} else {
		have = 0
		flags |= os.O_TRUNC
	}
	f, err := os.OpenFile(part, flags, 0o644)
	if err != nil {
		return err
	}
	closed := false
	defer func() {
		if !closed {
			_ = f.Close()
		}
	}()

	var lastReport = time.Now()
	var lastBytes int64
	buf := make([]byte, 256<<10)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				return werr
			}
			have += int64(n)
			if time.Since(lastReport) >= packProgressEvery {
				sp := int64(float64(have-lastBytes) / time.Since(lastReport).Seconds())
				lastBytes, lastReport = have, time.Now()
				packsRT.mu.Lock()
				packsRT.prog.Done = baseDone + have
				packsRT.prog.Speed = sp
				packsRT.mu.Unlock()
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			if ctx.Err() != nil {
				return fmt.Errorf("已取消")
			}
			return fmt.Errorf("下载中断：%w", rerr)
		}
	}
	// Windows 上重命名前必须先关闭文件句柄，否则会静默失败。
	if cerr := f.Close(); cerr != nil {
		return cerr
	}
	closed = true
	// 已知大小时多下/少下都算坏文件，宁可失败让用户重试。
	if want > 0 {
		if fi, err := os.Stat(part); err == nil && fi.Size() != want {
			_ = os.Remove(part)
			return fmt.Errorf("文件大小不对（期望 %d，实际 %d）", want, fi.Size())
		}
	}
	return os.Rename(part, dest)
}

func verifySHA256(path, want string) error {
	want = strings.ToLower(strings.TrimSpace(want))
	if want == "" {
		return errors.New("目录里没写哈希")
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	got := hex.EncodeToString(h.Sum(nil))
	if got != want {
		return fmt.Errorf("哈希不一致（期望 %s，实际 %s）", shortHash(want), shortHash(got))
	}
	return nil
}

func shortHash(s string) string {
	if len(s) > 12 {
		return s[:12] + "…"
	}
	return s
}

// unzipPack 解压到 dst，逐条拒绝越界路径。
func unzipPack(src, dst string) error {
	zr, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer zr.Close()
	var total int64
	for _, f := range zr.File {
		name := filepath.Clean(filepath.FromSlash(f.Name))
		if strings.HasPrefix(name, "..") || filepath.IsAbs(name) || strings.Contains(name, ".."+string(os.PathSeparator)) {
			return fmt.Errorf("压缩包里有越界路径：%s", f.Name)
		}
		out := filepath.Join(dst, name)
		if !strings.HasPrefix(out, filepath.Clean(dst)+string(os.PathSeparator)) && filepath.Clean(out) != filepath.Clean(dst) {
			return fmt.Errorf("压缩包里有越界路径：%s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(out, 0o755); err != nil {
				return err
			}
			continue
		}
		if f.UncompressedSize64 > uint64(packMaxFileBytes) {
			return fmt.Errorf("文件太大：%s", f.Name)
		}
		total += int64(f.UncompressedSize64)
		if total > packMaxTotalBytes {
			return errors.New("解压总量超过上限")
		}
		if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		w, err := os.OpenFile(out, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
		if err != nil {
			rc.Close()
			return err
		}
		_, err = io.Copy(w, io.LimitReader(rc, packMaxFileBytes))
		rc.Close()
		w.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

// findPackFile 在包目录里按文件名找第一个匹配（引擎/模型用）。
func findPackFile(root, packID, name string) string {
	base := filepath.Join(root, "packs", packID)
	var found string
	_ = filepath.WalkDir(base, func(path string, d os.DirEntry, err error) error {
		if err != nil || found != "" {
			return nil
		}
		if !d.IsDir() && strings.EqualFold(d.Name(), name) {
			found = path
			return filepath.SkipAll
		}
		return nil
	})
	return found
}

func mustJSON(v any) []byte {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return []byte("{}")
	}
	return append(b, '\n')
}

// packHumanBytes 给界面用的短格式。
func packHumanBytes(n int64) string {
	if n <= 0 {
		return "0 B"
	}
	units := []string{"B", "KB", "MB", "GB"}
	f := float64(n)
	i := 0
	for f >= 1024 && i < len(units)-1 {
		f /= 1024
		i++
	}
	if i == 0 {
		return fmt.Sprintf("%d B", n)
	}
	return fmt.Sprintf("%.1f %s", f, units[i])
}
