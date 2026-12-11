package main

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Live2D 立绘：模型包由用户自备，启动器只负责存放、校验与只读地把它喂给 WebView。
// 这一层刻意不碰渲染：M1 只回答「装了什么、文件在哪、能不能读」。
const (
	live2DMaxZipBytes   = 200 << 20 // 压缩包本体
	live2DMaxTotalBytes = 400 << 20 // 解压总量
	live2DMaxFileBytes  = 200 << 20 // 单个文件
	live2DMaxEntries    = 5000
	live2DMaxRatio      = 200 // 压缩比（解压后 / 压缩后），防 zip 炸弹
	live2DMetaFile      = "meta.json"
	live2DConfigFile    = "config.json"
	// 背景视频上限：只做「拷进来」，不转码，超过就报错不落盘。
	maxBgVideoBytes = 50 << 20
)

var live2DSlugPattern = regexp.MustCompile(`^[a-z0-9-]{1,64}$`)

// Live2DModelInfo 是给前端看的只读快照。字段少而稳定，前端不解析模型文件。
type Live2DModelInfo struct {
	Installed   bool     `json:"installed"`
	Slug        string   `json:"slug"`
	Bytes       int64    `json:"bytes"`
	Model3      string   `json:"model3"`
	Textures    int      `json:"textures"`
	Motions     int      `json:"motions"`
	Expressions int      `json:"expressions"`
	LipSync     []string `json:"lipSync"`
	Source      string   `json:"source"`
	InstalledAt string   `json:"installedAt"`
	Warning     string   `json:"warning"`
	// Preview 是相对 model/ 的第一张贴图，M1 用它做静态预览（不接渲染）。
	Preview string `json:"preview"`
}

// Live2DConfig 存在 live2d/<slug>/config.json，不进 agents.json：
// 选择器每 1.4 秒轮询 Store.load，把立绘字段塞进智能体索引会让它反复整表重写。
type Live2DConfig struct {
	Scale       float64 `json:"scale"`
	OffsetY     int     `json:"offsetY"`
	LipSync     bool    `json:"lipSync"`
	Expressions bool    `json:"expressions"`
}

func defaultLive2DConfig() Live2DConfig {
	return Live2DConfig{Scale: 1, OffsetY: 0, LipSync: true, Expressions: true}
}

type live2DMeta struct {
	InstalledAt string   `json:"installedAt"`
	Source      string   `json:"source"`
	Bytes       int64    `json:"bytes"`
	Model3      string   `json:"model3"`
	Textures    int      `json:"textures"`
	Motions     int      `json:"motions"`
	Expressions int      `json:"expressions"`
	LipSync     []string `json:"lipSync"`
	Warning     string   `json:"warning"`
	// Preview 是第一张真实存在的贴图（相对 model/），供页面静态预览。
	Preview string `json:"preview"`
	// Model3Name 只在安装过程中用：model3.json 装好后的文件名（目录已拍平）。
	Model3Name string `json:"-"`
}

// model3.json 里我们真正会用的部分；其余字段原样留在磁盘上，不做重写。
type live2DModel3 struct {
	Version        int `json:"Version"`
	FileReferences struct {
		Moc         string                       `json:"Moc"`
		Textures    []string                     `json:"Textures"`
		Physics     string                       `json:"Physics"`
		Pose        string                       `json:"Pose"`
		Motions     map[string][]json.RawMessage `json:"Motions"`
		Expressions []struct {
			Name string `json:"Name"`
			File string `json:"File"`
		} `json:"Expressions"`
	} `json:"FileReferences"`
	Groups []struct {
		Target string   `json:"Target"`
		Name   string   `json:"Name"`
		Ids    []string `json:"Ids"`
	} `json:"Groups"`
}

func (s *Store) live2DRoot(slug string) string {
	return filepath.Join(s.Root, "live2d", slug)
}

func (s *Store) live2DModelDir(slug string) string {
	return filepath.Join(s.live2DRoot(slug), "model")
}

// resolveLive2DSlug 允许前端不传 slug（单智能体面板），统一校验成真实存在的 slug。
func (s *AppService) resolveLive2DSlug(slug string) (string, error) {
	slug = strings.TrimSpace(slug)
	if slug == "" {
		slug = s.slug
	}
	if slug == "" {
		return "", errors.New("没有指定智能体")
	}
	if !live2DSlugPattern.MatchString(slug) {
		return "", fmt.Errorf("智能体标识不合法：%q", slug)
	}
	if _, err := s.store.Get(slug); err != nil {
		return "", err
	}
	return slug, nil
}

