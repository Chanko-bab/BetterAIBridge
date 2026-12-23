package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestVisionModelResolution(t *testing.T) {
	cases := []struct {
		name string
		cfg  KernelConfig
		want string
	}{
		{"explicit wins", KernelConfig{BaseURL: "https://api.deepseek.com/v1", Model: "deepseek-chat", VisionModel: "my-vision"}, "my-vision"},
		{"deepseek base defaults to flash", KernelConfig{BaseURL: "https://api.deepseek.com/v1", Model: "deepseek-chat"}, "deepseek-flash"},
		{"deepseek main on proxy defaults to flash", KernelConfig{BaseURL: "http://127.0.0.1:9999/v1", Model: "deepseek-chat"}, "deepseek-flash"},
		{"other provider falls back to main", KernelConfig{BaseURL: "https://example.com/v1", Model: "gpt-4o-mini"}, "gpt-4o-mini"},
		{"explicit empty on other provider", KernelConfig{BaseURL: "https://example.com/v1", Model: "text-only", VisionModel: "vision-x"}, "vision-x"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := visionModelForConfig(tc.cfg); got != tc.want {
				t.Fatalf("visionModelForConfig = %q, want %q", got, tc.want)
			}
		})
	}
}

// DeepSeek 主模型是旧 deepseek-chat（不能看图）、又没配置 vision_model 时，
// 聊天图片应自动交给 deepseek-flash，而不是走“主模型不支持看图”的降级。
func TestChatImageDefaultsToFlashVisionModel(t *testing.T) {
	svc, st, slug := newChatFilesService(t)
	var mu sync.Mutex
	var visionReqs, mainReqs []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		isVision := chatTestHasImagePart(req)
		if isVision {
			visionReqs = append(visionReqs, req)
		} else {
			mainReqs = append(mainReqs, req)
		}
		mu.Unlock()
		if isVision {
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"图中是一只白猫，坐在键盘旁。"}}]}`)
			return
		}
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"我看到白猫了。"}}]}`)
	}))
	defer server.Close()
	// 主模型是 deepseek-chat，存档/llm.json 里没有 vision_model。
	chatTestWriteConfig(t, st, slug, server.URL+"/v1", "deepseek-chat", "")
	svc.kernel = startTestKernel(t, st, slug)

	dir := t.TempDir()
	pic := chatTestWrite(t, dir, "白猫.png", chatTestPNG(t, 64, 48))
	stubChatFilePicker(t, pic)
	pick, err := svc.PickChatFiles()
	if err != nil || len(pick.Files) != 1 {
		t.Fatalf("pick: %+v %v", pick, err)
	}
	reply, err := svc.SendChatWithFiles("看看这张", []string{pick.Files[0].Ref})
	if err != nil {
		t.Fatalf("SendChatWithFiles: %v", err)
	}
	if reply.Text != "我看到白猫了。" || len(reply.Attachments) != 1 || reply.Attachments[0].Status != chatAttachVision {
		t.Fatalf("reply = %+v", reply)
	}
	if len(reply.Warnings) != 0 {
		t.Fatalf("Flash 默认识图成功不应有降级提示：%+v", reply.Warnings)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(visionReqs) != 1 || len(mainReqs) != 1 {
		t.Fatalf("vision=%d main=%d", len(visionReqs), len(mainReqs))
	}
	if got := visionReqs[0]["model"]; got != "deepseek-flash" {
		t.Fatalf("未配 vision_model 时视觉调用应默认 deepseek-flash，实际 %v", got)
	}
	if got := mainReqs[0]["model"]; got != "deepseek-chat" {
		t.Fatalf("主模型应保持 deepseek-chat，实际 %v", got)
	}
	mainText := chatTestRequestText(mainReqs[0])
	if !strings.Contains(mainText, "白猫") || !strings.Contains(mainText, "已读图") {
		t.Fatalf("主模型没有拿到视觉模块的读图结果：%s", mainText)
	}
}

// SaveConfig 不能把 small_model/body_model/vision_model 抹掉（旧 F7）；模型设置
// 页的「视觉模型」可改，留空则恢复按服务默认（DeepSeek=deepseek-flash）。
func TestSaveConfigPreservesAuxiliaryModelsAndVisionSlot(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("模型槽测试")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(st.AgentDir(a.Slug), "entity", "config", "llm.json")
	initial := `{"api_key":"sk-old","base_url":"https://api.deepseek.com/v1","model":"deepseek-chat","small_model":"small-x","body_model":"body-x","vision_model":"seen-x","entity_name":"模型槽测试"}`
	if err := os.WriteFile(path, []byte(initial), 0o600); err != nil {
		t.Fatal(err)
	}
	k := startTestKernel(t, st, a.Slug)

	// 三参旧调用（或未显式改视觉模型）必须保留已有辅助模型槽。
	if _, err := k.SaveConfig("sk-new", "https://api.deepseek.com/v1", "deepseek-chat"); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	var saved KernelConfig
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	if saved.SmallModel != "small-x" || saved.BodyModel != "body-x" || saved.VisionModel != "seen-x" {
		t.Fatalf("保存主模型时辅助槽被清掉：%+v", saved)
	}

	// 显式改视觉模型 → 落盘并回显。
	view, err := k.SaveConfig("", "https://api.deepseek.com/v1", "deepseek-chat", "custom-vision")
	if err != nil {
		t.Fatal(err)
	}
	if view.VisionModel != "custom-vision" {
		t.Fatalf("视觉模型未更新：%+v", view)
	}
	// 留空 → 回显按服务解析出的默认 Flash（不写死进文件也可）。
	view, err = k.SaveConfig("", "https://api.deepseek.com/v1", "deepseek-chat", "")
	if err != nil {
		t.Fatal(err)
	}
	if view.VisionModel != "deepseek-flash" {
		t.Fatalf("清空视觉模型后应回显默认 deepseek-flash：%+v", view)
	}
}
