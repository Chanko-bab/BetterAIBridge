package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestBuildActionsPromptWithoutTable(t *testing.T) {
	k := &Kernel{agentDir: filepath.Join(t.TempDir(), "agents", "x"), agent: Agent{Slug: "x"}}
	if got := k.buildActionsPrompt(); got != "" {
		t.Fatalf("没有动作表时应返回空串，得到 %q", got)
	}
}

func TestBuildActionsPromptListsActions(t *testing.T) {
	root := t.TempDir()
	agentDir := filepath.Join(root, "agents", "x")
	l2dDir := filepath.Join(root, "live2d", "x")
	if err := os.MkdirAll(agentDir, 0o777); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(l2dDir, 0o777); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(l2dDir, "meta.json"), []byte(`{"model3":"model/a.model3.json"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	table := `{"version":3,"actions":[
		{"id":"nod","label":"点头","class":"exec","kind":"procedural","preset":"nod","ms":900},
		{"id":"smile","label":"笑","class":"state","kind":"expression","name":"smile"}
	]}`
	if err := os.WriteFile(filepath.Join(l2dDir, live2DActionsFile), []byte(table), 0o600); err != nil {
		t.Fatal(err)
	}
	k := &Kernel{agentDir: agentDir, agent: Agent{Slug: "x"}}
	got := k.buildActionsPrompt()
	for _, want := range []string{"nod(点头)", "smile(笑)", "当前表情：笑", "<<act:id>>"} {
		if !strings.Contains(got, want) {
			t.Fatalf("提示词缺少 %q：\n%s", want, got)
		}
	}
}

func TestBuildActionsPromptBusyLine(t *testing.T) {
	root := t.TempDir()
	agentDir := filepath.Join(root, "agents", "x")
	l2dDir := filepath.Join(root, "live2d", "x")
	for _, d := range []string{agentDir, l2dDir} {
		if err := os.MkdirAll(d, 0o777); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(l2dDir, "meta.json"), []byte(`{}`), 0o600)
	_ = os.WriteFile(filepath.Join(l2dDir, live2DActionsFile), []byte(`{"version":3,"actions":[{"id":"nod","label":"点头","class":"exec","kind":"procedural"}]}`), 0o600)

	live2DActionBusy.Lock()
	live2DActionBusy.at["x"] = time.Now()
	live2DActionBusy.Unlock()
	defer func() {
		live2DActionBusy.Lock()
		delete(live2DActionBusy.at, "x")
		live2DActionBusy.Unlock()
	}()

	k := &Kernel{agentDir: agentDir, agent: Agent{Slug: "x"}}
	if got := k.buildActionsPrompt(); !strings.Contains(got, "这一轮不要再选动作") {
		t.Fatalf("忙时提示词应带占线说明：\n%s", got)
	}
}

func TestBuildActionsPromptListsPoses(t *testing.T) {
	root := t.TempDir()
	agentDir := filepath.Join(root, "agents", "x")
	l2dDir := filepath.Join(root, "live2d", "x")
	for _, d := range []string{agentDir, l2dDir} {
		if err := os.MkdirAll(d, 0o777); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(l2dDir, "meta.json"), []byte(`{}`), 0o600)
	table := `{"version":3,"actions":[{"id":"pose_lu_lu","label":"仰首左望","class":"state","kind":"pose","preset":"lu:lu"}]}`
	_ = os.WriteFile(filepath.Join(l2dDir, live2DActionsFile), []byte(table), 0o600)
	k := &Kernel{agentDir: agentDir, agent: Agent{Slug: "x"}}
	got := k.buildActionsPrompt()
	for _, want := range []string{"姿势：", "pose_lu_lu(仰首左望)", "pose_none"} {
		if !strings.Contains(got, want) {
			t.Fatalf("提示词缺少 %q：\n%s", want, got)
		}
	}
}
