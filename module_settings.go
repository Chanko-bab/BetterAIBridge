package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Module settings are driven by the module itself: it ships a schema file and
// the launcher only renders fields, validates values and writes config.json.
//
// Accepted schema file names (first one that exists wins):
//   settings.schema.json, config_schema.json, schema.json
//
// Shape:
//
//	{
//	  "title": "B 站",
//	  "fields": [
//	    {"key":"cookie","label":"Cookie","type":"password","required":true,
//	     "help":"只存在本机","secret":true},
//	    {"key":"danmaku","label":"弹幕","type":"boolean","default":true},
//	    {"key":"speed","label":"速度","type":"number","min":0.5,"max":2}
//	  ]
//	}
//
// Rules:
//   - Unknown keys in config.json are preserved (modules may write their own).
//   - A secret field renders empty; saving an empty secret keeps the old value.
//   - Types: string, password, text, number, boolean, select.
//   - Missing schema is not an error: the UI says so and the card offers no form.

var moduleSchemaFiles = []string{"settings.schema.json", "config_schema.json", "schema.json"}

// ModuleOption is one choice of a select field.
type ModuleOption struct {
	Value string `json:"value"`
	Label string `json:"label,omitempty"`
}

// ModuleField is one setting the module declares.
type ModuleField struct {
	Key         string         `json:"key"`
	Label       string         `json:"label,omitempty"`
	Type        string         `json:"type,omitempty"`
	Help        string         `json:"help,omitempty"`
	Placeholder string         `json:"placeholder,omitempty"`
	Default     any            `json:"default,omitempty"`
	Options     []ModuleOption `json:"options,omitempty"`
	Required    bool           `json:"required,omitempty"`
	Secret      bool           `json:"secret,omitempty"`
	Min         *float64       `json:"min,omitempty"`
	Max         *float64       `json:"max,omitempty"`
}

// NormalizedType maps empty/unknown types to string so the UI never breaks.
func (f ModuleField) NormalizedType() string {
	switch strings.ToLower(strings.TrimSpace(f.Type)) {
	case "password", "text", "number", "boolean", "select":
		return strings.ToLower(strings.TrimSpace(f.Type))
	default:
		return "string"
	}
}

// ModuleSettingsView is what the settings sheet needs.
type ModuleSettingsView struct {
	ModuleID  string          `json:"moduleId"`
	Title     string          `json:"title,omitempty"`
	Fields    []ModuleField   `json:"fields,omitempty"`
	Values    map[string]any  `json:"values,omitempty"`
	HasSchema bool            `json:"hasSchema"`
	SecretSet map[string]bool `json:"secretSet,omitempty"`
	Note      string          `json:"note,omitempty"`
	// FieldErrors 是字段级校验结果（key → 人话）；保存失败时前端直接标红。
	FieldErrors map[string]string `json:"fieldErrors,omitempty"`
	// Running / RestartRequired 决定前端要不要显示「重启才生效」。
	Running         bool `json:"running,omitempty"`
	RestartRequired bool `json:"restartRequired,omitempty"`
}

// loadModuleSchema reads the first schema file that exists.
func loadModuleSchema(dir string) (string, []ModuleField, bool, error) {
	for _, name := range moduleSchemaFiles {
		path := filepath.Join(dir, name)
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		b = trimBOM(b)
		var raw struct {
			Title  string        `json:"title"`
			Fields []ModuleField `json:"fields"`
		}
		if err := json.Unmarshal(b, &raw); err != nil {
			return "", nil, true, fmt.Errorf("%s 解析失败: %w", name, err)
		}
		fields := make([]ModuleField, 0, len(raw.Fields))
		seen := map[string]bool{}
		for _, f := range raw.Fields {
			f.Key = strings.TrimSpace(f.Key)
			if f.Key == "" || seen[f.Key] {
				continue
			}
			seen[f.Key] = true
			if f.Label == "" {
				f.Label = f.Key
			}
			f.Type = f.NormalizedType()
			fields = append(fields, f)
		}
		return strings.TrimSpace(raw.Title), fields, true, nil
	}
	return "", nil, false, nil
}

func trimBOM(b []byte) []byte {
	if len(b) >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF {
		return b[3:]
	}
	return b
}

// loadModuleConfig returns config.json as a map, never nil.
func loadModuleConfig(dir string) (map[string]any, error) {
	out := map[string]any{}
	b, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		if os.IsNotExist(err) {
			return out, nil
		}
		return nil, err
	}
	if err := json.Unmarshal(trimBOM(b), &out); err != nil {
		return nil, fmt.Errorf("config.json 解析失败: %w", err)
	}
	if out == nil {
		out = map[string]any{}
	}
	return out, nil
}

func saveModuleConfig(dir string, cfg map[string]any) error {
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, "config.json.tmp")
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, "config.json"))
}

