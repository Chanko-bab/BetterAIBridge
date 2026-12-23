package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// seedVisibleModule 落一个最小模组 + 绑定，供 VisibleFunctions 用例共用。
func seedVisibleModule(t *testing.T, st *Store, id, class string, bindings ModuleBinding) {
	t.Helper()
	dir := filepath.Join(st.Root, "modules", id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := map[string]any{
		"id": id, "name": id, "version": "0.1.0",
		"functions": []map[string]any{{"key": "query", "name": "查询"}, {"key": "post", "name": "发一条"}},
	}
	if class != "" {
		manifest["framework"] = map[string]any{"type": class}
	}
	raw, _ := json.Marshal(manifest)
	if err := os.WriteFile(filepath.Join(dir, "module.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	all := st.loadBindings()
	all[id] = bindings
	if err := st.saveBindings(all); err != nil {
		t.Fatal(err)
	}
}

// TestVisibleFunctionsByClass 锁住 P5-1：菜单单位是功能层，按类判可见、未启用不出现、
// 框架包（没有 functions）不进菜单、非绑定不进人菜单。
func TestVisibleFunctionsByClass(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	svc := &AppService{store: st, slug: "a"}

	seedVisibleModule(t, st, "clock", "bound", ModuleBinding{Agent: "a", Enabled: true})
	seedVisibleModule(t, st, "shared", "shared-common", ModuleBinding{Members: []string{"a", "b"}, Enabled: true})
	seedVisibleModule(t, st, "room", "shared-coexist", ModuleBinding{Members: []string{"a", "b", "c"}, Enabled: true})
	seedVisibleModule(t, st, "net", "unbound", ModuleBinding{Enabled: true})
	// 绑定给别的使用者（不是 a）；启用层已取消，用户关系决定可见性。
	seedVisibleModule(t, st, "off", "bound", ModuleBinding{Agent: "z", Enabled: false})

	keys := func(slug string) []string {
		rows, err := svc.VisibleFunctions(slug)
		if err != nil {
			t.Fatal(err)
		}
		out := make([]string, 0, len(rows))
		for _, r := range rows {
			out = append(out, r.ModuleID+"/"+r.Path)
		}
		return out
	}
	has := func(list []string, want string) bool {
		for _, v := range list {
			if v == want {
				return true
			}
		}
		return false
	}

	a := keys("a")
	for _, want := range []string{"clock/query", "clock/post", "shared/query", "room/query"} {
		if !has(a, want) {
			t.Fatalf("a 应看到 %s，实际 %v", want, a)
		}
	}
	for _, bad := range []string{"net/query", "off/query"} {
		if has(a, bad) {
			t.Fatalf("a 不该看到 %s（%v）", bad, a)
		}
	}
	if b := keys("b"); has(b, "clock/query") || has(b, "net/query") {
		t.Fatalf("b 不该看到绑定/非绑定类：%v", b)
	}
	if c := keys("c"); !has(c, "room/query") {
		t.Fatalf("c 是房间成员，应看到 room：%v", c)
	}
	if d := keys("d"); len(d) != 0 {
		t.Fatalf("非成员不该看到任何功能层：%v", d)
	}
}

// TestVisibleFunctionsSkipsFrameworkPack 框架包没有 functions 时只进已安装列表。
func TestVisibleFunctionsSkipsFrameworkPack(t *testing.T) {
	st := &Store{Root: t.TempDir()}
	svc := &AppService{store: st, slug: "a"}
	dir := filepath.Join(st.Root, "modules", "fw")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	raw := []byte(`{"id":"fw","name":"框架","version":"0.1.0","framework":{"type":"bound"}}`)
	if err := os.WriteFile(filepath.Join(dir, "module.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := st.saveBindings(map[string]ModuleBinding{"fw": {Agent: "a", Enabled: true}}); err != nil {
		t.Fatal(err)
	}
	rows, err := svc.VisibleFunctions("a")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 0 {
		t.Fatalf("框架包不该进功能菜单：%+v", rows)
	}
}
