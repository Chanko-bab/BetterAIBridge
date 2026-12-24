package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// 模型细节目录：解析 model3.DisplayInfo 指向的 cdi3.json（组/参数/部件），
// 再结合作者自带的 VTube 开关与 exp3 写入值，生成可操作、可回读的细节开关定义。
// cdi3 本身只是显示名，不携带 min/max/default；运行时的范围与当前值由前端引擎提供。
const (
	live2DDetailStateFileName = "detail-state.json"
	live2DDetailStateVersion  = 1
)

type Live2DDetailParam struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	GroupID string `json:"groupId"`
	Pseudo  bool   `json:"pseudo,omitempty"`
}

type Live2DDetailGroup struct {
	ID     string              `json:"id"`
	Name   string              `json:"name"`
	Params []Live2DDetailParam `json:"params"`
}

type Live2DPart struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Live2DSwitchOption struct {
	ID     string             `json:"id"`
	Label  string             `json:"label"`
	Params map[string]float64 `json:"params"`
}

type Live2DSwitch struct {
	ID           string               `json:"id"`
	Label        string               `json:"label"`
	Group        string               `json:"group"`
	Kind         string               `json:"kind"` // toggle | choice
	Source       string               `json:"source"`
	Options      []Live2DSwitchOption `json:"options"`
	DefaultState string               `json:"defaultState"`
	// AutoWritable 是自动动作模型可用的少量瞬时表现细节白名单（不持久化、自动恢复）。
	// 服装/体型/配饰等长期外观不在这里。
	AutoWritable bool `json:"autoWritable,omitempty"`
}

type Live2DModelDetails struct {
	Available   bool                `json:"available"`
	Reason      string              `json:"reason,omitempty"`
	Model3      string              `json:"model3,omitempty"`
	DisplayInfo string              `json:"displayInfo,omitempty"`
	Groups      []Live2DDetailGroup `json:"groups"`
	Switches    []Live2DSwitch      `json:"switches"`
	Parts       []Live2DPart        `json:"parts"`
	State       map[string]string   `json:"state"`
	Warnings    []string            `json:"warnings,omitempty"`
}

type live2DDetailCDIDoc struct {
	Version    int `json:"Version"`
	Parameters []struct {
		ID      string `json:"Id"`
		GroupID string `json:"GroupId"`
		Name    string `json:"Name"`
	} `json:"Parameters"`
	ParameterGroups []struct {
		ID      string `json:"Id"`
		GroupID string `json:"GroupId"`
		Name    string `json:"Name"`
	} `json:"ParameterGroups"`
	Parts []struct {
		ID   string `json:"Id"`
		Name string `json:"Name"`
	} `json:"Parts"`
}

type live2DDetailStateFile struct {
	Version   int               `json:"version"`
	ModelHash string            `json:"modelHash"`
	Values    map[string]string `json:"values"`
}

type live2DDetailVTS struct {
	Hotkeys []struct {
		Name   string `json:"Name"`
		Action string `json:"Action"`
		File   string `json:"File"`
	} `json:"Hotkeys"`
}

type live2DDetailExp3 struct {
	Parameters []struct {
		ID    string  `json:"Id"`
		Value float64 `json:"Value"`
	} `json:"Parameters"`
}

type live2DDetailHotkey struct {
	Name   string
	File   string
	Params map[string]float64
}

var (
	cdiSwitchGroupPattern         = regexp.MustCompile(`(?i)(开关|按键|switch|toggle)`)
	cdiDetailFallbackGroupPattern = regexp.MustCompile(`(?i)(表情|手势|服装|服饰|配饰|饰品|道具|特效|细节)`)
	cdiDividerIDPattern           = regexp.MustCompile(`(?i)^Divider\d*$`)
	cdiLabelPrefixPattern         = regexp.MustCompile(`^\s*\d+\s*[\.、．)]\s*`)
	cdiGenericLabelPattern        = regexp.MustCompile(`^\s*\d+\s*$`)
)