// ModuleSettings returns the schema plus current values, with secrets masked.
func (s *Store) ModuleSettings(id string) (ModuleSettingsView, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.ContainsAny(id, `/\`) || strings.HasPrefix(id, ".") {
		return ModuleSettingsView{}, errors.New("module id 不合法")
	}
	dir := s.moduleStateBase(id)
	if _, err := os.Stat(dir); err != nil {
		return ModuleSettingsView{}, fmt.Errorf("模组未安装: %w", err)
	}
	title, fields, hasSchema, err := loadModuleSchema(dir)
	if err != nil {
		return ModuleSettingsView{}, err
	}
	cfg, err := loadModuleConfig(dir)
	if err != nil {
		return ModuleSettingsView{}, err
	}
	view := ModuleSettingsView{ModuleID: id, Title: title, Fields: fields, HasSchema: hasSchema, Values: map[string]any{}}
	if m, err := readManifest(dir); err == nil {
		_, running := s.moduleRunningPID(id)
		view.Running = running
		view.RestartRequired = running && !m.HotReload
	}
	if !hasSchema {
		view.Note = "这个模组没有声明设置（settings.schema.json）。"
		return view, nil
	}
	view.SecretSet = map[string]bool{}
	for _, f := range fields {
		if v, ok := cfg[f.Key]; ok {
			if f.Secret {
				if text, _ := v.(string); text != "" {
					view.SecretSet[f.Key] = true
				}
				continue
			}
			view.Values[f.Key] = v
			continue
		}
		if f.Default != nil {
			view.Values[f.Key] = f.Default
		}
	}
	return view, nil
}

// validateSettings 返回 key → 人话错误；空 map 表示通过。
// 与保存共用同一套归一化，保证「界面上能看到的错」和「保存时的错」一致。
func validateSettings(fields []ModuleField, values map[string]any) map[string]string {
	errs := map[string]string{}
	for _, f := range fields {
		raw, provided := values[f.Key]
		if f.Secret {
			// 密码留空 = 不修改；必填只要求「已有或这次填了」。
			if provided {
				if text, _ := raw.(string); strings.TrimSpace(text) == "" {
					continue
				}
			}
			if f.Required && !provided {
				errs[f.Key] = "必填"
			}
			continue
		}
		if !provided {
			if f.Required {
				errs[f.Key] = "必填"
			}
			continue
		}
		if isEmptyValue(raw) {
			if f.Required {
				errs[f.Key] = "必填"
			}
			continue
		}
		if _, problem := normalizeFieldValue(f, raw); problem != "" {
			errs[f.Key] = problem
		}
	}
	return errs
}

// SaveModuleSettings validates values against the schema and writes config.json.
// Empty secret values keep whatever is already stored.
func (s *Store) SaveModuleSettings(id string, values map[string]any) (ModuleSettingsView, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.ContainsAny(id, `/\`) || strings.HasPrefix(id, ".") {
		return ModuleSettingsView{}, errors.New("module id 不合法")
	}
	dir := s.moduleStateBase(id)
	if _, err := os.Stat(dir); err != nil {
		return ModuleSettingsView{}, fmt.Errorf("模组未安装: %w", err)
	}
	_, fields, hasSchema, err := loadModuleSchema(dir)
	if err != nil {
		return ModuleSettingsView{}, err
	}
	if !hasSchema {
		return ModuleSettingsView{}, errors.New("这个模组没有声明设置")
	}
	cfg, err := loadModuleConfig(dir)
	if err != nil {
		return ModuleSettingsView{}, err
	}
	if errs := validateSettings(fields, values); len(errs) > 0 {
		// 不写盘、不丢输入：把错误按字段回给前端标红。
		return ModuleSettingsView{ModuleID: id, FieldErrors: errs}, nil
	}
	for _, f := range fields {
		raw, provided := values[f.Key]
		if !provided {
			continue
		}
		if f.Secret {
			text, _ := raw.(string)
			if strings.TrimSpace(text) == "" {
				continue // keep the old secret
			}
			cfg[f.Key] = text
			continue
		}
		normalized, _ := normalizeFieldValue(f, raw)
		cfg[f.Key] = normalized
	}
	if err := saveModuleConfig(dir, cfg); err != nil {
		return ModuleSettingsView{}, err
	}
	return s.ModuleSettings(id)
}

func isEmptyValue(v any) bool {
	switch value := v.(type) {
	case nil:
		return true
	case string:
		return strings.TrimSpace(value) == ""
	}
	return false
}

// normalizeFieldValue coerces one submitted value to the declared type.
func normalizeFieldValue(f ModuleField, raw any) (any, string) {
	switch f.NormalizedType() {
	case "boolean":
		switch v := raw.(type) {
		case bool:
			return v, ""
		case string:
			switch strings.ToLower(strings.TrimSpace(v)) {
			case "true", "1", "on", "yes":
				return true, ""
			case "false", "0", "off", "no", "":
				return false, ""
			}
		}
		return nil, "需要真/假"
	case "number":
		num, ok := toNumber(raw)
		if !ok {
			return nil, "需要数字"
		}
		if f.Min != nil && num < *f.Min {
			return nil, fmt.Sprintf("不能小于 %v", *f.Min)
		}
		if f.Max != nil && num > *f.Max {
			return nil, fmt.Sprintf("不能大于 %v", *f.Max)
		}
		return num, ""
	case "select":
		text := strings.TrimSpace(fmt.Sprint(raw))
		if len(f.Options) > 0 {
			for _, opt := range f.Options {
				if opt.Value == text {
					return text, ""
				}
			}
			return nil, "不是可选项"
		}
		return text, ""
	default: // string, password, text
		text, ok := raw.(string)
		if !ok {
			return nil, "需要文本"
		}
		return text, ""
	}
}

func toNumber(raw any) (float64, bool) {
	switch v := raw.(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case json.Number:
		f, err := v.Float64()
		return f, err == nil
	case string:
		var f float64
		if _, err := fmt.Sscan(strings.TrimSpace(v), &f); err != nil {
			return 0, false
		}
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	}
	return 0, false
}

// moduleSchemaFieldKeys is used by tests and docs to list declared keys.
func moduleSchemaFieldKeys(fields []ModuleField) []string {
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		out = append(out, f.Key)
	}
	sort.Strings(out)
	return out
}
