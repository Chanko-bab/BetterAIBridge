package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUninstallKeepsDataAndClearsBinding(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	xiao, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	dir := installPack(t, root, "fc-common", "shared-common")
	if _, err := st.InstallModuleWith(dir, false, "", []string{xiao.Slug}); err != nil {
		t.Fatal(err)
	}
	note := filepath.Join(st.ModuleDir("fc-common"), "data", "members", xiao.Slug, "note.txt")
	if err := os.WriteFile(note, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := st.UninstallModule("fc-common")
	if err != nil {
		t.Fatal(err)
	}
	if res.Class != string(ClassSharedCommon) {
		t.Fatalf("class=%q", res.Class)
	}
	if res.DataDir == "" {
		t.Fatal("应保留 data 目录")
	}
	if b, err := os.ReadFile(filepath.Join(res.DataDir, "members", xiao.Slug, "note.txt")); err != nil || string(b) != "hello" {
		t.Fatalf("数据没保留：%v", err)
	}
	if _, err := os.Stat(st.ModuleDir("fc-common")); err == nil {
		t.Fatal("模组目录应已删除")
	}
	if _, ok := st.loadBindings()["fc-common"]; ok {
		t.Fatal("绑定应已清理")
	}
}

func TestUninstallCoexistWritesRemovalMark(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	xiao, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	miao, err := st.Create("阿渺")
	if err != nil {
		t.Fatal(err)
	}
	dir := installPack(t, root, "fc-coexist", "shared-coexist")
	if _, err := st.InstallModuleWith(dir, false, "", []string{xiao.Slug, miao.Slug}); err != nil {
		t.Fatal(err)
	}
	res, err := st.UninstallModule("fc-coexist")
	if err != nil {
		t.Fatal(err)
	}
	if res.Backup == "" {
		t.Fatal("应有备份目录")
	}
	body, err := os.ReadFile(filepath.Join(res.Backup, "removed.json"))
	if err != nil {
		t.Fatalf("共处类卸载应写 removed.json：%v", err)
	}
	if !strings.Contains(string(body), miao.Slug) || !strings.Contains(string(body), `"shared-coexist"`) {
		t.Fatalf("removed.json 内容不对：%s", body)
	}
}