// autoDetailAllowlist 是自动动作模型可短暂叠加的“表现型”细节；只按作者标签静态允许，
// 不含衣服/体型/鞋子/配饰等长期外观。未知标签一律不自动开放。
var autoDetailAllowlist = map[string]bool{
	"脸红": true, "落泪": true, "圈圈眼": true, "屑屑眼": true, "爱心眼": true, "> <眼": true,
	"大牙": true, "流冷汗": true, "细节选择": true,
	"泪光": true, "叉叉眼": true, "星星眼": true, "生气": true, "犯困": true,
	"疑问": true, "白眼": true, "黑眼圈": true,
}

func cdiParamPseudo(id, name string) bool {
	if cdiDividerIDPattern.MatchString(strings.TrimSpace(id)) {
		return true
	}
	n := strings.TrimSpace(name)
	if n == "" {
		return true
	}
	if strings.Contains(n, "下面是按键") || strings.Contains(n, "按键到此结束") {
		return true
	}
	if strings.HasPrefix(n, "===") && strings.HasSuffix(n, "===") && len([]rune(n)) > 6 {
		return true
	}
	// 纯装饰字符（分隔条）不是可操作参数；保留 > < 等属于名字的符号。
	decorative := true
	for _, r := range n {
		switch r {
		case ' ', '\t', '\r', '\n', '■', '□', '▪', '▫', '●', '○', '◆', '◇', '★', '☆',
			'=', '＝', '-', '—', '–', '_', '*', '·', '.', '。', '…':
			continue
		default:
			decorative = false
		}
	}
	return decorative
}

func cdiLabel(raw string) string {
	s := strings.TrimSpace(raw)
	s = cdiLabelPrefixPattern.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

// genericDetailLabel 是“1”“2”这类只有编号、无法让模型/用户理解的标签；不能作为可选细节名。
func genericDetailLabel(label string) bool {
	s := strings.TrimSpace(label)
	if s == "" || cdiGenericLabelPattern.MatchString(s) {
		return true
	}
	switch strings.ToLower(s) {
	case "default", "none", "on", "off", "默认", "开", "关":
		return true
	}
	return false
}

func live2DDetailModel3Path(root string, meta live2DMeta) string {
	return filepath.Join(root, filepath.FromSlash(meta.Model3))
}

func readLive2DDetailModel3(model3Path string) (live2DModel3, error) {
	var model live2DModel3
	raw, err := os.ReadFile(model3Path)
	if err != nil {
		return model, err
	}
	if err := json.Unmarshal(stripBOM(raw), &model); err != nil {
		return model, fmt.Errorf("model3.json 解析失败：%w", err)
	}
	return model, nil
}

func readLive2DDetailCDI(model3Dir, displayInfo string) (live2DDetailCDIDoc, string, error) {
	var doc live2DDetailCDIDoc
	rel := strings.TrimSpace(strings.ReplaceAll(displayInfo, "\\", "/"))
	if rel == "" {
		return doc, "", fmt.Errorf("model3 没有声明 DisplayInfo")
	}
	full := filepath.Join(model3Dir, filepath.FromSlash(rel))
	if filepath.IsAbs(rel) || strings.ContainsRune(rel, 0) || !insideDir(model3Dir, full) {
		return doc, "", fmt.Errorf("DisplayInfo 指向模型目录之外")
	}
	info, err := os.Stat(full)
	if err != nil || info.IsDir() {
		return doc, full, fmt.Errorf("DisplayInfo 文件不存在")
	}
	if info.Size() > 4<<20 {
		return doc, full, fmt.Errorf("DisplayInfo 文件过大")
	}
	raw, err := os.ReadFile(full)
	if err != nil {
		return doc, full, err
	}
	if err := json.Unmarshal(stripBOM(raw), &doc); err != nil {
		return doc, full, fmt.Errorf("cdi3 解析失败：%w", err)
	}
	return doc, full, nil
}

func readLive2DDetailExp3(path string) (map[string]float64, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var doc live2DDetailExp3
	if err := json.Unmarshal(stripBOM(raw), &doc); err != nil {
		return nil, err
	}
	out := map[string]float64{}
	for _, p := range doc.Parameters {
		id := strings.TrimSpace(p.ID)
		if id == "" || math.IsNaN(p.Value) || math.IsInf(p.Value, 0) {
			continue
		}
		out[id] = p.Value
	}
	return out, nil
}

func findLive2DDetailVTS(modelDir string) (live2DDetailVTS, bool) {
	var doc live2DDetailVTS
	entries, err := os.ReadDir(modelDir)
	if err != nil {
		return doc, false
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".vtube.json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(modelDir, e.Name()))
		if err != nil {
			continue
		}
		if json.Unmarshal(stripBOM(raw), &doc) == nil && len(doc.Hotkeys) > 0 {
			return doc, true
		}
	}
	return doc, false
}

func findLive2DDetailExp3Files(modelDir string) map[string]string {
	out := map[string]string{}
	_ = filepath.WalkDir(modelDir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		name := strings.ToLower(d.Name())
		if strings.HasSuffix(name, ".exp3.json") {
			if _, exists := out[name]; !exists {
				out[name] = path
			}
		}
		return nil
	})
	return out
}

