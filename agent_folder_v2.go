package main

// 文件夹 v2（Phase 1）：程序内本地文件管理后端。
//
// 与旧 agent_folder.go 的关系：
//   - 旧 API（FolderList/Create/Delete/Open/Reveal/Import）保持原样，只作兼容；
//   - 新页面只用本文件的 FolderV2* API：按相对路径浏览任意层级、新建、上传到当前
//     目录、重命名、移动、删除进回收站、搜索、预览、回收站列出/还原/清空。
//
// 目录边界：唯一根是 <agent>/files/。所有入参都是相对该根的 "/" 路径（"" = 根）。
// 不接受绝对路径、盘符、`..`、反斜杠、NUL 或任何非法段；不跟随符号链接/重解析点；
// 已存在路径再用 EvalSymlinks 复核一次仍在根内。
//
// 回收站放在 <agent>/entity/state/folder/trash/<id>/（item + meta.json），
// 不物理删除用户文件；只有用户显式“清空回收站”才 RemoveAll。

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	folderV2MaxImagePreviewBytes = int64(32 << 20) // 32 MB
	folderV2MaxImagePixels       = 24_000_000      // 2400 万像素，防解码炸弹
	folderV2ImagePreviewMaxSide  = 1280
	folderV2MaxTextPreviewBytes  = 256 << 10 // 256 KB
	folderV2MaxTextPreviewRunes  = 12000
	folderV2SearchMaxResults     = 200
	folderV2SearchMaxDepth       = 20
)

// 固定分类：显示与保护都以这里为准（后续文档/模组声明目录不在此列）。
var folderV2FixedDirs = []string{"收件箱", "图片", "视频", "音乐", "文档", "压缩包", "安装包", "其他"}

var (
	folderV2ImageExts     = folderV2ExtSet("png jpg jpeg jfif webp gif bmp tif tiff ico svg heic heif avif")
	folderV2AudioExts     = folderV2ExtSet("mp3 wav flac m4a aac ogg oga opus wma ape mid midi amr")
	folderV2ArchiveExts   = folderV2ExtSet("zip rar 7z tar gz tgz bz2 xz zst iso cab")
	folderV2InstallerExts = folderV2ExtSet("exe msi msix appx apk dmg pkg deb rpm appimage")
	folderV2EbookExts     = folderV2ExtSet("epub mobi azw3")
	// 能真正生成内嵌预览图的图片格式（与预览能力一致，不用更宽的分类集合）。
	folderV2PreviewImageExts = folderV2ExtSet("png jpg jpeg gif bmp webp")
)

func folderV2ExtSet(list string) map[string]bool {
	out := map[string]bool{}
	for _, e := range strings.Fields(list) {
		out[strings.ToLower(e)] = true
	}
	return out
}

// FolderV2Entry 是列表/搜索结果里的一行。
type FolderV2Entry struct {
	Name       string `json:"name"`
	Path       string `json:"path"` // 相对 files/ 根，"/" 分隔；根下即 "文档/2026/x.txt"
	Dir        bool   `json:"dir"`
	Size       int64  `json:"size"`
	UpdatedAt  string `json:"updatedAt"`
	Kind       string `json:"kind"` // folder/image/video/audio/archive/installer/document/other
	ChildCount int    `json:"childCount,omitempty"`
}

// FolderV2Listing 是一次目录浏览的结果。
type FolderV2Listing struct {
	Path       string          `json:"path"`
	Entries    []FolderV2Entry `json:"entries"`
	TrashCount int             `json:"trashCount"`
}

// FolderV2ImportResult 是上传/导入的结果：逐项成功/被拒，不因一个文件失败整批作废。
type FolderV2ImportResult struct {
	Added    []FolderV2Entry  `json:"added"`
	Rejected []FolderV2Reject `json:"rejected"`
}

type FolderV2Reject struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
}

type FolderV2SearchResult struct {
	Hits      []FolderV2Entry `json:"hits"`
	Truncated bool            `json:"truncated"`
}

// FolderV2TrashEntry 是回收站里的一项（也作为 meta.json 的落盘结构）。
type FolderV2TrashEntry struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	OriginalPath string `json:"originalPath"`
	IsDir        bool   `json:"isDir"`
	Size         int64  `json:"size"`
	FileCount    int    `json:"fileCount"`
	DeletedAt    string `json:"deletedAt"`
}

// FolderV2Preview 是文件预览：Mode=image（DataURL）| text（Text）| none（仅信息+Note）。
type FolderV2Preview struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	UpdatedAt string `json:"updatedAt"`
	Mode      string `json:"mode"`
	DataURL   string `json:"dataUrl,omitempty"`
	Text      string `json:"text,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
	Note      string `json:"note,omitempty"`
}

// 文件变更串行化：上传/新建/重命名/移动/删除/还原/清空互斥，避免同名/半成品竞争。
var folderV2OpMu sync.Mutex

// ---------------------------------------------------------------------------
// 路径与名称
// ---------------------------------------------------------------------------

func folderV2FixedIndex(name string) int {
	for i, n := range folderV2FixedDirs {
		if n == name {
			return i
		}
	}
	return -1
}

func folderV2IsFixed(name string) bool { return folderV2FixedIndex(name) >= 0 }

// folderV2BadSegment 校验路径里已有的单段：拒绝空、.、..、控制字符、Windows 非法字符。
func folderV2BadSegment(seg string) bool {
	if seg == "" || seg == "." || seg == ".." || len([]rune(seg)) > 255 {
		return true
	}
	for _, r := range seg {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(`<>:"/\|?*`, r) {
			return true
		}
	}
	return false
}

