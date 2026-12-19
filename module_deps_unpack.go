package main

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const maxDepUnpackBytes int64 = 2 << 30 // 2 GiB，防压缩炸弹

// applyDeps 把全部依赖落到 moduleDir 下；任一条失败返回错误，调用方保留已落部分由卸载清理。
func applyDeps(moduleDir string, deps []*ModuleDep, fetch func(*ModuleDep) (string, error)) error {
	for _, dep := range deps {
		payload, err := fetch(dep)
		if err != nil {
			return err
		}
		if err := unpackDep(payload, filepath.Join(moduleDir, filepath.FromSlash(dep.Target))); err != nil {
			return fmt.Errorf("依赖「%s」解包失败：%v", dep.Source, err)
		}
	}
	return nil
}

// unpackDep 把 payload 放到 dest：zip/tar.gz 解包（去单一顶层目录），其他按普通文件复制。
// dest 是目录或文件由载荷决定：归档 → dest 目录；普通文件 → dest 文件。
func unpackDep(payload, dest string) error {
	if strings.HasSuffix(strings.ToLower(payload), ".zip") || isZip(payload) {
		return unpackZipTo(payload, dest)
	}
	if strings.HasSuffix(strings.ToLower(payload), ".tar.gz") || strings.HasSuffix(strings.ToLower(payload), ".tgz") {
		return unpackTarGzTo(payload, dest)
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	return copyFile(payload, dest)
}

// isZip 读文件头判断 zip（PK\x03\x04），避免只看扩展名。
func isZip(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var b [4]byte
	if _, err := io.ReadFull(f, b[:]); err != nil {
		return false
	}
	return b[0] == 'P' && b[1] == 'K' && b[2] == 3 && b[3] == 4
}

// unpackZipTo 解压到临时目录，去单一顶层目录后整体移动到 dest。
func unpackZipTo(src, dest string) error {
	zr, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer zr.Close()
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(filepath.Dir(dest), ".unpack-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	var total int64
	for _, f := range zr.File {
		name := filepath.ToSlash(f.Name)
		if err := checkArchiveEntry(name); err != nil {
			return err
		}
		out := filepath.Join(tmp, filepath.FromSlash(name))
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(out, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
			return err
		}
		if f.FileInfo().Mode()&os.ModeSymlink != 0 {
			target, err := readZipSymlink(f)
			if err != nil {
				return err
			}
			if err := createDepSymlink(tmp, out, target); err != nil {
				return err
			}
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		n, err := copyBounded(out, rc, maxDepUnpackBytes-total)
		_ = rc.Close()
		if err != nil {
			return err
		}
		total += n
	}
	return moveStripRoot(tmp, dest)
}

func readZipSymlink(f *zip.File) (string, error) {
	rc, err := f.Open()
	if err != nil {
		return "", err
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, 4096))
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// unpackTarGzTo 解压 tar.gz，规则同 zip。
func unpackTarGzTo(src, dest string) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(filepath.Dir(dest), ".unpack-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	var total int64
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		name := filepath.ToSlash(hdr.Name)
		if err := checkArchiveEntry(name); err != nil {
			return err
		}
		out := filepath.Join(tmp, filepath.FromSlash(name))
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(out, 0o755); err != nil {
				return err
			}
		case tar.TypeSymlink:
			if err := createDepSymlink(tmp, out, hdr.Linkname); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
				return err
			}
			n, err := copyBounded(out, tr, maxDepUnpackBytes-total)
			if err != nil {
				return err
			}
			total += n
		default:
			// 设备/管道等类型不落盘，直接跳过。
		}
	}
	return moveStripRoot(tmp, dest)
}

// checkArchiveEntry 拒绝绝对路径、盘符与 .. 越界。
func checkArchiveEntry(name string) error {
	if name == "" {
		return fmt.Errorf("归档里有空路径")
	}
	if strings.ContainsRune(name, '\x00') {
		return fmt.Errorf("归档路径含 NUL：%q", name)
	}
	lower := strings.ToLower(name)
	if len(lower) >= 2 && lower[1] == ':' {
		return fmt.Errorf("归档路径不能是绝对路径：%s", name)
	}
	if strings.HasPrefix(name, "/") || strings.HasPrefix(name, "\\") {
		return fmt.Errorf("归档路径不能是绝对路径：%s", name)
	}
	if strings.Contains("/"+name+"/", "/../") {
		return fmt.Errorf("归档路径越界：%s", name)
	}
	return nil
}

// createDepSymlink 只在指向根内时创建（防越界链接）。
func createDepSymlink(root, linkPath, target string) error {
	if target == "" {
		return fmt.Errorf("符号链接缺目标：%s", linkPath)
	}
	resolved := filepath.Clean(filepath.Join(filepath.Dir(linkPath), filepath.FromSlash(target)))
	rel, err := filepath.Rel(root, resolved)
	if err != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(target) {
		return fmt.Errorf("符号链接指向归档外：%s -> %s", linkPath, target)
	}
	if err := os.MkdirAll(filepath.Dir(linkPath), 0o755); err != nil {
		return err
	}
	return os.Symlink(resolved, linkPath)
}

// copyBounded 复制并限制单文件/总量上限。
func copyBounded(path string, r io.Reader, budget int64) (int64, error) {
	if budget <= 0 {
		return 0, fmt.Errorf("解包体积超过上限 %d 字节", maxDepUnpackBytes)
	}
	f, err := os.Create(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	n, err := io.Copy(f, io.LimitReader(r, budget+1))
	if err != nil {
		return n, err
	}
	if n > budget {
		return n, fmt.Errorf("解包体积超过上限 %d 字节", maxDepUnpackBytes)
	}
	return n, nil
}

// moveStripRoot：若临时目录只有一个顶层目录，用它的内容当根；否则保留原结构。
func moveStripRoot(tmp, dest string) error {
	entries, err := os.ReadDir(tmp)
	if err != nil {
		return err
	}
	src := tmp
	if len(entries) == 1 && entries[0].IsDir() {
		if n, err := os.ReadDir(filepath.Join(tmp, entries[0].Name())); err == nil && len(n) > 0 {
			src = filepath.Join(tmp, entries[0].Name())
		}
	}
	if err := os.MkdirAll(dest, 0o755); err != nil {
		return err
	}
	for _, e := range mustReadDir(src) {
		from := filepath.Join(src, e.Name())
		to := filepath.Join(dest, e.Name())
		_ = os.RemoveAll(to)
		if err := os.Rename(from, to); err != nil {
			if err := copyTree(from, to); err != nil {
				return err
			}
		}
	}
	return nil
}

func mustReadDir(dir string) []os.DirEntry {
	entries, _ := os.ReadDir(dir)
	return entries
}
