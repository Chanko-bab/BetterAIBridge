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

func TestViewHeightManifestValidation(t *testing.T) {
	for _, height := range []string{"", "compact", "tall", "fill", "FILL"} {
		dir := t.TempDir()
		body := `{"app":"0.7.0","id":"h","name":"H","version":"1.0.0","views":[{"key":"v","title":"V","kind":"iframe","height":"` + height + `"}]}`
		if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		m, err := readManifest(dir)
		if err != nil {
			t.Fatalf("height=%q 应合法：%v", height, err)
		}
		if m.Views[0].Height == "" {
			// 缺省允许为空（前端按 compact 渲染）。
			if height != "" {
				t.Fatalf("height=%q 应被规范化保留", height)
			}
		} else if strings.ToLower(m.Views[0].Height) != "fill" && m.Views[0].Height != height {
			t.Fatalf("height 规范化不对：in=%q out=%q", height, m.Views[0].Height)
		}
	}
	dir := t.TempDir()
	body := `{"app":"0.7.0","id":"h","name":"H","version":"1.0.0","views":[{"key":"v","title":"V","kind":"iframe","height":"giant"}]}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readManifest(dir); err == nil || !strings.Contains(err.Error(), "height 不认识") {
		t.Fatalf("未知 height 应拒绝：%v", err)
	}
}
