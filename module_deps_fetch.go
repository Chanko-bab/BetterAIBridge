package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// depCacheDir 是用户口里的「缓存目录」：data/module_cache/<sha256>/payload。
func (s *Store) depCacheDir(sha string) string {
	return filepath.Join(s.Root, "data", "module_cache", sha)
}

// DepCacheDir 暴露缓存路径给 UI/日志用。
func (s *Store) DepCacheDir(sha string) string { return s.depCacheDir(sha) }

// FetchDep 返回缓存的 payload 路径；缺失时按 urls 顺序下载，校验 size 与 sha256。
// 网络失败时把缓存目录写进错误，用户可手动放文件（离线兜底）。
func (s *Store) FetchDep(dep *ModuleDep) (string, error) {
	if dep == nil {
		return "", fmt.Errorf("依赖为空")
	}
	dir := s.depCacheDir(dep.SHA256)
	payload := filepath.Join(dir, "payload")
	if st, err := os.Stat(payload); err == nil && st.Mode().IsRegular() {
		if dep.Size > 0 && st.Size() != dep.Size {
			return "", fmt.Errorf("缓存文件大小 %d 与声明 %d 不符：%s（删掉后重试）", st.Size(), dep.Size, payload)
		}
		if err := verifyDepFile(payload, dep); err != nil {
			return "", fmt.Errorf("缓存文件校验失败：%v（删掉后重试）", err)
		}
		return payload, nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	var lastErr error
	client := &http.Client{Timeout: 60 * time.Second}
	for _, raw := range dep.URLs {
		if err := func() error {
			resp, err := client.Get(raw)
			if err != nil {
				return fmt.Errorf("%s：%v", raw, err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				return fmt.Errorf("%s：HTTP %d", raw, resp.StatusCode)
			}
			tmp := payload + ".download"
			f, err := os.Create(tmp)
			if err != nil {
				return err
			}
			defer os.Remove(tmp)
			defer f.Close()
			n, err := io.Copy(f, resp.Body)
			if err != nil {
				return fmt.Errorf("%s：下载中断：%v", raw, err)
			}
			if err := f.Close(); err != nil {
				return err
			}
			if dep.Size > 0 && n != dep.Size {
				return fmt.Errorf("%s：大小 %d 与声明 %d 不符", raw, n, dep.Size)
			}
			if err := verifyDepFile(tmp, dep); err != nil {
				return fmt.Errorf("%s：%v", raw, err)
			}
			return os.Rename(tmp, payload)
		}(); err != nil {
			lastErr = err
			continue
		}
		return payload, nil
	}
	return "", fmt.Errorf("下载「%s」失败：%v\n可手动把文件命名为 payload 放到：%s", dep.Source, lastErr, dir)
}

// verifyDepFile 校验大小与 sha256；不匹配返回错误（调用方负责删除坏文件）。
func verifyDepFile(path string, dep *ModuleDep) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return err
	}
	if dep.Size > 0 && n != dep.Size {
		return fmt.Errorf("大小 %d 与声明 %d 不符", n, dep.Size)
	}
	got := hex.EncodeToString(h.Sum(nil))
	if got != dep.SHA256 {
		return fmt.Errorf("sha256 不符：得到 %s，声明 %s", got, dep.SHA256)
	}
	return nil
}
