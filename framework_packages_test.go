package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestFrameworkPackagesInstallRunUninstall 真实安装 Project For BAB 下的四个框架，
// 走绑定/选中/采用、启用、启动、健康检查、后补功能/对象或门调用，最后卸载并检查释放。
func TestFrameworkPackagesInstallRunUninstall(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("小兰")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("小北")
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, slug: a.Slug, mode: "agent"}
	cases := []struct {
		name, dir, file, id, kind string
	}{
		{"bound", "绑定模组", "绑定框架.pbab", "framework-bound", "bound"},
		{"shared-common", "共用模组", "共用框架.pbab", "framework-shared-common", "shared-common"},
		{"shared-coexist", "共处模组", "共处框架.pbab", "framework-shared-coexist", "shared-coexist"},
		{"gate", "门模组", "门框架.pbab", "framework-gate", "gate"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			src := filepath.Join("..", "Project For BAB", tc.dir, tc.file)
			if _, err := os.Stat(src); err != nil {
				t.Skipf("framework package not built: %v", err)
			}
			if _, err := st.InstallModule(src, false); err != nil {
				t.Fatalf("install: %v", err)
			}
			t.Cleanup(func() { _, _ = svc.UninstallModule(tc.id) })
			switch tc.kind {
			case "bound":
				if err := st.BindModule(tc.id, a.Slug); err != nil {
					t.Fatalf("bind: %v", err)
				}
				if err := st.SetModuleEnabled(tc.id, true, a.Slug); err != nil {
					t.Fatalf("enable: %v", err)
				}
			case "shared-common", "shared-coexist":
				if err := st.SetModuleMembers(tc.id, []string{a.Slug, b.Slug}); err != nil {
					t.Fatalf("select: %v", err)
				}
				if err := st.SetModuleEnabled(tc.id, true, ""); err != nil {
					t.Fatalf("enable: %v", err)
				}
			case "gate":
				if err := st.SetModuleEnabled(tc.id, true, ""); err != nil {
					t.Fatalf("enable gate: %v", err)
				}
				if err := st.SetGateAdopters("stt", []string{a.Slug}); err != nil {
					t.Fatalf("adopt stt: %v", err)
				}
				// 所有门都按选中的使用者决定谁走新门：placeholder/multi 也要选。
				if err := st.SetGateAdopters("tools.web", []string{b.Slug}); err != nil {
					t.Fatalf("adopt tools.web: %v", err)
				}
				if err := st.SetGateAdopters("prompt.layer", []string{a.Slug}); err != nil {
					t.Fatalf("adopt prompt.layer: %v", err)
				}
			}
			// 启用不代拉进程：启动必须是单独动作（门/绑定/共享都由已启用的模块启动）。
			if _, err := st.StartModule(tc.id, a.Slug); err != nil {
				t.Fatalf("start: %v", err)
			}
			// StartModule 异步拉起子进程；轮询 health 等待 Python 服务就绪。
			var lastErr error
			ready := false
			for i := 0; i < 100; i++ {
				res, err := svc.ModuleCall(tc.id, "health", nil)
				if err == nil && res.OK {
					ready = true
					break
				}
				lastErr = err
				time.Sleep(100 * time.Millisecond)
			}
			if !ready {
				t.Fatalf("module never became healthy: %v", lastErr)
			}
			run, err := svc.ModuleCall(tc.id, "run", map[string]any{"action": "ping"})
			if err != nil || !run.OK {
				t.Fatalf("run ping: %v %+v", err, run)
			}
			if tc.kind == "gate" {
				// 三个门都实际调用：single+system（adopter）、placeholder、multi。
				for _, call := range []struct {
					gate string
					args map[string]any
				}{
					{"stt", map[string]any{"agent": a.Slug, "audioText": "你好"}},
					{"tools.web", map[string]any{"agent": b.Slug, "query": "框架"}},
					{"prompt.layer", map[string]any{"agent": a.Slug, "layer": "demo"}},
				} {
					res, err := svc.CallGateFrom("", call.gate, call.args)
					if err != nil || res["ok"] != true {
						t.Fatalf("gate %s: %v %+v", call.gate, err, res)
					}
				}
				view, _ := st.ModuleFunctionsViewFor(tc.id, a.Slug)
				if len(view.Instances) != 0 {
					t.Fatalf("gate module must not register functions/objects: %+v", view.Instances)
				}
			} else {
				// 后补功能 + 后补对象：应出现在模组页功能表里。
				late, err := svc.ModuleCall(tc.id, "run", map[string]any{"action": "register_late"})
				if err != nil || !late.OK {
					t.Fatalf("register_late: %v %+v", err, late)
				}
				view, err := st.ModuleFunctionsViewFor(tc.id, a.Slug)
				if err != nil {
					t.Fatal(err)
				}
				lateFound := false
				for _, it := range view.Instances {
					if it.Kind == "focus" || it.Kind == "ledger" || it.Kind == "board" {
						lateFound = len(it.Objects) > 0 && it.Objects[len(it.Objects)-1].ID == "record:demo"
					}
				}
				if !lateFound {
					t.Fatalf("late function/objects not registered: %+v", view.Instances)
				}
				// 模组页/中菜单访问：绑选成立；门模组另测。
				mods, err := svc.ListModules()
				if err != nil {
					t.Fatal(err)
				}
				found := false
				for _, mod := range mods {
					if mod.ID == tc.id {
						found = mod.Enabled && (tc.kind == "bound" && mod.BoundToMe || tc.kind != "bound" && containsSlug(mod.Members, a.Slug))
					}
				}
				if !found {
					t.Fatalf("module view not accessible: %+v", mods)
				}
			}
			if _, err := svc.UninstallModule(tc.id); err != nil {
				t.Fatalf("uninstall: %v", err)
			}
			if _, err := st.getModule(tc.id); err == nil {
				t.Fatal("module still installed after uninstall")
			}
			if tc.kind == "gate" {
				for _, gate := range []string{"stt", "tools.web", "prompt.layer"} {
					if _, ok := st.GateOccupant(gate); ok {
						t.Fatalf("gate %s still occupied after uninstall", gate)
					}
				}
			}
			stopped := false
			for i := 0; i < 40; i++ {
				if res, err := svc.ModuleCall(tc.id, "health", nil); err != nil || !res.OK {
					stopped = true
					break
				}
				time.Sleep(100 * time.Millisecond)
			}
			if !stopped {
				t.Fatal("module process still reachable after uninstall")
			}
		})
	}
}
