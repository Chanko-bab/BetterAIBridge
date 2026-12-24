package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func writeDetailFixture(t *testing.T, root, name, body string) {
	t.Helper()
	p := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func newDetailFixture(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	writeDetailFixture(t, root, "agents.json", `[{"slug":"t","name":"测试"}]`)
	writeDetailFixture(t, root, "live2d/t/meta.json", `{"model3":"model/t.model3.json","installedAt":"2026-12-24T00:00:00+08:00"}`)
	writeDetailFixture(t, root, "live2d/t/model/t.model3.json", `{
		"Version": 3,
		"FileReferences": {
			"Moc": "t.moc3",
			"DisplayInfo": "t.cdi3.json",
			"Textures": ["t.png"]
		}
	}`)
	writeDetailFixture(t, root, "live2d/t/model/t.moc3", "moc-v1")
	writeDetailFixture(t, root, "live2d/t/model/t.png", "png")
	writeDetailFixture(t, root, "live2d/t/model/t.cdi3.json", `{
		"Version": 3,
		"ParameterGroups": [
			{"Id":"g1","GroupId":"","Name":"开关"},
			{"Id":"g2","GroupId":"","Name":"表情"}
		],
		"Parameters": [
			{"Id":"---","Name":"------下面是按键------","GroupId":"g1"},
			{"Id":"key1","Name":"1. 黑脸","GroupId":"g1"},
			{"Id":"key2","Name":"2. 落泪","GroupId":"g1"},
			{"Id":"key3","Name":"3. 圈圈眼","GroupId":"g1"},
			{"Id":"key4","Name":"4. 爱心眼","GroupId":"g1"},
			{"Id":"Divider1","Name":"■■■■","GroupId":"g1"},
			{"Id":"Movement1","Name":"1. 狗尾草","GroupId":"g1"},
			{"Id":"cloth1","Name":"1. 长短裙切换","GroupId":"g1"},
			{"Id":"cloth2","Name":"2. 大小变","GroupId":"g1"},
			{"Id":"Param01","Name":"表情参数","GroupId":"g2"}
		],
		"Parts": [{"Id":"Part1","Name":"头"},{"Id":"Part2","Name":"脸"}]
	}`)
	writeDetailFixture(t, root, "live2d/t/model/t.vtube.json", `{
		"Hotkeys": [
			{"Name":"黑脸","Action":"ToggleExpression","File":"黑脸.exp3.json"},
			{"Name":"流泪","Action":"ToggleExpression","File":"流泪.exp3.json"},
			{"Name":"圈圈眼","Action":"ToggleExpression","File":"圈圈眼.exp3.json"},
			{"Name":"屑","Action":"ToggleExpression","File":"屑.exp3.json"},
			{"Name":"爱心眼","Action":"ToggleExpression","File":"爱心眼.exp3.json"},
			{"Name":"裙长切换","Action":"ToggleExpression","File":"裙子切换.exp3.json"},
			{"Name":"体型1","Action":"ToggleExpression","File":"体型1.exp3.json"},
			{"Name":"体型2","Action":"ToggleExpression","File":"体型2.exp3.json"},
			{"Name":"默认体型","Action":"ToggleExpression","File":"默认体型.exp3.json"},
			{"Name":"狗尾巴草打开","Action":"TriggerAnimation","File":"dog.motion3.json"},
			{"Name":"前倾","Action":"ToggleExpression","File":"前倾.exp3.json"},
			{"Name":"移除所有按键","Action":"RemoveAllExpressions","File":""}
		]
	}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/黑脸.exp3.json", `{"Parameters":[{"Id":"key1","Value":1}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/流泪.exp3.json", `{"Parameters":[{"Id":"key2","Value":1}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/圈圈眼.exp3.json", `{"Parameters":[{"Id":"key3","Value":1},{"Id":"key4","Value":0}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/屑.exp3.json", `{"Parameters":[{"Id":"key3","Value":0},{"Id":"key4","Value":1}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/爱心眼.exp3.json", `{"Parameters":[{"Id":"key4","Value":1}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/裙子切换.exp3.json", `{"Parameters":[{"Id":"cloth1","Value":-1}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/体型1.exp3.json", `{"Parameters":[{"Id":"cloth2","Value":0.4}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/体型2.exp3.json", `{"Parameters":[{"Id":"cloth2","Value":1}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/默认体型.exp3.json", `{"Parameters":[{"Id":"cloth2","Value":0}]}`)
	writeDetailFixture(t, root, "live2d/t/model/Exp3/前倾.exp3.json", `{"Parameters":[{"Id":"LeanInput","Value":-30}]}`)
	return root
}

func TestCDIPseudoFilter(t *testing.T) {
	cases := []struct {
		id, name string
		want     bool
	}{
		{"Divider1", "■■■■", true},
		{"Paramshuiyin7", "-----下面是按键-----", true},
		{"Param46", "------", true},
		{"Param67", "===身体===", true},
		{"key1", "1. 黑脸", false},
		{"key5", "5. > <眼", false},
		{"Param91", "水印", false},
		{"Clothes1", "1. 长短裙切换", false},
	}
	for _, c := range cases {
		if got := cdiParamPseudo(c.id, c.name); got != c.want {
			t.Errorf("cdiParamPseudo(%q,%q)=%v want %v", c.id, c.name, got, c.want)
		}
	}
	if got := cdiLabel("1. 黑脸"); got != "黑脸" {
		t.Errorf("cdiLabel=%q", got)
	}
}

func TestLive2DDetailsBuildsSwitchesAndState(t *testing.T) {
	root := newDetailFixture(t)
	svc := &AppService{store: &Store{Root: root}}
	d := svc.Live2DDetails("t")
	if !d.Available {
		t.Fatalf("details unavailable: %s %v", d.Reason, d.Warnings)
	}
	if len(d.Groups) != 2 {
		t.Fatalf("groups=%d", len(d.Groups))
	}
	if len(d.Parts) != 2 {
		t.Fatalf("parts=%d", len(d.Parts))
	}
	byID := map[string]Live2DSwitch{}
	for _, sw := range d.Switches {
		byID[sw.ID] = sw
	}
	// key1 单热键 → toggle；key3/key4 共享 → choice；cloth2 多值 → choice。
	if sw, ok := byID["key1"]; !ok || sw.Kind != "toggle" || sw.Label != "黑脸" {
		t.Fatalf("key1 switch=%+v", byID["key1"])
	} else if sw.Options[1].Params["key1"] != 1 || sw.Options[0].Params["key1"] != 0 {
		t.Fatalf("key1 options=%+v", sw.Options)
	}
	if sw, ok := byID["choice_key3"]; !ok || sw.Kind != "choice" || len(sw.Options) != 3 {
		t.Fatalf("choice_key3=%+v", byID["choice_key3"])
	} else if sw.Options[1].Params["key3"] != 1 || sw.Options[2].Params["key4"] != 1 {
		t.Fatalf("choice_key3 options=%+v", sw.Options)
	}
	if sw, ok := byID["choice_cloth2"]; !ok || sw.Kind != "choice" || len(sw.Options) != 3 {
		t.Fatalf("choice_cloth2=%+v", byID["choice_cloth2"])
	}
	if _, ok := byID["cloth1"]; !ok || byID["cloth1"].Options[1].Params["cloth1"] != -1 {
		t.Fatalf("cloth1=%+v", byID["cloth1"])
	}
	if _, ok := byID["Movement1"]; ok {
		t.Fatalf("TriggerAnimation 不应成为开关: %+v", byID["Movement1"])
	}
	if len(byID) != 5 {
		t.Fatalf("switches=%d %+v", len(byID), byID)
	}
	// 默认状态全部为默认项。
	for _, sw := range d.Switches {
		if d.State[sw.ID] != sw.DefaultState {
			t.Errorf("default state %s=%q want %q", sw.ID, d.State[sw.ID], sw.DefaultState)
		}
	}

	state, err := svc.SetLive2DSwitch("t", "key1", "on")
	if err != nil {
		t.Fatal(err)
	}
	if state["key1"] != "on" {
		t.Fatalf("state=%v", state)
	}
	storedRaw, err := os.ReadFile(filepath.Join(root, "live2d/t", live2DDetailStateFileName))
	if err != nil {
		t.Fatal(err)
	}
	var stored live2DDetailStateFile
	if err := json.Unmarshal(storedRaw, &stored); err != nil {
		t.Fatal(err)
	}
	if stored.Values["key1"] != "on" || stored.ModelHash == "" {
		t.Fatalf("stored=%+v", stored)
	}
	// 重新从磁盘读取仍保留；未知值被丢弃。
	d2 := svc.Live2DDetails("t")
	if d2.State["key1"] != "on" {
		t.Fatalf("state after reload=%v", d2.State)
	}
	if _, err := svc.SetLive2DSwitch("t", "key1", "bogus"); err == nil {
		t.Fatal("未知选项应拒绝")
	}
	if _, err := svc.SetLive2DSwitch("t", "nope", "on"); err == nil {
		t.Fatal("未知开关应拒绝")
	}
	// 重置回默认。
	reset, err := svc.ResetLive2DSwitches("t")
	if err != nil {
		t.Fatal(err)
	}
	if reset["key1"] != "off" {
		t.Fatalf("reset=%v", reset)
	}
	if _, err := os.Stat(filepath.Join(root, "live2d/t", live2DDetailStateFileName)); !os.IsNotExist(err) {
		t.Fatalf("reset 后状态文件应删除: %v", err)
	}
}

func TestLive2DDetailsStateIgnoresOtherModelHash(t *testing.T) {
	root := newDetailFixture(t)
	svc := &AppService{store: &Store{Root: root}}
	if _, err := svc.SetLive2DSwitch("t", "key1", "on"); err != nil {
		t.Fatal(err)
	}
	// 模拟换了 moc3（同 slug 新模型）：旧状态不得套用。
	writeDetailFixture(t, root, "live2d/t/model/t.moc3", "moc-v2")
	d := svc.Live2DDetails("t")
	if d.State["key1"] != "off" {
		t.Fatalf("换模型后旧状态仍生效: %v", d.State)
	}
}
