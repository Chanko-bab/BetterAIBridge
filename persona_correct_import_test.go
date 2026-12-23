package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestImportAppliesNannyPersonaCorrection 验证导入流程真的接入保姆修正分支：
// 改姓名时不是整篇重写，而是让保姆按旧人格做最小修正，并写回新人设。
func TestImportAppliesNannyPersonaCorrection(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	const corrected = "# 小满\n\n我是小满，温柔，喜欢陪人说话，也会认真记事。\n"
	personaCalls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chat/completions" {
			http.NotFound(w, r)
			return
		}
		body, _ := io.ReadAll(r.Body)
		content := "可以"
		if strings.Contains(string(body), "人格修正") {
			personaCalls++
			content = corrected
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{
				"message": map[string]any{"role": "assistant", "content": content},
			}},
		})
	}))
	defer srv.Close()

	svc := &AppService{store: st}
	res, err := svc.ImportArchiveWithDraft(path, map[string]string{
		"name": "小满", "apiKey": "sk-test", "baseUrl": srv.URL, "model": "mock-model",
	})
	if err != nil {
		t.Fatalf("导入失败: %v", err)
	}
	if personaCalls != 1 {
		t.Fatalf("改名后应调用一次保姆修正分支，实际 %d 次", personaCalls)
	}
	if res.PersonaCorrection == nil {
		t.Fatal("导入结果缺少人格修正报告")
	}
	if res.PersonaCorrection.Status != "applied" || !res.PersonaCorrection.Changed || res.PersonaCorrection.Fallback {
		t.Fatalf("人格修正应成功应用: %+v", res.PersonaCorrection)
	}
	raw, err := os.ReadFile(filepath.Join(st.AgentDir(res.Agent.Slug), "entity", "persona", "persona.md"))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(string(raw)); got != strings.TrimSpace(corrected) {
		t.Fatalf("人格原文未按修正分支写回:\n%s", got)
	}
	if res.Agent.Name != "小满" {
		t.Fatalf("显示名未更新: %q", res.Agent.Name)
	}
}
