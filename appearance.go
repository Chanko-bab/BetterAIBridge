package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 外观：每个智能体一本背景图册 + 字体 / 字号 + 浓淡。
//
// 图册就是 entity/appearance 目录里的图片文件（平铺，不分子目录），旧版的
// background.* 直接就是一个图册项，不需要迁移。配置只记「当前用哪张」。
const (
	appearanceDirName    = "appearance"
	appearanceConfigName = "appearance.json"
	maxBackgroundBytes   = 24 << 20
	defaultBgOpacity     = 1.0
	maxGalleryImages     = 24
)

// Appearance is the per-agent backdrop + typography setting.
type Appearance struct {
	Image     string  `json:"image,omitempty"`    // 当前图册项；空 = 用自带默认图
	Opacity   float64 `json:"opacity"`            //
	Font      string  `json:"font,omitempty"`     // 字体名，白名单内
	FontSize  int     `json:"fontSize,omitempty"` // 100 / 110 / 120（百分比）
	Theme     string  `json:"theme,omitempty"`    // light / dark / system；空 = light
	UpdatedAt string  `json:"updatedAt,omitempty"`
}

// AppearanceImage is one entry in the gallery.
type AppearanceImage struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	UpdatedAt string `json:"updatedAt"`
	Active    bool   `json:"active"`
}

// appearanceFonts 是允许写进配置的字体，键是 CSS font-family。
var appearanceFonts = map[string]string{
	"":                   "系统默认",
	"Microsoft YaHei UI": "微软雅黑 UI",
	"Microsoft YaHei":    "微软雅黑",
	"DengXian":           "等线",
	"SimSun":             "宋体",
	"Segoe UI":           "Segoe UI",
}

func appearanceDir(agentDir string) string {
	return filepath.Join(agentDir, "entity", appearanceDirName)
}

func appearanceConfigPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", appearanceConfigName)
}

func clampOpacity(v float64) float64 {
	if v < 0.3 {
		return 0.3
	}
	if v > 1 {
		return 1
	}
	return v
}

// normalizeFontSize 只接受 100 / 110 / 120；其它值回落 100。
func normalizeFontSize(n int) int {
	switch n {
	case 110, 120:
		return n
	default:
		return 100
	}
}

func normalizeFont(name string) string {
	name = strings.TrimSpace(name)
	if _, ok := appearanceFonts[name]; ok {
		return name
	}
	return ""
}

func safeImageName(name string) bool {
	return name != "" &&
		filepath.Base(name) == name &&
		!strings.ContainsAny(name, `\/:`)
}

func isGalleryImage(name string) bool {
	if !safeImageName(name) {
		return false
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".gif":
		return true
	default:
		return false
	}
}

