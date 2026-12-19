package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// ModuleDep 声明一个安装期依赖：从 source 下载（sha256 校验、按 size 校验大小），
// 解包后写到 target（相对模组目录）。installer 只展示、不执行。
type ModuleDep struct {
	// Source 是归属键（web_bridge / voice / pbab:<url>），installer 按它合并展示。
	Source string `json:"source"`
	// URLs 是候选地址，按顺序尝试。
	URLs []string `json:"urls"`
	// SHA256 是下载内容的摘要，缓存目录名以它为准。
	SHA256 string `json:"sha256"`
	// Size 是下载字节数；>0 时校验大小。
	Size int64 `json:"size,omitempty"`
	// Target 是解包落点，相对模组目录；空 = 用 url base 推断。
	Target string `json:"target,omitempty"`
	// License 只记录，不在 UI 做法律判断。
	License string `json:"license,omitempty"`
	// For 是备注（人读），例如「语音合成模型」。
	For string `json:"for,omitempty"`
}

// ModuleDepStatus 是安装前检查时展示的一行依赖：已缓存 / 需下载 / 声明有误。
type ModuleDepStatus struct {
	Source string `json:"source"`
	Status string `json:"status"` // cached / download / error
	Cached bool   `json:"cached"`
	Bytes  int64  `json:"bytes"`
	// Was 是检查时发现的最短缓存过期时间（小时）；0 表示不过期。
	Was     int64  `json:"was,omitempty"`
	SHA256  string `json:"sha256,omitempty"`
	Size    int64  `json:"size,omitempty"`
	Target  string `json:"target,omitempty"`
	License string `json:"license,omitempty"`
	Error   string `json:"error,omitempty"`
}

var (
	depSHA256Re = regexp.MustCompile(`^[0-9a-f]{64}$`)
	depSourceRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)
	depHostRe   = regexp.MustCompile(`^[a-z0-9]`)
)

// parseDeps 校验并整理清单里的 deps：去空 source/urls、规整大小写、推导 target。
// 任何一条非法都返回错误（整个安装拒绝，避免半装状态）。
func parseDeps(deps []ModuleDep) ([]*ModuleDep, error) {
	out := make([]*ModuleDep, 0, len(deps))
	seen := map[string]bool{}
	for i := range deps {
		dep := deps[i]
		dep.Source = strings.TrimSpace(dep.Source)
		if dep.Source == "" {
			return nil, fmt.Errorf("deps[%d]：source 为空", i)
		}
		if !depSourceRe.MatchString(dep.Source) {
			return nil, fmt.Errorf("deps[%d]：source「%s」只能包含字母数字和 . _ -", i, dep.Source)
		}
		if seen[dep.Source] {
			return nil, fmt.Errorf("deps[%d]：source「%s」重复", i, dep.Source)
		}
		seen[dep.Source] = true
		if dep.SHA256 == "" {
			return nil, fmt.Errorf("deps[%d]「%s」：缺少 sha256", i, dep.Source)
		}
		dep.SHA256 = strings.ToLower(strings.TrimSpace(dep.SHA256))
		if !depSHA256Re.MatchString(dep.SHA256) {
			return nil, fmt.Errorf("deps[%d]「%s」：sha256 必须是 64 位小写十六进制", i, dep.Source)
		}
		if len(dep.URLs) == 0 {
			return nil, fmt.Errorf("deps[%d]「%s」：urls 为空", i, dep.Source)
		}
		urls := make([]string, 0, len(dep.URLs))
		for _, raw := range dep.URLs {
			u, err := parseDepURL(raw)
			if err != nil {
				return nil, fmt.Errorf("deps[%d]「%s」：%v", i, dep.Source, err)
			}
			urls = append(urls, u)
		}
		dep.URLs = urls
		if dep.Size < 0 {
			return nil, fmt.Errorf("deps[%d]「%s」：size 不能为负", i, dep.Source)
		}
		dep.Target = strings.TrimSpace(dep.Target)
		if dep.Target == "" {
			dep.Target = targetFromURL(dep.URLs[0])
		}
		clean, err := cleanDepTarget(dep.Target)
		if err != nil {
			return nil, fmt.Errorf("deps[%d]「%s」：%v", i, dep.Source, err)
		}
		dep.Target = clean
		dep.License = strings.TrimSpace(dep.License)
		out = append(out, &dep)
	}
	return out, nil
}

// parseDepURL 只接受 https（开发期允许 http://127.0.0.1），拒绝 userinfo、非绝对地址。
func parseDepURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("url 解析失败：%v", err)
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost")) {
		return "", fmt.Errorf("url 只允许 https（或本机 http）：%s", raw)
	}
	if u.Host == "" || !depHostRe.MatchString(strings.ToLower(u.Hostname())) {
		return "", fmt.Errorf("url 缺主机名：%s", raw)
	}
	if u.User != nil {
		return "", fmt.Errorf("url 不允许携带账号信息：%s", raw)
	}
	if u.Fragment != "" {
		u.Fragment = ""
	}
	return u.String(), nil
}