// Live2DStatus 读取磁盘上的安装状态。没装不是错误，返回 Installed=false。
func (s *AppService) Live2DStatus(slug string) (Live2DModelInfo, error) {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return Live2DModelInfo{}, err
	}
	info := Live2DModelInfo{Slug: slug, Installed: false}
	meta, err := readLive2DMeta(s.store.live2DRoot(slug))
	if err != nil {
		return info, nil // 没有 meta 就是没装；半损坏也按没装处理，页面会显示空态
	}
	if _, err := os.Stat(filepath.Join(s.store.live2DModelDir(slug), filepath.FromSlash(strings.TrimPrefix(meta.Model3, "model/")))); err != nil {
		return info, nil
	}
	info.Installed = true
	info.Bytes = meta.Bytes
	info.Model3 = meta.Model3
	info.Textures = meta.Textures
	info.Motions = meta.Motions
	info.Expressions = meta.Expressions
	info.LipSync = meta.LipSync
	info.Source = meta.Source
	info.InstalledAt = meta.InstalledAt
	info.Warning = meta.Warning
	info.Preview = meta.Preview
	return info, nil
}

// PickLive2DZip 只负责弹框选包，不安装。
// 把「选择」和「解压」拆成两步，界面才能在两个阶段给不同文案；取消返回空路径。
func (s *AppService) PickLive2DZip(slug string) (string, error) {
	if s.pickZip == nil {
		return "", errors.New("当前窗口不能导入立绘")
	}
	if _, err := s.resolveLive2DSlug(slug); err != nil {
		return "", err
	}
	path, err := s.pickZip()
	if err != nil {
		if isDialogCancel(err) {
			return "", nil
		}
		return "", err
	}
	return strings.TrimSpace(path), nil
}

// isDialogCancel 把 Wails 文件框的取消错误归成「用户取消」。
func isDialogCancel(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "cancel") || strings.Contains(msg, "关闭") || strings.Contains(msg, "取消")
}

// ImportLive2DFile 从 zip 安装。步骤：解压到临时目录 → 找 model3 → 校验 →
// 原子替换 → 写 meta；任一步失败都删临时目录，旧模型保持不动。
func (s *AppService) ImportLive2DFile(slug, zipPath string) (Live2DModelInfo, error) {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return Live2DModelInfo{}, err
	}
	fi, err := os.Stat(zipPath)
	if err != nil {
		return Live2DModelInfo{}, fmt.Errorf("读不到这个文件：%w", err)
	}
	if fi.Size() > live2DMaxZipBytes {
		return Live2DModelInfo{}, fmt.Errorf("压缩包太大（%s），上限 200 MB", humanBytes(fi.Size()))
	}
	root := s.store.live2DRoot(slug)
	if err := os.MkdirAll(root, 0o755); err != nil {
		return Live2DModelInfo{}, err
	}
	cleanLive2DLeftovers(root)
	tmp := filepath.Join(root, fmt.Sprintf(".import-%d", time.Now().UnixNano()))
	defer os.RemoveAll(tmp)
	if err := unzipLive2D(zipPath, tmp); err != nil {
		return Live2DModelInfo{}, err
	}

	rel, err := findLive2DModel3(tmp)
	if err != nil {
		return Live2DModelInfo{}, err
	}
	srcDir := filepath.Join(tmp, rel)
	if rel == "." {
		srcDir = tmp
	}
	meta, err := inspectLive2DModel(srcDir, filepath.Base(zipPath))
	if err != nil {
		return Live2DModelInfo{}, err
	}

	// 原子替换：旧 model 先挪开，新的挪进来，最后再删旧的。
	modelDir := s.store.live2DModelDir(slug)
	var oldDir string
	if _, err := os.Stat(modelDir); err == nil {
		oldDir = modelDir + fmt.Sprintf(".old-%d", time.Now().UnixNano())
		if err := os.Rename(modelDir, oldDir); err != nil {
			return Live2DModelInfo{}, fmt.Errorf("旧立绘收不起来：%w", err)
		}
	}
	if rel == "." {
		err = os.MkdirAll(modelDir, 0o755)
		if err == nil {
			err = moveChildren(tmp, modelDir)
		}
	} else {
		err = os.Rename(srcDir, modelDir)
	}
	if err != nil {
		if oldDir != "" {
			_ = os.Rename(oldDir, modelDir)
		}
		return Live2DModelInfo{}, fmt.Errorf("安装失败：%w", err)
	}
	if oldDir != "" {
		_ = os.RemoveAll(oldDir)
	}
	// 无论 model3 原来在哪一层，装好后都拍平到 model/ 根下。
	meta.Bytes = dirSize(modelDir)
	meta.Model3 = "model/" + meta.Model3Name
	if err := writeLive2DMeta(root, meta); err != nil {
		return Live2DModelInfo{}, err
	}
	return s.Live2DStatus(slug)
}

