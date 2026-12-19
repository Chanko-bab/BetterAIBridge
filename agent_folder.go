package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// 文件夹：这个智能体自己的一个普通目录（<agent>/files）。
// 只放它自己的东西；模组的物料、依赖包不进这里（那些有独立目录），
// 存档也只备份系统级数据，不碰这里。
const folderDirName = "files"

const (
	maxFolderEntryName = 60
	maxFolderFileBytes = 256 << 20
)

// FolderEntry 是列表里的一行。
type FolderEntry struct {
	Name      string `json:"name"`
	Dir       bool   `json:"dir"`
	Size      int64  `json:"size"`
	UpdatedAt string `json:"updatedAt"`
}

func (s *AppService) folderRoot() (string, error) {
	if s.slug == "" {
		return "", errors.New("只有控制面板能打开文件夹")
	}
	dir := filepath.Join(s.store.AgentDir(s.slug), folderDirName)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

// validFolderName 挡掉路径分隔符和 Windows 不允许的字符，顺手拒绝 . 和 ..
func validFolderName(name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.New("名字不能为空")
	}
	if len([]rune(name)) > maxFolderEntryName {
		return fmt.Errorf("名字最多 %d 个字", maxFolderEntryName)
	}
	if name == "." || name == ".." {
		return errors.New("这个名字不能用")
	}
	if strings.ContainsAny(name, `<>:"/\|?*`) {
		return errors.New(`名字里不能有 < > : " / \ | ? *`)
	}
	return nil
}

// resolveFolderPath 把名字落成真实路径，并确认没跑出 files 目录。
func (s *AppService) resolveFolderPath(name string) (string, error) {
	if err := validFolderName(name); err != nil {
		return "", err
	}
	root, err := s.folderRoot()
	if err != nil {
		return "", err
	}
	target := filepath.Join(root, name)
	if rel, err := filepath.Rel(root, target); err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errors.New("路径不合法")
	}
	return target, nil
}

// FolderList lists the agent's own folder, directories first.
func (s *AppService) FolderList() ([]FolderEntry, error) {
	root, err := s.folderRoot()
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	out := make([]FolderEntry, 0, len(entries))
	for _, e := range entries {
		info, err := e.Info()
		if err != nil {
			continue
		}
		out = append(out, FolderEntry{
			Name:      e.Name(),
			Dir:       e.IsDir(),
			Size:      info.Size(),
			UpdatedAt: info.ModTime().Format(time.RFC3339),
		})
	}
	// 目录在前，其余按名字排，列表稳定。
	sortFolderEntries(out)
	return out, nil
}

func sortFolderEntries(entries []FolderEntry) {
	for i := 1; i < len(entries); i++ {
		for j := i; j > 0; j-- {
			a, b := entries[j-1], entries[j]
			if (a.Dir == b.Dir && a.Name <= b.Name) || (!a.Dir && b.Dir) {
				break
			}
			entries[j-1], entries[j] = entries[j], entries[j-1]
		}
	}
}

// FolderCreate 新建一个子文件夹；同名存在时直接报错，不覆盖。
func (s *AppService) FolderCreate(name string) error {
	target, err := s.resolveFolderPath(strings.TrimSpace(name))
	if err != nil {
		return err
	}
	if _, err := os.Stat(target); err == nil {
		return errors.New("已经有同名文件或文件夹")
	}
	return os.Mkdir(target, 0o755)
}

// FolderDelete 只删文件或空文件夹；非空文件夹要求先清空，避免手滑。
func (s *AppService) FolderDelete(name string) error {
	target, err := s.resolveFolderPath(name)
	if err != nil {
		return err
	}
	info, err := os.Stat(target)
	if err != nil {
		return err
	}
	if info.IsDir() {
		entries, err := os.ReadDir(target)
		if err != nil {
			return err
		}
		if len(entries) > 0 {
			return errors.New("文件夹里还有东西，先清空再删")
		}
		return os.Remove(target)
	}
	return os.Remove(target)
}

// FolderOpen 打开这个智能体的文件夹（Explorer）。
func (s *AppService) FolderOpen() error {
	root, err := s.folderRoot()
	if err != nil {
		return err
	}
	return exec.Command("explorer.exe", root).Start()
}

// FolderReveal 在 Explorer 里定位某一项。
func (s *AppService) FolderReveal(name string) error {
	target, err := s.resolveFolderPath(name)
	if err != nil {
		return err
	}
	if _, err := os.Stat(target); err != nil {
		return err
	}
	return exec.Command("explorer.exe", "/select,", target).Start()
}

// FolderImport 让用户挑若干文件，复制进文件夹；重名直接报错，不覆盖。
func (s *AppService) FolderImport() ([]FolderEntry, error) {
	if s.pickFolderFiles == nil {
		return nil, errors.New("当前窗口不能选择文件")
	}
	paths, err := s.pickFolderFiles()
	if err != nil {
		return nil, err
	}
	if len(paths) == 0 {
		return s.FolderList()
	}
	root, err := s.folderRoot()
	if err != nil {
		return nil, err
	}
	for _, src := range paths {
		if err := copyIntoFolder(src, root); err != nil {
			return nil, err
		}
	}
	return s.FolderList()
}

func copyIntoFolder(src, root string) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return fmt.Errorf("「%s」是文件夹，先压缩再加", filepath.Base(src))
	}
	if info.Size() > maxFolderFileBytes {
		return fmt.Errorf("「%s」超过 256 MB", filepath.Base(src))
	}
	name := filepath.Base(src)
	if err := validFolderName(name); err != nil {
		return err
	}
	dst := filepath.Join(root, name)
	if _, err := os.Stat(dst); err == nil {
		return fmt.Errorf("「%s」已经在文件夹里了", name)
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		_ = os.Remove(dst)
		return err
	}
	return out.Close()
}
