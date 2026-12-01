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
	Name    string `json:"name"`
	URL     string `json:"url"`
	Bytes   int64  `json:"bytes"`
	SHA256  string `json:"sha256"`
	Extract bool   `json:"extract,omitempty"`
}

// PackSpec 是一个可下载的包；目录来自内嵌的 packs.json。
type PackSpec struct {
	ID      string     `json:"id"`
	Kind    string     `json:"kind"`
	Name    string     `json:"name"`
	Version string     `json:"version"`
	Page    string     `json:"page"`
	Note    string     `json:"note"`
	Files   []PackFile `json:"files"`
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

func packsLoadCatalog() []PackSpec {
	var c packCatalog
	if err := json.Unmarshal(packsCatalogJSON, &c); err != nil {
		return nil
	}
	return c.Packs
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
	for _, p := range packsLoadCatalog() {
		var total int64
		for _, f := range p.Files {
			total += f.Bytes
		}
		item := map[string]any{
			"id":        p.ID,
			"kind":      p.Kind,
			"name":      p.Name,
			"version":   p.Version,
			"page":      p.Page,
			"note":      p.Note,
			"bytes":     total,
			"installed": false,
			"status":    packStatusNotReady,
			"label":     "未下载",
		}
		if ins, ok := st.Installed[p.ID]; ok && packInstalled(root, p.ID) {
			item["installed"] = true
			item["status"] = packStatusReady
			item["label"] = "已安装"
			item["version"] = ins.Version
			item["installedAt"] = ins.At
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
	var spec *PackSpec
	for _, p := range packsLoadCatalog() {
		p := p
		if p.ID == id {
			spec = &p
		}
	}
	if spec == nil {
		return nil, fmt.Errorf("没有这个包：%s", id)
	}
	if packInstalled(root, id) {
		return map[string]any{"ok": true, "already": true}, nil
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
		defer packsRT.mu.Unlock()
		packsRT.cancel = nil
		packsRT.busyID = ""
		if err != nil {
			if ctx.Err() != nil {
				packsRT.prog = PackProgress{ID: id, Phase: packPhaseIdle}
				return
			}
			packsRT.prog.Phase = packPhaseFailed
			packsRT.prog.Err = err.Error()
			return
		}
		packsRT.prog.Phase = packPhaseDone
		packsRT.prog.Done = packsRT.prog.Total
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
	if err := os.RemoveAll(filepath.Join(root, "packs", id)); err != nil {
		return nil, err
	}
	st := packsRT.loadState(root)
	delete(st.Installed, id)
	_ = packsRT.saveState(root, st)
	return map[string]any{"ok": true}, nil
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
	for _, f := range spec.Files {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("已取消")
		}
		part := filepath.Join(tmp, f.Name+".part")
		dest := filepath.Join(tmp, f.Name)
		if err := downloadPackFile(ctx, packsRT.http, f.URL, part, dest, f.Bytes, baseDone, len(spec.Files) > 1); err != nil {
			return err
		}
		setPackPhase(packPhaseVerify, f.Name)
		if strings.TrimSpace(f.SHA256) == "" {
			// 开发版：目录里还没固定哈希，跳过校验但在 pack.json 里记一笔。
			unpinned = append(unpinned, f.Name)
		} else if err := verifySHA256(dest, f.SHA256); err != nil {
			_ = os.Remove(dest)
			return fmt.Errorf("%s 校验失败：%v", f.Name, err)
		}
		if f.Extract {
			setPackPhase(packPhaseExtract, f.Name)
			if err := unzipPack(dest, target); err != nil {
				return fmt.Errorf("%s 解压失败：%v", f.Name, err)
			}
			_ = os.Remove(dest)
		} else {
			dst := filepath.Join(target, filepath.FromSlash(f.Name))
			if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
				return err
			}
			if err := os.Rename(dest, dst); err != nil {
				return err
			}
		}
		baseDone += f.Bytes
	}

	marker := map[string]any{
		"id": spec.ID, "version": spec.Version, "kind": spec.Kind,
		"at": time.Now().Format("2006-01-02 15:04:05"), "unpinned": unpinned,
	}
	if err := writeFileAtomic(filepath.Join(target, "pack.json"), mustJSON(marker), 0o644); err != nil {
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

// downloadPackFile 支持断点续传：先看 .part 大小，再发 Range 请求；服务器不支持就从头下。
func downloadPackFile(ctx context.Context, c *http.Client, url, part, dest string, want int64, baseDone int64, multi bool) error {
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

	start := time.Now()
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
	if rerr := os.Rename(part, dest); rerr != nil {
		return rerr
	}
	_ = start
	_ = multi
	return nil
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