// RemoveLive2D 删掉整个 live2d/<slug>，回到空态。
func (s *AppService) RemoveLive2D(slug string) (Live2DModelInfo, error) {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return Live2DModelInfo{}, err
	}
	if err := os.RemoveAll(s.store.live2DRoot(slug)); err != nil {
		return Live2DModelInfo{}, fmt.Errorf("删除失败：%w", err)
	}
	return s.Live2DStatus(slug)
}

func (s *AppService) SaveLive2DConfig(slug string, cfg Live2DConfig) (Live2DConfig, error) {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return Live2DConfig{}, err
	}
	if cfg.Scale < 0.3 || cfg.Scale > 3 {
		return Live2DConfig{}, errors.New("缩放要在 0.3 到 3.0 之间")
	}
	if cfg.OffsetY < -400 || cfg.OffsetY > 400 {
		return Live2DConfig{}, errors.New("上下偏移要在 -400 到 400 之间")
	}
	root := s.store.live2DRoot(slug)
	if err := os.MkdirAll(root, 0o755); err != nil {
		return Live2DConfig{}, err
	}
	b, _ := json.MarshalIndent(cfg, "", "  ")
	if err := writeFileAtomic(filepath.Join(root, live2DConfigFile), b, 0o644); err != nil {
		return Live2DConfig{}, err
	}
	return cfg, nil
}

func (s *AppService) OpenLive2DFolder(slug string) error {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return err
	}
	dir := s.store.live2DRoot(slug)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return exec.Command("explorer.exe", dir).Start()
}

// ---- 内部：解析与存储 ----

func readLive2DMeta(root string) (live2DMeta, error) {
	var m live2DMeta
	b, err := os.ReadFile(filepath.Join(root, live2DMetaFile))
	if err != nil {
		return m, err
	}
	// 手工编辑过的 meta.json 可能带 UTF-8 BOM，先去掉再解析。
	if len(b) >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF {
		b = b[3:]
	}
	if err := json.Unmarshal(b, &m); err != nil {
		return m, err
	}
	return m, nil
}

func writeLive2DMeta(root string, m live2DMeta) error {
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(root, live2DMetaFile), append(b, '\n'), 0o644)
}

