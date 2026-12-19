package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// 表情语义目录：每个模型一份 expressions.json。
//
// 起因：同一个「笑」，Hiyori 写在 model3 的 Expressions 里、小幽灵写在 exp/*.exp3.json
// 里（内部是 Param111 这种私有参数）、大肥鱼压根没有表情。参数 id 不能跨模型硬编码，
// 所以把「语义」抽出来，由这里生成一张映射表，前端只认语义。
const (
	live2DExpressionsFile    = "expressions.json"
	live2DExpressionsVersion = 1
	live2DExpressionsMax     = 48
)

// ExpressionSpec 是一个可调用的表情。
type ExpressionSpec struct {
	ID       string            `json:"id"`
	Label    string            `json:"label"`
	Source   string            `json:"source"` // vts | model3 | file | cdi | standard | builtin
	Level    string            `json:"level,omitempty"`
	Evidence string            `json:"evidence,omitempty"`
	File     string            `json:"file,omitempty"`
	Params   []ExpressionParam `json:"params,omitempty"`
	Weight   float64           `json:"weight"`
	Utility  bool              `json:"utility,omitempty"` // 隐藏水印这类工具表情，不进语义栏
}

// ExpressionParam 是参数级表情的一条写入。
type ExpressionParam struct {
	ID    string  `json:"id"`
	Value float64 `json:"value"`
	Blend string  `json:"blend,omitempty"`
}

type expressionFile struct {
	Version int              `json:"version"`
	Items   []ExpressionSpec `json:"items"`
}

// semanticExpr 是一个标准语义。
type semanticExpr struct {
	ID    string
	Label string
	Words []string
}

var semanticExpressions = []semanticExpr{
	{"neutral", "平静", []string{"平静", "neutral", "normal", "default", "通常"}},
	{"happy", "笑", []string{"笑", "微笑", "开心", "高兴", "smile", "happy", "joy"}},
	{"shy", "害羞", []string{"害羞", "脸红", "羞", "shy", "blush"}},
	{"sad", "难过", []string{"难过", "悲伤", "哭", "泪", "sad", "cry", "tear"}},
	{"angry", "生气", []string{"生气", "怒", "angry", "mad"}},
	{"surprised", "惊讶", []string{"惊讶", "惊", "surprise", "shock"}},
	{"sleepy", "困", []string{"困", "睡", "打哈欠", "sleepy", "sleep", "tired"}},
	{"thinking", "思考", []string{"思考", "疑问", "疑惑", "think", "question", "confus"}},
	{"smug", "得意", []string{"得意", "自信", "smug", "proud"}},
}

// 参数级兜底：模型没有表情文件时，用这些标准参数拼一个「像样」的表情。
var paramExpressions = map[string][]ExpressionParam{
	"happy":     {{ID: "ParamMouthForm", Value: 0.8, Blend: "Add"}, {ID: "ParamEyeLSmile", Value: 0.7, Blend: "Add"}, {ID: "ParamEyeRSmile", Value: 0.7, Blend: "Add"}},
	// 脸红不再由表情写 ParamCheek，改由提线层 FaceRedLine 承载（唯一写者）。
	"shy":       {{ID: "ParamMouthForm", Value: 0.4, Blend: "Add"}},
	"sad":       {{ID: "ParamMouthForm", Value: -0.8, Blend: "Add"}, {ID: "ParamBrowLY", Value: -0.6, Blend: "Add"}, {ID: "ParamBrowRY", Value: -0.6, Blend: "Add"}},
	"angry":     {{ID: "ParamBrowLY", Value: 0.7, Blend: "Add"}, {ID: "ParamBrowRY", Value: 0.7, Blend: "Add"}, {ID: "ParamMouthForm", Value: -0.5, Blend: "Add"}},
	"surprised": {{ID: "ParamEyeLOpen", Value: 1.0, Blend: "Add"}, {ID: "ParamEyeROpen", Value: 1.0, Blend: "Add"}, {ID: "ParamMouthOpenY", Value: 0.35, Blend: "Add"}},
	"sleepy":    {{ID: "ParamEyeLOpen", Value: -0.7, Blend: "Add"}, {ID: "ParamEyeROpen", Value: -0.7, Blend: "Add"}},
	"thinking":  {{ID: "ParamBrowLY", Value: -0.3, Blend: "Add"}, {ID: "ParamBrowRY", Value: 0.3, Blend: "Add"}},
	"smug":      {{ID: "ParamMouthForm", Value: 0.6, Blend: "Add"}, {ID: "ParamEyeLOpen", Value: -0.2, Blend: "Add"}},
}

var exprIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{1,23}$`)

// (s *AppService) Live2DExpressions 返回当前模型可用的表情目录；模型不可用返回空表。
func (s *AppService) Live2DExpressions(slug string) []ExpressionSpec {
	target, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return []ExpressionSpec{}
	}
	root := s.store.live2DRoot(target)
	meta, err := readLive2DMeta(root)
	if err != nil || meta.Model3 == "" {
		return []ExpressionSpec{}
	}
	model3 := filepath.Join(root, filepath.FromSlash(meta.Model3))
	if _, err := os.Stat(model3); err != nil {
		return []ExpressionSpec{}
	}
	items := ensureExpressions(s.store.live2DModelDir(target), filepath.Dir(model3))
	if items == nil {
		return []ExpressionSpec{}
	}
	return items
}

// ensureExpressions 读缓存，坏了就按模型重建。
func ensureExpressions(modelDir, model3Dir string) []ExpressionSpec {
	path := filepath.Join(modelDir, live2DExpressionsFile)
	if info, err := os.Stat(path); err == nil && info.Size() > 0 && info.Size() < 256<<10 {
		if raw, err := os.ReadFile(path); err == nil {
			if specs, ok := parseExpressionsFile(raw); ok && len(specs) > 0 {
				return specs
			}
		}
	}
	specs := buildExpressionCatalog(model3Dir)
	if len(specs) == 0 {
		return nil
	}
	if raw, err := json.MarshalIndent(expressionFile{Version: live2DExpressionsVersion, Items: specs}, "", "  "); err == nil {
		_ = writeFileAtomic(path, append(raw, '\n'), 0o644)
	}
	return specs
}

func parseExpressionsFile(raw []byte) ([]ExpressionSpec, bool) {
	raw = stripBOM(raw)
	var f expressionFile
	if err := json.Unmarshal(raw, &f); err != nil || f.Version < live2DExpressionsVersion {
		return nil, false
	}
	seen := map[string]bool{}
	out := make([]ExpressionSpec, 0, len(f.Items))
	for _, item := range f.Items {
		if !exprIDPattern.MatchString(item.ID) || seen[item.ID] {
			continue
		}
		if item.Source == "file" && item.File == "" {
			continue
		}
		seen[item.ID] = true
		if item.Weight <= 0 || item.Weight > 1 {
			item.Weight = 1
		}
		out = append(out, item)
	}
	return out, len(out) > 0
}

// buildExpressionCatalog 按优先级凑语义：model3 → exp 目录 → cdi3 → 标准参数 → builtin。
func buildExpressionCatalog(model3Dir string) []ExpressionSpec {
	bySemantic := map[string]ExpressionSpec{}
	order := make([]string, 0, len(semanticExpressions))
	// 同一份 exp3 可能被 vts 与文件扫描各命中一次（小幽灵的隐藏水印就是这样），按文件去重。
	seenFile := map[string]bool{}

	put := func(sem, id, label, source, file string, params []ExpressionParam, utility bool) {
		if sem == "" {
			return
		}
		if _, ok := bySemantic[sem]; ok {
			return
		}
		if file != "" {
			if seenFile[file] {
				return
			}
			seenFile[file] = true
		}
		bySemantic[sem] = ExpressionSpec{ID: sem, Label: label, Source: source, Level: source, Evidence: label, File: file, Params: params, Weight: 1, Utility: utility}
		order = append(order, sem)
	}

	// 0) VTube Studio 的 Hotkeys（作者亲手命名，优先级最高）
	for _, hk := range readVTubeHotkeys(model3Dir) {
		if hk.file == "" || hk.name == "" {
			continue
		}
		if _, err := os.Stat(filepath.Join(model3Dir, "exp", hk.file)); err != nil {
			continue
		}
		rel := filepath.ToSlash(filepath.Join("exp", hk.file))
		if isUtilityName(hk.name) {
			put("util_"+exprItoa(len(order)), "util_"+exprItoa(len(order)), hk.name, "vts", rel, nil, true)
			continue
		}
		sem, ok := matchSemantic(hk.name)
		if !ok {
			continue
		}
		put(sem, sem, hk.name, "vts", rel, nil, false)
	}

	// 1) model3 的 Expressions
	model3Path := findModel3In(model3Dir)
	if model3Path != "" {
		if raw, err := os.ReadFile(model3Path); err == nil {
			var doc live2DModel3
			if err := json.Unmarshal(stripBOM(raw), &doc); err == nil {
				for _, e := range doc.FileReferences.Expressions {
					sem, ok := matchSemantic(e.Name)
					if !ok {
						continue
					}
					put(sem, sem, labelOf(sem), "model3", filepath.ToSlash(e.File), nil, isUtilityName(e.Name))
				}
			}
		}
	}

	// 2) exp/ 与 expressions/ 目录里的 *.exp3.json（按文件名认语义）
	for _, sub := range []string{"exp", "expressions", "Expression"} {
		dir := filepath.Join(model3Dir, sub)
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		names := make([]string, 0, len(entries))
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".exp3.json") {
				continue
			}
			names = append(names, entry.Name())
		}
		sort.Strings(names)
		for _, name := range names {
			base := strings.TrimSuffix(name, ".exp3.json")
			rel := filepath.ToSlash(filepath.Join(sub, name))
			file := rel
			if isUtilityName(base) {
				// 工具表情（隐藏水印等）没有语义，单独挂一条，id 用稳定序号。
				put("util_"+exprItoa(len(order)), "util_"+exprItoa(len(order)), base, "file", file, nil, true)
				continue
			}
			sem, ok := matchSemantic(base)
			if !ok {
				continue
			}
			put(sem, sem, base, "file", file, nil, false)
		}
	}

	// 3) cdi3 参数名 → 语义
	paramNames := readCDIParameterNames(model3Dir)
	for _, sem := range semanticExpressions {
		if _, ok := bySemantic[sem.ID]; ok || sem.ID == "neutral" {
			continue
		}
		params := paramsFromCDI(sem.ID, paramNames)
		if len(params) > 0 {
			put(sem.ID, sem.ID, sem.Label, "cdi", "", params, false)
		}
	}

	// 5) 至少给一个「平静」
	put("neutral", "neutral", "平静", "builtin", "", nil, false)

	out := make([]ExpressionSpec, 0, len(bySemantic))
	for _, sem := range semanticExpressions {
		if spec, ok := bySemantic[sem.ID]; ok && !spec.Utility {
			out = append(out, spec)
		}
	}
	// 工具表情（隐藏水印等）单独挂在末尾，标 utility。
	for _, sem := range order {
		if spec := bySemantic[sem]; spec.Utility {
			out = append(out, spec)
		}
	}
	if len(out) > live2DExpressionsMax {
		out = out[:live2DExpressionsMax]
	}
	return out
}

func labelOf(sem string) string {
	for _, s := range semanticExpressions {
		if s.ID == sem {
			return s.Label
		}
	}
	return sem
}

func matchSemantic(name string) (string, bool) {
	low := strings.ToLower(name)
	for _, s := range semanticExpressions {
		for _, w := range s.Words {
			if strings.Contains(low, strings.ToLower(w)) {
				return s.ID, true
			}
		}
	}
	return "", false
}

func isUtilityName(name string) bool {
	low := strings.ToLower(name)
	return strings.Contains(low, "隐藏") || strings.Contains(low, "hide") || strings.Contains(low, "watermark") || strings.Contains(low, "水印")
}

// paramsFromCDI 用 cdi3 里的人类可读参数名拼表情。
func paramsFromCDI(sem string, names map[string]string) []ExpressionParam {
	var out []ExpressionParam
	has := func(id string) bool {
		_, ok := names[id]
		return ok
	}
	switch sem {
	case "happy":
		// 先找眼型笑（EyeLSmile/ParamEyeLSmile 之类）；很多模型（如 Hiyori）的口型参数
		// 正负方向与 Cubism 默认假设相反，不能拿 ParamMouthForm 硬套，否则「笑」会变成撇嘴。
		smiled := false
		for id, name := range names {
			low := strings.ToLower(name)
			if strings.Contains(low, "eye smile") || strings.Contains(low, "eye_smile") ||
				strings.Contains(id, "EyeLSmile") || strings.Contains(id, "EyeRSmile") {
				out = append(out, ExpressionParam{ID: id, Value: 1, Blend: "Add"})
				smiled = true
			}
		}
		if !smiled && has("ParamMouthForm") {
			out = append(out, ExpressionParam{ID: "ParamMouthForm", Value: 0.8, Blend: "Add"})
		}
	case "shy":
		for id, name := range names {
			if strings.Contains(strings.ToLower(name), "cheek") {
				out = append(out, ExpressionParam{ID: id, Value: 0.9, Blend: "Add"})
			}
		}
	case "sad":
		// 同理，不再用 ParamMouthForm 的负值假装「难过」——方向不可靠，
		// 只在模型确实有眉毛参数时才做一个轻微的眉压。
		for id := range names {
			if strings.HasSuffix(id, "BrowLY") || strings.HasSuffix(id, "BrowRY") {
				out = append(out, ExpressionParam{ID: id, Value: -0.6, Blend: "Add"})
			}
		}
	case "angry":
		for id, name := range names {
			low := strings.ToLower(name)
			if strings.Contains(low, "brow") || strings.Contains(low, "angry") {
				out = append(out, ExpressionParam{ID: id, Value: 0.7, Blend: "Add"})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func anyParamExists(params []ExpressionParam, names map[string]string) bool {
	if len(names) == 0 {
		return true // 没有 cdi3 就不要用「参数不存在」拦着
	}
	for _, p := range params {
		if _, ok := names[p.ID]; ok {
			return true
		}
	}
	return false
}

func readCDIParameterNames(model3Dir string) map[string]string {
	out := map[string]string{}
	files, _ := filepath.Glob(filepath.Join(model3Dir, "*.cdi3.json"))
	for _, path := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var doc struct {
			Parameters []struct {
				ID   string `json:"Id"`
				Name string `json:"Name"`
			} `json:"Parameters"`
		}
		if err := json.Unmarshal(stripBOM(raw), &doc); err != nil {
			continue
		}
		for _, p := range doc.Parameters {
			out[p.ID] = p.Name
		}
	}
	return out
}

func findModel3In(dir string) string {
	matches, _ := filepath.Glob(filepath.Join(dir, "*.model3.json"))
	if len(matches) == 0 {
		return ""
	}
	sort.Strings(matches)
	return matches[0]
}

func joinModel3Path(model3Path, file string) string {
	return filepath.ToSlash(filepath.Join(filepath.Dir(model3Path), filepath.FromSlash(file)))
}

// stripBOM 去掉手工编辑留下的 UTF-8 BOM。
func stripBOM(raw []byte) []byte {
	if len(raw) >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF {
		return raw[3:]
	}
	return raw
}

// itoa 只用于生成短 id（0..99），避免多引一个包。
func exprItoa(n int) string {
	if n < 10 {
		return string(rune('0' + n))
	}
	return string(rune('0'+n/10)) + string(rune('0'+n%10))
}

// vtubeHotkey 是 VTube Studio 模型里一条热键，File 只写文件名，实际位于 exp/ 目录。
type vtubeHotkey struct {
	name string
	file string
}

type vtubeDoc struct {
	Hotkeys []struct {
		Name   string `json:"Name"`
		Action string `json:"Action"`
		File   string `json:"File"`
	} `json:"Hotkeys"`
}

// readVTubeHotkeys 读取 <model>/*.vtube.json 里的热键（只接受 ToggleExpression 且有文件名的）。
func readVTubeHotkeys(model3Dir string) []vtubeHotkey {
	matches, _ := filepath.Glob(filepath.Join(model3Dir, "*.vtube.json"))
	sort.Strings(matches)
	var out []vtubeHotkey
	for _, path := range matches {
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var doc vtubeDoc
		if err := json.Unmarshal(stripBOM(raw), &doc); err != nil {
			continue
		}
		for _, hk := range doc.Hotkeys {
			if hk.Action != "ToggleExpression" || hk.File == "" || hk.Name == "" {
				continue
			}
			out = append(out, vtubeHotkey{name: hk.Name, file: hk.File})
		}
	}
	return out
}
