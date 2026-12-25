// #托盘图标
/**
 * 职责：内置托盘预设目录、每智能体托盘图标的校验/落盘/读取。
 * 边界：不认识创建页和窗口；只给 AppService 提供预设列表，给托盘入口提供最终 PNG 字节。
 * 依赖：go:embed 的 assets/tray.png 与 assets/tray-presets/*.png、标准库 image/png。
 * 被谁调用：AppService.TrayIconPresets、CreateAgentFromDraft、main.runAgent。
 */
package main

import (
	"bytes"
	"embed"
	"encoding/base64"
	"fmt"
	"image"
	"image/png"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const (
	trayIconDefaultID     = "bluefish"
	trayIconCustom        = "custom"
	trayIconPresetPrefix  = "preset:"
	trayIconPixels        = 64
	trayIconMaxBytes      = 64 << 10
	trayIconConfigRelPath = "entity/config/tray-icon.png"
)

//go:embed assets/tray.png assets/tray-presets/*.png
var trayIconAssetsFS embed.FS

// trayIconPresetDef 是唯一一份内置目录：顺序就是创建页的展示顺序。
type trayIconPresetDef struct {
	ID    string
	Name  string
	Asset string
}

var trayIconPresetDefs = []trayIconPresetDef{
	{ID: trayIconDefaultID, Name: "小蓝鱼", Asset: "assets/tray.png"},
	{ID: "qingbo", Name: "青波鱼", Asset: "assets/tray-presets/tray-qingbo.png"},
	{ID: "yezhou", Name: "叶舟鱼", Asset: "assets/tray-presets/tray-yezhou.png"},
	{ID: "nuanyang", Name: "暖阳鱼", Asset: "assets/tray-presets/tray-nuanyang.png"},
	{ID: "taoxin", Name: "桃心鱼", Asset: "assets/tray-presets/tray-taoxin.png"},
	{ID: "yuemian", Name: "月眠鱼", Asset: "assets/tray-presets/tray-yuemian.png"},
}

// TrayIconPreset 是创建页拿到的只读展示项；DataURL 已是可直接放进 img.src 的 PNG。
type TrayIconPreset struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	DataURL string `json:"dataUrl"`
}

// ── 内置预设 ──────────────────────────────

func trayIconPresetPNG(id string) ([]byte, error) {
	for _, def := range trayIconPresetDefs {
		if def.ID != id {
			continue
		}
		raw, err := fs.ReadFile(trayIconAssetsFS, def.Asset)
		if err != nil {
			return nil, fmt.Errorf("内置托盘图标 %q 读取失败: %w", id, err)
		}
		return raw, nil
	}
	return nil, fmt.Errorf("未知的托盘图标预设 %q", id)
}

func defaultTrayIconPNG() []byte {
	raw, err := trayIconPresetPNG(trayIconDefaultID)
	if err != nil {
		panic(err)
	}
	return raw
}

// TrayIconPresets 返回六款内置预设（含现在的小蓝鱼），供创建页预览选择。
func (s *AppService) TrayIconPresets() []TrayIconPreset {
	out := make([]TrayIconPreset, 0, len(trayIconPresetDefs))
	for _, def := range trayIconPresetDefs {
		raw, err := trayIconPresetPNG(def.ID)
		if err != nil {
			continue
		}
		out = append(out, TrayIconPreset{
			ID:      def.ID,
			Name:    def.Name,
			DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(raw),
		})
	}
	return out
}

// ── 选择校验 ──────────────────────────────

// normalizeTrayIconChoice 接受空值（旧数据默认鱼）、preset:<id> 与 custom。
func normalizeTrayIconChoice(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	if value == trayIconCustom {
		return value, nil
	}
	if id, ok := strings.CutPrefix(value, trayIconPresetPrefix); ok {
		if _, err := trayIconPresetPNG(id); err == nil {
			return trayIconPresetPrefix + id, nil
		}
	}
	return "", fmt.Errorf("托盘图标选择无效")
}

func trayIconConfigPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", "tray-icon.png")
}

// decodeTrayIconPNG 严格限定 64×64 PNG：既挡住伪装图片，也让托盘文件有明确上限。
func decodeTrayIconPNG(raw []byte) (image.Image, error) {
	if len(raw) == 0 {
		return nil, fmt.Errorf("托盘图标为空")
	}
	if len(raw) > trayIconMaxBytes {
		return nil, fmt.Errorf("托盘图标太大，不能超过 64 KB")
	}
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("托盘图标不是有效的 PNG 图片")
	}
	bounds := img.Bounds()
	if bounds.Dx() != trayIconPixels || bounds.Dy() != trayIconPixels {
		return nil, fmt.Errorf("托盘图标必须是 64×64 图片")
	}
	return img, nil
}

// normalizeTrayIconDataURL 解码并重编码，剥掉元数据后得到固定 64×64 PNG 字节。
func normalizeTrayIconDataURL(dataURL string) ([]byte, error) {
	const prefix = "data:image/png;base64,"
	if !strings.HasPrefix(dataURL, prefix) {
		return nil, fmt.Errorf("托盘图标需要 PNG 图片")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(dataURL, prefix))
	if err != nil {
		return nil, fmt.Errorf("托盘图标数据损坏，请重新选择图片")
	}
	img, err := decodeTrayIconPNG(raw)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.BestCompression}
	if err := encoder.Encode(&buf, img); err != nil {
		return nil, fmt.Errorf("托盘图标压缩失败: %w", err)
	}
	if buf.Len() > trayIconMaxBytes {
		return nil, fmt.Errorf("托盘图标太大，不能超过 64 KB")
	}
	return buf.Bytes(), nil
}

// ── 运行时读取 ────────────────────────────

// loadAgentTrayIcon 返回这个智能体应显示的 PNG；旧数据、未知预设、缺失或损坏的
// 自定义文件一律回退到默认小蓝鱼，保证托盘和智能体启动不被图标问题挡住。
func loadAgentTrayIcon(agentDir, choice string) []byte {
	value := strings.TrimSpace(choice)
	if value == trayIconCustom {
		raw, err := os.ReadFile(trayIconConfigPath(agentDir))
		if err == nil {
			if _, derr := decodeTrayIconPNG(raw); derr == nil {
				return raw
			}
		}
		return defaultTrayIconPNG()
	}
	if id, ok := strings.CutPrefix(value, trayIconPresetPrefix); ok {
		if raw, err := trayIconPresetPNG(id); err == nil {
			return raw
		}
	}
	return defaultTrayIconPNG()
}