// listGallery 按修改时间倒序返回图册项；坏文件跳过，不报错。
func listGallery(agentDir string) []AppearanceImage {
	entries, err := os.ReadDir(appearanceDir(agentDir))
	if err != nil {
		return []AppearanceImage{}
	}
	out := make([]AppearanceImage, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() || !isGalleryImage(e.Name()) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		out = append(out, AppearanceImage{
			Name:      e.Name(),
			Size:      info.Size(),
			UpdatedAt: info.ModTime().Format(time.RFC3339),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt > out[j].UpdatedAt })
	return out
}

func loadAppearance(agentDir string) Appearance {
	app := Appearance{Opacity: defaultBgOpacity}
	if data, err := os.ReadFile(appearanceConfigPath(agentDir)); err == nil {
		_ = json.Unmarshal(data, &app)
	}
	app.Opacity = clampOpacity(app.Opacity)
	app.Font = normalizeFont(app.Font)
	app.FontSize = normalizeFontSize(app.FontSize)
	app.Theme = normalizeTheme(app.Theme)
	if app.Image != "" {
		if !isGalleryImage(app.Image) {
			app.Image = ""
		} else if info, err := os.Stat(filepath.Join(appearanceDir(agentDir), app.Image)); err != nil || info.IsDir() {
			app.Image = ""
		}
	}
	return app
}

func saveAppearance(agentDir string, app Appearance) error {
	app.Opacity = clampOpacity(app.Opacity)
	app.Font = normalizeFont(app.Font)
	app.FontSize = normalizeFontSize(app.FontSize)
	data, err := json.MarshalIndent(app, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(appearanceConfigPath(agentDir), append(data, '\n'), 0o644)
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.tmp-%d", path, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func decodeBackgroundDataURL(dataURL string) ([]byte, string, error) {
	comma := strings.IndexByte(dataURL, ',')
	if comma < 0 || !strings.HasPrefix(dataURL, "data:") {
		return nil, "", errors.New("图片数据格式不对")
	}
	head := dataURL[:comma]
	if !strings.Contains(head, ";base64") {
		return nil, "", errors.New("只支持 base64 图片")
	}
	raw, err := base64.StdEncoding.DecodeString(dataURL[comma+1:])
	if err != nil {
		return nil, "", errors.New("图片解码失败")
	}
	if len(raw) == 0 {
		return nil, "", errors.New("图片是空的")
	}
	if len(raw) > maxBackgroundBytes {
		return nil, "", errors.New("图片太大，上限 24 MB")
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, "", errors.New("不是能识别的图片")
	}
	if cfg.Width < 320 || cfg.Height < 240 {
		return nil, "", errors.New("图片太小，至少 320×240")
	}
	switch format {
	case "png":
		return raw, ".png", nil
	case "jpeg":
		return raw, ".jpg", nil
	case "gif":
		return raw, ".gif", nil
	default:
		return nil, "", errors.New("只支持 PNG / JPEG / GIF")
	}
}

// saveBackground 往图册里加一张并切到它；同名只可能来自同一纳秒，直接覆盖。
func saveBackground(agentDir, dataURL string, opacity float64) (Appearance, error) {
	raw, ext, err := decodeBackgroundDataURL(dataURL)
	if err != nil {
		return Appearance{}, err
	}
	dir := appearanceDir(agentDir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Appearance{}, err
	}
	if len(listGallery(agentDir)) >= maxGalleryImages {
		return Appearance{}, fmt.Errorf("图册最多 %d 张，先删一张再导入", maxGalleryImages)
	}
	name := fmt.Sprintf("bg-%d%s", time.Now().UnixNano(), ext)
	if err := writeFileAtomic(filepath.Join(dir, name), raw, 0o644); err != nil {
		return Appearance{}, err
	}
	app := loadAppearance(agentDir)
	app.Image = name
	app.Opacity = clampOpacity(opacity)
	app.UpdatedAt = time.Now().Format(time.RFC3339)
	if err := saveAppearance(agentDir, app); err != nil {
		return Appearance{}, err
	}
	return app, nil
}

// useBackground 切换图册项；name 为空表示回到自带默认图。
func useBackground(agentDir, name string) (Appearance, error) {
	app := loadAppearance(agentDir)
	if name != "" {
		if !isGalleryImage(name) {
			return Appearance{}, errors.New("图片名不合法")
		}
		if _, err := os.Stat(filepath.Join(appearanceDir(agentDir), name)); err != nil {
			return Appearance{}, errors.New("这张图不在图册里")
		}
	}
	app.Image = name
	app.UpdatedAt = time.Now().Format(time.RFC3339)
	if err := saveAppearance(agentDir, app); err != nil {
		return Appearance{}, err
	}
	return app, nil
}

// deleteBackground 从图册里删掉一张；删的是当前图就回到默认。
func deleteBackground(agentDir, name string) (Appearance, error) {
	if !isGalleryImage(name) {
		return Appearance{}, errors.New("图片名不合法")
	}
	app := loadAppearance(agentDir)
	if err := os.Remove(filepath.Join(appearanceDir(agentDir), name)); err != nil && !os.IsNotExist(err) {
		return Appearance{}, err
	}
	if app.Image == name {
		app.Image = ""
		app.UpdatedAt = time.Now().Format(time.RFC3339)
		if err := saveAppearance(agentDir, app); err != nil {
			return Appearance{}, err
		}
	}
	return app, nil
}

// resetBackground 只把当前图切回默认，不删图册里的图。
func resetBackground(agentDir string) error {
	app := loadAppearance(agentDir)
	app.Image = ""
	app.UpdatedAt = time.Now().Format(time.RFC3339)
	return saveAppearance(agentDir, app)
}

// serveBackground 把图册里的一张发给 webview；name 为空用当前图。
func serveBackground(w http.ResponseWriter, r *http.Request, agentDir, name string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if name == "" {
		name = loadAppearance(agentDir).Image
	}
	if name == "" || !isGalleryImage(name) {
		http.NotFound(w, r)
		return
	}
	path := filepath.Join(appearanceDir(agentDir), name)
	f, err := os.Open(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, name, info.ModTime(), f)
}

// handleBackground serves the current agent's backdrop to the webview. The
// kernel already listens on loopback only, so no extra token is needed here.
func (k *Kernel) handleBackground(w http.ResponseWriter, r *http.Request) {
	serveBackground(w, r, k.agentDir, r.URL.Query().Get("img"))
}

// ---- AppService surface ----

func (s *AppService) appearanceAgentDir() (string, error) {
	if s.slug == "" {
		return "", errors.New("只有控制面板能改外观")
	}
	return s.store.AgentDir(s.slug), nil
}

// Appearance reports the active backdrop, typography and gallery size.
func (s *AppService) Appearance() map[string]any {
	out := map[string]any{
		"started":  false,
		"hasImage": false,
		"opacity":  defaultBgOpacity,
		"version":  "",
		"font":     "",
		"fontSize": 100,
		"theme":    "light",
		"images":   0,
	}
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return out
	}
	app := loadAppearance(dir)
	out["started"] = true
	out["opacity"] = app.Opacity
	out["font"] = app.Font
	out["fontSize"] = app.FontSize
	if app.Theme != "" {
		out["theme"] = app.Theme
	}
	out["images"] = len(listGallery(dir))
	if app.Image != "" {
		out["hasImage"] = true
		out["image"] = app.Image
		out["version"] = app.UpdatedAt
	}
	return out
}

// AppearanceGallery lists every picture in the album, newest first.
func (s *AppService) AppearanceGallery() []AppearanceImage {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return []AppearanceImage{}
	}
	app := loadAppearance(dir)
	out := listGallery(dir)
	for i := range out {
		out[i].Active = out[i].Name != "" && out[i].Name == app.Image
	}
	return out
}

