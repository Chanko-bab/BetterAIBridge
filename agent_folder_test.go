package main

import (
	"os"
	"path/filepath"
	"testing"
)

func newFolderService(t *testing.T) (*AppService, string) {
	t.Helper()
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	svc := &AppService{store: st, slug: "agent-test"}
	return svc, root
}

func TestFolderCreateListDelete(t *testing.T) {
	svc, root := newFolderService(t)
	dir := filepath.Join(root, "agents", "agent-test", folderDirName)
	if err := svc.FolderCreate("资料"); err != nil {
		t.Fatalf("FolderCreate: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "资料")); err != nil {
		t.Fatalf("文件夹没建出来: %v", err)
	}
	if err := svc.FolderCreate("资料"); err == nil {
		t.Fatal("同名再建应该报错")
	}
	list, err := svc.FolderList()
	if err != nil {
		t.Fatalf("FolderList: %v", err)
	}
	if len(list) != 1 || list[0].Name != "资料" || !list[0].Dir {
		t.Fatalf("列表不对: %+v", list)
	}
	if err := svc.FolderDelete("资料"); err != nil {
		t.Fatalf("FolderDelete: %v", err)
	}
	list, _ = svc.FolderList()
	if len(list) != 0 {
		t.Fatalf("删完应该空: %+v", list)
	}
}

func TestFolderRejectsBadNames(t *testing.T) {
	svc, _ := newFolderService(t)
	for _, name := range []string{"", "..", "a/b", `a\b`, "a:b", "."} {
		if err := svc.FolderCreate(name); err == nil {
			t.Fatalf("%q 应该被拒绝", name)
		}
	}
}

func TestFolderDeleteRefusesNonEmptyDir(t *testing.T) {
	svc, root := newFolderService(t)
	if err := svc.FolderCreate("d"); err != nil {
		t.Fatal(err)
	}
	inside := filepath.Join(root, "agents", "agent-test", folderDirName, "d", "x.txt")
	if err := os.WriteFile(inside, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := svc.FolderDelete("d"); err == nil {
		t.Fatal("非空文件夹不该被删")
	}
}

func TestCopyIntoFolderRejectsDuplicate(t *testing.T) {
	svc, _ := newFolderService(t)
	root, err := svc.folderRoot()
	if err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(src, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := copyIntoFolder(src, root); err != nil {
		t.Fatalf("第一次复制: %v", err)
	}
	if err := copyIntoFolder(src, root); err == nil {
		t.Fatal("重名应该报错")
	}
	data, err := os.ReadFile(filepath.Join(root, "note.txt"))
	if err != nil || string(data) != "hello" {
		t.Fatalf("内容不对: %q err=%v", data, err)
	}
}
