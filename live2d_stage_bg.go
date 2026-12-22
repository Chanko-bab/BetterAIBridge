package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 立绘舞台自己的背景图册（独立于外观页）。
//
// 用户口径：外观界面背景的「逻辑」在立绘舞台再做一套，切换处仍在立绘页；
// 两边图库/配置完全独立（entity/live2d-bg/ + entity/config/live2d_bg.json），
// 互不覆盖。默认没有背景：舞台自身透明（露出页面底），独立窗整窗透明，
// 不再使用外观的 --bg-image / 默认 bab-bg。校验/尺寸/数量上限复用外观背景同一套。
const (
	stageBgDirName    = "live2d-bg"
	stageBgConfigName = "live2d_bg.json"
	stageBgRoute      = "/stage-bg/"
)

type stageBackground struct {
	Image     string  `json:"image,omitempty"`
	Opacity   float64 `json:"opacity"`
	UpdatedAt string  `json:"updatedAt,omitempty"`
}

func stageBgDir(agentDir string) string {
	return filepath.Join(agentDir, "entity", stageBgDirName)
}

func stageBgConfigPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", stageBgConfigName)
}

func listStageBgGallery(agentDir string) []AppearanceImage {
	entries, err := os.ReadDir(stageBgDir(agentDir))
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

// loadStageBackground 默认无背景（Image 空）；坏 JSON / 不存在的图都退回无背景。
func loadStageBackground(agentDir string) stageBackground {
	sb := stageBackground{Opacity: defaultBgOpacity}
	if data, err := os.ReadFile(stageBgConfigPath(agentDir)); err == nil {
		_ = json.Unmarshal(data, &sb)
	}
	sb.Opacity = clampOpacity(sb.Opacity)
	if sb.Image != "" {
		if !isGalleryImage(sb.Image) {
			sb.Image = ""
		} else if info, err := os.Stat(filepath.Join(stageBgDir(agentDir), sb.Image)); err != nil || info.IsDir() {
			sb.Image = ""
		}
	}
	return sb
}

func saveStageBackground(agentDir string, sb stageBackground) error {
	sb.Opacity = clampOpacity(sb.Opacity)
	data, err := json.MarshalIndent(sb, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(stageBgConfigPath(agentDir), append(data, '\n'), 0o644)
}

// saveStageBgImage 往舞台图册加一张并切到它（校验复用外观背景的 decodeBackgroundDataURL）。
func saveStageBgImage(agentDir, dataURL string, opacity float64) (stageBackground, error) {
	raw, ext, err := decodeBackgroundDataURL(dataURL)
	if err != nil {
		return stageBackground{}, err
	}
	dir := stageBgDir(agentDir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return stageBackground{}, err
	}
	if len(listStageBgGallery(agentDir)) >= maxGalleryImages {
		return stageBackground{}, fmt.Errorf("舞台背景图册最多 %d 张，先删一张再导入", maxGalleryImages)
	}
	name := fmt.Sprintf("stage-bg-%d%s", time.Now().UnixNano(), ext)
	if err := writeFileAtomic(filepath.Join(dir, name), raw, 0o644); err != nil {
		return stageBackground{}, err
	}
	sb := loadStageBackground(agentDir)
	sb.Image = name
	sb.Opacity = clampOpacity(opacity)
	sb.UpdatedAt = time.Now().Format(time.RFC3339Nano)
	if err := saveStageBackground(agentDir, sb); err != nil {
		return stageBackground{}, err
	}
	return sb, nil
}

// useStageBg 切图；name 为空表示「无背景」（舞台/独立窗透明）。
func useStageBg(agentDir, name string) (stageBackground, error) {
	sb := loadStageBackground(agentDir)
	if name != "" {
		if !isGalleryImage(name) {
			return stageBackground{}, errors.New("图片名不合法")
		}
		if _, err := os.Stat(filepath.Join(stageBgDir(agentDir), name)); err != nil {
			return stageBackground{}, errors.New("这张图不在舞台背景图册里")
		}
	}
	sb.Image = name
	sb.UpdatedAt = time.Now().Format(time.RFC3339Nano)
	if err := saveStageBackground(agentDir, sb); err != nil {
		return stageBackground{}, err
	}
	return sb, nil
}

func deleteStageBg(agentDir, name string) (stageBackground, error) {
	if !isGalleryImage(name) {
		return stageBackground{}, errors.New("图片名不合法")
	}
	sb := loadStageBackground(agentDir)
	if err := os.Remove(filepath.Join(stageBgDir(agentDir), name)); err != nil && !os.IsNotExist(err) {
		return stageBackground{}, err
	}
	if sb.Image == name {
		sb.Image = ""
		sb.UpdatedAt = time.Now().Format(time.RFC3339Nano)
		if err := saveStageBackground(agentDir, sb); err != nil {
			return stageBackground{}, err
		}
	}
	return sb, nil
}

func setStageBgOpacity(agentDir string, opacity float64) error {
	sb := loadStageBackground(agentDir)
	sb.Opacity = clampOpacity(opacity)
	sb.UpdatedAt = time.Now().Format(time.RFC3339Nano)
	return saveStageBackground(agentDir, sb)
}

// serveStageBackgroundFiles 只读地暴露 /stage-bg/<slug>/<image>：
// 由 Wails 资产层（main.go 的 live2DAwareAssets）转发，主窗口与独立窗同源可用，不依赖内核端口。
func serveStageBackgroundFiles(root string) http.HandlerFunc {
	base := filepath.Join(root, "agents")
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		rest := strings.TrimPrefix(r.URL.Path, stageBgRoute)
		parts := strings.SplitN(rest, "/", 2)
		if len(parts) != 2 || !live2DSlugPattern.MatchString(parts[0]) || !isGalleryImage(parts[1]) {
			http.NotFound(w, r)
			return
		}
		path := filepath.Join(base, parts[0], "entity", stageBgDirName, parts[1])
		f, err := os.Open(path)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil || info.IsDir() {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		http.ServeContent(w, r, parts[1], info.ModTime(), f)
	}
}

// ---- AppService surface ----

func (s *AppService) stageBgAgentDir() (string, error) {
	if s.slug == "" {
		return "", errors.New("只有控制面板能改舞台背景")
	}
	return s.store.AgentDir(s.slug), nil
}

// StageBackground reports the live2d stage's own backdrop (independent from Appearance).
func (s *AppService) StageBackground() map[string]any {
	out := map[string]any{
		"started":  false,
		"hasImage": false,
		"opacity":  defaultBgOpacity,
		"version":  "",
		"images":   0,
	}
	dir, err := s.stageBgAgentDir()
	if err != nil {
		return out
	}
	sb := loadStageBackground(dir)
	out["started"] = true
	out["opacity"] = sb.Opacity
	out["images"] = len(listStageBgGallery(dir))
	if sb.Image != "" {
		out["hasImage"] = true
		out["image"] = sb.Image
		out["version"] = sb.UpdatedAt
	}
	return out
}

// StageBackgroundGallery lists the stage backdrop album, newest first.
func (s *AppService) StageBackgroundGallery() []AppearanceImage {
	dir, err := s.stageBgAgentDir()
	if err != nil {
		return []AppearanceImage{}
	}
	sb := loadStageBackground(dir)
	out := listStageBgGallery(dir)
	for i := range out {
		out[i].Active = out[i].Name != "" && out[i].Name == sb.Image
	}
	return out
}

// SaveStageBackground stores a data URL into the stage album and switches to it.
func (s *AppService) SaveStageBackground(dataURL string, opacity float64) error {
	dir, err := s.stageBgAgentDir()
	if err != nil {
		return err
	}
	_, err = saveStageBgImage(dir, dataURL, opacity)
	return err
}

// UseStageBackground switches to a stage album image; empty = no background (transparent).
func (s *AppService) UseStageBackground(name string) error {
	dir, err := s.stageBgAgentDir()
	if err != nil {
		return err
	}
	_, err = useStageBg(dir, name)
	return err
}

// DeleteStageBackground removes one stage album image (active -> no background).
func (s *AppService) DeleteStageBackground(name string) error {
	dir, err := s.stageBgAgentDir()
	if err != nil {
		return err
	}
	_, err = deleteStageBg(dir, name)
	return err
}

// SetStageBackgroundOpacity only changes the stage backdrop opacity.
func (s *AppService) SetStageBackgroundOpacity(opacity float64) error {
	dir, err := s.stageBgAgentDir()
	if err != nil {
		return err
	}
	return setStageBgOpacity(dir, opacity)
}