func lookupLive2DDetailExp3(files map[string]string, name string) (map[string]float64, bool) {
	base := strings.ToLower(filepath.Base(strings.TrimSpace(strings.ReplaceAll(name, "\\", "/"))))
	if base == "" {
		return nil, false
	}
	path, ok := files[base]
	if !ok {
		return nil, false
	}
	params, err := readLive2DDetailExp3(path)
	if err != nil {
		return nil, false
	}
	return params, true
}

func allZeroDetailParams(params map[string]float64) bool {
	for _, v := range params {
		if math.Abs(v) > 1e-6 {
			return false
		}
	}
	return true
}

func detailParamsKey(params map[string]float64, keys []string) string {
	var b strings.Builder
	for _, k := range keys {
		b.WriteString(k)
		b.WriteByte('=')
		b.WriteString(strconv.FormatFloat(params[k], 'g', 8, 64))
		b.WriteByte(';')
	}
	return b.String()
}

type detailDSU struct{ parent []int }

func (d *detailDSU) find(i int) int {
	for d.parent[i] != i {
		d.parent[i] = d.parent[d.parent[i]]
		i = d.parent[i]
	}
	return i
}

func (d *detailDSU) union(a, b int) {
	ra, rb := d.find(a), d.find(b)
	if ra != rb {
		d.parent[rb] = ra
	}
}

