package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestArchiveImportWizardDraftFolderAndPatch(t *testing.T) {
	st := newArchiveStore(t)
	a := newTestAgent(t, st)
	dir := st.AgentDir(a.Slug)
	writeFile(t, filepath.Join(dir, "files", "资料", "note.txt"), "文件夹里的资料")
	writeFile(t, filepath.Join(dir, "entity", "relation", "objects.json"),
		`{"version":1,"objects":[{"id":"user:owner","display":"阿迟","kind":"user","locked":false,"revision":1}]}`)
	writeFile(t, filepath.Join(dir, "entity", "notes", "diary-2026-12-23.jsonl"),
		`{"id":"d1","at":"2026-12-23T10:00:00+08:00","text":"记一笔","importance":3}`+"\n")
	writeFile(t, filepath.Join(dir, "entity", "memory", "timeline.json"),
		`{"schema":1,"layers":{"最近":[{"id":"m1","at":"2026-12-23 10:00","text":"一"},{"id":"m2","at":"2026-12-23 10:01","text":"二"}]}}`)

	path, _, err := st.ExportAgentArchive(a.Slug, ArchiveExportOptions{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	info, err := st.InspectArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	d := info.Draft
	if d == nil {
		t.Fatal("InspectArchive 没有预读草稿")
	}
	if d.Name != "小兰" || d.UserNickname != "阿迟" || d.Relation != "主人" {
		t.Fatalf("草稿字段未预填: %+v", d)
	}
	if d.MemoryLines != 2 || d.RelationCount != 1 || d.NotebookCount != 1 {
		t.Fatalf("统计不对: memory=%d relation=%d notes=%d", d.MemoryLines, d.RelationCount, d.NotebookCount)
	}
	if d.FolderFiles != 1 || d.FolderBytes <= 0 {
		t.Fatalf("文件夹未进存档: files=%d bytes=%d", d.FolderFiles, d.FolderBytes)
	}
	foundFiles := false
	for _, ds := range d.Directories {
		if ds.Path == "files" && ds.Files == 1 {
			foundFiles = true
		}
	}
	if !foundFiles {
		t.Fatalf("目录详细里缺少 files: %+v", d.Directories)
	}
	if !strings.Contains(d.Persona, "小兰") {
		t.Fatalf("草稿没带人格原文: %q", d.Persona)
	}

	svc := &AppService{store: st}
	res, err := svc.ImportArchiveWithDraft(path, map[string]string{
		"name": "导入改名", "age": "20", "userNickname": "新用户", "apiKey": "sk-import",
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Agent.Name != "导入改名" || res.Agent.Age != "20" || res.Agent.UserNickname != "新用户" {
		t.Fatalf("修改未写入: %+v", res.Agent)
	}
	newDir := st.AgentDir(res.Agent.Slug)
	raw, err := os.ReadFile(filepath.Join(newDir, "files", "资料", "note.txt"))
	if err != nil || string(raw) != "文件夹里的资料" {
		t.Fatalf("导入后文件夹没还原: %q err=%v", raw, err)
	}
	cfgRaw, _ := os.ReadFile(filepath.Join(newDir, "entity", "config", "llm.json"))
	if !strings.Contains(string(cfgRaw), "sk-import") {
		t.Fatalf("apiKey 修改未写入: %s", cfgRaw)
	}
	if _, err := os.Stat(filepath.Join(newDir, "entity", "config", "setup.json")); !os.IsNotExist(err) {
		t.Fatalf("补全字段已给足，setup.json 应清掉: %v", err)
	}
	// 备份是复制：原智能体的文件夹不能少。
	if raw, err := os.ReadFile(filepath.Join(dir, "files", "资料", "note.txt")); err != nil || string(raw) != "文件夹里的资料" {
		t.Fatalf("导出/导入动到了原文件夹: %q err=%v", raw, err)
	}
}
