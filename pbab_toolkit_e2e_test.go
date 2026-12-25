package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestPythonToolkitBridgeEndToEnd 用真实 Python 工具箱生成、校验、打包一座共用桥，
// 真实安装/启用后等后台线程绑身份、同步来源，再由宿主审批并把昵称写进回复上下文。
func TestPythonToolkitBridgeEndToEnd(t *testing.T) {
	py, lookErr := exec.LookPath("python")
	if lookErr != nil {
		t.Skip("python not available")
	}
	toolkit, err := filepath.Abs(filepath.Join("..", "pbab-python"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(toolkit, "pbab_cli")); err != nil {
		t.Skipf("pbab-python toolkit missing: %v", err)
	}
	work := t.TempDir()
	parent := filepath.Join(work, "projects")
	if err := os.MkdirAll(parent, 0o755); err != nil {
		t.Fatal(err)
	}
	runCLI := func(args ...string) string {
		t.Helper()
		cmd := exec.Command(py, append([]string{"-m", "pbab_cli"}, args...)...)
		cmd.Dir = toolkit
		cmd.Env = append(os.Environ(), "PYTHONPATH="+toolkit, "PYTHONUTF8=1")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("pbab_cli %v: %v\n%s", args, err, out)
		}
		return string(out)
	}
	runCLI("new", "bridge-e2e", "--kind", "shared-common", "--dir", parent)
	project := filepath.Join(parent, "bridge-e2e")
	runCLI("check", project)
	runCLI("pack", project)
	pkg := filepath.Join(project, "dist", "bridge-e2e-0.1.0.pbab")
	if _, err := os.Stat(pkg); err != nil {
		t.Fatalf("pack 产物不存在：%v", err)
	}

	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", UserNickname: "阿辰", Relation: "搭档"}, "persona", "test-key", "http://127.0.0.1:1/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	b, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(pkg, false, "", []string{a.Slug, b.Slug}); err != nil {
		t.Fatalf("真实安装生成包失败：%v", err)
	}
	// 固定功能在进程启动前就已存在。
	v, err := st.ModuleFunctionsViewFor("bridge-e2e", a.Slug)
	if err != nil {
		t.Fatal(err)
	}
	foundFixed := false
	for _, it := range v.Instances {
		if it.ID == "overview:fixed" && it.Status == FunctionActive {
			foundFixed = true
		}
	}
	if !foundFixed {
		t.Fatalf("固定功能应在安装后即存在：%+v", v.Instances)
	}

	svc := &AppService{store: st, slug: a.Slug, mode: "agent"}
	if _, err := svc.EnableModule("bridge-e2e"); err != nil {
		t.Fatalf("启用真实生成模组失败：%v", err)
	}
	t.Cleanup(func() { _ = svc.DisableModule("bridge-e2e") })

	var pending, dynamic ModuleFunctionView
	ready := false
	for i := 0; i < 80; i++ {
		current, err := st.ModuleFunctionsViewFor("bridge-e2e", a.Slug)
		if err == nil {
			for _, it := range current.Instances {
				if it.ID == "items:sample-1" {
					dynamic = it
				}
			}
			if dynamic.ID != "" && len(current.Identities) >= 4 {
				pending = dynamic
				ready = true
				break
			}
		}
		time.Sleep(125 * time.Millisecond)
	}
	if !ready {
		t.Fatalf("模板后台未完成身份/来源同步：dynamic=%+v", dynamic)
	}
	if pending.Status != FunctionPending {
		t.Fatalf("来源新条目应待批准：%+v", pending)
	}
	if err := st.ApproveFunction("bridge-e2e", "items:sample-1", true, ""); err != nil {
		t.Fatalf("批准来源功能失败：%v", err)
	}
	prompt := st.modulePromptContext("bridge-e2e", "items:sample-1", a.Slug)
	if !strings.HasPrefix(prompt, "模组ID是「bridge-e2e」，[功能]有「查看示例」、「示例条目」；") {
		t.Fatalf("概览应按模块 ID 与生效功能生成：%q", prompt)
	}
	if !strings.Contains(prompt, "「示例条目」是什么、可以做什么：这是一个来源条目示例，获批后再由 BAB 提供给智能体；") ||
		!strings.HasSuffix(prompt, "你在这里的名字是「小兰」，“用户”在这里的名字是「阿辰」。") {
		t.Fatalf("功能提示词或绑定身份缺失：%q", prompt)
	}
	if strings.Contains(prompt, "示例对象") {
		t.Fatalf("模组概览不应写对象名单：%q", prompt)
	}
}
