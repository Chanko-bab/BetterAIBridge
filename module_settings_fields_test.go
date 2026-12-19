package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// fieldSchema 覆盖三类校验：必填、select 选项、number 范围。
const fieldSchema = `{
  "fields": [
    {"key":"apiKey","label":"密钥","type":"password","required":true,"secret":true},
    {"key":"mode","label":"模式","type":"select","options":[{"value":"a","label":"甲"},{"value":"b","label":"乙"}]},
    {"key":"speed","label":"速度","type":"number","min":1,"max":10}
  ]
}`

func schemaFields(t *testing.T, root, id string) []ModuleField {
	t.Helper()
	dir := writeSettingsModule(t, root, id, fieldSchema, "")
	_, fields, _, err := loadModuleSchema(dir)
	if err != nil {
		t.Fatal(err)
	}
	return fields
}

func TestValidateSettingsFieldErrors(t *testing.T) {
	root := t.TempDir()
	fields := schemaFields(t, root, "v1")
	cases := []struct {
		name   string
		values map[string]any
		key    string
		want   string
	}{
		{"必填为空", map[string]any{}, "apiKey", "必填"},
		{"select 非法", map[string]any{"apiKey": "k", "mode": "c"}, "mode", ""},
		{"number 超范围", map[string]any{"apiKey": "k", "speed": 99}, "speed", ""},
	}
	for _, tc := range cases {
		got := validateSettings(fields, tc.values)
		msg, ok := got[tc.key]
		if !ok {
			t.Fatalf("%s：没有 %s 的错：%+v", tc.name, tc.key, got)
		}
		if tc.want != "" && !strings.Contains(msg, tc.want) {
			t.Fatalf("%s：%s 的错 %q 不含 %q", tc.name, tc.key, msg, tc.want)
		}
	}
	if got := validateSettings(fields, map[string]any{"apiKey": "k", "mode": "a", "speed": 3}); len(got) != 0 {
		t.Fatalf("合法值不该报错：%+v", got)
	}
}

func TestSaveModuleSettingsReturnsFieldErrors(t *testing.T) {
	root := t.TempDir()
	writeSettingsModule(t, root, "bili", fieldSchema, "")
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	view, err := st.SaveModuleSettings("bili", map[string]any{"speed": 99})
	if err != nil {
		t.Fatalf("字段错误不该走 error：%v", err)
	}
	if view.FieldErrors["speed"] == "" {
		t.Fatalf("应当按字段回错：%+v", view.FieldErrors)
	}
	if _, statErr := os.Stat(filepath.Join(st.ModuleDir("bili"), "config.json")); statErr == nil {
		t.Fatal("校验失败不应写盘")
	}
	if view, err := st.SaveModuleSettings("bili", map[string]any{"apiKey": "k", "mode": "a", "speed": 3}); err != nil || len(view.FieldErrors) != 0 {
		t.Fatalf("合法值应当保存成功：view=%+v err=%v", view, err)
	}
}

func TestSettingsRestartRequired(t *testing.T) {
	root := t.TempDir()
	writeSettingsModule(t, root, "run1", fieldSchema, "")
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	view, err := st.ModuleSettings("run1")
	if err != nil {
		t.Fatal(err)
	}
	if view.Running || view.RestartRequired {
		t.Fatalf("没跑时不该要求重启：%+v", view)
	}
	// 用当前进程冒充运行中的模组：pid 活着、没写端口 → 走旧记录分支认活。
	rec := `{"pid": ` + strconv.Itoa(os.Getpid()) + `, "agent": "demo", "started": "2026-12-13T00:00:00+08:00"}`
	if err := os.MkdirAll(filepath.Dir(st.moduleRunningPath("run1")), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(st.moduleRunningPath("run1"), []byte(rec), 0o644); err != nil {
		t.Fatal(err)
	}
	view, err = st.ModuleSettings("run1")
	if err != nil {
		t.Fatal(err)
	}
	if !view.Running || !view.RestartRequired {
		t.Fatalf("运行中且没声明 hotReload 应当提示重启：%+v", view)
	}
	hotDir := filepath.Join(root, "modules", "hot")
	if err := os.MkdirAll(hotDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(hotDir, "module.json"), []byte(`{"id":"hot","name":"hot","hotReload":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(st.moduleRunningPath("hot"), []byte(rec), 0o644); err != nil {
		t.Fatal(err)
	}
	view, err = st.ModuleSettings("hot")
	if err != nil {
		t.Fatal(err)
	}
	if !view.Running || view.RestartRequired {
		t.Fatalf("hotReload 不该提示重启：%+v", view)
	}
}
