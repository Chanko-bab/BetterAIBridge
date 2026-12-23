package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGateAdoptersPersistAndSort(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("阿库")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetGateAdopters("tts", []string{b.Slug, a.Slug, b.Slug}); err != nil {
		t.Fatalf("写使用者失败：%v", err)
	}
	got := st.GateAdopters("tts")
	if len(got) != 2 || !gateContainsSlug(got, a.Slug) || !gateContainsSlug(got, b.Slug) {
		t.Fatalf("应采用去重且两人都在，实际 %v", got)
	}
	// 重新打开：使用者要还在。
	st2, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if got2 := st2.GateAdopters("tts"); len(got2) != 2 {
		t.Fatalf("重开后使用者丢了：%v", got2)
	}
	raw, err := os.ReadFile(filepath.Join(root, gatesFileName))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), "adopters") {
		t.Fatalf("gates.json 内容不对：%s", raw)
	}
}

func gateContainsSlug(list []string, want string) bool {
	for _, s := range list {
		if s == want {
			return true
		}
	}
	return false
}

func TestGateAdoptersRejects(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetGateAdopters("nope", []string{a.Slug}); err == nil || !strings.Contains(err.Error(), "未知的门") {
		t.Fatalf("未知门应拒绝：%v", err)
	}
	// 所有门类型都按选中的使用者走新门；multi / placeholder 同样可选。
	if err := st.SetGateAdopters("prompt.layer", []string{a.Slug}); err != nil {
		t.Fatalf("multi 门应允许选使用者：%v", err)
	}
	if got := st.GateAdopters("prompt.layer"); len(got) != 1 || got[0] != a.Slug {
		t.Fatalf("multi adopters = %v", got)
	}
	if err := st.SetGateAdopters("tools.web", []string{a.Slug}); err != nil {
		t.Fatalf("placeholder 门应允许选使用者：%v", err)
	}
	if got := st.GateAdopters("tools.web"); len(got) != 1 || got[0] != a.Slug {
		t.Fatalf("placeholder adopters = %v", got)
	}
	if err := st.SetGateAdopters("tts", []string{"no-such-agent"}); err == nil {
		t.Fatal("不存在的智能体应拒绝")
	}
	// 空列表是合法的：谁都不走新门。
	if err := st.SetGateAdopters("tts", nil); err != nil {
		t.Fatalf("清空使用者应允许：%v", err)
	}
}

func TestGateAdoptersPrunedWhenAgentGone(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("阿库")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetGateAdopters("tts", []string{a.Slug, b.Slug}); err != nil {
		t.Fatal(err)
	}
	// 直接从 agents.json 删掉 b（模拟删除智能体后还没剪门）。
	path := filepath.Join(root, "agents.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var list []map[string]any
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatal(err)
	}
	keep := make([]map[string]any, 0, len(list))
	for _, item := range list {
		if item["slug"] != b.Slug {
			keep = append(keep, item)
		}
	}
	out, _ := json.Marshal(keep)
	if err := os.WriteFile(path, out, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := st.pruneGateAdopters(); err != nil {
		t.Fatal(err)
	}
	got := st.GateAdopters("tts")
	if len(got) != 1 || got[0] != a.Slug {
		t.Fatalf("删除智能体后应剪掉使用者，实际 %v", got)
	}
}