// folderV2CleanRel 把调用方传来的相对路径规范成 "/" 分隔；"" 与 "." 表示根。
// 拒绝绝对路径、盘符、反斜杠、空段、.、.. 与非法段；不 TrimSpace（保留合法的前导空格名）。
func folderV2CleanRel(rel string) (string, error) {
	if rel == "" || rel == "." {
		return "", nil
	}
	if strings.HasPrefix(rel, "/") || strings.HasPrefix(rel, `\`) || strings.Contains(rel, `\`) {
		return "", errors.New("路径不合法")
	}
	if filepath.IsAbs(rel) || filepath.VolumeName(rel) != "" {
		return "", errors.New("路径不合法")
	}
	rel = strings.TrimRight(rel, "/")
	if rel == "" {
		return "", nil
	}
	parts := strings.Split(rel, "/")
	for _, p := range parts {
		if folderV2BadSegment(p) {
			return "", errors.New("路径不合法")
		}
	}
	return strings.Join(parts, "/"), nil
}

// folderV2NameForWrite 校验用户/导入给出的新名字，返回 trim 后的规范名。
func folderV2NameForWrite(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if err := validFolderName(name); err != nil {
		return "", err
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("名字里不能有控制字符")
		}
	}
	if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return "", errors.New("名字结尾不能是空格或点")
	}
	base := name
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	upper := strings.ToUpper(strings.TrimSpace(base))
	switch upper {
	case "CON", "PRN", "AUX", "NUL":
		return "", errors.New("这个名字是系统保留名，不能用")
	}
	if len(upper) == 4 && (strings.HasPrefix(upper, "COM") || strings.HasPrefix(upper, "LPT")) &&
		upper[3] >= '1' && upper[3] <= '9' {
		return "", errors.New("这个名字是系统保留名，不能用")
	}
	return name, nil
}

func folderV2DirOf(rel string) string {
	if i := strings.LastIndexByte(rel, '/'); i >= 0 {
		return rel[:i]
	}
	return ""
}

func folderV2BaseOf(rel string) string {
	if i := strings.LastIndexByte(rel, '/'); i >= 0 {
		return rel[i+1:]
	}
	return rel
}

// folderV2IsLink 判断是否符号链接或 Windows junction/重解析点。
// Go 的 os.Lstat 对 junction 不一定给 ModeSymlink，但 os.Readlink 能读出目标，
// 所以两路都查：ModeSymlink 命中，或 Readlink 成功，都按链接处理。
func folderV2IsLink(path string, info os.FileInfo) bool {
	if info != nil && info.Mode()&os.ModeSymlink != 0 {
		return true
	}
	if _, err := os.Readlink(path); err == nil {
		return true
	}
	return false
}

func folderV2PathIsLink(path string) bool {
	info, err := os.Lstat(path)
	if err != nil {
		return false
	}
	return folderV2IsLink(path, info)
}

// folderV2RejectLinks 逐段 Lstat：已存在的路径段中若有符号链接/重解析点就拒绝；
// 遇到第一个不存在的段即返回（用于新建目标）。
func folderV2RejectLinks(root, clean string) error {
	if clean == "" {
		return nil
	}
	cur := root
	for _, seg := range strings.Split(clean, "/") {
		cur = filepath.Join(cur, seg)
		info, err := os.Lstat(cur)
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		if folderV2IsLink(cur, info) {
			return errors.New("路径中不能包含符号链接")
		}
	}
	return nil
}

// folderV2Resolve 校验并落成绝对路径；不要求存在。
func (s *AppService) folderV2Resolve(rel string) (clean, abs string, err error) {
	root, err := s.folderRoot()
	if err != nil {
		return "", "", err
	}
	clean, err = folderV2CleanRel(rel)
	if err != nil {
		return "", "", err
	}
	abs = root
	if clean != "" {
		abs = filepath.Join(root, filepath.FromSlash(clean))
	}
	back, rerr := filepath.Rel(root, abs)
	if rerr != nil || back == ".." || strings.HasPrefix(back, ".."+string(filepath.Separator)) || filepath.IsAbs(back) {
		return "", "", errors.New("路径不合法")
	}
	if err := folderV2RejectLinks(root, clean); err != nil {
		return "", "", err
	}
	return clean, abs, nil
}

// folderV2ResolveExisting 要求目标存在，并再用 EvalSymlinks 复核真实路径仍在根内。
func (s *AppService) folderV2ResolveExisting(rel string) (clean, abs string, info os.FileInfo, err error) {
	clean, abs, err = s.folderV2Resolve(rel)
	if err != nil {
		return "", "", nil, err
	}
	info, err = os.Stat(abs)
	if err != nil {
		if os.IsNotExist(err) {
			return "", "", nil, errors.New("文件或文件夹不存在了（可能已被移动或删除）")
		}
		return "", "", nil, err
	}
	root, rerr := s.folderRoot()
	if rerr == nil {
		if realRoot, e1 := filepath.EvalSymlinks(root); e1 == nil {
			if realAbs, e2 := filepath.EvalSymlinks(abs); e2 == nil {
				if realAbs != realRoot && !strings.HasPrefix(realAbs, realRoot+string(filepath.Separator)) {
					return "", "", nil, errors.New("路径不合法")
				}
			}
		}
	}
	return clean, abs, info, nil
}

func (s *AppService) folderV2TrashRoot() (string, error) {
	if s == nil || s.store == nil || strings.TrimSpace(s.slug) == "" {
		return "", errors.New("只有控制面板能打开文件夹")
	}
	return filepath.Join(s.store.AgentDir(s.slug), "entity", "state", "folder", "trash"), nil
}

// ---------------------------------------------------------------------------
// 分类与展示
// ---------------------------------------------------------------------------

func folderV2KindOfExt(ext string) string {
	switch {
	case folderV2ImageExts[ext]:
		return "image"
	case chatVideoExts[ext]:
		return "video"
	case folderV2AudioExts[ext]:
		return "audio"
	case folderV2ArchiveExts[ext]:
		return "archive"
	case folderV2InstallerExts[ext]:
		return "installer"
	case chatTextDocExts[ext] || chatZipDocExts[ext] || chatOpaqueDocExts[ext] || folderV2EbookExts[ext]:
		return "document"
	default:
		return "other"
	}
}

func folderV2Ext(name string) string {
	return strings.ToLower(strings.TrimPrefix(filepath.Ext(name), "."))
}

func folderV2Entry(rel, name string, info os.FileInfo, isDir bool) FolderV2Entry {
	e := FolderV2Entry{
		Name:      name,
		Path:      rel,
		Dir:       isDir,
		UpdatedAt: info.ModTime().Format(time.RFC3339),
	}
	if isDir {
		e.Kind = "folder"
		return e
	}
	e.Size = info.Size()
	e.Kind = folderV2KindOfExt(folderV2Ext(name))
	return e
}

// folderV2SortEntries 目录在前；根级固定分类按固定顺序；其余按名称（不区分大小写）。
func folderV2SortEntries(entries []FolderV2Entry, atRoot bool) {
	sort.SliceStable(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if a.Dir != b.Dir {
			return a.Dir
		}
		if atRoot {
			ia, ib := folderV2FixedIndex(a.Name), folderV2FixedIndex(b.Name)
			if ia >= 0 || ib >= 0 {
				if ia < 0 {
					return false
				}
				if ib < 0 {
					return true
				}
				return ia < ib
			}
		}
		la, lb := strings.ToLower(a.Name), strings.ToLower(b.Name)
		if la != lb {
			return la < lb
		}
		return a.Name < b.Name
	})
}

// folderV2EnsureFixedDirs 根列表前确保 8 个固定分类存在（空也显示，像手机文件管理）。
// 若同名位置已有文件/目录则不覆盖、不动它。
func (s *AppService) folderV2EnsureFixedDirs(root string) error {
	for _, name := range folderV2FixedDirs {
		p := filepath.Join(root, name)
		if _, err := os.Lstat(p); err == nil {
			continue
		} else if !os.IsNotExist(err) {
			return err
		}
		if err := os.Mkdir(p, 0o755); err != nil && !os.IsExist(err) {
			return fmt.Errorf("无法创建分类目录「%s」：%w", name, err)
		}
	}
	return nil
}

// folderV2NextName 生成第 n 个候选名：原名；n>1 时 "stem (n).ext" / "名 (n)"。
// 过长时截 stem，确保结果仍 ≤ maxFolderEntryName。
func folderV2NextName(name string, isDir bool, n int) string {
	if n <= 1 {
		return name
	}
	stem, ext := name, ""
	if !isDir {
		ext = filepath.Ext(name)
		stem = strings.TrimSuffix(name, ext)
		if stem == "" { // ".env" 这类只有扩展名的名字
			stem, ext = name, ""
		}
	}
	suffix := fmt.Sprintf(" (%d)", n)
	room := maxFolderEntryName - len([]rune(suffix)) - len([]rune(ext))
	if room < 1 {
		room = 1
	}
	if rs := []rune(stem); len(rs) > room {
		stem = string(rs[:room])
	}
	return stem + suffix + ext
}

// folderV2AvailableName 在 parentClean 下找第一个不冲突的名字（原名优先；冲突自动加 (2)…）。
func (s *AppService) folderV2AvailableName(parentClean, name string, isDir bool) (string, string, error) {
	for n := 1; n < 10000; n++ {
		cand := folderV2NextName(name, isDir, n)
		rel := cand
		if parentClean != "" {
			rel = parentClean + "/" + cand
		}
		_, abs, err := s.folderV2Resolve(rel)
		if err != nil {
			return "", "", err
		}
		if _, serr := os.Lstat(abs); serr != nil {
			if os.IsNotExist(serr) {
				return cand, abs, nil
			}
			return "", "", serr
		}
	}
	return "", "", errors.New("同名文件太多，请先整理一下")
}

// ---------------------------------------------------------------------------
// 浏览 / 搜索
// ---------------------------------------------------------------------------

// FolderV2List 列出某个目录的直接子项；根 "" 会确保 8 个固定分类存在。
func (s *AppService) FolderV2List(rel string) (FolderV2Listing, error) {
	clean, abs, info, err := s.folderV2ResolveExisting(rel)
	if err != nil {
		return FolderV2Listing{}, err
	}
	if !info.IsDir() {
		return FolderV2Listing{}, errors.New("这不是文件夹")
	}
	root, err := s.folderRoot()
	if err != nil {
		return FolderV2Listing{}, err
	}
	if clean == "" {
		if err := s.folderV2EnsureFixedDirs(root); err != nil {
			return FolderV2Listing{}, err
		}
	}
	raw, err := os.ReadDir(abs)
	if err != nil {
		return FolderV2Listing{}, fmt.Errorf("读取文件夹失败：%w", err)
	}
	out := FolderV2Listing{Path: clean, Entries: make([]FolderV2Entry, 0, len(raw))}
	for _, de := range raw {
		fi, ierr := de.Info()
		if ierr != nil {
			continue
		}
		if folderV2IsLink(filepath.Join(abs, de.Name()), fi) {
			continue
		}
		childRel := de.Name()
		if clean != "" {
			childRel = clean + "/" + de.Name()
		}
		ent := folderV2Entry(childRel, de.Name(), fi, fi.IsDir())
		if ent.Dir {
			if sub, rerr := os.ReadDir(filepath.Join(abs, de.Name())); rerr == nil {
				ent.ChildCount = len(sub)
			}
		}
		out.Entries = append(out.Entries, ent)
	}
	folderV2SortEntries(out.Entries, clean == "")
	out.TrashCount = s.folderV2TrashCount()
	return out, nil
}

// FolderV2Search 在 dir（含子目录）下按名字子串搜索，不区分大小写；最多 200 条。
func (s *AppService) FolderV2Search(dir, query string) (FolderV2SearchResult, error) {
	result := FolderV2SearchResult{Hits: []FolderV2Entry{}}
	_, baseAbs, info, err := s.folderV2ResolveExisting(dir)
	if err != nil {
		return result, err
	}
	if !info.IsDir() {
		return result, errors.New("只能在文件夹里搜索")
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return result, nil
	}
	root, err := s.folderRoot()
	if err != nil {
		return result, err
	}
	_ = filepath.WalkDir(baseAbs, func(path string, d fs.DirEntry, werr error) error {
		if werr != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if path == baseAbs {
			return nil
		}
		// 不跟随符号链接/Windows junction，也不把它们列进结果。
		if d.Type()&os.ModeSymlink != 0 || folderV2PathIsLink(path) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		sub, rerr := filepath.Rel(baseAbs, path)
		if rerr != nil {
			return nil
		}
		if strings.Count(filepath.ToSlash(sub), "/") >= folderV2SearchMaxDepth {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.Contains(strings.ToLower(d.Name()), q) {
			return nil
		}
		fi, ierr := d.Info()
		if ierr != nil {
			return nil
		}
		relRoot, rerr := filepath.Rel(root, path)
		if rerr != nil {
			return nil
		}
		result.Hits = append(result.Hits, folderV2Entry(filepath.ToSlash(relRoot), d.Name(), fi, d.IsDir()))
		if len(result.Hits) >= folderV2SearchMaxResults {
			result.Truncated = true
			return fs.SkipAll
		}
		return nil
	})
	return result, nil
}

// ---------------------------------------------------------------------------
// 新建 / 导入 / 重命名 / 移动
// ---------------------------------------------------------------------------

// FolderV2Create 在 dir 下新建一个空文件夹；重名/固定名冲突即报错（不覆盖）。
func (s *AppService) FolderV2Create(dir, name string) error {
	folderV2OpMu.Lock()
	defer folderV2OpMu.Unlock()
	cleanDir, _, info, err := s.folderV2ResolveExisting(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("目标位置不是文件夹")
	}
	nm, err := folderV2NameForWrite(name)
	if err != nil {
		return err
	}
	if cleanDir == "" && folderV2IsFixed(nm) {
		return fmt.Errorf("「%s」是固定分类名，不能占用", nm)
	}
	rel := nm
	if cleanDir != "" {
		rel = cleanDir + "/" + nm
	}
	_, target, err := s.folderV2Resolve(rel)
	if err != nil {
		return err
	}
	if _, serr := os.Lstat(target); serr == nil {
		return fmt.Errorf("已经有同名文件或文件夹「%s」", nm)
	} else if !os.IsNotExist(serr) {
		return serr
	}
	if err := os.Mkdir(target, 0o755); err != nil {
		return fmt.Errorf("新建文件夹失败：%w", err)
	}
	return nil
}

// FolderV2Import 让用户从电脑多选文件，复制进当前目录；逐项校验，重名自动 (2)，不覆盖。
// 目录、>256 MB、名字非法等放入 Rejected，不打断其余文件。
func (s *AppService) FolderV2Import(dir string) (FolderV2ImportResult, error) {
	result := FolderV2ImportResult{Added: []FolderV2Entry{}, Rejected: []FolderV2Reject{}}
	folderV2OpMu.Lock()
	defer folderV2OpMu.Unlock()
	cleanDir, dirAbs, info, err := s.folderV2ResolveExisting(dir)
	if err != nil {
		return result, err
	}
	if !info.IsDir() {
		return result, errors.New("只能上传到文件夹里")
	}
	if s.pickFolderFiles == nil {
		return result, errors.New("当前窗口不能选择文件")
	}
	paths, err := s.pickFolderFiles()
	if err != nil {
		return result, err
	}
	reject := func(name, reason string) {
		result.Rejected = append(result.Rejected, FolderV2Reject{Name: name, Reason: reason})
	}
	for _, raw := range paths {
		src := strings.TrimSpace(raw)
		if src == "" {
			continue
		}
		base := filepath.Base(src)
		fi, serr := os.Stat(src)
		if serr != nil {
			reject(base, "读不到这个文件（可能已被移动或删除）")
			continue
		}
		if fi.IsDir() {
			reject(base, "这是文件夹；暂不支持直接导入文件夹，请先压缩")
			continue
		}
		if fi.Size() > maxFolderFileBytes {
			reject(base, fmt.Sprintf("超过单文件上限 256 MB（实际 %s）", folderV2SizeText(fi.Size())))
			continue
		}
		nm, nerr := folderV2NameForWrite(base)
		if nerr != nil {
			reject(base, nerr.Error())
			continue
		}
		stored, cerr := folderV2CopyIntoDir(src, dirAbs, nm)
		if cerr != nil {
			reject(base, cerr.Error())
			continue
		}
		rel := stored
		if cleanDir != "" {
			rel = cleanDir + "/" + stored
		}
		sti, serr := os.Stat(filepath.Join(dirAbs, stored))
		if serr != nil {
			reject(base, "文件已复制但读不到信息，请刷新查看")
			continue
		}
		result.Added = append(result.Added, folderV2Entry(rel, stored, sti, false))
	}
	return result, nil
}

// folderV2CopyIntoDir 以不覆盖的方式把 src 复制进 dirAbs：同名自动 (2)；边拷边卡 256 MB 上限。
func folderV2CopyIntoDir(src, dirAbs, baseName string) (string, error) {
	in, err := os.Open(src)
	if err != nil {
		return "", fmt.Errorf("读不到这个文件：%v", err)
	}
	defer in.Close()
	for n := 1; n < 10000; n++ {
		cand := folderV2NextName(baseName, false, n)
		dst := filepath.Join(dirAbs, cand)
		if _, serr := os.Lstat(dst); serr == nil {
			continue
		} else if !os.IsNotExist(serr) {
			return "", serr
		}
		out, oerr := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if oerr != nil {
			if os.IsExist(oerr) {
				continue
			}
			return "", fmt.Errorf("无法写入「%s」：%v", cand, oerr)
		}
		written, copyErr := io.Copy(out, io.LimitReader(in, maxFolderFileBytes+1))
		closeErr := out.Close()
		if copyErr != nil {
			_ = os.Remove(dst)
			return "", fmt.Errorf("复制「%s」失败：%v", baseName, copyErr)
		}
		if closeErr != nil {
			_ = os.Remove(dst)
			return "", fmt.Errorf("保存「%s」失败：%v", baseName, closeErr)
		}
		if written > maxFolderFileBytes {
			_ = os.Remove(dst)
			return "", errors.New("超过单文件上限 256 MB")
		}
		return cand, nil
	}
	return "", errors.New("同名文件太多，请先整理一下")
}

// FolderV2Rename 重命名文件/文件夹；目标已存在返回明确冲突错误（不覆盖）。
func (s *AppService) FolderV2Rename(rel, newName string) error {
	folderV2OpMu.Lock()
	defer folderV2OpMu.Unlock()
	clean, abs, _, err := s.folderV2ResolveExisting(rel)
	if err != nil {
		return err
	}
	if clean == "" {
		return errors.New("根目录不能重命名")
	}
	if !strings.Contains(clean, "/") && folderV2IsFixed(clean) {
		return fmt.Errorf("「%s」是固定分类，不能重命名", clean)
	}
	nm, err := folderV2NameForWrite(newName)
	if err != nil {
		return err
	}
	oldName := filepath.Base(abs)
	if nm == oldName {
		return nil
	}
	parent := folderV2DirOf(clean)
	targetRel := nm
	if parent != "" {
		targetRel = parent + "/" + nm
	}
	_, targetAbs, err := s.folderV2Resolve(targetRel)
	if err != nil {
		return err
	}
	// 仅大小写变化：Windows 上目标是同一个文件，不能当成冲突。
	caseOnly := strings.EqualFold(nm, oldName) && nm != oldName
	if !caseOnly {
		if _, serr := os.Lstat(targetAbs); serr == nil {
			return fmt.Errorf("已经有同名项「%s」，换个名字吧", nm)
		} else if !os.IsNotExist(serr) {
			return serr
		}
	}
	if err := os.Rename(abs, targetAbs); err != nil {
		return fmt.Errorf("重命名失败：%v", err)
	}
	return nil
}

// FolderV2Move 把文件/文件夹移动到目标目录；目标重名自动 (2)；不能移进自身子目录。
func (s *AppService) FolderV2Move(fromRel, toDir string) error {
	folderV2OpMu.Lock()
	defer folderV2OpMu.Unlock()
	fromClean, fromAbs, fromInfo, err := s.folderV2ResolveExisting(fromRel)
	if err != nil {
		return err
	}
	if fromClean == "" {
		return errors.New("根目录不能移动")
	}
	if !strings.Contains(fromClean, "/") && folderV2IsFixed(fromClean) {
		return fmt.Errorf("「%s」是固定分类，不能移动", fromClean)
	}
	toClean, _, toInfo, err := s.folderV2ResolveExisting(toDir)
	if err != nil {
		return err
	}
	if !toInfo.IsDir() {
		return errors.New("目标位置不是文件夹")
	}
	if fromInfo.IsDir() && (toClean == fromClean || strings.HasPrefix(toClean, fromClean+"/")) {
		return errors.New("不能把文件夹移动到它自己里面")
	}
	if folderV2DirOf(fromClean) == toClean {
		return nil // 已经在目标目录
	}
	name := folderV2BaseOf(fromClean)
	_, targetAbs, err := s.folderV2AvailableName(toClean, name, fromInfo.IsDir())
	if err != nil {
		return err
	}
	if err := os.Rename(fromAbs, targetAbs); err != nil {
		return fmt.Errorf("移动失败：%v", err)
	}
	return nil
}

// ---------------------------------------------------------------------------
// 删除 → 回收站 / 还原 / 清空
// ---------------------------------------------------------------------------

func folderV2SizeText(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.0f KB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

func folderV2SafeTrashID(id string) bool {
	if id == "" || len(id) > 80 {
		return false
	}
	for _, r := range id {
		if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

func folderV2TreeStats(abs string, isDir bool) (int64, int) {
	if !isDir {
		if fi, err := os.Stat(abs); err == nil {
			return fi.Size(), 1
		}
		return 0, 0
	}
	var size int64
	count := 0
	_ = filepath.WalkDir(abs, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 || folderV2PathIsLink(path) {
			return nil
		}
		if fi, ierr := d.Info(); ierr == nil {
			size += fi.Size()
			count++
		}
		return nil
	})
	return size, count
}

func (s *AppService) folderV2NewTrashEntryDir() (string, string, error) {
	trashRoot, err := s.folderV2TrashRoot()
	if err != nil {
		return "", "", err
	}
	if err := os.MkdirAll(trashRoot, 0o755); err != nil {
		return "", "", fmt.Errorf("回收站不可用：%w", err)
	}
	for i := 0; i < 16; i++ {
		id := time.Now().Format("20060102-150405") + "-" + chatRandomHex(4)
		dir := filepath.Join(trashRoot, id)
		if err := os.Mkdir(dir, 0o755); err == nil {
			return id, dir, nil
		} else if !os.IsExist(err) {
			return "", "", fmt.Errorf("回收站不可用：%w", err)
		}
	}
	return "", "", errors.New("回收站暂时不可用，请稍后重试")
}

// FolderV2Delete 把文件/整个文件夹移入回收站（不物理删除）；固定分类与根不能删。
func (s *AppService) FolderV2Delete(rel string) error {
	folderV2OpMu.Lock()
	defer folderV2OpMu.Unlock()
	clean, abs, info, err := s.folderV2ResolveExisting(rel)
	if err != nil {
		return err
	}
	if clean == "" {
		return errors.New("根目录不能删除")
	}
	if !strings.Contains(clean, "/") && folderV2IsFixed(clean) {
		return fmt.Errorf("「%s」是固定分类，不能删除", clean)
	}
	size, count := folderV2TreeStats(abs, info.IsDir())
	id, entryDir, err := s.folderV2NewTrashEntryDir()
	if err != nil {
		return err
	}
	meta := FolderV2TrashEntry{
		ID:           id,
		Name:         filepath.Base(abs),
		OriginalPath: clean,
		IsDir:        info.IsDir(),
		Size:         size,
		FileCount:    count,
		DeletedAt:    time.Now().Format(time.RFC3339),
	}
	raw, merr := json.MarshalIndent(meta, "", "  ")
	if merr != nil {
		_ = os.RemoveAll(entryDir)
		return fmt.Errorf("删除失败：%w", merr)
	}
	if werr := writeFileAtomic(filepath.Join(entryDir, "meta.json"), append(raw, '\n'), 0o644); werr != nil {
		_ = os.RemoveAll(entryDir)
		return fmt.Errorf("删除失败：%w", werr)
	}
	if rerr := os.Rename(abs, filepath.Join(entryDir, "item")); rerr != nil {
		_ = os.RemoveAll(entryDir)
		return fmt.Errorf("移入回收站失败：%w", rerr)
	}
	return nil
}

// folderV2TrashEntries 读回收站清单；坏记录/缺 item 的条目跳过。按删除时间倒序。
func (s *AppService) folderV2TrashEntries() ([]FolderV2TrashEntry, error) {
	trashRoot, err := s.folderV2TrashRoot()
	if err != nil {
		return nil, err
	}
	out := make([]FolderV2TrashEntry, 0)
	dirs, rerr := os.ReadDir(trashRoot)
	if rerr != nil {
		if os.IsNotExist(rerr) {
			return out, nil
		}
		return nil, rerr
	}
	for _, d := range dirs {
		if !d.IsDir() || !folderV2SafeTrashID(d.Name()) {
			continue
		}
		entryDir := filepath.Join(trashRoot, d.Name())
		raw, rerr := os.ReadFile(filepath.Join(entryDir, "meta.json"))
		if rerr != nil {
			continue
		}
		var meta FolderV2TrashEntry
		if json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &meta) != nil {
			continue
		}
		if _, serr := os.Lstat(filepath.Join(entryDir, "item")); serr != nil {
			continue
		}
		meta.ID = d.Name()
		out = append(out, meta)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].DeletedAt != out[j].DeletedAt {
			return out[i].DeletedAt > out[j].DeletedAt
		}
		return out[i].ID > out[j].ID
	})
	return out, nil
}

func (s *AppService) folderV2TrashCount() int {
	entries, err := s.folderV2TrashEntries()
	if err != nil {
		return 0
	}
	return len(entries)
}

// FolderV2TrashList 列出回收站（给“最近删除”弹层）。
func (s *AppService) FolderV2TrashList() ([]FolderV2TrashEntry, error) {
	return s.folderV2TrashEntries()
}

// FolderV2TrashRestore 把回收站条目还原到原路径；原路径已存在时自动加 (2)，不覆盖。
// 返回实际还原到的相对路径。
func (s *AppService) FolderV2TrashRestore(id string) (string, error) {
	folderV2OpMu.Lock()
	defer folderV2OpMu.Unlock()
	if !folderV2SafeTrashID(id) {
		return "", errors.New("回收站里没有这一项")
	}
	trashRoot, err := s.folderV2TrashRoot()
	if err != nil {
		return "", err
	}
	entryDir := filepath.Join(trashRoot, id)
	raw, rerr := os.ReadFile(filepath.Join(entryDir, "meta.json"))
	if rerr != nil {
		return "", errors.New("回收站里没有这一项（可能已被清空）")
	}
	var meta FolderV2TrashEntry
	if json.Unmarshal(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}), &meta) != nil {
		return "", errors.New("回收站记录损坏，无法还原")
	}
	clean, cerr := folderV2CleanRel(meta.OriginalPath)
	if cerr != nil || clean == "" {
		return "", errors.New("回收站记录无效，无法还原")
	}
	base := folderV2BaseOf(clean)
	parent := folderV2DirOf(clean)
	if base == "" {
		return "", errors.New("回收站记录无效，无法还原")
	}
	root, err := s.folderRoot()
	if err != nil {
		return "", err
	}
	if err := folderV2RejectLinks(root, parent); err != nil {
		return "", err
	}
	parentAbs := root
	if parent != "" {
		parentAbs = filepath.Join(root, filepath.FromSlash(parent))
	}
	if err := os.MkdirAll(parentAbs, 0o755); err != nil {
		return "", fmt.Errorf("还原失败：无法创建原目录（%v）", err)
	}
	if _, _, pinfo, perr := s.folderV2ResolveExisting(parent); perr != nil || !pinfo.IsDir() {
		if perr == nil {
			perr = errors.New("原位置已不是文件夹")
		}
		return "", fmt.Errorf("还原失败：%v", perr)
	}
	targetName, targetAbs, err := s.folderV2AvailableName(parent, base, meta.IsDir)
	if err != nil {
		return "", err
	}
	itemAbs := filepath.Join(entryDir, "item")
	if _, statErr := os.Lstat(itemAbs); statErr != nil {
		return "", errors.New("回收站里的文件已丢失，无法还原")
	}
	if err := os.Rename(itemAbs, targetAbs); err != nil {
		return "", fmt.Errorf("还原失败：%v", err)
	}
	_ = os.RemoveAll(entryDir)
	restored := targetName
	if parent != "" {
		restored = parent + "/" + targetName
	}
	return restored, nil
}

// FolderV2TrashEmpty 永久清空回收站（只由用户显式触发，模型没有这个工具）。
func (s *AppService) FolderV2TrashEmpty() error {
	folderV2OpMu.Lock()
	defer folderV2OpMu.Unlock()
	trashRoot, err := s.folderV2TrashRoot()
	if err != nil {
		return err
	}
	dirs, rerr := os.ReadDir(trashRoot)
	if rerr != nil {
		if os.IsNotExist(rerr) {
			return nil
		}
		return rerr
	}
	for _, d := range dirs {
		if !d.IsDir() || !folderV2SafeTrashID(d.Name()) {
			continue
		}
		if err := os.RemoveAll(filepath.Join(trashRoot, d.Name())); err != nil {
			return fmt.Errorf("清空回收站失败：%w", err)
		}
	}
	return nil
}

// ---------------------------------------------------------------------------
// 预览
// ---------------------------------------------------------------------------

func folderV2PreviewNoneNote(ext string) string {
	switch {
	case ext == "svg":
		return "SVG 暂不内嵌渲染（安全考虑）；可导出后用其他程序查看。"
	case ext == "pdf":
		return "当前版本暂不支持 PDF 内嵌预览；仅显示文件信息。"
	case chatVideoExts[ext]:
		return "当前版本暂不支持视频内嵌预览；仅显示文件信息。"
	case folderV2AudioExts[ext]:
		return "当前版本暂不支持音频内嵌预览；仅显示文件信息。"
	case chatOpaqueDocExts[ext]:
		return "当前版本不提取该类型文档的正文；仅显示文件信息。"
	default:
		return "当前版本不支持该类型文件的内嵌预览；仅显示文件信息。"
	}
}

// folderV2ReadTextPreview 只读文本开头 256 KB，转成 ≤12000 字的安全文本。
func folderV2ReadTextPreview(abs string) (text string, truncated bool, note string) {
	f, err := os.Open(abs)
	if err != nil {
		return "", false, "读取文件失败，无法预览。"
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, folderV2MaxTextPreviewBytes+1))
	if err != nil {
		return "", false, "读取文件失败，无法预览。"
	}
	if len(raw) > folderV2MaxTextPreviewBytes {
		truncated = true
		raw = raw[:folderV2MaxTextPreviewBytes]
	}
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	if truncated {
		raw = chatTrimUTF8Tail(raw)
	}
	if !utf8.Valid(raw) {
		return "", false, "不是 UTF-8 文本，暂不支持预览。"
	}
	text = chatSanitizeText(string(raw))
	if text == "" {
		return "", false, "文件是空的，没有可显示的文字。"
	}
	if clipped, cut := chatClipRunes(text, folderV2MaxTextPreviewRunes); cut {
		text = clipped
		truncated = true
	}
	if truncated {
		note = fmt.Sprintf("仅显示开头部分（最多 %d 字）。", folderV2MaxTextPreviewRunes)
	}
	return text, truncated, note
}

// folderV2ImagePreviewDataURL 为图片生成最长边 1280 的 JPEG 缩略 data URL；
// 不走网络，不把原始大图整个塞给渲染层。
func folderV2ImagePreviewDataURL(abs, ext string, size int64) (dataURL string, note string) {
	if size > folderV2MaxImagePreviewBytes {
		return "", "图片超过 32 MB，暂不生成内嵌预览（可稍后用其他程序查看）。"
	}
	f, err := os.Open(abs)
	if err != nil {
		return "", "读不到图片，无法预览。"
	}
	defer f.Close()
	cfg, _, derr := image.DecodeConfig(f)
	if derr != nil {
		// webp / bmp 等标准库解不了的格式：小图直接给原图 data URL。
		if (ext == "webp" || ext == "bmp") && size <= 1536*1024 {
			raw, rerr := os.ReadFile(abs)
			if rerr == nil {
				mime := "image/webp"
				if ext == "bmp" {
					mime = "image/bmp"
				}
				return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw), ""
			}
		}
		return "", "这种图片格式暂不支持内嵌预览。"
	}
	if cfg.Width <= 0 || cfg.Height <= 0 {
		return "", "图片尺寸不对，无法预览。"
	}
	if int64(cfg.Width)*int64(cfg.Height) > folderV2MaxImagePixels {
		return "", "图片像素过大，暂不生成内嵌预览。"
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return "", "读不到图片，无法预览。"
	}
	img, _, derr := image.Decode(f)
	if derr != nil {
		return "", "图片解码失败，无法预览。"
	}
	thumb, jerr := chatThumbnailJPEG(img, folderV2ImagePreviewMaxSide)
	if jerr != nil {
		return "", "缩略图生成失败，无法预览。"
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(thumb), ""
}

// FolderV2Preview 返回图片/文本预览；其余类型返回元数据 + 说明（Mode=none），不假装看过。
func (s *AppService) FolderV2Preview(rel string) (FolderV2Preview, error) {
	clean, abs, info, err := s.folderV2ResolveExisting(rel)
	if err != nil {
		return FolderV2Preview{}, err
	}
	if clean == "" || info.IsDir() {
		return FolderV2Preview{}, errors.New("文件夹不能预览")
	}
	out := FolderV2Preview{
		Path:      clean,
		Name:      filepath.Base(abs),
		Size:      info.Size(),
		UpdatedAt: info.ModTime().Format(time.RFC3339),
		Mode:      "none",
	}
	ext := folderV2Ext(out.Name)
	switch {
	case folderV2PreviewImageExts[ext]:
		url, note := folderV2ImagePreviewDataURL(abs, ext, info.Size())
		if url == "" {
			out.Note = note
			return out, nil
		}
		out.Mode = "image"
		out.DataURL = url
		return out, nil
	case chatTextDocExts[ext]:
		text, truncated, note := folderV2ReadTextPreview(abs)
		if text == "" {
			out.Note = note
			return out, nil
		}
		out.Mode = "text"
		out.Text = text
		out.Truncated = truncated
		out.Note = note
		return out, nil
	case ext == "docx" || ext == "pptx":
		ex := chatExtractDocument(abs, ext)
		if ex.Stored || strings.TrimSpace(ex.Text) == "" {
			note := ex.Note
			if note == "" {
				note = "没有提取到可读文字。"
			}
			out.Note = note
			return out, nil
		}
		out.Mode = "text"
		out.Text = ex.Text
		out.Truncated = ex.Truncated
		out.Note = "仅显示正文文本摘录，不保留排版。"
		if ex.Truncated {
			out.Note += "（内容较长，只取开头部分）"
		}
		return out, nil
	default:
		out.Note = folderV2PreviewNoneNote(ext)
		return out, nil
	}
}
