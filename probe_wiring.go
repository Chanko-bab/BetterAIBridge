package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// 提线探测包：前端把「每一行的低/高对照图 + manifest + prompt」落到
// <dataRoot>/probe-cache/<modelHash>/<YYYYMMDD-HHMMSS>/，AI 接线回合（M3）读它。
// 截图是本地缓存，可随时清理；不进备份/导出（导出只搬 agents/）。
//
// 目录与文件名全部由后端校验：前端的 modelHash 只允许 [a-z0-9-]，
// 批内 path 只允许相对路径且不得越出批次目录。

const (
	probeCacheDirName  = "probe-cache"
	probeMaxFileBytes  = 8 << 20  // 单张图 8 MB
	probeMaxBatchBytes = 48 << 20 // 单批 48 MB
	probeKeepRuns      = 5        // 每模型保留最近 5 次
	probeMaxTotalBytes = 200 << 20
)

var (
	probeHashPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)
	probeRunPattern  = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}$`)
)

// ProbeBatchFile 一张图：path 相对批次目录（如 "shots/05-pair.jpg"）。
type ProbeBatchFile struct {
	Path    string `json:"path"`
	DataURL string `json:"dataURL"`
}

// ProbeBatchReq 一次「生成探测包」的提交。
type ProbeBatchReq struct {
	ModelHash string           `json:"modelHash"`
	ModelFile string           `json:"modelFile"`
	Slug      string           `json:"slug"`
	Manifest  string           `json:"manifest"`
	Prompt    string           `json:"prompt"`
	RunAt     string           `json:"runAt"` // 可选；空则用当前时间
	Files     []ProbeBatchFile `json:"files"`
}

type ProbeBatchInfo struct {
	Dir   string `json:"dir"`
	RunAt string `json:"runAt"`
	Files int    `json:"files"`
	Bytes int64  `json:"bytes"`
}

type ProbeCacheStat struct {
	Dir    string   `json:"dir"`
	Bytes  int64    `json:"bytes"`
	Runs   int      `json:"runs"`
	Models []string `json:"models"`
}

// probeRootAt 探测包根目录（随数据根走，删数据根即一并清掉）。
func probeRootAt(root string) string {
	return filepath.Join(root, probeCacheDirName)
}

// probeRoot 本实例的探测包根目录（跟 --data / BAB_DATA_ROOT 走，不用进程环境猜）。
func (s *AppService) probeRoot() string { return probeRootAt(s.store.Root) }

func probeSafeHash(hash string) (string, error) {
	h := strings.ToLower(strings.TrimSpace(hash))
	if probeHashPattern.MatchString(h) {
		return h, nil
	}
	return "", errors.New("模型哈希不合法")
}

// probeRelPath 批内相对路径：只允许 a/b/c.jpg 这类，不接受绝对路径与 ".."。
func probeRelPath(p string) (string, error) {
	clean := filepath.ToSlash(filepath.Clean(strings.TrimSpace(p)))
	if clean == "" || clean == "." || strings.HasPrefix(clean, "/") || strings.Contains(clean, "..") {
		return "", fmt.Errorf("非法文件路径：%q", p)
	}
	return clean, nil
}

func decodeProbeDataURL(dataURL string) ([]byte, error) {
	comma := strings.IndexByte(dataURL, ',')
	if comma < 0 || !strings.HasPrefix(dataURL, "data:") {
		return nil, errors.New("图片数据格式不对")
	}
	if !strings.Contains(dataURL[:comma], ";base64") {
		return nil, errors.New("只支持 base64 图片")
	}
	raw, err := base64.StdEncoding.DecodeString(dataURL[comma+1:])
	if err != nil || len(raw) == 0 {
		return nil, errors.New("图片解码失败")
	}
	if len(raw) > probeMaxFileBytes {
		return nil, errors.New("单张图太大（上限 8 MB）")
	}
	return raw, nil
}

// SaveProbeBatch 落盘一次探测包：manifest.json / prompt.md / base.jpg / shots/*.jpg。
// 写完顺手做一次修剪（每模型 5 次、总量 200 MB）。
func (s *AppService) SaveProbeBatch(req ProbeBatchReq) (ProbeBatchInfo, error) {
	hash, err := probeSafeHash(req.ModelHash)
	if err != nil {
		return ProbeBatchInfo{}, err
	}
	if strings.TrimSpace(req.Manifest) == "" {
		return ProbeBatchInfo{}, errors.New("manifest 是空的")
	}
	if len(req.Files) == 0 {
		return ProbeBatchInfo{}, errors.New("没有图片")
	}
	runAt := strings.TrimSpace(req.RunAt)
	if runAt == "" {
		runAt = time.Now().Format("20060102-150405")
	}
	if !probeRunPattern.MatchString(runAt) {
		return ProbeBatchInfo{}, errors.New("时间戳不合法")
	}

	dir := filepath.Join(s.probeRoot(), hash, runAt)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return ProbeBatchInfo{}, fmt.Errorf("建目录失败：%w", err)
	}

	var total int64
	write := func(rel string, data []byte) error {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(full, data, 0o644); err != nil {
			return err
		}
		total += int64(len(data))
		return nil
	}
	if err := write("manifest.json", []byte(req.Manifest)); err != nil {
		return ProbeBatchInfo{}, fmt.Errorf("写 manifest 失败：%w", err)
	}
	if p := strings.TrimSpace(req.Prompt); p != "" {
		if err := write("prompt.md", []byte(p)); err != nil {
			return ProbeBatchInfo{}, fmt.Errorf("写 prompt 失败：%w", err)
		}
	}
	files := 0
	for _, f := range req.Files {
		rel, perr := probeRelPath(f.Path)
		if perr != nil {
			return ProbeBatchInfo{}, perr
		}
		raw, derr := decodeProbeDataURL(f.DataURL)
		if derr != nil {
			return ProbeBatchInfo{}, fmt.Errorf("%s：%w", rel, derr)
		}
		if total+int64(len(raw)) > probeMaxBatchBytes {
			return ProbeBatchInfo{}, errors.New("这一批图太大（上限 48 MB）")
		}
		if werr := write(rel, raw); werr != nil {
			return ProbeBatchInfo{}, fmt.Errorf("写 %s 失败：%w", rel, werr)
		}
		files++
	}
	s.pruneProbeCache(s.probeRoot())
	return ProbeBatchInfo{Dir: dir, RunAt: runAt, Files: files, Bytes: total}, nil
}

func (s *AppService) ProbeCacheStat() (ProbeCacheStat, error) {
	return probeCacheStat(s.probeRoot())
}

func probeCacheStat(root string) (ProbeCacheStat, error) {
	stat := ProbeCacheStat{Dir: root, Models: []string{}}
	entries, err := os.ReadDir(root)
	if err != nil {
		if os.IsNotExist(err) {
			return stat, nil
		}
		return stat, err
	}
	for _, modelEntry := range entries {
		if !modelEntry.IsDir() {
			continue
		}
		stat.Models = append(stat.Models, modelEntry.Name())
		runs, _ := os.ReadDir(filepath.Join(root, modelEntry.Name()))
		for _, run := range runs {
			if !run.IsDir() {
				continue
			}
			stat.Runs++
			stat.Bytes += probeDirSize(filepath.Join(root, modelEntry.Name(), run.Name()))
		}
	}
	sort.Strings(stat.Models)
	return stat, nil
}

// ClearProbeCache 清空整个探测缓存（编辑器里的「清理探测缓存」）。
func (s *AppService) ClearProbeCache() (ProbeCacheStat, error) {
	root := s.probeRoot()
	if err := os.RemoveAll(root); err != nil {
		return ProbeCacheStat{Dir: root}, err
	}
	return probeCacheStat(root)
}

type probeRun struct {
	dir  string
	size int64
}

func probeDirSize(dir string) int64 {
	var size int64
	_ = filepath.Walk(dir, func(_ string, info os.FileInfo, err error) error {
		if err == nil && info != nil && info.Mode().IsRegular() {
			size += info.Size()
		}
		return nil
	})
	return size
}

// pruneProbeCache 修剪：每模型保留最近 5 次；总量超 200 MB 时从最旧的删起
// （每模型的最新一次永不删）。时间戳目录名天然按时间排序。
func (s *AppService) pruneProbeCache(root string) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	var kept []probeRun
	for _, modelEntry := range entries {
		if !modelEntry.IsDir() {
			continue
		}
		modelDir := filepath.Join(root, modelEntry.Name())
		subs, err := os.ReadDir(modelDir)
		if err != nil {
			continue
		}
		var modelRuns []probeRun
		for _, sub := range subs {
			if !sub.IsDir() {
				continue
			}
			dir := filepath.Join(modelDir, sub.Name())
			modelRuns = append(modelRuns, probeRun{dir: dir, size: probeDirSize(dir)})
		}
		// 新 → 旧（目录名 20261209-233000 字典序即时间序）
		sort.Slice(modelRuns, func(i, j int) bool { return modelRuns[i].dir > modelRuns[j].dir })
		for i, r := range modelRuns {
			if i >= probeKeepRuns {
				_ = os.RemoveAll(r.dir)
				continue
			}
			kept = append(kept, r)
		}
	}
	var total int64
	for _, r := range kept {
		total += r.size
	}
	if total <= probeMaxTotalBytes {
		return
	}
	oldest := append([]probeRun(nil), kept...)
	sort.Slice(oldest, func(i, j int) bool { return oldest[i].dir < oldest[j].dir })
	newest := map[string]string{}
	for _, r := range kept {
		modelDir := filepath.Dir(r.dir)
		if r.dir > newest[modelDir] {
			newest[modelDir] = r.dir
		}
	}
	for _, r := range oldest {
		if total <= probeMaxTotalBytes {
			return
		}
		if r.dir == newest[filepath.Dir(r.dir)] {
			continue
		}
		if err := os.RemoveAll(r.dir); err == nil {
			total -= r.size
		}
	}
}
