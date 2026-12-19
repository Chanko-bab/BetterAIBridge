package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeSettingsModule(t *testing.T, root, id, schema, config string) string {
	t.Helper()
	dir := filepath.Join(root, "modules", id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(`{"app": "0.7.0", "id":"`+id+`","name":"`+id+`"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if schema != "" {
		if err := os.WriteFile(filepath.Join(dir, "settings.schema.json"), []byte(schema), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if config != "" {
		if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(config), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

const testSchema = `{
  "title": "B 站",
  "fields": [
    {"key":"cookie","label":"Cookie","type":"password","required":true,"secret":true},
    {"key":"danmaku","label":"弹幕","type":"boolean","default":true},
    {"key":"speed","label":"速度","type":"number","min":0.5,"max":2}
  ]
}`

func TestModuleSettingsMasksSecrets(t *testing.T) {
	root := t.TempDir()
	writeSettingsModule(t, root, "bili", testSchema, `{"cookie":"SESSDATA=abc","danmaku":false,"speed":1.5,"extra":"keep"}`)
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	view, err := st.ModuleSettings("bili")
	if err != nil {
		t.Fatal(err)
	}
	if !view.HasSchema || view.Title != "B 站" || len(view.Fields) != 3 {
		t.Fatalf("视图不对：%+v", view)
	}
	if _, leaked := view.Values["cookie"]; leaked {
		t.Fatal("secret 不该回传")
	}
	if !view.SecretSet["cookie"] {
		t.Fatal("应当标记 secret 已设置")
	}
	if view.Values["danmaku"] != false || view.Values["speed"] != 1.5 {
		t.Fatalf("普通值不对：%+v", view.Values)
	}
}

func TestSaveModuleSettingsKeepsOldSecretAndExtraKeys(t *testing.T) {
	root := t.TempDir()
	dir := writeSettingsModule(t, root, "bili", testSchema, `{"cookie":"old","extra":"keep"}`)
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.SaveModuleSettings("bili", map[string]any{
		"cookie":  "",
		"danmaku": true,
		"speed":   "1.25",
	}); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadModuleConfig(dir)
	if err != nil {
		t.Fatal(err)
	}
	if cfg["cookie"] != "old" {
		t.Fatalf("空 secret 应当保留旧值：%+v", cfg)
	}
	if cfg["extra"] != "keep" {
		t.Fatal("模块自己写的键不该被抹掉")
	}
	if cfg["danmaku"] != true {
		t.Fatalf("布尔值不对：%+v", cfg)
	}
	if cfg["speed"] != 1.25 {
		t.Fatalf("数字应当从字符串转过来：%+v", cfg)
	}
	if _, err := os.Stat(filepath.Join(dir, "config.json.tmp")); !os.IsNotExist(err) {
		t.Fatal("不该留下临时文件")
	}
}

func TestSaveModuleSettingsValidates(t *testing.T) {
	root := t.TempDir()
	writeSettingsModule(t, root, "bili", testSchema, "")
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if view, err := st.SaveModuleSettings("bili", map[string]any{"speed": 3}); err != nil || !strings.Contains(view.FieldErrors["speed"], "不能大于") {
		t.Fatalf("超范围应当按字段报错：view=%+v err=%v", view, err)
	}
	if view, err := st.SaveModuleSettings("bili", map[string]any{"speed": "abc"}); err != nil || !strings.Contains(view.FieldErrors["speed"], "需要数字") {
		t.Fatalf("非数字应当按字段报错：view=%+v err=%v", view, err)
	}
	if view, err := st.SaveModuleSettings("bili", map[string]any{}); err != nil || view.FieldErrors["cookie"] == "" {
		t.Fatalf("必填缺失应当按字段报错：view=%+v err=%v", view, err)
	}
}

func TestSaveModuleSettingsSelectOptions(t *testing.T) {
	root := t.TempDir()
	schema := `{"fields":[{"key":"mode","label":"模式","type":"select","options":[{"value":"a","label":"甲"},{"value":"b","label":"乙"}]}]}`
	writeSettingsModule(t, root, "sel", schema, "")
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.SaveModuleSettings("sel", map[string]any{"mode": "a"}); err != nil {
		t.Fatal(err)
	}
	if view, err := st.SaveModuleSettings("sel", map[string]any{"mode": "c"}); err != nil || view.FieldErrors["mode"] == "" {
		t.Fatalf("不在选项里应当按字段报错：view=%+v err=%v", view, err)
	}
}

func TestModuleSettingsWithoutSchema(t *testing.T) {
	root := t.TempDir()
	writeSettingsModule(t, root, "plain", "", `{"a":1}`)
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	view, err := st.ModuleSettings("plain")
	if err != nil {
		t.Fatal(err)
	}
	if view.HasSchema || len(view.Fields) != 0 {
		t.Fatalf("没有 schema 应当如实说：%+v", view)
	}
	if view.Note == "" {
		t.Fatal("应当给出说明")
	}
	if _, err := st.SaveModuleSettings("plain", map[string]any{"a": 2}); err == nil {
		t.Fatal("没有 schema 时不该保存")
	}
}

func TestModuleSettingsUnknownModule(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.ModuleSettings("nope"); err == nil {
		t.Fatal("未安装应当报错")
	}
	if _, err := st.ModuleSettings("../evil"); err == nil {
		t.Fatal("非法 id 应当报错")
	}
}

func TestModuleSchemaCamelCaseFromOldPacks(t *testing.T) {
	root := t.TempDir()
	schema := `{"title":"旧包","fields":[{"key":"token","label":"令牌","type":"password"}]}`
	dir := writeSettingsModule(t, root, "old", schema, `{"token":"t"}`)
	_, fields, ok, err := loadModuleSchema(dir)
	if err != nil || !ok {
		t.Fatalf("schema 应当能读：%v", err)
	}
	if keys := moduleSchemaFieldKeys(fields); len(keys) != 1 || keys[0] != "token" {
		t.Fatalf("字段不对：%v", keys)
	}
	var raw map[string]any
	b, _ := os.ReadFile(filepath.Join(dir, "config.json"))
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
}
