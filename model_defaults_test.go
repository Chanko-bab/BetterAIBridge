package main

import (
	"archive/zip"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func readLLMConfigForTest(t *testing.T, agentDir string) KernelConfig {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(agentDir, "entity", "config", "llm.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cfg KernelConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestCreateWithProfileDefaultsToDeepSeekFlash(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "Nova"}, "# Nova\n\n我安静，喜欢听人说话。\n", "sk-test", "", "")
	if err != nil {
		t.Fatal(err)
	}
	cfg := readLLMConfigForTest(t, st.AgentDir(a.Slug))
	if cfg.BaseURL != defaultDeepSeekBaseURL {
		t.Fatalf("空 Base URL 应回退 DeepSeek 官方地址，got %q", cfg.BaseURL)
	}
	if cfg.Model != defaultDeepSeekModel {
		t.Fatalf("空模型应回退 deepseek-flash，got %q", cfg.Model)
	}
	if defaultDeepSeekModel != "deepseek-flash" {
		t.Fatalf("默认模型常量应为官方 ID deepseek-flash，got %q", defaultDeepSeekModel)
	}
	if cfg.Model == "deepseek-chat" {
		t.Fatal("新建默认不应再落到 deepseek-chat")
	}
}

func TestSavedModelsAreNotMigrated(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "旧档"}, "# 旧档\n\n我安静。\n", "sk-test", "https://api.deepseek.com/v1", "deepseek-chat")
	if err != nil {
		t.Fatal(err)
	}
	if cfg := readLLMConfigForTest(t, st.AgentDir(a.Slug)); cfg.Model != "deepseek-chat" {
		t.Fatalf("CreateWithProfile 不应改写显式传入的旧模型，got %q", cfg.Model)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if got := k.ConfigView().Model; got != "deepseek-chat" {
		t.Fatalf("运行时不应迁移已保存的旧模型，got %q", got)
	}
}

func TestNannyConfigDefaultsToDeepSeekFlash(t *testing.T) {
	cfg, err := nannyConfig(CreateDraft{APIKey: "sk-test"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.BaseURL != defaultDeepSeekBaseURL || cfg.Model != "deepseek-flash" {
		t.Fatalf("保姆空值回退不对：%+v", cfg)
	}
	cfg, err = nannyConfig(CreateDraft{APIKey: "sk-test", BaseURL: "https://example.invalid/v1", Model: "my-model"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.BaseURL != "https://example.invalid/v1" || cfg.Model != "my-model" {
		t.Fatalf("保姆应保留显式填写的连接：%+v", cfg)
	}
}

func writeLegacyV1Archive(t *testing.T, llm string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "legacy-v1.babpak")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	add := func(name, body string) {
		t.Helper()
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	add("manifest.json", `{"format":"bab-archive/1","app":"BetterAIBridge","version":"0.6.5"}`)
	add("entity/persona/persona.md", "# 枫\n\n我安静，喜欢听人说话。\n")
	add("entity/config/llm.json", llm)
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestLegacyImportMissingModelDefaultsToDeepSeekFlash(t *testing.T) {
	cases := []struct {
		name      string
		llm       string
		wantModel string
	}{
		{"缺模型回退 Flash", `{"api_base":"https://api.deepseek.com/v1","entity_name":"枫"}`, "deepseek-flash"},
		{"旧模型原样保留", `{"api_base":"https://api.deepseek.com/v1","model":"deepseek-chat","entity_name":"枫"}`, "deepseek-chat"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			st, err := openStore(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			a, _, err := st.ImportArchiveFile(writeLegacyV1Archive(t, tc.llm), ArchiveImportOptions{}, nil)
			if err != nil {
				t.Fatal(err)
			}
			cfg := readLLMConfigForTest(t, st.AgentDir(a.Slug))
			if cfg.Model != tc.wantModel {
				t.Fatalf("model = %q, want %q", cfg.Model, tc.wantModel)
			}
		})
	}
}

// 通用 OpenAI/第三方读配置路径的空值回退保持原样，不随 DeepSeek 新建默认改动。
func TestGenericPathKeepsOpenAIFallback(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	k, err := NewKernel(st, a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	view := k.ConfigView()
	if view.BaseURL != "https://api.openai.com/v1" || view.Model != "gpt-4o-mini" {
		t.Fatalf("通用路径空值回退被误改：%+v", view)
	}
	view, err = k.SaveConfig("sk-test", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if view.BaseURL != "https://api.openai.com/v1" || view.Model != "gpt-4o-mini" {
		t.Fatalf("SaveConfig 通用路径空值回退被误改：%+v", view)
	}
	if raw := strings.TrimSpace(readLLMConfigForTest(t, st.AgentDir(a.Slug)).Model); raw != "gpt-4o-mini" {
		t.Fatalf("落盘模型 = %q, want gpt-4o-mini", raw)
	}
}