func buildLive2DDetailSwitchesFromHotkeys(
	groups []Live2DDetailGroup,
	cdiParamLabels map[string]string,
	cdiParamGroup map[string]string,
	vts live2DDetailVTS,
	exp3Files map[string]string,
) []Live2DSwitch {
	candidates := map[string]bool{}
	// 优先以作者命名的开关组为准；没有开关组的模型（如小幽灵）回退到表情/手势/配饰等
	// “细节组”，仍只接受 VTS ToggleExpression + exp3 有写入证据的参数，避免误把物理/九轴当开关。
	selectedGroups := make([]Live2DDetailGroup, 0, len(groups))
	for _, g := range groups {
		if !cdiSwitchGroupPattern.MatchString(g.Name) {
			continue
		}
		selectedGroups = append(selectedGroups, g)
	}
	if len(selectedGroups) == 0 {
		for _, g := range groups {
			if cdiDetailFallbackGroupPattern.MatchString(g.Name) {
				selectedGroups = append(selectedGroups, g)
			}
		}
	}
	for _, g := range selectedGroups {
		for _, p := range g.Params {
			if !p.Pseudo {
				candidates[p.ID] = true
			}
		}
	}
	if len(candidates) == 0 {
		return []Live2DSwitch{}
	}
	recs := make([]live2DDetailHotkey, 0, len(vts.Hotkeys))
	for _, h := range vts.Hotkeys {
		if !strings.EqualFold(strings.TrimSpace(h.Action), "ToggleExpression") {
			continue
		}
		params, ok := lookupLive2DDetailExp3(exp3Files, h.File)
		if !ok || len(params) == 0 {
			continue
		}
		// 只接受写入参数全部属于“开关”组的条目，避免开一键顺手改到身体/物理轴。
		allCandidates := true
		for id := range params {
			if !candidates[id] {
				allCandidates = false
				break
			}
		}
		if !allCandidates {
			continue
		}
		recs = append(recs, live2DDetailHotkey{Name: strings.TrimSpace(h.Name), File: h.File, Params: params})
	}
	if len(recs) == 0 {
		return []Live2DSwitch{}
	}
	dsu := &detailDSU{parent: make([]int, len(recs))}
	for i := range recs {
		dsu.parent[i] = i
	}
	for i := 0; i < len(recs); i++ {
		for j := i + 1; j < len(recs); j++ {
			shared := false
			for id := range recs[i].Params {
				if _, ok := recs[j].Params[id]; ok {
					shared = true
					break
				}
			}
			if shared {
				dsu.union(i, j)
			}
		}
	}
	comps := map[int][]int{}
	order := []int{}
	for i := range recs {
		root := dsu.find(i)
		if _, ok := comps[root]; !ok {
			order = append(order, root)
		}
		comps[root] = append(comps[root], i)
	}
	out := make([]Live2DSwitch, 0, len(order))
	for ci, root := range order {
		indices := comps[root]
		paramSet := map[string]bool{}
		for _, idx := range indices {
			for id := range recs[idx].Params {
				paramSet[id] = true
			}
		}
		keys := make([]string, 0, len(paramSet))
		for id := range paramSet {
			keys = append(keys, id)
		}
		sort.Strings(keys)
		zero := map[string]float64{}
		for _, id := range keys {
			zero[id] = 0
		}
		// 每个参数被多少个热键以非零值写入；用来决定选项是取 cdi 标签还是热键名。
		nonzeroCount := map[string]int{}
		for _, idx := range indices {
			for id, v := range recs[idx].Params {
				if math.Abs(v) > 1e-6 {
					nonzeroCount[id]++
				}
			}
		}
		primary := keys[0]
		groupName := cdiParamGroup[primary]
		groupLabel := "细节选择"
		if len(keys) == 1 {
			if l := cdiLabel(cdiParamLabels[primary]); l != "" {
				groupLabel = l
			}
		}
		optionLabel := func(rec live2DDetailHotkey) string {
			var nz []string
			for id, v := range rec.Params {
				if math.Abs(v) > 1e-6 {
					nz = append(nz, id)
				}
			}
			if len(nz) == 1 {
				id := nz[0]
				if nonzeroCount[id] == 1 {
					if l := cdiLabel(cdiParamLabels[id]); l != "" {
						return l
					}
				}
			}
			if n := strings.TrimSpace(rec.Name); n != "" {
				return n
			}
			if len(nz) > 0 {
				if l := cdiLabel(cdiParamLabels[nz[0]]); l != "" {
					return l
				}
			}
			return "选项"
		}

		if len(indices) == 1 {
			rec := recs[indices[0]]
			on := map[string]float64{}
			for _, id := range keys {
				on[id] = 0
			}
			for id, v := range rec.Params {
				on[id] = v
			}
			if allZeroDetailParams(on) {
				continue
			}
			label := cdiLabel(cdiParamLabels[primary])
			if len(keys) != 1 || label == "" {
				label = optionLabel(rec)
			}
			if genericDetailLabel(label) {
				continue
			}
			id := primary
			if len(keys) != 1 {
				id = fmt.Sprintf("switch_%d_%s", ci, primary)
			}
			out = append(out, Live2DSwitch{
				ID:           id,
				Label:        label,
				Group:        groupName,
				Kind:         "toggle",
				Source:       "vtube+exp3",
				DefaultState: "off",
				AutoWritable: autoDetailAllowlist[label],
				Options: []Live2DSwitchOption{
					{ID: "off", Label: "默认", Params: zero},
					{ID: "on", Label: label, Params: on},
				},
			})
			continue
		}

		opts := []Live2DSwitchOption{}
		defaultLabel := "默认"
		for _, idx := range indices {
			rec := recs[idx]
			if allZeroDetailParams(rec.Params) {
				if n := strings.TrimSpace(rec.Name); n != "" {
					defaultLabel = n
				}
				break
			}
		}
		opts = append(opts, Live2DSwitchOption{ID: "default", Label: defaultLabel, Params: zero})
		seen := map[string]bool{}
		for _, idx := range indices {
			rec := recs[idx]
			on := map[string]float64{}
			for _, id := range keys {
				on[id] = 0
			}
			for id, v := range rec.Params {
				on[id] = v
			}
			if allZeroDetailParams(on) {
				continue
			}
			k := detailParamsKey(on, keys)
			if seen[k] {
				continue
			}
			opt := Live2DSwitchOption{
				ID:     fmt.Sprintf("opt%d", len(opts)),
				Label:  optionLabel(rec),
				Params: on,
			}
			if genericDetailLabel(opt.Label) {
				continue
			}
			seen[k] = true
			opts = append(opts, opt)
		}
		if len(opts) <= 1 {
			continue
		}
		id := "choice_" + primary
		out = append(out, Live2DSwitch{
			ID:           id,
			Label:        groupLabel,
			Group:        groupName,
			Kind:         "choice",
			Source:       "vtube+exp3",
			DefaultState: "default",
			AutoWritable: autoDetailAllowlist[groupLabel],
			Options:      opts,
		})
	}
	return out
}