// unzipLive2D 解压并逐条设限。名字可能是 GBK（Windows 自带压缩常见），
// 用 decodeArchiveName 兜一层，解不出来就保留原名。
func unzipLive2D(src, dst string) error {
	zr, err := zip.OpenReader(src)
	if err != nil {
		return errors.New("这不是有效的 zip 文件")
	}
	defer zr.Close()
	if len(zr.File) > live2DMaxEntries {
		return fmt.Errorf("压缩包内文件太多（%d 个）", len(zr.File))
	}
	var total int64
	for _, f := range zr.File {
		name := decodeArchiveName(f.Name)
		name = strings.ReplaceAll(name, "\\", "/")
		if strings.HasPrefix(name, "__MACOSX/") || strings.HasSuffix(name, "/.DS_Store") || strings.HasPrefix(filepath.Base(name), "._") {
			continue
		}
		clean := filepath.Clean(filepath.FromSlash(name))
		if clean == "." || filepath.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, ".."+string(os.PathSeparator)) {
			return fmt.Errorf("压缩包里有越界路径：%s", name)
		}
		if f.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("压缩包里有符号链接：%s", name)
		}
		out := filepath.Join(dst, clean)
		if !insideDir(dst, out) {
			return fmt.Errorf("压缩包里有越界路径：%s", name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(out, 0o755); err != nil {
				return err
			}
			continue
		}
		if f.UncompressedSize64 > live2DMaxFileBytes {
			return fmt.Errorf("单个文件太大：%s", name)
		}
		if f.UncompressedSize64 > 1<<20 && f.CompressedSize64 > 0 {
			if f.UncompressedSize64/f.CompressedSize64 > live2DMaxRatio {
				return fmt.Errorf("压缩比异常，拒绝解压：%s", name)
			}
		}
		total += int64(f.UncompressedSize64)
		if total > live2DMaxTotalBytes {
			return errors.New("解压后总量超过 400 MB")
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
		_, copyErr := io.Copy(w, io.LimitReader(rc, live2DMaxFileBytes+1))
		rc.Close()
		closeErr := w.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}

// findLive2DModel3 找 *.model3.json，取最浅的一层；同一层多于一个就报错让用户重打包。
func findLive2DModel3(dir string) (string, error) {
	var found []string
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, relErr := filepath.Rel(dir, path)
		if relErr != nil {
			return nil
		}
		if d.IsDir() {
			if rel != "." && strings.Count(rel, string(os.PathSeparator)) >= 4 {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasSuffix(strings.ToLower(d.Name()), ".model3.json") {
			found = append(found, rel)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	if len(found) == 0 {
		return "", errors.New("压缩包里没有 .model3.json：可能是 Cubism 2 模型，或者多套了一层文件夹")
	}
	shallowest := found[0]
	for _, p := range found[1:] {
		if strings.Count(p, string(os.PathSeparator)) < strings.Count(shallowest, string(os.PathSeparator)) {
			shallowest = p
		}
	}
	var atSame int
	for _, p := range found {
		if strings.Count(p, string(os.PathSeparator)) == strings.Count(shallowest, string(os.PathSeparator)) {
			atSame++
		}
	}
	if atSame > 1 {
		var names []string
		for _, p := range found {
			if strings.Count(p, string(os.PathSeparator)) == strings.Count(shallowest, string(os.PathSeparator)) {
				names = append(names, filepath.Base(p))
			}
		}
		return "", fmt.Errorf("压缩包里有多个模型（%s），请只保留一个再导入", strings.Join(names, "、"))
	}
	rel, err := filepath.Rel(dir, filepath.Dir(filepath.Join(dir, shallowest)))
	if err != nil {
		return "", err
	}
	return rel, nil
}

// inspectLive2DModel 读 model3.json，确认 moc 存在，统计纹理/动作/表情与 LipSync 参数。
func inspectLive2DModel(srcDir, source string) (live2DMeta, error) {
	var model live2DModel3
	meta := live2DMeta{Source: source, InstalledAt: time.Now().Format(time.RFC3339)}
	entries, err := os.ReadDir(srcDir)
	if err != nil {
		return meta, err
	}
	var model3Path string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".model3.json") {
			model3Path = filepath.Join(srcDir, e.Name())
			break
		}
	}
	if model3Path == "" {
		return meta, errors.New("模型目录里没有 .model3.json")
	}
	meta.Model3Name = filepath.Base(model3Path)
	b, err := os.ReadFile(model3Path)
	if err != nil {
		return meta, err
	}
	if err := json.Unmarshal(b, &model); err != nil {
		return meta, fmt.Errorf("model3.json 解析失败：%w", err)
	}
	if strings.TrimSpace(model.FileReferences.Moc) == "" {
		return meta, errors.New("model3.json 里没有 FileReferences.Moc")
	}
	mocPath := filepath.Join(srcDir, filepath.FromSlash(model.FileReferences.Moc))
	if _, err := os.Stat(mocPath); err != nil {
		return meta, fmt.Errorf("模型缺少 moc3 文件：%s", model.FileReferences.Moc)
	}
	var missing []string
	for _, tex := range model.FileReferences.Textures {
		if _, err := os.Stat(filepath.Join(srcDir, filepath.FromSlash(tex))); err != nil {
			missing = append(missing, filepath.Base(tex))
		} else if meta.Preview == "" {
			meta.Preview = filepath.ToSlash(tex)
		}
	}
	meta.Textures = len(model.FileReferences.Textures)
	meta.Expressions = len(model.FileReferences.Expressions)
	for _, ms := range model.FileReferences.Motions {
		meta.Motions += len(ms)
	}
	for _, g := range model.Groups {
		// Cubism 3/4 的写法是 Target=Parameter、Name=LipSync；按 Name 认。
		if strings.EqualFold(g.Name, "LipSync") {
			meta.LipSync = append(meta.LipSync, g.Ids...)
		}
	}
	if len(missing) > 0 {
		meta.Warning = fmt.Sprintf("有 %d 张贴图缺失：%s", len(missing), strings.Join(missing, "、"))
	}
	if len(meta.LipSync) == 0 {
		meta.LipSync = []string{"ParamMouthOpenY"}
		if meta.Warning == "" {
			meta.Warning = "模型没有声明 LipSync 参数，按 ParamMouthOpenY 处理"
		} else {
			meta.Warning += "；模型没有声明 LipSync 参数"
		}
	}
	return meta, nil
}

func moveChildren(from, to string) error {
	entries, err := os.ReadDir(from)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if err := os.Rename(filepath.Join(from, e.Name()), filepath.Join(to, e.Name())); err != nil {
			return err
		}
	}
	return nil
}

func insideDir(base, target string) bool {
	base = filepath.Clean(base) + string(os.PathSeparator)
	return strings.HasPrefix(filepath.Clean(target)+string(os.PathSeparator), base)
}

// cleanLive2DLeftovers 清掉中断的导入/替换留下的临时目录，避免反复替换后越堆越多。
// 清理失败不阻断安装：这些目录不在 model/ 里，前端与文件服务都看不到。
func cleanLive2DLeftovers(root string) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasPrefix(name, ".import-") || strings.HasPrefix(name, "model.old-") {
			_ = os.RemoveAll(filepath.Join(root, name))
		}
	}
}