// SaveBackground stores a data URL chosen in the webview. The bytes never
// leave this machine.
func (s *AppService) SaveBackground(dataURL string, opacity float64) (Appearance, error) {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return Appearance{}, err
	}
	return saveBackground(dir, dataURL, opacity)
}

// UseBackground switches to one gallery image; empty = shipped default.
func (s *AppService) UseBackground(name string) (Appearance, error) {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return Appearance{}, err
	}
	return useBackground(dir, name)
}

// DeleteBackground removes one gallery image.
func (s *AppService) DeleteBackground(name string) (Appearance, error) {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return Appearance{}, err
	}
	return deleteBackground(dir, name)
}

// ResetBackground goes back to the shipped default image, keeping the album.
func (s *AppService) ResetBackground() error {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return err
	}
	return resetBackground(dir)
}

// SetBackgroundOpacity only changes the 浓淡 slider.
func (s *AppService) SetBackgroundOpacity(opacity float64) error {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return err
	}
	app := loadAppearance(dir)
	app.Opacity = clampOpacity(opacity)
	app.UpdatedAt = time.Now().Format(time.RFC3339)
	return saveAppearance(dir, app)
}

// SaveTypography stores font family and zoom level (100 / 110 / 120).
func (s *AppService) SaveTypography(font string, fontSize int) (Appearance, error) {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return Appearance{}, err
	}
	app := loadAppearance(dir)
	app.Font = normalizeFont(font)
	app.FontSize = normalizeFontSize(fontSize)
	app.UpdatedAt = time.Now().Format(time.RFC3339)
	if err := saveAppearance(dir, app); err != nil {
		return Appearance{}, err
	}
	return app, nil
}

// normalizeTheme keeps the theme inside the three values the panel offers.
// 空值按 light 存，这样未设置过的智能体行为与旧版本一致。
func normalizeTheme(theme string) string {
	switch strings.ToLower(strings.TrimSpace(theme)) {
	case "dark":
		return "dark"
	case "system":
		return "system"
	default:
		return "light"
	}
}

// SaveTheme stores the panel theme for this agent.主题跟着智能体走，
// 同一个人换智能体时会看到各自的口味，而不是全局面板一套。
func (s *AppService) SaveTheme(theme string) (Appearance, error) {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return Appearance{}, err
	}
	app := loadAppearance(dir)
	app.Theme = normalizeTheme(theme)
	app.UpdatedAt = time.Now().Format(time.RFC3339)
	if err := saveAppearance(dir, app); err != nil {
		return Appearance{}, err
	}
	return app, nil
}