func defaultDetailState(switches []Live2DSwitch) map[string]string {
	out := make(map[string]string, len(switches))
	for _, sw := range switches {
		out[sw.ID] = sw.DefaultState
	}
	return out
}

func detailOption(sw Live2DSwitch, optionID string) (Live2DSwitchOption, bool) {
	for _, opt := range sw.Options {
		if opt.ID == optionID {
			return opt, true
		}
	}
	return Live2DSwitchOption{}, false
}

// detailOptionLabel 给模型/提示词看的选项名；找不到时回落 id（不把原始参数名暴露给模型）。
func detailOptionLabel(sw Live2DSwitch, optionID string) string {
	if opt, ok := detailOption(sw, optionID); ok && strings.TrimSpace(opt.Label) != "" {
		return strings.TrimSpace(opt.Label)
	}
	return optionID
}

// detailStateLabels 是 body_detail 的 state 可选项：toggle 用 开/关，choice 用各选项名。
func detailStateLabels(sw Live2DSwitch) []string {
	if sw.Kind != "choice" {
		return []string{"开", "关"}
	}
	out := make([]string, 0, len(sw.Options))
	for _, opt := range sw.Options {
		label := strings.TrimSpace(opt.Label)
		if label == "" {
			label = opt.ID
		}
		out = append(out, label)
	}
	return out
}

// resolveLive2DDetailSelection 把模型看到的“细节名 + 状态名”解析成内部开关/选项 id。
// 原始参数名（key1/Clothes1…）不进入模型可见内容。
func resolveLive2DDetailSelection(switches []Live2DSwitch, detail, state string) (Live2DSwitch, Live2DSwitchOption, error) {
	detail = strings.TrimSpace(detail)
	state = strings.TrimSpace(state)
	if detail == "" {
		return Live2DSwitch{}, Live2DSwitchOption{}, fmt.Errorf("缺少 detail")
	}
	var found *Live2DSwitch
	for i := range switches {
		if strings.EqualFold(strings.TrimSpace(switches[i].Label), detail) {
			found = &switches[i]
			break
		}
	}
	if found == nil {
		return Live2DSwitch{}, Live2DSwitchOption{}, fmt.Errorf("未知细节：%s", detail)
	}
	sw := *found
	ws := strings.ToLower(state)
	if state == "" || state == "关" || ws == "off" || state == "默认" || ws == "default" {
		opt, ok := detailOption(sw, sw.DefaultState)
		if !ok {
			return Live2DSwitch{}, Live2DSwitchOption{}, fmt.Errorf("细节没有默认状态：%s", detail)
		}
		return sw, opt, nil
	}
	if state == "开" || ws == "on" || state == "打开" {
		if sw.Kind == "choice" {
			return Live2DSwitch{}, Live2DSwitchOption{}, fmt.Errorf("「%s」是多选一，请指定选项名", detail)
		}
		for _, opt := range sw.Options {
			if opt.ID != sw.DefaultState {
				return sw, opt, nil
			}
		}
		return Live2DSwitch{}, Live2DSwitchOption{}, fmt.Errorf("细节没有可开的选项：%s", detail)
	}
	for _, opt := range sw.Options {
		if strings.EqualFold(strings.TrimSpace(opt.Label), state) || strings.EqualFold(opt.ID, state) {
			return sw, opt, nil
		}
	}
	return Live2DSwitch{}, Live2DSwitchOption{}, fmt.Errorf("未知细节状态：%s=%s", detail, state)
}

