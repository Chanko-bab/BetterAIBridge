package main

// 职责：保姆的只读搜索——在 program/agent 根内按关键词找文本文件，返回 路径:行号:内容。
// 边界：跳过缓存/密钥文件、二进制与根外链接；只读，不写盘、不执行命令。

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func (r *nannyReader) searchFiles(ctx context.Context, virtual, query string, maxHits int) (string, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return "", errors.New("搜索词不能为空")
	}
	abs, vpath, err := r.resolve(virtual)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if maxHits <= 0 {
		maxHits = 30
	}
	if maxHits > nannySearchMaxHits {
		maxHits = nannySearchMaxHits
	}
	needle := strings.ToLower(query)
	hits := make([]string, 0, maxHits)
	scanned := 0
	limitHit := false
	rootAbs := r.program
	if strings.HasPrefix(vpath, "agent") {
		rootAbs = r.agent
	}
	searchFile := func(fileAbs, fileVirt string) error {
		if nannySecretFile(fileAbs) {
			return nil
		}
		scanned++
		text, readErr := r.readText(fileAbs)
		if readErr != nil {
			return nil
		}
		for i, line := range strings.Split(text, "\n") {
			if !strings.Contains(strings.ToLower(line), needle) {
				continue
			}
			line = strings.TrimSpace(strings.ReplaceAll(line, "\r", ""))
			line = truncateRunes(line, nannySearchLineChars)
			hits = append(hits, fmt.Sprintf("%s:%d: %s", fileVirt, i+1, line))
			if len(hits) >= maxHits {
				limitHit = true
				return fs.SkipAll
			}
		}
		return nil
	}
	if info.IsDir() {
		walkErr := filepath.WalkDir(abs, func(p string, d fs.DirEntry, walkErr error) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			if walkErr != nil {
				return nil
			}
			if p != abs {
				if d.Type()&os.ModeSymlink != 0 {
					if d.IsDir() {
						return filepath.SkipDir
					}
					return nil
				}
				// Windows 的 junction 不一定报成 ModeSymlink；每次都用真实路径再验一次仍在根内。
				real, realErr := filepath.EvalSymlinks(p)
				if realErr != nil || !nannyWithin(rootAbs, real) {
					if d.IsDir() {
						return filepath.SkipDir
					}
					return nil
				}
				if d.IsDir() && nannySkipDirs[strings.ToLower(d.Name())] {
					return filepath.SkipDir
				}
			}
			if d.IsDir() {
				return nil
			}
			if scanned >= nannySearchMaxFiles {
				limitHit = true
				return fs.SkipAll
			}
			rel, relErr := filepath.Rel(abs, p)
			if relErr != nil {
				return nil
			}
			return searchFile(p, nannyVirtual(vpath, filepath.ToSlash(rel)))
		})
		if walkErr != nil && !errors.Is(walkErr, fs.SkipAll) {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			return "", walkErr
		}
	} else {
		if err := searchFile(abs, vpath); err != nil && !errors.Is(err, fs.SkipAll) {
			return "", err
		}
	}
	if len(hits) == 0 {
		extra := ""
		if limitHit {
			extra = fmt.Sprintf("（已扫描 %d 个文件后到达上限，结果可能不全。）", scanned)
		}
		return fmt.Sprintf("在 %s 里没找到「%s」。%s", vpath, query, extra), nil
	}
	var b strings.Builder
	fmt.Fprintf(&b, "在 %s 里找到 %d 条（每行只显示前 200 字）：\n", vpath, len(hits))
	b.WriteString(strings.Join(hits, "\n"))
	if limitHit {
		b.WriteString(fmt.Sprintf("\n（已扫描 %d 个文件；达到上限，可能还有更多。）", scanned))
	}
	return b.String(), nil
}
