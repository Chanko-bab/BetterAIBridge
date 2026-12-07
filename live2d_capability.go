package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// 能力表（效果探测结果）随模型目录保存，与 moc3 内容哈希绑定：
// 同一个模型二次打开不重测；换了 moc3 就自动失效。
const live2DCapabilityFile = "capability.json"

// ReadLive2DCapability 返回模型目录下 capability.json 原文；没有则返回空串。
func (s *AppService) ReadLive2DCapability(slug string) string {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return ""
	}
	b, err := os.ReadFile(filepath.Join(s.store.live2DRoot(target), live2DCapabilityFile))
	if err != nil {
		return ""
	}
	return string(b)
}

// WriteLive2DCapability 写入能力表（JSON 原文）；返回是否成功。
func (s *AppService) WriteLive2DCapability(slug, body string) bool {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return false
	}
	// 图省事但不是安全漏洞：能力表是前端生成的小 JSON，限个大小防止异常写爆磁盘。
	if len(body) == 0 || len(body) > 256*1024 {
		return false
	}
	root := s.store.live2DRoot(target)
	if err := os.MkdirAll(root, 0o755); err != nil {
		return false
	}
	return writeFileAtomic(filepath.Join(root, live2DCapabilityFile), []byte(body), 0o644) == nil
}

// Live2DModelHash 返回 moc3 文件内容 sha256 的前 16 hex；找不到 moc3 返回空串。
func (s *AppService) Live2DModelHash(slug string) string {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return ""
	}
	dir := s.store.live2DModelDir(target)
	var moc string
	_ = filepath.WalkDir(dir, func(p string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if strings.EqualFold(filepath.Ext(p), ".moc3") {
			moc = p
			return filepath.SkipAll
		}
		return nil
	})
	if moc == "" {
		return ""
	}
	f, err := os.Open(moc)
	if err != nil {
		return ""
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}