// activeLive2DDetails 供主智能体工具/主动机条件提示读取当前模型的目录与状态；
// 只读，不产生 UI 事件，不写文件。
func (k *Kernel) activeLive2DDetails() Live2DModelDetails {
	if k == nil || k.store == nil || strings.TrimSpace(k.slug) == "" {
		return Live2DModelDetails{}
	}
	svc := &AppService{store: k.store}
	return svc.Live2DDetails(k.slug)
}

func (s *AppService) readLive2DDetailStored(slug, modelHash string) map[string]string {
	out := map[string]string{}
	raw, err := os.ReadFile(filepath.Join(s.store.live2DRoot(slug), live2DDetailStateFileName))
	if err != nil {
		return out
	}
	var doc live2DDetailStateFile
	if json.Unmarshal(stripBOM(raw), &doc) != nil || doc.Version != live2DDetailStateVersion {
		return out
	}
	if modelHash != "" && doc.ModelHash != "" && doc.ModelHash != modelHash {
		return out
	}
	if doc.ModelHash == "" && modelHash != "" {
		return out
	}
	for k, v := range doc.Values {
		if strings.TrimSpace(k) != "" && strings.TrimSpace(v) != "" {
			out[k] = v
		}
	}
	return out
}

func effectiveDetailState(switches []Live2DSwitch, stored map[string]string) map[string]string {
	out := defaultDetailState(switches)
	for _, sw := range switches {
		if opt, ok := stored[sw.ID]; ok {
			if _, valid := detailOption(sw, opt); valid {
				out[sw.ID] = opt
			}
		}
	}
	return out
}

func (s *AppService) writeLive2DDetailStored(slug, modelHash string, stored map[string]string) error {
	doc := live2DDetailStateFile{Version: live2DDetailStateVersion, ModelHash: modelHash, Values: stored}
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(s.store.live2DRoot(slug), live2DDetailStateFileName), append(raw, '\n'), 0o644)
}

// Live2DDetails 返回当前模型的 cdi 目录、作者校准出的细节开关和有效状态。
// 读不到/不合法不报错，返回 Available=false + reason 让上层降级。
func (s *AppService) Live2DDetails(slug string) Live2DModelDetails {
	out := Live2DModelDetails{State: map[string]string{}, Groups: []Live2DDetailGroup{}, Switches: []Live2DSwitch{}, Parts: []Live2DPart{}}
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		out.Reason = "bad_slug"
		return out
	}
	root := s.store.live2DRoot(slug)
	meta, err := readLive2DMeta(root)
	if err != nil {
		out.Reason = "no_meta"
		return out
	}
	model3Path := live2DDetailModel3Path(root, meta)
	if _, err := os.Stat(model3Path); err != nil {
		out.Reason = "no_model3"
		return out
	}
	model, err := readLive2DDetailModel3(model3Path)
	if err != nil {
		out.Reason = "model3_invalid"
		out.Warnings = append(out.Warnings, err.Error())
		return out
	}
	out.Model3 = meta.Model3
	out.DisplayInfo = strings.TrimSpace(model.FileReferences.DisplayInfo)
	if out.DisplayInfo == "" {
		out.Reason = "no_display_info"
		return out
	}
	model3Dir := filepath.Dir(model3Path)
	cdi, cdiPath, err := readLive2DDetailCDI(model3Dir, out.DisplayInfo)
	if err != nil {
		if strings.Contains(err.Error(), "不存在") {
			out.Reason = "cdi_missing"
		} else if strings.Contains(err.Error(), "目录之外") || strings.Contains(err.Error(), "过大") {
			out.Reason = "cdi_invalid"
		} else {
			out.Reason = "cdi_invalid"
		}
		out.Warnings = append(out.Warnings, err.Error())
		return out
	}
	_ = cdiPath
	out.Available = true

	groupIndex := map[string]int{}
	for _, g := range cdi.ParameterGroups {
		id := strings.TrimSpace(g.ID)
		name := strings.TrimSpace(g.Name)
		if id == "" {
			continue
		}
		if _, exists := groupIndex[id]; exists {
			continue
		}
		groupIndex[id] = len(out.Groups)
		if name == "" {
			name = id
		}
		out.Groups = append(out.Groups, Live2DDetailGroup{ID: id, Name: name, Params: []Live2DDetailParam{}})
	}
	ungrouped := -1
	ensureUngrouped := func() int {
		if ungrouped >= 0 {
			return ungrouped
		}
		ungrouped = len(out.Groups)
		out.Groups = append(out.Groups, Live2DDetailGroup{ID: "__ungrouped__", Name: "未分组", Params: []Live2DDetailParam{}})
		groupIndex["__ungrouped__"] = ungrouped
		return ungrouped
	}
	seenParams := map[string]bool{}
	cdiParamLabels := map[string]string{}
	cdiParamGroup := map[string]string{}
	for _, p := range cdi.Parameters {
		id := strings.TrimSpace(p.ID)
		if id == "" || seenParams[id] {
			continue
		}
		seenParams[id] = true
		gi, ok := groupIndex[strings.TrimSpace(p.GroupID)]
		if !ok {
			gi = ensureUngrouped()
		}
		name := strings.TrimSpace(p.Name)
		if name == "" {
			name = id
		}
		param := Live2DDetailParam{
			ID:      id,
			Name:    name,
			GroupID: out.Groups[gi].ID,
			Pseudo:  cdiParamPseudo(id, name),
		}
		out.Groups[gi].Params = append(out.Groups[gi].Params, param)
		cdiParamLabels[id] = name
		cdiParamGroup[id] = out.Groups[gi].Name
	}
	for _, p := range cdi.Parts {
		id := strings.TrimSpace(p.ID)
		if id == "" {
			continue
		}
		out.Parts = append(out.Parts, Live2DPart{ID: id, Name: strings.TrimSpace(p.Name)})
	}

	modelDir := s.store.live2DModelDir(slug)
	modelHash := s.Live2DModelHash(slug)
	stored := s.readLive2DDetailStored(slug, modelHash)

	vts, ok := findLive2DDetailVTS(modelDir)
	if !ok {
		out.Warnings = append(out.Warnings, "模型没有可用的 VTube 开关数据，信息卡只显示目录")
		// 没有 VTS 时仍把 cdi 开关组作为可见候选留给调试区；不能直接声称可操作。
		out.State = effectiveDetailState(out.Switches, stored)
		return out
	}
	exp3Files := findLive2DDetailExp3Files(modelDir)
	out.Switches = buildLive2DDetailSwitchesFromHotkeys(out.Groups, cdiParamLabels, cdiParamGroup, vts, exp3Files)
	if out.Switches == nil {
		out.Switches = []Live2DSwitch{}
	}
	out.State = effectiveDetailState(out.Switches, stored)
	return out
}

