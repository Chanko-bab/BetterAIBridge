package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// seedViewModule 装一个声明了 board 视图的普通模组，并写入 views/board.html。
func seedViewModule(t *testing.T, st *Store) string {
	t.Helper()
	writeFunctionModule(t, st.modulesRoot(), "viewmod", "auto")
	id := "viewmod"
	dir := st.ModuleDir(id)
	if err := os.MkdirAll(filepath.Join(dir, "views"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "views", "board.html"), []byte("<div>看板内容</div>"), 0o644); err != nil {
		t.Fatal(err)
	}
	// 把清单里现成的 stats 视图改成 board（避免重复键）。
	path := filepath.Join(dir, "module.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := strings.ReplaceAll(string(raw), `"stats"`, `"board"`)
	text = strings.ReplaceAll(text, `"kind": "table"`, `"kind": "html"`)
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestModuleViewHTML(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	id := seedViewModule(t, st)

	html, err := st.ModuleViewHTML(id, "board")
	if err != nil || !strings.Contains(html, "看板内容") {
		t.Fatalf("正常视图读不到：%q err=%v", html, err)
	}

	cases := []struct {
		key  string
		want string
	}{
		{"../../x", "非法"},
		{"a/b", "非法"},
		{"missing", "未声明"},
	}
	for _, c := range cases {
		if _, err := st.ModuleViewHTML(id, c.key); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Fatalf("%s 应报 %q：%v", c.key, c.want, err)
		}
	}

	// 超过 512KB 拒绝。
	big := make([]byte, moduleViewMaxBytes+1)
	if err := os.WriteFile(filepath.Join(st.ModuleDir(id), "views", "board.html"), big, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ModuleViewHTML(id, "board"); err == nil || !strings.Contains(err.Error(), "超过") {
		t.Fatalf("超大视图应被拒：%v", err)
	}
}
