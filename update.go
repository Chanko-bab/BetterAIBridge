package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type UpdateInfo struct {
	Current     string `json:"current"`
	Latest      string `json:"latest"`
	Available   bool   `json:"available"`
	URL         string `json:"url,omitempty"`
	Notes       string `json:"notes,omitempty"`
	AssetName   string `json:"assetName,omitempty"`
	AssetURL    string `json:"assetUrl,omitempty"`
	AssetSHA256 string `json:"assetSha256,omitempty"`
	AssetSHAURL string `json:"assetShaUrl,omitempty"`
	CheckedAt   string `json:"checkedAt"`
}

type githubRelease struct {
	TagName string        `json:"tag_name"`
	HTMLURL string        `json:"html_url"`
	Body    string        `json:"body"`
	Assets  []githubAsset `json:"assets"`
}

type githubAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
	Digest             string `json:"digest"`
}

// CheckUpdate reads the latest GitHub release (or BAB_UPDATE_URL) and compares
// its tag with the running build. It never downloads or executes anything.
func CheckUpdate() (UpdateInfo, error) {
	endpoint := strings.TrimSpace(os.Getenv("BAB_UPDATE_URL"))
	if endpoint == "" {
		endpoint = "https://api.github.com/repos/Chanko-bab/BetterAIBridge/releases/latest"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return UpdateInfo{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "BetterAIBridge/"+appVersion)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return UpdateInfo{}, fmt.Errorf("检查更新失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return UpdateInfo{}, fmt.Errorf("检查更新失败: HTTP %d", resp.StatusCode)
	}
	var rel githubRelease
	if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil {
		return UpdateInfo{}, fmt.Errorf("更新信息解析失败: %w", err)
	}
	latest := strings.TrimSpace(rel.TagName)
	if latest == "" {
		return UpdateInfo{}, fmt.Errorf("更新信息没有版本号")
	}
	info := UpdateInfo{
		Current:   appVersion,
		Latest:    strings.TrimPrefix(latest, "v"),
		Available: compareVersion(latest, appVersion) > 0,
		URL:       rel.HTMLURL,
		Notes:     strings.TrimSpace(rel.Body),
		CheckedAt: time.Now().Format(time.RFC3339),
	}
	var checksumURL string
	for _, a := range rel.Assets {
		lower := strings.ToLower(a.Name)
		if strings.HasSuffix(lower, ".exe") && strings.Contains(lower, "setup") {
			info.AssetName = a.Name
			info.AssetURL = a.BrowserDownloadURL
			info.AssetSHA256 = strings.TrimPrefix(strings.TrimSpace(a.Digest), "sha256:")
			continue
		}
		if checksumURL == "" && (strings.HasSuffix(lower, ".sha256") || strings.Contains(lower, "sha256sum")) {
			checksumURL = a.BrowserDownloadURL
			info.AssetSHAURL = checksumURL
		}
	}
	return info, nil
}

func (s *AppService) DownloadUpdate() (string, error) {
	info, err := CheckUpdate()
	if err != nil {
		return "", err
	}
	return DownloadUpdate(s.store.Root, info)
}

func (s *AppService) InstallUpdate() (string, error) {
	p, err := s.DownloadUpdate()
	if err != nil {
		return "", err
	}
	if err := exec.Command(p).Start(); err != nil {
		return "", fmt.Errorf("启动安装器失败: %w", err)
	}
	if s.quit != nil {
		time.AfterFunc(400*time.Millisecond, s.quit)
	}
	return p, nil
}

func fetchChecksum(endpoint, assetName string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "BetterAIBridge/"+appVersion)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("下载校验文件失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("下载校验文件失败: HTTP %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	var fallback string
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		for i, f := range fields {
			f = strings.TrimPrefix(f, "*")
			if len(f) == 64 && isHex(f) {
				if i+1 < len(fields) && filepath.Base(strings.TrimSpace(fields[i+1])) == assetName {
					return f, nil
				}
				if fallback == "" {
					fallback = f
				}
			}
		}
	}
	if fallback != "" {
		return fallback, nil
	}
	return "", fmt.Errorf("校验文件里没有 %s 的 sha256", assetName)
}

func isHex(s string) bool {
	for _, r := range s {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')) {
			return false
		}
	}
	return true
}

// DownloadUpdate saves the installer asset under <data-root>/updates and
// verifies its sha256 when the release provides one. It never executes it.
func DownloadUpdate(dataRoot string, info UpdateInfo) (string, error) {
	if !info.Available {
		return "", fmt.Errorf("当前没有可用更新")
	}
	if info.AssetURL == "" {
		return "", fmt.Errorf("这个版本没有可下载的安装包")
	}
	u, err := url.Parse(info.AssetURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return "", fmt.Errorf("更新地址无效")
	}
	name := path.Base(u.Path)
	if name == "" || name == "." || name == "/" {
		name = "BetterAIBridge-Setup.exe"
	}
	name = filepath.Base(name)
	if !strings.HasSuffix(strings.ToLower(name), ".exe") {
		return "", fmt.Errorf("更新资源不是 exe")
	}
	expected := info.AssetSHA256
	if expected == "" && info.AssetSHAURL != "" {
		expected, err = fetchChecksum(info.AssetSHAURL, name)
		if err != nil {
			return "", err
		}
	}
	if expected == "" && strings.TrimSpace(os.Getenv("BAB_ALLOW_UNVERIFIED_UPDATE")) != "1" {
		return "", fmt.Errorf("更新包没有 sha256，已拒绝下载；设置 BAB_ALLOW_UNVERIFIED_UPDATE=1 可跳过")
	}
	dir := filepath.Join(dataRoot, "updates")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, info.AssetURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "BetterAIBridge/"+appVersion)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("下载更新失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("下载更新失败: HTTP %d", resp.StatusCode)
	}
	tmp, err := os.CreateTemp(dir, ".update-*.part")
	if err != nil {
		return "", err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(tmp, h), resp.Body); err != nil {
		tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	got := hex.EncodeToString(h.Sum(nil))
	if expected != "" && !strings.EqualFold(got, expected) {
		return "", fmt.Errorf("更新包校验失败：期望 %s，实际 %s", expected, got)
	}
	out := filepath.Join(dir, name)
	if err := os.Rename(tmpName, out); err != nil {
		// Windows cannot rename over an existing file; replace it explicitly.
		_ = os.Remove(out)
		if err := os.Rename(tmpName, out); err != nil {
			return "", err
		}
	}
	return out, nil
}

// compareVersion compares dotted numeric versions; a pre-release suffix sorts
// below the release with the same numbers (0.7.0-next < 0.7.0).
func compareVersion(a, b string) int {
	pa, preA := splitVersion(a)
	pb, preB := splitVersion(b)
	for i := 0; i < 3; i++ {
		if pa[i] != pb[i] {
			if pa[i] > pb[i] {
				return 1
			}
			return -1
		}
	}
	if preA == preB {
		return 0
	}
	if preA == "" {
		return 1
	}
	if preB == "" {
		return -1
	}
	if preA > preB {
		return 1
	}
	return -1
}

func splitVersion(v string) ([3]int, string) {
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	main, pre, _ := strings.Cut(v, "-")
	parts := strings.Split(main, ".")
	var out [3]int
	for i := 0; i < 3 && i < len(parts); i++ {
		out[i], _ = strconv.Atoi(parts[i])
	}
	return out, pre
}

func (s *AppService) CheckUpdate() (UpdateInfo, error) {
	return CheckUpdate()
}
