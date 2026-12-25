package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// kernelRegistry 把一个正在运行的智能体内核暴露给同一数据根的宿主进程。
//
// 共处聊天 PBAB 由某个成员拉起，但其他在线成员各有自己的 BAB 进程和内核。
// 模组只认识启动它的那一个网关，所以由内核写一份短的 loopback 记录，网关
// 再按成员取用。这里只是“谁在跑”的发现表，不承载聊天内容或权限。

type kernelRecord struct {
	Slug    string `json:"slug"`
	URL     string `json:"url"`
	PID     int    `json:"pid"`
	Started string `json:"started"`
}

func (s *Store) kernelRegistryDir() string {
	return filepath.Join(s.Root, "running", "kernels")
}

func (s *Store) kernelRecordPath(slug string) string {
	return filepath.Join(s.kernelRegistryDir(), slug+".json")
}

func validKernelSlug(slug string) bool {
	return slug != "" && slug != "." && slug != ".." &&
		!strings.ContainsAny(slug, `/\`) && strings.TrimSpace(slug) == slug
}

// RegisterKernel 发布当前进程的内核地址；重复调用覆盖为本次运行。
func (s *Store) RegisterKernel(slug, kernelURL string) error {
	slug = strings.TrimSpace(slug)
	kernelURL = strings.TrimRight(strings.TrimSpace(kernelURL), "/")
	if !validKernelSlug(slug) {
		return fmt.Errorf("内核登记的 slug 不合法：%q", slug)
	}
	if !strings.HasPrefix(kernelURL, "http://127.0.0.1:") {
		return fmt.Errorf("内核地址必须是本机 loopback：%q", kernelURL)
	}
	rec := kernelRecord{
		Slug: slug, URL: kernelURL, PID: os.Getpid(),
		Started: time.Now().Format(time.RFC3339),
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.kernelRegistryDir(), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(s.kernelRecordPath(slug), append(raw, '\n'), 0o644)
}

// UnregisterKernel 只删除自己 PID 写的记录；旧进程延迟退出时不能误删新进程的。
func (s *Store) UnregisterKernel(slug string) {
	if !validKernelSlug(slug) {
		return
	}
	rec, ok := s.readKernelRecord(slug)
	if !ok || rec.PID != os.Getpid() {
		return
	}
	_ = os.Remove(s.kernelRecordPath(slug))
}

func (s *Store) readKernelRecord(slug string) (kernelRecord, bool) {
	if !validKernelSlug(slug) {
		return kernelRecord{}, false
	}
	b, err := os.ReadFile(s.kernelRecordPath(slug))
	if err != nil {
		return kernelRecord{}, false
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var rec kernelRecord
	if json.Unmarshal(b, &rec) != nil || rec.URL == "" || rec.PID <= 0 {
		return kernelRecord{}, false
	}
	return rec, true
}

// liveKernelURL 返回此刻可用的内核地址。PID 只能排除明显残留；真正作数的是
// 内核自己的 /health 200，避免复用 PID 或半启动时把消息交给空端口。
func (s *Store) liveKernelURL(slug string) string {
	rec, ok := s.readKernelRecord(slug)
	if !ok || rec.PID <= 0 || !pidAlive(rec.PID) ||
		!strings.HasPrefix(rec.URL, "http://127.0.0.1:") {
		return ""
	}
	client := &http.Client{Timeout: 600 * time.Millisecond}
	resp, err := client.Get(rec.URL + "/health")
	if err != nil {
		return ""
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	return rec.URL
}