// cleanDepTarget 规整为相对模组目录的路径：禁止绝对路径、盘符、..、NUL。
func cleanDepTarget(target string) (string, error) {
	if strings.ContainsAny(target, "\x00") {
		return "", fmt.Errorf("target 含非法字符")
	}
	lower := strings.ToLower(target)
	if len(lower) >= 2 && lower[1] == ':' {
		return "", fmt.Errorf("target 不能是绝对路径：%s", target)
	}
	if strings.HasPrefix(target, "/") || strings.HasPrefix(target, "\\") {
		return "", fmt.Errorf("target 不能是绝对路径：%s", target)
	}
	parts := strings.Split(strings.ReplaceAll(target, "\\", "/"), "/")
	clean := make([]string, 0, len(parts))
	for _, p := range parts {
		switch p {
		case "", ".":
			continue
		case "..":
			return "", fmt.Errorf("target 不能包含 ..：%s", target)
		}
		clean = append(clean, p)
	}
	if len(clean) == 0 {
		return "", fmt.Errorf("target 为空")
	}
	out := filepath.ToSlash(strings.Join(clean, "/"))
	if strings.HasPrefix(out, "..") {
		return "", fmt.Errorf("target 越界：%s", target)
	}
	return out, nil
}

// targetFromURL 用 url 的 base 名推断 target；没有文件名时退化为 "payload"。
func targetFromURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "payload"
	}
	base := strings.TrimSpace(filepath.Base(u.Path))
	if base == "" || base == "." || base == "/" {
		return "payload"
	}
	if decoded, err := url.PathUnescape(base); err == nil && decoded != "" {
		base = decoded
	}
	return base
}

// validateModuleDeps 把 deps 的解析错误转成安装对话框可见的 BridgeIssue。
func validateModuleDeps(m ModuleManifest) []BridgeIssue {
	if len(m.Deps) == 0 {
		return nil
	}
	var out []BridgeIssue
	if _, err := parseDeps(m.Deps); err != nil {
		out = append(out, BridgeIssue{Module: m.ID, Field: "deps", Message: err.Error()})
	}
	for i, d := range m.Deps {
		if strings.TrimSpace(d.Source) == "" {
			continue // parseDeps 已报过一次，不重复
		}
		if len(d.URLs) == 0 {
			out = append(out, BridgeIssue{Module: m.ID, Field: fmt.Sprintf("deps[%d].urls", i), Message: "至少给一个下载地址"})
		}
	}
	return out
}

// sourceKey 返回 installer 聚合用的键：显式 source；未声明时用 url 主机名。
func sourceKey(dep *ModuleDep) string {
	if dep == nil {
		return ""
	}
	if s := strings.TrimSpace(dep.Source); s != "" {
		return s
	}
	if len(dep.URLs) > 0 {
		if u, err := url.Parse(dep.URLs[0]); err == nil && u.Hostname() != "" {
			return u.Hostname()
		}
	}
	return "unknown"
}

// depStatuses 给出安装前检查用的依赖状态（只读磁盘，不下载）。
func (s *Store) depStatuses(deps []*ModuleDep) []ModuleDepStatus {
	out := make([]ModuleDepStatus, 0, len(deps))
	for _, dep := range deps {
		st := ModuleDepStatus{
			Source:  dep.Source,
			Status:  "download",
			SHA256:  dep.SHA256,
			Size:    dep.Size,
			Target:  dep.Target,
			License: dep.License,
		}
		payload := filepath.Join(s.depCacheDir(dep.SHA256), "payload")
		if info, err := os.Stat(payload); err == nil && info.Mode().IsRegular() {
			if dep.Size == 0 || info.Size() == dep.Size {
				st.Status = "cached"
				st.Cached = true
				st.Bytes = info.Size()
			}
		}
		out = append(out, st)
	}
	return out
}

// depsManifest 是模组目录里 deps.json 的形状：安装时写下实际缓存位置，便于排查.
type depsManifest struct {
	Version int                 `json:"version"`
	Deps    []depsManifestEntry `json:"deps"`
}

type depsManifestEntry struct {
	Source  string `json:"source"`
	SHA256  string `json:"sha256"`
	Size    int64  `json:"size,omitempty"`
	Target  string `json:"target"`
	License string `json:"license,omitempty"`
	Payload string `json:"payload,omitempty"`
}

// writeDepsManifest 在模组目录写 deps.json（只读清单 + 缓存路径）。
func writeDepsManifest(moduleDir string, deps []*ModuleDep, s *Store) error {
	m := depsManifest{Version: 1}
	for _, dep := range deps {
		m.Deps = append(m.Deps, depsManifestEntry{
			Source:  dep.Source,
			SHA256:  dep.SHA256,
			Size:    dep.Size,
			Target:  dep.Target,
			License: dep.License,
			Payload: filepath.Join(s.depCacheDir(dep.SHA256), "payload"),
		})
	}
	body, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(moduleDir, "deps.json"), body, 0o644)
}