// SetLive2DSwitch 设置一个细节开关的选项；持久化只保存非默认项，返回全部开关的有效状态。
func (s *AppService) SetLive2DSwitch(slug, switchID, optionID string) (map[string]string, error) {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return nil, err
	}
	details := s.Live2DDetails(slug)
	if !details.Available {
		return nil, fmt.Errorf("模型细节不可用：%s", details.Reason)
	}
	var sw *Live2DSwitch
	for i := range details.Switches {
		if details.Switches[i].ID == switchID {
			sw = &details.Switches[i]
			break
		}
	}
	if sw == nil {
		return nil, fmt.Errorf("未知细节开关：%s", switchID)
	}
	if _, ok := detailOption(*sw, optionID); !ok {
		return nil, fmt.Errorf("未知开关选项：%s", optionID)
	}
	modelHash := s.Live2DModelHash(slug)
	stored := s.readLive2DDetailStored(slug, modelHash)
	if optionID == sw.DefaultState {
		delete(stored, switchID)
	} else {
		stored[switchID] = optionID
	}
	if err := s.writeLive2DDetailStored(slug, modelHash, stored); err != nil {
		return nil, err
	}
	effective := effectiveDetailState(details.Switches, stored)
	if s.emitLive2DState != nil {
		s.emitLive2DState(effective)
	}
	return effective, nil
}

// ResetLive2DSwitches 清除当前智能体的细节状态，回到所有开关的默认项。
func (s *AppService) ResetLive2DSwitches(slug string) (map[string]string, error) {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return nil, err
	}
	details := s.Live2DDetails(slug)
	_ = os.Remove(filepath.Join(s.store.live2DRoot(slug), live2DDetailStateFileName))
	effective := defaultDetailState(details.Switches)
	if s.emitLive2DState != nil {
		s.emitLive2DState(effective)
	}
	return effective, nil
}
