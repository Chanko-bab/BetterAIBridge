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
	"strings"
	"time"
)

// 外观目前只有一件事：每个智能体自己的一张背景图 + 浓淡。
// 图片放在 entity/appearance 下，跟智能体一起被导出/备份；配置只记文件名。
const (
	appearanceDirName    = "appearance"
	appearanceConfigName = "appearance.json"
	maxBackgroundBytes   = 24 << 20
	defaultBgOpacity     = 1.0
)

// Appearance is the per-agent backdrop setting.
type Appearance struct {
	Image     string  `json:"image,omitempty"`
	Opacity   float64 `json:"opacity"`
	UpdatedAt string  `json:"updatedAt,omitempty"`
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

func safeImageName(name string) bool {
	return name != "" &&
		filepath.Base(name) == name &&
		!strings.ContainsAny(name, `\/:`)
}

func loadAppearance(agentDir string) Appearance {
	app := Appearance{Opacity: defaultBgOpacity}
	if data, err := os.ReadFile(appearanceConfigPath(agentDir)); err == nil {
		_ = json.Unmarshal(data, &app)
	}
	app.Opacity = clampOpacity(app.Opacity)
	if app.Image != "" {
		if !safeImageName(app.Image) {
			app.Image = ""
		} else if info, err := os.Stat(filepath.Join(appearanceDir(agentDir), app.Image)); err != nil || info.IsDir() {
			app.Image = ""
		}
	}
	return app
}

func saveAppearance(agentDir string, app Appearance) error {
	app.Opacity = clampOpacity(app.Opacity)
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

func saveBackground(agentDir, dataURL string, opacity float64) (Appearance, error) {
	raw, ext, err := decodeBackgroundDataURL(dataURL)
	if err != nil {
		return Appearance{}, err
	}
	dir := appearanceDir(agentDir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Appearance{}, err
	}
	name := "background" + ext
	if err := writeFileAtomic(filepath.Join(dir, name), raw, 0o644); err != nil {
		return Appearance{}, err
	}
	// 换扩展名时把旧图删掉，目录里只留一张。
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if strings.HasPrefix(e.Name(), "background.") && e.Name() != name {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	app := Appearance{
		Image:     name,
		Opacity:   clampOpacity(opacity),
		UpdatedAt: time.Now().Format(time.RFC3339),
	}
	if err := saveAppearance(agentDir, app); err != nil {
		return Appearance{}, err
	}
	return app, nil
}

func resetBackground(agentDir string) error {
	app := loadAppearance(agentDir)
	if app.Image != "" {
		_ = os.Remove(filepath.Join(appearanceDir(agentDir), app.Image))
	}
	app = Appearance{Opacity: app.Opacity, UpdatedAt: time.Now().Format(time.RFC3339)}
	return saveAppearance(agentDir, app)
}

// handleBackground serves the current agent's backdrop to the webview. The
// kernel already listens on loopback only, so no extra token is needed here.
func (k *Kernel) handleBackground(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	app := loadAppearance(k.agentDir)
	if app.Image == "" {
		http.NotFound(w, r)
		return
	}
	path := filepath.Join(appearanceDir(k.agentDir), app.Image)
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
	http.ServeContent(w, r, app.Image, info.ModTime(), f)
}

// ---- AppService surface ----

func (s *AppService) appearanceAgentDir() (string, error) {
	if s.slug == "" {
		return "", errors.New("只有控制面板能改背景")
	}
	return s.store.AgentDir(s.slug), nil
}

// Appearance reports whether the agent has a custom backdrop.
func (s *AppService) Appearance() map[string]any {
	out := map[string]any{
		"started":  false,
		"hasImage": false,
		"opacity":  defaultBgOpacity,
		"version":  "",
	}
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return out
	}
	app := loadAppearance(dir)
	out["started"] = true
	out["opacity"] = app.Opacity
	if app.Image != "" {
		out["hasImage"] = true
		out["version"] = app.UpdatedAt
	}
	return out
}

// SaveBackground stores a data URL chosen in the webview. The bytes never
// leave this machine.
func (s *AppService) SaveBackground(dataURL string, opacity float64) (map[string]any, error) {
	dir, err := s.appearanceAgentDir()
	if err != nil {
		return nil, err
	}
	app, err := saveBackground(dir, dataURL, opacity)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"hasImage": true,
		"opacity":  app.Opacity,
		"version":  app.UpdatedAt,
		"image":    app.Image,
	}, nil
}

// ResetBackground goes back to the shipped default image.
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