func dirSize(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if fi, err := d.Info(); err == nil {
			total += fi.Size()
		}
		return nil
	})
	return total
}

func humanBytes(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.0f KB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

// serveLive2DFiles 只读地暴露 <root>/live2d/<slug>/model/** 给 WebView。
// 走 ServeFile 而不是 ReadFile：大模型有几十 MB，不能整个读进内存。
// PickLive2DBackground 让用户选一张背景图或一段 mp4，复制到 live2d/<slug>/bg/bg.<ext>，返回文件名。
// 背景按智能体存（不是按模型），换模型不丢。视频限 50 MB，只存文件、不转码。
func (s *AppService) PickLive2DBackground(slug string) (string, error) {
	if s.pickImage == nil {
		return "", errors.New("当前窗口不能选择背景")
	}
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return "", err
	}
	path, err := s.pickImage()
	if err != nil {
		if isDialogCancel(err) {
			return "", nil
		}
		return "", err
	}
	path = strings.TrimSpace(path)
	if path == "" {
		return "", nil
	}
	ext := strings.ToLower(filepath.Ext(path))
	isVideo := ext == ".mp4"
	switch ext {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".mp4":
	default:
		return "", fmt.Errorf("不支持的背景格式：%s（只收图片或 mp4）", ext)
	}
	if isVideo {
		if st, statErr := os.Stat(path); statErr == nil && st.Size() > maxBgVideoBytes {
			return "", fmt.Errorf("视频太大：%.1f MB（上限 50 MB）", float64(st.Size())/(1<<20))
		}
	}
	src, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer src.Close()
	dir := filepath.Join(s.store.Root, "live2d", target, "bg")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	// 换图就是换文件：清掉旧 bg.*
	if entries, err := os.ReadDir(dir); err == nil {
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), "bg.") {
				_ = os.Remove(filepath.Join(dir, e.Name()))
			}
		}
	}
	name := "bg" + ext
	dst, err := os.Create(filepath.Join(dir, name))
	if err != nil {
		return "", err
	}
	defer dst.Close()
	if _, err := io.Copy(dst, src); err != nil {
		return "", err
	}
	return name, nil
}

func serveLive2DFiles(root string) http.HandlerFunc {
	base := filepath.Join(root, "live2d")
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		rest := strings.TrimPrefix(r.URL.Path, "/live2d/")
		parts := strings.SplitN(rest, "/", 2)
		if len(parts) != 2 || !live2DSlugPattern.MatchString(parts[0]) {
			http.NotFound(w, r)
			return
		}
		// model/ 是模型文件，bg/ 是智能体的背景图层（按智能体存，与模型无关）。
		var sub string
		switch {
		case strings.HasPrefix(parts[1], "model/"):
			sub = "model"
		case strings.HasPrefix(parts[1], "bg/"):
			sub = "bg"
		default:
			http.NotFound(w, r)
			return
		}
		rel := strings.TrimPrefix(parts[1], sub+"/")
		clean := filepath.Clean(filepath.FromSlash(rel))
		if clean == "." || filepath.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, ".."+string(os.PathSeparator)) {
			http.NotFound(w, r)
			return
		}
		modelDir := filepath.Join(base, parts[0], sub)
		full := filepath.Join(modelDir, clean)
		if !insideDir(modelDir, full) {
			http.NotFound(w, r)
			return
		}
		fi, err := os.Stat(full)
		if err != nil || fi.IsDir() {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=600")
		http.ServeFile(w, r, full)
	}
}
