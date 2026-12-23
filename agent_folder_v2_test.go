package main

import (
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func newFolderV2Service(t *testing.T) (*AppService, string, string) {
	t.Helper()
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	svc := &AppService{store: st, slug: "agent-test"}
	files, err := svc.folderRoot()
	if err != nil {
		t.Fatalf("folderRoot: %v", err)
	}
	return svc, root, files
}

func fv2Write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestFolderV2ListFixedDirsAndNestedBrowse(t *testing.T) {
	svc, _, files := newFolderV2Service(t)
	fv2Write(t, filepath.Join(files, "文档", "2026", "项目", "报告.txt"), "hello")
	fv2Write(t, filepath.Join(files, "图片", "猫.txt"), "cat")

	root, err := svc.FolderV2List("")
	if err != nil {
		t.Fatalf("FolderV2List(root): %v", err)
	}
	if len(root.Entries) != len(folderV2FixedDirs) {
		t.Fatalf("根列表应只有 8 个固定分类，实际 %d: %+v", len(root.Entries), root.Entries)
	}
	for i, name := range folderV2FixedDirs {
		e := root.Entries[i]
		if e.Name != name || !e.Dir || e.Kind != "folder" {
			t.Fatalf("固定分类顺序不对，第 %d 项 = %+v，期望 %s", i, e, name)
		}
	}
	if root.TrashCount != 0 {
		t.Fatalf("初始回收站应为 0，实际 %d", root.TrashCount)
	}
	// 根下 8 个空目录也应真实存在（空也显示）。
	for _, name := range folderV2FixedDirs {
		if fi, serr := os.Stat(filepath.Join(files, name)); serr != nil || !fi.IsDir() {
			t.Fatalf("固定分类 %s 未创建: %v", name, serr)
		}
	}

	// 递归浏览：文档 → 2026 → 项目 → 报告.txt（每次只列一层，不做展开）。
	if l, err := svc.FolderV2List("文档"); err != nil || len(l.Entries) != 1 || l.Entries[0].Path != "文档/2026" || !l.Entries[0].Dir {
		t.Fatalf("文档层不对: %+v err=%v", l, err)
	}
	if l, err := svc.FolderV2List("文档/2026"); err != nil || len(l.Entries) != 1 || l.Entries[0].Path != "文档/2026/项目" {
		t.Fatalf("2026 层不对: %+v err=%v", l, err)
	}
	if l, err := svc.FolderV2List("文档/2026/项目"); err != nil || len(l.Entries) != 1 {
		t.Fatalf("项目层不对: %+v err=%v", l, err)
	} else {
		f := l.Entries[0]
		if f.Name != "报告.txt" || f.Dir || f.Path != "文档/2026/项目/报告.txt" || f.Size != 5 || f.Kind != "document" || f.UpdatedAt == "" {
			t.Fatalf("文件行不对: %+v", f)
		}
	}
	// 根级子项数（文档下 1 项）。
	for _, e := range root.Entries {
		if e.Name == "文档" && e.ChildCount != 1 {
			t.Fatalf("文档 childCount 应为 1，实际 %d", e.ChildCount)
		}
	}
	// 尾斜杠宽容、点目录视为根。
	if l, err := svc.FolderV2List("文档/"); err != nil || len(l.Entries) != 1 {
		t.Fatalf("尾斜杠应可接受: %+v err=%v", l, err)
	}
	if l, err := svc.FolderV2List("."); err != nil || len(l.Entries) != len(folderV2FixedDirs) {
		t.Fatalf("「.」应视为根: %+v err=%v", l, err)
	}
	// 不存在的路径、把文件当文件夹都要明确报错。
	if _, err := svc.FolderV2List("不存在"); err == nil {
		t.Fatal("不存在的目录应报错")
	}
	if _, err := svc.FolderV2List("文档/2026/项目/报告.txt"); err == nil {
		t.Fatal("对文件调用 FolderV2List 应报错")
	}
}

func TestFolderV2PathSafety(t *testing.T) {
	svc, root, _ := newFolderV2Service(t)
	secret := filepath.Join(root, "secret.txt")
	fv2Write(t, secret, "topsecret")

	// 先列一次根，确保固定分类存在。
	if _, err := svc.FolderV2List(""); err != nil {
		t.Fatalf("列表失败: %v", err)
	}

	type call struct {
		name string
		fn   func() error
	}
	calls := []call{
		{"list ..", func() error { _, e := svc.FolderV2List(".."); return e }},
		{"list ../", func() error { _, e := svc.FolderV2List("../"); return e }},
		{"list a/../../", func() error { _, e := svc.FolderV2List("文档/../../"); return e }},
		{"list absolute slash", func() error { _, e := svc.FolderV2List("/etc"); return e }},
		{"list windows drive", func() error { _, e := svc.FolderV2List(`C:/Windows`); return e }},
		{"list unc", func() error { _, e := svc.FolderV2List(`\\server\share`); return e }},
		{"list backslash", func() error { _, e := svc.FolderV2List(`文档\2026`); return e }},
		{"list empty segment", func() error { _, e := svc.FolderV2List("文档//2026"); return e }},
		{"create in ..", func() error { return svc.FolderV2Create("..", "x") }},
		{"create escape name", func() error { return svc.FolderV2Create("", "../x") }},
		{"create slash name", func() error { return svc.FolderV2Create("", "a/b") }},
		{"create backslash name", func() error { return svc.FolderV2Create("", `a\b`) }},
		{"create reserved CON", func() error { return svc.FolderV2Create("", "CON") }},
		{"create reserved COM1.txt", func() error { return svc.FolderV2Create("", "COM1.txt") }},
		{"create trailing dot", func() error { return svc.FolderV2Create("", "bad.") }},
		{"create too long", func() error { return svc.FolderV2Create("", strings.Repeat("长", 61)) }},
		{"create fixed name", func() error { return svc.FolderV2Create("", "收件箱") }},
		{"rename fixed", func() error { return svc.FolderV2Rename("收件箱", "inbox") }},
		{"rename traversal", func() error { return svc.FolderV2Rename("收件箱", "../x") }},
		{"delete traversal", func() error { return svc.FolderV2Delete("../secret.txt") }},
		{"delete fixed", func() error { return svc.FolderV2Delete("收件箱") }},
		{"delete root", func() error { return svc.FolderV2Delete("") }},
		{"move fixed", func() error { return svc.FolderV2Move("收件箱", "文档") }},
		{"move traversal src", func() error { return svc.FolderV2Move("../secret.txt", "文档") }},
		{"move traversal dst", func() error { return svc.FolderV2Move("收件箱", "..") }},
		{"preview traversal", func() error { _, e := svc.FolderV2Preview("../secret.txt"); return e }},
		{"search traversal", func() error { _, e := svc.FolderV2Search("..", "secret"); return e }},
		{"import traversal", func() error { _, e := svc.FolderV2Import(".."); return e }},
	}
	for _, c := range calls {
		if err := c.fn(); err == nil {
			t.Errorf("%s 应被拒绝", c.name)
		}
	}
	if raw, err := os.ReadFile(secret); err != nil || string(raw) != "topsecret" {
		t.Fatalf("根外文件被影响: %q err=%v", raw, err)
	}

	// 合法名字（中文/空格/括号）仍可用。
	if err := svc.FolderV2Create("", "读书笔记"); err != nil {
		t.Fatalf("合法中文名应可新建: %v", err)
	}
	if err := svc.FolderV2Rename("读书笔记", "读书笔记 (2)"); err != nil {
		t.Fatalf("合法重命名应成功: %v", err)
	}
	if err := svc.FolderV2Delete("读书笔记 (2)"); err != nil {
		t.Fatalf("合法删除应成功: %v", err)
	}

	// 名称工具的单测。
	if got := folderV2NextName("a.txt", false, 2); got != "a (2).txt" {
		t.Fatalf("文件重名候选不对: %q", got)
	}
	if got := folderV2NextName("dir", true, 2); got != "dir (2)" {
		t.Fatalf("文件夹重名候选不对: %q", got)
	}
	if got := folderV2NextName(strings.Repeat("长", 60), true, 2); len([]rune(got)) > 60 {
		t.Fatalf("重名候选超过 60 字: %d", len([]rune(got)))
	}
	if _, err := folderV2NameForWrite("a."); err == nil {
		t.Fatal("结尾点应被拒绝")
	}
	if _, err := folderV2NameForWrite("a<b"); err == nil {
		t.Fatal("非法字符应被拒绝")
	}
	if name, err := folderV2NameForWrite("  笔记  "); err != nil || name != "笔记" {
		t.Fatalf("名字应 trim: %q err=%v", name, err)
	}
}

func TestFolderV2CreateImportRenameMove(t *testing.T) {
	svc, _, files := newFolderV2Service(t)
	if _, err := svc.FolderV2List(""); err != nil {
		t.Fatal(err)
	}
	// 新建：根自定义、分类内嵌套、重名报错。
	if err := svc.FolderV2Create("", "自定义"); err != nil {
		t.Fatalf("新建自定义: %v", err)
	}
	if err := svc.FolderV2Create("", "自定义"); err == nil {
		t.Fatal("同名文件夹应报错")
	}
	if err := svc.FolderV2Create("文档", "2026"); err != nil {
		t.Fatalf("分类内新建: %v", err)
	}

	// 导入：文件进当前目录、目录/缺失被拒、重名自动 (2)。
	srcDir := t.TempDir()
	srcA := filepath.Join(srcDir, "报告.txt")
	srcB := filepath.Join(srcDir, "照片 (1).txt")
	fv2Write(t, srcA, "report-body")
	fv2Write(t, srcB, "photo-body")
	svc.pickFolderFiles = func() ([]string, error) {
		return []string{srcA, srcB, srcDir, filepath.Join(srcDir, "missing.txt")}, nil
	}
	res, err := svc.FolderV2Import("收件箱")
	if err != nil {
		t.Fatalf("导入失败: %v", err)
	}
	if len(res.Added) != 2 || len(res.Rejected) != 2 {
		t.Fatalf("导入结果不对: added=%d rejected=%d %+v", len(res.Added), len(res.Rejected), res)
	}
	if res.Added[0].Path != "收件箱/报告.txt" || res.Added[0].Kind != "document" || res.Added[0].Size != int64(len("report-body")) {
		t.Fatalf("导入行不对: %+v", res.Added[0])
	}
	if got, _ := os.ReadFile(filepath.Join(files, "收件箱", "报告.txt")); string(got) != "report-body" {
		t.Fatalf("导入内容不对: %q", got)
	}
	res2, err := svc.FolderV2Import("收件箱")
	if err != nil {
		t.Fatalf("再次导入失败: %v", err)
	}
	if len(res2.Added) != 2 || res2.Added[0].Name != "报告 (2).txt" || res2.Added[1].Name != "照片 (1) (2).txt" {
		t.Fatalf("重名自动 (2) 不对: %+v", res2.Added)
	}
	if got, _ := os.ReadFile(filepath.Join(files, "收件箱", "报告.txt")); string(got) != "report-body" {
		t.Fatalf("原文件被覆盖: %q", got)
	}
	// 取消选择：空结果且无错误。
	svc.pickFolderFiles = func() ([]string, error) { return nil, nil }
	if res, err := svc.FolderV2Import("收件箱"); err != nil || len(res.Added) != 0 || len(res.Rejected) != 0 {
		t.Fatalf("取消导入结果不对: %+v err=%v", res, err)
	}

	// 重命名：冲突报错、改成功、固定分类拒绝、非法名拒绝。
	if err := svc.FolderV2Rename("收件箱/报告.txt", "报告 (2).txt"); err == nil {
		t.Fatal("重命名到已有名字应报错")
	}
	if err := svc.FolderV2Rename("收件箱/报告.txt", "总结.txt"); err != nil {
		t.Fatalf("重命名失败: %v", err)
	}
	if _, err := os.Stat(filepath.Join(files, "收件箱", "报告.txt")); !os.IsNotExist(err) {
		t.Fatal("重命名后旧名不应存在")
	}
	if got, _ := os.ReadFile(filepath.Join(files, "收件箱", "总结.txt")); string(got) != "report-body" {
		t.Fatalf("重命名后内容不对: %q", got)
	}
	if err := svc.FolderV2Rename("总结.txt", "x"); err == nil {
		t.Fatal("对不存在的路径重命名应报错")
	}

	// 移动：进目标目录、目标同名自动 (2)、同目录 no-op、进自身子目录拒绝。
	if err := svc.FolderV2Move("收件箱/总结.txt", "文档/2026"); err != nil {
		t.Fatalf("移动失败: %v", err)
	}
	if got, _ := os.ReadFile(filepath.Join(files, "文档", "2026", "总结.txt")); string(got) != "report-body" {
		t.Fatalf("移动后内容不对: %q", got)
	}
	if _, err := os.Stat(filepath.Join(files, "收件箱", "总结.txt")); !os.IsNotExist(err) {
		t.Fatal("移动后旧路径不应存在")
	}
	fv2Write(t, filepath.Join(files, "图片", "总结.txt"), "other-body")
	if err := svc.FolderV2Move("图片/总结.txt", "文档/2026"); err != nil {
		t.Fatalf("冲突移动失败: %v", err)
	}
	if got, _ := os.ReadFile(filepath.Join(files, "文档", "2026", "总结 (2).txt")); string(got) != "other-body" {
		t.Fatalf("移动重名应自动 (2): %q", got)
	}
	if got, _ := os.ReadFile(filepath.Join(files, "文档", "2026", "总结.txt")); string(got) != "report-body" {
		t.Fatalf("移动不应覆盖已有文件: %q", got)
	}
	if err := svc.FolderV2Move("文档/2026", "文档"); err != nil {
		t.Fatalf("同目录移动应 no-op: %v", err)
	}
	if err := svc.FolderV2Create("文档/2026", "子"); err != nil {
		t.Fatal(err)
	}
	if err := svc.FolderV2Move("文档/2026", "文档/2026/子"); err == nil {
		t.Fatal("移动进自身子目录应被拒绝")
	}
	if err := svc.FolderV2Move("文档/2026", "图片"); err != nil {
		t.Fatalf("移动文件夹失败: %v", err)
	}
	if _, err := os.Stat(filepath.Join(files, "图片", "2026", "子")); err != nil {
		t.Fatalf("文件夹移动后内容应保留: %v", err)
	}
	// 移动到不存在的目录应报错。
	if err := svc.FolderV2Move("收件箱/照片 (1).txt", "不存在"); err == nil {
		t.Fatal("移动目标不存在应报错")
	}
}

func TestFolderV2DeleteTrashRestoreEmpty(t *testing.T) {
	svc, _, files := newFolderV2Service(t)
	if _, err := svc.FolderV2List(""); err != nil {
		t.Fatal(err)
	}
	fv2Write(t, filepath.Join(files, "收件箱", "x.txt"), "x-body")
	if err := svc.FolderV2Delete("收件箱/x.txt"); err != nil {
		t.Fatalf("删除文件失败: %v", err)
	}
	if _, err := os.Stat(filepath.Join(files, "收件箱", "x.txt")); !os.IsNotExist(err) {
		t.Fatal("删除后原位置不应还存在")
	}
	trash, err := svc.FolderV2TrashList()
	if err != nil || len(trash) != 1 {
		t.Fatalf("回收站应有 1 项: %+v err=%v", trash, err)
	}
	entry := trash[0]
	if entry.Name != "x.txt" || entry.OriginalPath != "收件箱/x.txt" || entry.IsDir || entry.Size != int64(len("x-body")) || entry.FileCount != 1 || entry.DeletedAt == "" {
		t.Fatalf("回收站条目不对: %+v", entry)
	}
	if l, _ := svc.FolderV2List(""); l.TrashCount != 1 {
		t.Fatalf("列表 TrashCount 应为 1，实际 %d", l.TrashCount)
	}
	restored, err := svc.FolderV2TrashRestore(entry.ID)
	if err != nil || restored != "收件箱/x.txt" {
		t.Fatalf("还原不对: %q err=%v", restored, err)
	}
	if got, _ := os.ReadFile(filepath.Join(files, "收件箱", "x.txt")); string(got) != "x-body" {
		t.Fatalf("还原内容不对: %q", got)
	}
	if trash, _ := svc.FolderV2TrashList(); len(trash) != 0 {
		t.Fatalf("还原后回收站应为空: %+v", trash)
	}

	// 删整个文件夹（含文件）；还原回原路径与内容。
	fv2Write(t, filepath.Join(files, "文档", "2026", "a.txt"), "aaaa")
	fv2Write(t, filepath.Join(files, "文档", "2026", "子", "b.txt"), "bb")
	if err := svc.FolderV2Delete("文档/2026"); err != nil {
		t.Fatalf("删除文件夹失败: %v", err)
	}
	if _, err := os.Stat(filepath.Join(files, "文档", "2026")); !os.IsNotExist(err) {
		t.Fatal("删除后文件夹不应存在")
	}
	trash, _ = svc.FolderV2TrashList()
	if len(trash) != 1 || !trash[0].IsDir || trash[0].FileCount != 2 || trash[0].Size != 6 {
		t.Fatalf("文件夹回收站条目不对: %+v", trash)
	}
	restored, err = svc.FolderV2TrashRestore(trash[0].ID)
	if err != nil || restored != "文档/2026" {
		t.Fatalf("还原文件夹不对: %q err=%v", restored, err)
	}
	if got, _ := os.ReadFile(filepath.Join(files, "文档", "2026", "子", "b.txt")); string(got) != "bb" {
		t.Fatalf("还原文件夹内容不对: %q", got)
	}

	// 还原时原位置已有同名：自动 (2)，不覆盖新文件。
	fv2Write(t, filepath.Join(files, "文档", "a.txt"), "old-body")
	if err := svc.FolderV2Delete("文档/a.txt"); err != nil {
		t.Fatal(err)
	}
	fv2Write(t, filepath.Join(files, "文档", "a.txt"), "new-body")
	trash, _ = svc.FolderV2TrashList()
	restored, err = svc.FolderV2TrashRestore(trash[0].ID)
	if err != nil || restored != "文档/a (2).txt" {
		t.Fatalf("冲突还原应放到 (2): %q err=%v", restored, err)
	}
	if got, _ := os.ReadFile(filepath.Join(files, "文档", "a.txt")); string(got) != "new-body" {
		t.Fatalf("新文件不应被覆盖: %q", got)
	}
	if got, _ := os.ReadFile(filepath.Join(files, "文档", "a (2).txt")); string(got) != "old-body" {
		t.Fatalf("还原的旧文件内容不对: %q", got)
	}

	// 非法回收站 id / 不存在 id。
	if _, err := svc.FolderV2TrashRestore("../x"); err == nil {
		t.Fatal("非法回收站 id 应被拒绝")
	}
	if _, err := svc.FolderV2TrashRestore("no-such-entry"); err == nil {
		t.Fatal("不存在的回收站条目应报错")
	}

	// 清空回收站：永久删除，不再可还原。
	fv2Write(t, filepath.Join(files, "收件箱", "c.txt"), "c")
	fv2Write(t, filepath.Join(files, "收件箱", "d.txt"), "d")
	if err := svc.FolderV2Delete("收件箱/c.txt"); err != nil {
		t.Fatal(err)
	}
	if err := svc.FolderV2Delete("收件箱/d.txt"); err != nil {
		t.Fatal(err)
	}
	if trash, _ := svc.FolderV2TrashList(); len(trash) != 2 {
		t.Fatalf("清空前应有 2 项，实际 %d", len(trash))
	}
	if err := svc.FolderV2TrashEmpty(); err != nil {
		t.Fatalf("清空回收站失败: %v", err)
	}
	if trash, _ := svc.FolderV2TrashList(); len(trash) != 0 {
		t.Fatalf("清空后应为空: %+v", trash)
	}
	if l, _ := svc.FolderV2List(""); l.TrashCount != 0 {
		t.Fatalf("清空后 TrashCount 应为 0，实际 %d", l.TrashCount)
	}
	if _, err := os.Stat(filepath.Join(files, "收件箱", "c.txt")); !os.IsNotExist(err) {
		t.Fatal("清空后原文件不应存在")
	}

	// 回收站目录位置：entity/state/folder/trash（而不是 files/ 里）。
	if _, err := os.Stat(filepath.Join(svc.store.AgentDir(svc.slug), "entity", "state", "folder", "trash")); err != nil {
		t.Fatalf("回收站目录应在 entity/state/folder/trash: %v", err)
	}
}

func TestFolderV2SearchAndPreview(t *testing.T) {
	svc, _, files := newFolderV2Service(t)
	if _, err := svc.FolderV2List(""); err != nil {
		t.Fatal(err)
	}
	fv2Write(t, filepath.Join(files, "文档", "2026", "项目", "报告.txt"), "你好，世界")
	fv2Write(t, filepath.Join(files, "文档", "Report.MD"), "# Title")
	fv2Write(t, filepath.Join(files, "图片", "Cat.PNG"), "placeholder")
	fv2Write(t, filepath.Join(files, "文档", "合同.pdf"), "%PDF-1.4 fake")
	fv2Write(t, filepath.Join(files, "文档", "代码.sh"), "echo hi")

	// 搜索：名字子串、不区分大小写、可限定目录、只按名字不搜内容。
	res, err := svc.FolderV2Search("", "报告")
	if err != nil || len(res.Hits) != 1 || res.Hits[0].Path != "文档/2026/项目/报告.txt" || res.Hits[0].Kind != "document" {
		t.Fatalf("搜索「报告」不对: %+v err=%v", res, err)
	}
	res, err = svc.FolderV2Search("", "report")
	if err != nil || len(res.Hits) != 1 || res.Hits[0].Name != "Report.MD" {
		t.Fatalf("搜索应不区分大小写: %+v err=%v", res, err)
	}
	res, err = svc.FolderV2Search("文档/2026", "报告")
	if err != nil || len(res.Hits) != 1 {
		t.Fatalf("限定目录搜索不对: %+v err=%v", res, err)
	}
	if res, _ := svc.FolderV2Search("文档/2026", "Report"); len(res.Hits) != 0 {
		t.Fatalf("限定目录不应搜到目录外文件: %+v", res.Hits)
	}
	if res, _ := svc.FolderV2Search("", ""); len(res.Hits) != 0 {
		t.Fatalf("空查询应返回空: %+v", res.Hits)
	}
	if res, _ := svc.FolderV2Search("", "你好，世界"); len(res.Hits) != 0 {
		t.Fatalf("搜索不应搜文件内容: %+v", res.Hits)
	}
	if _, err := svc.FolderV2Search("文档/2026/项目/报告.txt", "报告"); err == nil {
		t.Fatal("对文件搜索应报错")
	}

	// 200 条上限。
	for i := 0; i < 205; i++ {
		fv2Write(t, filepath.Join(files, "文档", "批量", "批量文件 "+string(rune('A'+i%26))+string(rune('a'+i/26%26))+string(rune('0'+i%10))+".txt"), "x")
	}
	res, err = svc.FolderV2Search("文档", "批量文件")
	if err != nil || len(res.Hits) != 200 || !res.Truncated {
		t.Fatalf("搜索上限应为 200 且 truncated: len=%d truncated=%v err=%v", len(res.Hits), res.Truncated, err)
	}

	// 预览：文本。
	pv, err := svc.FolderV2Preview("文档/2026/项目/报告.txt")
	if err != nil || pv.Mode != "text" || pv.Text != "你好，世界" || pv.Truncated || pv.Note != "" || pv.Path != "文档/2026/项目/报告.txt" {
		t.Fatalf("文本预览不对: %+v err=%v", pv, err)
	}
	// 预览：图片（真实 PNG，生成 data URL）。
	var buf strings.Builder
	img := image.NewRGBA(image.Rect(0, 0, 40, 30))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(files, "图片", "猫.png"), []byte(buf.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	pv, err = svc.FolderV2Preview("图片/猫.png")
	if err != nil || pv.Mode != "image" || !strings.HasPrefix(pv.DataURL, "data:image/jpeg;base64,") || pv.Note != "" {
		t.Fatalf("图片预览不对: mode=%s note=%s err=%v", pv.Mode, pv.Note, err)
	}
	// 预览：不支持的 PDF 只给信息与说明，不假装看到内容。
	pv, err = svc.FolderV2Preview("文档/合同.pdf")
	if err != nil || pv.Mode != "none" || pv.Note == "" || pv.Text != "" || pv.DataURL != "" {
		t.Fatalf("PDF 预览应仅元数据+说明: %+v err=%v", pv, err)
	}
	// 预览：脚本以纯文本显示（不执行）。
	pv, err = svc.FolderV2Preview("文档/代码.sh")
	if err != nil || pv.Mode != "text" || pv.Text != "echo hi" {
		t.Fatalf("脚本应作为文本预览: %+v err=%v", pv, err)
	}
	// 预览：大文本截断。
	big := strings.Repeat("a", folderV2MaxTextPreviewBytes+100)
	if err := os.WriteFile(filepath.Join(files, "文档", "大文本.txt"), []byte(big), 0o644); err != nil {
		t.Fatal(err)
	}
	pv, err = svc.FolderV2Preview("文档/大文本.txt")
	if err != nil || pv.Mode != "text" || !pv.Truncated || pv.Note == "" || len([]rune(pv.Text)) > folderV2MaxTextPreviewRunes {
		t.Fatalf("大文本应截断: mode=%s truncated=%v runes=%d note=%q err=%v", pv.Mode, pv.Truncated, len([]rune(pv.Text)), pv.Note, err)
	}
	// 预览：文件夹、缺失、越界都报错。
	if _, err := svc.FolderV2Preview("文档"); err == nil {
		t.Fatal("文件夹不能预览")
	}
	if _, err := svc.FolderV2Preview("文档/没有.txt"); err == nil {
		t.Fatal("不存在的文件不能预览")
	}
	if _, err := svc.FolderV2Preview("../secret.txt"); err == nil {
		t.Fatal("越界预览应被拒绝")
	}
}

func TestFolderV2SymlinkEscapeRejected(t *testing.T) {
	svc, root, files := newFolderV2Service(t)
	if _, err := svc.FolderV2List(""); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(root, "outside")
	fv2Write(t, filepath.Join(outside, "secret.txt"), "outside-secret")
	link := filepath.Join(files, "文档", "外链")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("当前环境无法创建符号链接（需要管理员/开发者模式）: %v", err)
	}
	if _, err := svc.FolderV2List("文档/外链"); err == nil {
		t.Fatal("通过符号链接列根外目录应被拒绝")
	}
	if _, err := svc.FolderV2Preview("文档/外链/secret.txt"); err == nil {
		t.Fatal("通过符号链接预览根外文件应被拒绝")
	}
	if res, err := svc.FolderV2Search("", "secret"); err != nil || len(res.Hits) != 0 {
		t.Fatalf("搜索不应跟随符号链接: %+v err=%v", res.Hits, err)
	}
	// 列表也不显示符号链接项。
	if l, err := svc.FolderV2List("文档"); err != nil {
		t.Fatal(err)
	} else {
		for _, e := range l.Entries {
			if e.Name == "外链" {
				t.Fatalf("列表不应显示符号链接: %+v", e)
			}
		}
	}
}

// Windows 上普通权限即可创建目录 junction（重解析点）；它是根外逃逸的常见入口，
// 也必须被 Lstat 检查拦住（不列出、不进入、不搜索、不预览）。
func TestFolderV2JunctionEscapeRejected(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("junction 只在 Windows 上测试")
	}
	svc, root, files := newFolderV2Service(t)
	if _, err := svc.FolderV2List(""); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(root, "outside")
	fv2Write(t, filepath.Join(outside, "secret.txt"), "outside-secret")
	link := filepath.Join(files, "文档", "外链")
	out, err := exec.Command("cmd", "/c", "mklink", "/J", link, outside).CombinedOutput()
	if err != nil {
		t.Skipf("当前环境无法创建 junction: %v (%s)", err, strings.TrimSpace(string(out)))
	}
	if _, err := svc.FolderV2List("文档/外链"); err == nil {
		t.Fatal("通过 junction 列根外目录应被拒绝")
	}
	if _, err := svc.FolderV2Preview("文档/外链/secret.txt"); err == nil {
		t.Fatal("通过 junction 预览根外文件应被拒绝")
	}
	if res, err := svc.FolderV2Search("", "secret"); err != nil || len(res.Hits) != 0 {
		t.Fatalf("搜索不应跟随 junction: %+v err=%v", res.Hits, err)
	}
	if l, err := svc.FolderV2List("文档"); err != nil {
		t.Fatal(err)
	} else {
		for _, e := range l.Entries {
			if e.Name == "外链" {
				t.Fatalf("列表不应显示 junction: %+v", e)
			}
		}
	}
	// 清理 junction，避免 TempDir 清理时跟随/留垃圾（Windows junction 须先移除再删目标）。
	_ = os.Remove(link)
}
