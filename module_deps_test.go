package main

import (
	"strings"
	"testing"
)

// TestParseDepsAcceptsValidDeclaration 锁定 deps 的合法形态与 target 推导。
func TestParseDepsAcceptsValidDeclaration(t *testing.T) {
	deps, err := parseDeps([]ModuleDep{
		{Source: "voice", URLs: []string{"https://example.com/voice.tar.gz"}, SHA256: strings.Repeat("a", 64), Size: 128, License: "MIT"},
		{Source: "local-dev", URLs: []string{"http://127.0.0.1:9000/payload.bin"}, SHA256: strings.Repeat("B", 64), Target: "models\\tts"},
	})
	if err != nil {
		t.Fatalf("parseDeps: %v", err)
	}
	if len(deps) != 2 {
		t.Fatalf("deps = %d, want 2", len(deps))
	}
	if deps[0].Target != "voice.tar.gz" {
		t.Errorf("target = %q, want voice.tar.gz (url base)", deps[0].Target)
	}
	if deps[1].Target != "models/tts" {
		t.Errorf("target = %q, want models/tts", deps[1].Target)
	}
	if deps[1].SHA256 != strings.Repeat("b", 64) {
		t.Errorf("sha256 = %q, want lowercase", deps[1].SHA256)
	}
	if deps[0].License != "MIT" {
		t.Errorf("license = %q", deps[0].License)
	}
}

// TestParseDepsRejectsBadDeclaration 表驱动覆盖每类非法声明。
func TestParseDepsRejectsBadDeclaration(t *testing.T) {
	ok := ModuleDep{Source: "x", URLs: []string{"https://example.com/a.bin"}, SHA256: strings.Repeat("a", 64)}
	cases := []struct {
		name string
		dep  ModuleDep
		want string
	}{
		{"empty source", ModuleDep{URLs: ok.URLs, SHA256: ok.SHA256}, "source 为空"},
		{"bad source", ModuleDep{Source: "a/b", URLs: ok.URLs, SHA256: ok.SHA256}, "只能包含字母数字"},
		{"missing sha", ModuleDep{Source: "x", URLs: ok.URLs}, "缺少 sha256"},
		{"short sha", ModuleDep{Source: "x", URLs: ok.URLs, SHA256: "abc"}, "64 位小写十六进制"},
		{"empty urls", ModuleDep{Source: "x", SHA256: ok.SHA256}, "urls 为空"},
		{"http remote", ModuleDep{Source: "x", URLs: []string{"http://example.com/a.bin"}, SHA256: ok.SHA256}, "只允许 https"},
		{"userinfo", ModuleDep{Source: "x", URLs: []string{"https://user:pass@example.com/a.bin"}, SHA256: ok.SHA256}, "账号信息"},
		{"absolute target", ModuleDep{Source: "x", URLs: ok.URLs, SHA256: ok.SHA256, Target: "C:\\models"}, "绝对路径"},
		{"escape target", ModuleDep{Source: "x", URLs: ok.URLs, SHA256: ok.SHA256, Target: "../outside"}, "不能包含 .."},
		{"negative size", ModuleDep{Source: "x", URLs: ok.URLs, SHA256: ok.SHA256, Size: -1}, "size 不能为负"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := parseDeps([]ModuleDep{tc.dep})
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want contains %q", err, tc.want)
			}
		})
	}
}

// TestParseDepsRejectsDuplicateSource 同一 source 只能出现一次。
func TestParseDepsRejectsDuplicateSource(t *testing.T) {
	dep := ModuleDep{Source: "voice", URLs: []string{"https://example.com/a.bin"}, SHA256: strings.Repeat("a", 64)}
	if _, err := parseDeps([]ModuleDep{dep, dep}); err == nil || !strings.Contains(err.Error(), "重复") {
		t.Fatalf("err = %v, want 重复", err)
	}
}

// TestValidateModuleDepsSurfacesIssues 非法 deps 要变成安装对话框里的 BridgeIssue。
func TestValidateModuleDepsSurfacesIssues(t *testing.T) {
	m := ModuleManifest{ID: "demo", Deps: []ModuleDep{{Source: "x", URLs: nil, SHA256: "bad"}}}
	issues := validateModuleDeps(m)
	if len(issues) == 0 {
		t.Fatal("issues empty")
	}
	if issues[0].Field != "deps" {
		t.Errorf("field = %q, want deps", issues[0].Field)
	}
	if !strings.Contains(issues[0].Message, "sha256") {
		t.Errorf("message = %q", issues[0].Message)
	}
	if got := validateModuleDeps(ModuleManifest{ID: "empty"}); len(got) != 0 {
		t.Errorf("empty deps issues = %v", got)
	}
}

// TestSourceKeyFallsBackToHost installer 聚合键：显式 source 优先，否则退主机名。
func TestSourceKeyFallsBackToHost(t *testing.T) {
	d := &ModuleDep{Source: "voice"}
	if got := sourceKey(d); got != "voice" {
		t.Errorf("sourceKey = %q", got)
	}
	d = &ModuleDep{URLs: []string{"https://cdn.example.com/a.bin"}}
	if got := sourceKey(d); got != "cdn.example.com" {
		t.Errorf("sourceKey = %q", got)
	}
	if got := sourceKey(nil); got != "" {
		t.Errorf("nil sourceKey = %q", got)
	}
}
