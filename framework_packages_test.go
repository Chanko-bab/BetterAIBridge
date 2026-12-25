package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestFrameworkPackagesInstallRunUninstall 真实安装 Project For BAB 下的四个 protocol 2 开发者框架：
// 固定功能安装即有、启用后身份/来源同步、来源条目待批准→批准、类专属 run 动作或三门调用、最后卸载并检查释放。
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
		fixed, pending            string
		identities                int
	}{
		{"bound", "绑定模组", "绑定框架.pbab", "framework-bound", "bound", "clock:fixed", "reminders:demo", 2},
		{"shared-common", "共用模组", "共用框架.pbab", "framework-shared-common", "shared-common", "alarm:fixed", "pool:demo", 4},
		{"shared-coexist", "共处模组", "共处框架.pbab", "framework-shared-coexist", "shared-coexist", "room:fixed", "topics:demo", 4},
		{"gate", "门模组", "门框架.pbab", "framework-gate", "gate", "", "", 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			src := filepath.Join("..", "Project For BAB", tc.dir, tc.file)
			if _, err := os.Stat(src); err != nil {
				t.Skipf("framework package not built: %v", err)
			}
			check, err := st.CheckModuleSource(src)
			if err != nil || !check.OK {
				t.Fatalf("新系统预检未通过：%+v err=%v", check, err)
			}
			if check.Version != "2.0.0" {
				t.Fatalf("框架版本应升级到 2.0.0：%q", check.Version)
			}
			if _, err := st.InstallModule(src, false); err != nil {
				t.Fatalf("install: %v", err)
			}
			t.Cleanup(func() { _, _ = svc.UninstallModule(tc.id) })
			m, err := st.getModule(tc.id)
			if err != nil || m.Protocol != 2 {
				t.Fatalf("新框架应使用 protocol 2：%+v err=%v", m, err)
			}
			switch tc.kind {
			case "bound":
				if err := st.BindModule(tc.id, a.Slug); err != nil {
					t.Fatalf("bind: %v", err)
				}
			case "shared-common", "shared-coexist":
				if err := st.SetModuleMembers(tc.id, []string{a.Slug, b.Slug}); err != nil {
					t.Fatalf("select: %v", err)
				}
			case "gate":
				for _, gate := range []string{"stt", "tools.web", "prompt.layer"} {
					if err := st.SetGateAdopters(gate, []string{a.Slug}); err != nil {
						t.Fatalf("adopt %s: %v", gate, err)
					}
				}
			}
			// 新协议 enabled 之后由统一启停入口拉起进程，并等待 /health 200。
			if _, err := svc.EnableModule(tc.id); err != nil {
				t.Fatalf("enable/start: %v", err)
			}

			if tc.kind == "gate" {
				view, err := st.ModuleFunctionsViewFor(tc.id, a.Slug)
				if err != nil {
					t.Fatal(err)
				}
				if len(view.Instances) != 0 {
					t.Fatalf("门框架不应声明固定功能/来源实例：%+v", view.Instances)
				}
				for _, call := range []struct {
					gate string
					args map[string]any
				}{
					{"stt", map[string]any{"agent": a.Slug, "audioText": "你好"}},
					{"tools.web", map[string]any{"agent": a.Slug, "query": "框架"}},
					{"prompt.layer", map[string]any{"agent": a.Slug, "layer": "demo"}},
				} {
					res, err := svc.CallGateFrom("", call.gate, call.args)
					if err != nil || res["ok"] != true {
						t.Fatalf("gate %s: %v %+v", call.gate, err, res)
					}
					if res["gate"] != call.gate {
						t.Fatalf("gate %s 响应 gate 字段不对：%+v", call.gate, res)
					}
				}
				run, err := svc.ModuleCall(tc.id, "run", map[string]any{"action": "ping"})
				if err != nil || !run.OK || run.Result["ok"] != true {
					t.Fatalf("门框架 ping/测试调用：%v %+v", err, run)
				}
				if _, err := svc.UninstallModule(tc.id); err != nil {
					t.Fatalf("uninstall gate: %v", err)
				}
				for _, gate := range []string{"stt", "tools.web", "prompt.layer"} {
					if _, ok := st.GateOccupant(gate); ok {
						t.Fatalf("gate %s still occupied after uninstall", gate)
					}
				}
				assertFrameworkUninstalled(t, st, svc, tc.id)
				return
			}

			// 启用后等后台线程：身份绑定 + 来源待批准条目；固定功能安装时已存在。
			ready := false
			var view ModuleFunctionsView
			for i := 0; i < 120; i++ {
				current, err := st.ModuleFunctionsViewFor(tc.id, a.Slug)
				if err == nil {
					view = current
					fixed, pending := false, false
					for _, it := range view.Instances {
						if it.ID == tc.fixed && it.Status == FunctionActive {
							fixed = true
						}
						if it.ID == tc.pending && it.Status == FunctionPending {
							pending = true
						}
					}
					if fixed && pending && len(view.Identities) >= tc.identities {
						ready = true
						break
					}
				}
				time.Sleep(100 * time.Millisecond)
			}
			if !ready {
				t.Fatalf("固定/来源/身份同步未齐：fixed=%s pending=%s wantIdentities=%d view=%+v", tc.fixed, tc.pending, tc.identities, view)
			}
			if err := st.ApproveFunction(tc.id, tc.pending, true, ""); err != nil {
				t.Fatalf("approve source item: %v", err)
			}
			view, err = st.ModuleFunctionsViewFor(tc.id, a.Slug)
			if err != nil {
				t.Fatal(err)
			}
			active := false
			for _, it := range view.Instances {
				if it.ID == tc.pending && it.Status == FunctionActive {
					active = true
				}
			}
			if !active {
				t.Fatalf("来源条目批准后应生效：%+v", view.Instances)
			}
			runOK := func(payload map[string]any) map[string]any {
				t.Helper()
				res, err := svc.ModuleCall(tc.id, "run", payload)
				if err != nil || !res.OK || res.Result["ok"] != true {
					t.Fatalf("run %v 失败：%v %+v", payload, err, res)
				}
				return res.Result
			}
			switch tc.kind {
			case "bound":
				result := runOK(map[string]any{"action": "now"})
				if result["label"] == "" || result["now"] == "" {
					t.Fatalf("绑定钟表行动作返回不对：%+v", result)
				}
				if _, err := os.Stat(filepath.Join(st.ModuleStateDir(tc.id), "data", "state.json")); err != nil {
					t.Fatalf("绑定私有数据应写入稳定数据根：%v", err)
				}
			case "shared-common":
				runOK(map[string]any{"action": "write_member", "member": a.Slug, "text": "晨间"})
				runOK(map[string]any{"action": "write_member", "member": b.Slug, "text": "晚间"})
				ra := runOK(map[string]any{"action": "read_member", "member": a.Slug})
				rb := runOK(map[string]any{"action": "read_member", "member": b.Slug})
				if recordText(ra) != "晨间" || recordText(rb) != "晚间" {
					t.Fatalf("成员分片应各看各的：a=%+v b=%+v", ra, rb)
				}
				for _, rel := range []string{filepath.Join("data", "members", a.Slug, "alarm.json"), filepath.Join("data", "pool", "counter.json")} {
					if _, err := os.Stat(filepath.Join(st.ModuleStateDir(tc.id), rel)); err != nil {
						t.Fatalf("共用数据落点缺失 %s：%v", rel, err)
					}
				}
			case "shared-coexist":
				posted := runOK(map[string]any{"action": "post_room", "agent": a.Slug, "text": "共处消息"})
				if posted["count"] == nil {
					t.Fatalf("房间写入无计数：%+v", posted)
				}
				presence := runOK(map[string]any{"action": "presence"})
				members, _ := presence["members"].([]any)
				if len(members) < 2 {
					t.Fatalf("共处 presence 应来自 host_context 的两名选中成员：%+v", presence)
				}
				runOK(map[string]any{"action": "write_member_slice", "member": b.Slug, "text": "分片"})
				if _, err := os.Stat(filepath.Join(st.ModuleStateDir(tc.id), "data", "room", "room.json")); err != nil {
					t.Fatalf("房间数据缺失：%v", err)
				}
				if _, err := os.Stat(filepath.Join(st.ModuleStateDir(tc.id), "data", "members", b.Slug, "note.json")); err != nil {
					t.Fatalf("共处成员分片缺失：%v", err)
				}
			}
			if _, err := svc.UninstallModule(tc.id); err != nil {
				t.Fatalf("uninstall: %v", err)
			}
			assertFrameworkUninstalled(t, st, svc, tc.id)
		})
	}
}

func recordText(result map[string]any) string {
	record, _ := result["record"].(map[string]any)
	if record == nil {
		return ""
	}
	text, _ := record["text"].(string)
	return text
}

func assertFrameworkUninstalled(t *testing.T, st *Store, svc *AppService, id string) {
	t.Helper()
	if _, err := st.getModule(id); err == nil {
		t.Fatalf("module %s still installed after uninstall", id)
	}
	if _, err := os.Stat(st.ModuleDir(id)); !os.IsNotExist(err) {
		t.Fatalf("module %s package dir still exists", id)
	}
	stopped := false
	for i := 0; i < 40; i++ {
		if res, err := svc.ModuleCall(id, "health", nil); err != nil || !res.OK {
			stopped = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !stopped {
		t.Fatalf("module %s process still reachable after uninstall", id)
	}
}
