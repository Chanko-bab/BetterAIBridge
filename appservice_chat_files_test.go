package main

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func newChatFilesService(t *testing.T) (*AppService, *Store, string) {
	t.Helper()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	a, err := st.Create("小岚")
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	return &AppService{store: st, mode: "agent", slug: a.Slug}, st, a.Slug
}

func stubChatFilePicker(t *testing.T, paths ...string) {
	t.Helper()
	old := chatFilePickPaths
	chatFilePickPaths = func() ([]string, error) { return paths, nil }
	t.Cleanup(func() {
		chatFilePickPaths = old
		chatPickStore.mu.Lock()
		chatPickStore.items = map[string]chatPickedFile{}
		chatPickStore.mu.Unlock()
	})
}

func chatTestWriteConfig(t *testing.T, st *Store, slug, baseURL, model, visionModel string) {
	t.Helper()
	cfg := map[string]string{"api_key": "test-key", "base_url": baseURL, "model": model}
	if visionModel != "" {
		cfg["vision_model"] = visionModel
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(st.AgentDir(slug), "entity", "config", "llm.json")
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatalf("write llm.json: %v", err)
	}
}

func chatTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 140, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	return buf.Bytes()
}

func chatTestWrite(t *testing.T, dir, name string, data []byte) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
	return path
}

// chatTestRequestText 把一次模型请求的 messages 拼成可检索的纯文本：system 里
// 有本轮信息统筹上下文（含附件清单），视觉请求里的 content 数组会序列化成 JSON。
func chatTestRequestText(req map[string]any) string {
	var b strings.Builder
	msgs, _ := req["messages"].([]any)
	for _, m := range msgs {
		mm, ok := m.(map[string]any)
		if !ok {
			continue
		}
		if s, ok := mm["content"].(string); ok {
			b.WriteString(s)
			b.WriteString("\n")
			continue
		}
		raw, _ := json.Marshal(mm["content"])
		b.WriteString(string(raw))
		b.WriteString("\n")
	}
	return b.String()
}

func chatTestHasImagePart(req map[string]any) bool {
	raw, _ := json.Marshal(req["messages"])
	return strings.Contains(string(raw), `"image_url"`)
}

// chatTestMarkerItems 解析消息里 <!--bab-attachments:{...}--> 的清单。
func chatTestMarkerItems(t *testing.T, content string) []ChatFileItem {
	t.Helper()
	const marker = "<!--bab-attachments:"
	i := strings.LastIndex(content, marker)
	if i < 0 {
		t.Fatalf("content 里没有附件清单标记：%q", content)
	}
	start := i + len(marker)
	end := strings.Index(content[start:], "-->")
	if end < 0 {
		t.Fatalf("附件清单标记没有闭合：%q", content)
	}
	var meta struct {
		V     int            `json:"v"`
		Items []ChatFileItem `json:"items"`
	}
	if err := json.Unmarshal([]byte(content[start:start+end]), &meta); err != nil {
		t.Fatalf("清单 JSON 解析失败：%v（%s）", err, content[start:start+end])
	}
	if meta.V != 1 {
		t.Fatalf("清单版本 = %d，想要 1", meta.V)
	}
	return meta.Items
}

func chatTestFind(t *testing.T, items []ChatFileItem, name string) ChatFileItem {
	t.Helper()
	for _, it := range items {
		if it.Name == name {
			return it
		}
	}
	t.Fatalf("清单里没有 %q：%+v", name, items)
	return ChatFileItem{}
}

func TestChatFilePickValidatesAndPreviews(t *testing.T) {
	svc, _, _ := newChatFilesService(t)
	dir := t.TempDir()
	note := chatTestWrite(t, dir, "note.txt", []byte("你好，附件"))
	pic := chatTestWrite(t, dir, "pic.png", chatTestPNG(t, 800, 600))
	clip := chatTestWrite(t, dir, "clip.mp4", bytes.Repeat([]byte{1}, 4096))
	big := chatTestWrite(t, dir, "big.png", make([]byte, chatFileMaxImage+1))
	exe := chatTestWrite(t, dir, "tool.exe", []byte("MZ"))
	noext := chatTestWrite(t, dir, "README", []byte("x"))
	var extra []string
	for i := 0; i < 4; i++ {
		extra = append(extra, chatTestWrite(t, dir, fmt.Sprintf("t%d.txt", i), []byte("x")))
	}
	paths := append([]string{note, pic, clip, big, exe, noext}, extra...)
	stubChatFilePicker(t, paths...)

	res, err := svc.PickChatFiles()
	if err != nil {
		t.Fatalf("PickChatFiles: %v", err)
	}
	if len(res.Files) != chatFileMaxCount {
		t.Fatalf("accepted = %d, want %d: %+v", len(res.Files), chatFileMaxCount, res.Files)
	}
	if len(res.Rejected) != 4 {
		t.Fatalf("rejected = %d, want 4: %+v", len(res.Rejected), res.Rejected)
	}
	byName := map[string]ChatFileDraft{}
	refs := map[string]bool{}
	for _, f := range res.Files {
		if f.Ref == "" || refs[f.Ref] {
			t.Fatalf("bad/duplicate ref: %+v", f)
		}
		refs[f.Ref] = true
		byName[f.Name] = f
	}
	if got := byName["note.txt"]; got.Kind != chatKindDocument || got.Ext != "txt" || got.Size != int64(len("你好，附件")) {
		t.Fatalf("note.txt draft = %+v", got)
	}
	if got := byName["clip.mp4"]; got.Kind != chatKindVideo || !strings.Contains(got.Note, "看不到画面") {
		t.Fatalf("clip.mp4 draft = %+v", got)
	}
	picDraft, ok := byName["pic.png"]
	if !ok || picDraft.Kind != chatKindImage {
		t.Fatalf("pic.png missing: %+v", byName)
	}
	if !strings.HasPrefix(picDraft.PreviewDataURL, "data:image/jpeg;base64,") {
		t.Fatalf("preview 不是 JPEG data URL：%.60q", picDraft.PreviewDataURL)
	}
	raw, derr := base64.StdEncoding.DecodeString(strings.TrimPrefix(picDraft.PreviewDataURL, "data:image/jpeg;base64,"))
	if derr != nil {
		t.Fatalf("preview base64: %v", derr)
	}
	cfg, jerr := jpeg.DecodeConfig(bytes.NewReader(raw))
	if jerr != nil {
		t.Fatalf("preview jpeg decode: %v", jerr)
	}
	if cfg.Width != 360 || cfg.Height != 270 {
		t.Fatalf("preview size = %dx%d, want 360x270", cfg.Width, cfg.Height)
	}

	reasons := map[string]string{}
	for _, r := range res.Rejected {
		reasons[r.Name] = r.Reason
	}
	for name, want := range map[string]string{
		"big.png":  "上限",
		"tool.exe": "不支持",
		"README":   "没有扩展名",
		"t3.txt":   "最多 6 个",
	} {
		if !strings.Contains(reasons[name], want) {
			t.Fatalf("reject %s = %q, want contains %q", name, reasons[name], want)
		}
	}

	policy := svc.ChatFilePolicy()
	if policy.MaxFiles != chatFileMaxCount || policy.MaxImageBytes != chatFileMaxImage ||
		policy.MaxVideoBytes != chatFileMaxVideo || policy.MaxDocBytes != chatFileMaxDoc || len(policy.ImageExtensions) == 0 {
		t.Fatalf("policy = %+v", policy)
	}
}

func TestChatFilePickCancelAndPickerError(t *testing.T) {
	svc, _, _ := newChatFilesService(t)
	stubChatFilePicker(t)
	res, err := svc.PickChatFiles()
	if err != nil || len(res.Files) != 0 || len(res.Rejected) != 0 {
		t.Fatalf("取消选择应返回空结果：%+v %v", res, err)
	}
	old := chatFilePickPaths
	chatFilePickPaths = func() ([]string, error) { return nil, fmt.Errorf("没有窗口") }
	t.Cleanup(func() { chatFilePickPaths = old })
	if _, err := svc.PickChatFiles(); err == nil || !strings.Contains(err.Error(), "没有窗口") {
		t.Fatalf("BAB主页错误应原样返回：%v", err)
	}
}

func TestSendChatWithFilesFeedsDocumentToModelAndPersists(t *testing.T) {
	svc, st, slug := newChatFilesService(t)
	var mu sync.Mutex
	var reqs []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		mu.Lock()
		reqs = append(reqs, req)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"我读到了。"}}]}`)
	}))
	defer server.Close()
	chatTestWriteConfig(t, st, slug, server.URL+"/v1", "text-model", "")
	k := startTestKernel(t, st, slug)
	svc.kernel = k

	dir := t.TempDir()
	longText := "暗号是蓝色灯塔。" + strings.Repeat("补充说明", 600) // 超 1500 字，应只摘录开头
	note := chatTestWrite(t, dir, "note.txt", []byte(longText))
	stubChatFilePicker(t, note)
	pick, err := svc.PickChatFiles()
	if err != nil || len(pick.Files) != 1 {
		t.Fatalf("pick: %+v %v", pick, err)
	}
	ref := pick.Files[0].Ref
	reply, err := svc.SendChatWithFiles("请读这个文件", []string{ref})
	if err != nil {
		t.Fatalf("SendChatWithFiles: %v", err)
	}
	if reply.Mode != "llm" || reply.Text != "我读到了。" || reply.MessageID == "" {
		t.Fatalf("reply = %+v", reply)
	}
	if len(reply.Attachments) != 1 || reply.Attachments[0].Status != chatAttachText || !reply.Attachments[0].Truncated {
		t.Fatalf("attachments = %+v", reply.Attachments)
	}
	if !strings.Contains(strings.Join(reply.Warnings, "\n"), "只采用了开头部分") {
		t.Fatalf("warnings = %+v", reply.Warnings)
	}

	mu.Lock()
	if len(reqs) != 1 {
		t.Fatalf("model calls = %d, want 1", len(reqs))
	}
	sys := chatTestRequestText(reqs[0])
	mu.Unlock()
	for _, want := range []string{
		"暗号是蓝色灯塔", "附件 1", "note.txt", "已读正文", "已保存：entity/state/chat_attachments/",
		"<!--bab-attachments:", "正文摘录（原文已保存）", "只采用了开头部分",
	} {
		if !strings.Contains(sys, want) {
			t.Fatalf("模型 prompt 缺少 %q：\n%s", want, sys)
		}
	}

	saved, gerr := filepath.Glob(filepath.Join(st.AgentDir(slug), "entity", "state", "chat_attachments", "*", "01-note.txt"))
	if gerr != nil || len(saved) != 1 {
		t.Fatalf("落盘文件 = %v err=%v", saved, gerr)
	}
	raw, rerr := os.ReadFile(saved[0])
	if rerr != nil || string(raw) != longText {
		t.Fatalf("落盘内容不一致：err=%v len=%d", rerr, len(raw))
	}

	histRaw, herr := os.ReadFile(filepath.Join(st.AgentDir(slug), "entity", "state", "chat.jsonl"))
	if herr != nil {
		t.Fatalf("read chat.jsonl: %v", herr)
	}
	var userLine ChatMessage
	for _, line := range strings.Split(strings.TrimSpace(string(histRaw)), "\n") {
		var m ChatMessage
		if json.Unmarshal([]byte(line), &m) == nil && m.Role == "user" {
			userLine = m
		}
	}
	if !strings.HasPrefix(userLine.Content, "请读这个文件") {
		t.Fatalf("持久化用户消息不对：%q", userLine.Content)
	}
	if runeLen(userLine.Content) > chatFileMessageRuneLimit {
		t.Fatalf("持久化用户消息 %d 字，超过上限", runeLen(userLine.Content))
	}
	items := chatTestMarkerItems(t, userLine.Content)
	if len(items) != 1 || items[0].Status != chatAttachText || !items[0].Truncated {
		t.Fatalf("持久化清单 = %+v", items)
	}
	hist, herr2 := svc.ChatHistory()
	if herr2 != nil || len(hist) != 1 || !strings.Contains(hist[0].Content, "<!--bab-attachments:") {
		t.Fatalf("ChatHistory = %+v %v", hist, herr2)
	}
	if _, perr := peekChatPicks([]string{ref}); perr == nil {
		t.Fatal("发送成功后句柄应被消费")
	}
}

func TestChatFileDocxExtractionAndEncodingDegrade(t *testing.T) {
	svc, st, slug := newChatFilesService(t)
	var gotSystem string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		gotSystem = chatTestRequestText(req)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"收到。"}}]}`)
	}))
	defer server.Close()
	chatTestWriteConfig(t, st, slug, server.URL+"/v1", "text-model", "")
	svc.kernel = startTestKernel(t, st, slug)

	dir := t.TempDir()
	docxXML := `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
		`<w:p><w:r><w:t>合同</w:t></w:r><w:r><w:t>金额一百元</w:t></w:r></w:p>` +
		`<w:p><w:r><w:t>第二段：周五交付</w:t></w:r></w:p>` +
		`</w:body></w:document>`
	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	entry, zerr := zw.Create("word/document.xml")
	if zerr != nil {
		t.Fatal(zerr)
	}
	_, _ = entry.Write([]byte(docxXML))
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	docx := chatTestWrite(t, dir, "合同.docx", zipBuf.Bytes())
	gbk := chatTestWrite(t, dir, "旧编码.txt", []byte{0xC4, 0xE3, 0xBA, 0xC3, 0xA1, 0xA3})
	pdf := chatTestWrite(t, dir, "扫描件.pdf", []byte("%PDF-1.4 fake"))
	stubChatFilePicker(t, docx, gbk, pdf)
	pick, err := svc.PickChatFiles()
	if err != nil || len(pick.Files) != 3 {
		t.Fatalf("pick: %+v %v", pick, err)
	}
	if pick.Files[2].Note == "" || !strings.Contains(pick.Files[2].Note, "不提取") {
		t.Fatalf("PDF 在托盘里就该提示降级：%+v", pick.Files[2])
	}
	refs := []string{pick.Files[0].Ref, pick.Files[1].Ref, pick.Files[2].Ref}
	reply, err := svc.SendChatWithFiles("看看这些", refs)
	if err != nil {
		t.Fatalf("SendChatWithFiles: %v", err)
	}
	docxItem := chatTestFind(t, reply.Attachments, "合同.docx")
	if docxItem.Status != chatAttachText || docxItem.Truncated {
		t.Fatalf("docx item = %+v", docxItem)
	}
	gbkItem := chatTestFind(t, reply.Attachments, "旧编码.txt")
	if gbkItem.Status != chatAttachStored || !strings.Contains(gbkItem.Note, "不是 UTF-8") {
		t.Fatalf("GBK item = %+v", gbkItem)
	}
	pdfItem := chatTestFind(t, reply.Attachments, "扫描件.pdf")
	if pdfItem.Status != chatAttachStored || !strings.Contains(pdfItem.Note, "不提取") {
		t.Fatalf("PDF item = %+v", pdfItem)
	}
	warns := strings.Join(reply.Warnings, "\n")
	if !strings.Contains(warns, "旧编码.txt") || !strings.Contains(warns, "扫描件.pdf") {
		t.Fatalf("warnings = %+v", reply.Warnings)
	}
	for _, want := range []string{"合同", "金额一百元", "第二段：周五交付", "已读正文", "仅保存（未读取内容）", "不是 UTF-8 文本", "不提取"} {
		if !strings.Contains(gotSystem, want) {
			t.Fatalf("模型 prompt 缺少 %q：\n%s", want, gotSystem)
		}
	}
}

func TestSendChatWithFilesVisionDescription(t *testing.T) {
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
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"图中是一只橘猫，趴在窗台上。"}}]}`)
			return
		}
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"我看到猫了。"}}]}`)
	}))
	defer server.Close()
	chatTestWriteConfig(t, st, slug, server.URL+"/v1", "text-model", "vision-model")
	svc.kernel = startTestKernel(t, st, slug)

	dir := t.TempDir()
	pic := chatTestWrite(t, dir, "猫.png", chatTestPNG(t, 96, 64))
	stubChatFilePicker(t, pic)
	pick, err := svc.PickChatFiles()
	if err != nil || len(pick.Files) != 1 {
		t.Fatalf("pick: %+v %v", pick, err)
	}
	reply, err := svc.SendChatWithFiles("你看这张图", []string{pick.Files[0].Ref})
	if err != nil {
		t.Fatalf("SendChatWithFiles: %v", err)
	}
	if reply.Text != "我看到猫了。" || len(reply.Attachments) != 1 || reply.Attachments[0].Status != chatAttachVision {
		t.Fatalf("reply = %+v", reply)
	}
	if len(reply.Warnings) != 0 {
		t.Fatalf("成功读图不应有降级提示：%+v", reply.Warnings)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(visionReqs) != 1 || len(mainReqs) != 1 {
		t.Fatalf("vision=%d main=%d", len(visionReqs), len(mainReqs))
	}
	if got := visionReqs[0]["model"]; got != "vision-model" {
		t.Fatalf("vision model = %v", got)
	}
	if got := mainReqs[0]["model"]; got != "text-model" {
		t.Fatalf("main model = %v", got)
	}
	visionText := chatTestRequestText(visionReqs[0])
	if !strings.Contains(visionText, "data:image/png;base64,") || !strings.Contains(visionText, "猫.png") {
		t.Fatalf("vision 请求没有带图片：%s", visionText)
	}
	mainText := chatTestRequestText(mainReqs[0])
	for _, want := range []string{"图中是一只橘猫", "已读图", "图片内容描述（视觉模型读取）"} {
		if !strings.Contains(mainText, want) {
			t.Fatalf("主模型 prompt 缺少 %q：\n%s", want, mainText)
		}
	}
	if strings.Contains(mainText, "仅保存（未读取内容）") {
		t.Fatalf("成功读图不该标成仅保存：\n%s", mainText)
	}
}

func TestSendChatWithFilesVisionUnsupportedDegradesExplicitly(t *testing.T) {
	svc, st, slug := newChatFilesService(t)
	var mu sync.Mutex
	var visionCalls, mainCalls int
	var mainText string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		if chatTestHasImagePart(req) {
			mu.Lock()
			visionCalls++
			mu.Unlock()
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"message":"image_url is not supported by this model"}}`)
			return
		}
		mu.Lock()
		mainCalls++
		mainText = chatTestRequestText(req)
		mu.Unlock()
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"我看不到图，只收到了文件信息。"}}]}`)
	}))
	defer server.Close()
	// 没配 vision_model：回落到主模型试一次，400 明确降级。
	chatTestWriteConfig(t, st, slug, server.URL+"/v1", "text-model", "")
	svc.kernel = startTestKernel(t, st, slug)

	dir := t.TempDir()
	pic := chatTestWrite(t, dir, "猫.png", chatTestPNG(t, 64, 64))
	stubChatFilePicker(t, pic)
	pick, err := svc.PickChatFiles()
	if err != nil || len(pick.Files) != 1 {
		t.Fatalf("pick: %+v %v", pick, err)
	}
	reply, err := svc.SendChatWithFiles("看图", []string{pick.Files[0].Ref})
	if err != nil {
		t.Fatalf("读图失败不应让整轮回话失败：%v", err)
	}
	if reply.Text != "我看不到图，只收到了文件信息。" {
		t.Fatalf("reply = %+v", reply)
	}
	if len(reply.Attachments) != 1 || reply.Attachments[0].Status != chatAttachStored ||
		!strings.Contains(reply.Attachments[0].Note, "不支持看图") {
		t.Fatalf("附件应明确标为仅保存：%+v", reply.Attachments)
	}
	if len(reply.Warnings) == 0 || !strings.Contains(strings.Join(reply.Warnings, "\n"), "不支持看图") {
		t.Fatalf("warnings 必须明确提示降级：%+v", reply.Warnings)
	}
	mu.Lock()
	defer mu.Unlock()
	if visionCalls != 1 || mainCalls != 1 {
		t.Fatalf("vision=%d main=%d, want 1/1", visionCalls, mainCalls)
	}
	for _, want := range []string{"仅保存（未读取内容）", "当前模型不支持看图", "不要假装看过"} {
		if !strings.Contains(mainText, want) {
			t.Fatalf("主模型 prompt 缺少 %q：\n%s", want, mainText)
		}
	}
	if strings.Contains(mainText, "图中是一只") {
		t.Fatalf("降级时不该虚构图片描述：\n%s", mainText)
	}
}

func TestSendChatWithFilesErrorsAndTokenRetention(t *testing.T) {
	svc, st, slug := newChatFilesService(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"好。"}}]}`)
	}))
	defer server.Close()
	chatTestWriteConfig(t, st, slug, server.URL+"/v1", "text-model", "")
	svc.kernel = startTestKernel(t, st, slug)

	dir := t.TempDir()
	file := chatTestWrite(t, dir, "短暂.txt", []byte("在的"))
	stubChatFilePicker(t, file)
	pick, err := svc.PickChatFiles()
	if err != nil || len(pick.Files) != 1 {
		t.Fatalf("pick: %+v %v", pick, err)
	}
	ref := pick.Files[0].Ref

	if _, err := svc.SendChatWithFiles("hi", []string{"not-a-real-ref"}); err == nil || !strings.Contains(err.Error(), "过期") {
		t.Fatalf("未知句柄应报过期：%v", err)
	}
	tooMany := make([]string, 0, chatFileMaxCount+1)
	for i := 0; i < chatFileMaxCount+1; i++ {
		tooMany = append(tooMany, fmt.Sprintf("r%d", i))
	}
	if _, err := svc.SendChatWithFiles("hi", tooMany); err == nil || !strings.Contains(err.Error(), "最多") {
		t.Fatalf("超过数量应报错：%v", err)
	}
	if _, err := svc.SendChatWithFiles(strings.Repeat("字", chatFileMessageRuneLimit+1), []string{ref}); err == nil || !strings.Contains(err.Error(), "消息太长") {
		t.Fatalf("超长文字应报错：%v", err)
	}

	// 文件被移走：报人话错误，句柄保留，文件回来后可以重试。
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SendChatWithFiles("hi", []string{ref}); err == nil || !strings.Contains(err.Error(), "读不到了") {
		t.Fatalf("文件消失应报错：%v", err)
	}
	if _, err := peekChatPicks([]string{ref}); err != nil {
		t.Fatalf("失败后句柄应保留：%v", err)
	}
	file = chatTestWrite(t, dir, "短暂.txt", []byte("回来了"))

	// 文字太长导致清单放不下：报错并且不留下半截落盘目录，句柄保留。
	attachRoot := filepath.Join(st.AgentDir(slug), "entity", "state", "chat_attachments")
	if _, err := svc.SendChatWithFiles(strings.Repeat("字", chatFileMessageRuneLimit-10), []string{ref}); err == nil || !strings.Contains(err.Error(), "消息太长") {
		t.Fatalf("清单放不下应报消息太长：%v", err)
	}
	if entries, _ := os.ReadDir(attachRoot); len(entries) != 0 {
		t.Fatalf("组装失败后不该留下附件目录：%v", entries)
	}
	if _, err := peekChatPicks([]string{ref}); err != nil {
		t.Fatalf("组装失败后句柄应保留：%v", err)
	}

	// 纯附件、无正文也应能发送（空正文 + 附件清单）。
	reply, err := svc.SendChatWithFiles("", []string{ref})
	if err != nil {
		t.Fatalf("纯附件发送失败：%v", err)
	}
	if reply.Text != "好。" || len(reply.Attachments) != 1 || reply.Attachments[0].Name != "短暂.txt" {
		t.Fatalf("reply = %+v", reply)
	}
	entries, _ := os.ReadDir(attachRoot)
	if len(entries) != 1 {
		t.Fatalf("成功发送后应有一个落盘目录：%v", entries)
	}
	histRaw, _ := os.ReadFile(filepath.Join(st.AgentDir(slug), "entity", "state", "chat.jsonl"))
	var histMsg ChatMessage
	if err := json.Unmarshal([]byte(strings.Split(strings.TrimSpace(string(histRaw)), "\n")[0]), &histMsg); err != nil {
		t.Fatalf("chat.jsonl 解析失败：%v", err)
	}
	if !strings.Contains(histMsg.Content, "<!--bab-attachments:") {
		t.Fatalf("chat.jsonl 缺清单标记：%q", histMsg.Content)
	}
	items := chatTestMarkerItems(t, histMsg.Content)
	if len(items) != 1 || items[0].Name != "短暂.txt" || items[0].Status != chatAttachText {
		t.Fatalf("持久化清单 = %+v", items)
	}
}

// runtime-key 改动后：没配 Key 时内核静默返回空 ChatReply（不报错、不写智能体
// 回复），但用户消息照常落盘；带附件时必须仍然落盘、回显，并把「图片没读」
// 明确提示出来，不能因为内核静默就连降级提示一起吞掉。
func TestSendChatWithFilesNoKeyIsSilentButWarns(t *testing.T) {
	svc, st, slug := newChatFilesService(t)
	// 不写 llm.json：没有 API Key。
	svc.kernel = startTestKernel(t, st, slug)

	dir := t.TempDir()
	doc := chatTestWrite(t, dir, "note.txt", []byte("无 Key 也保存"))
	pic := chatTestWrite(t, dir, "cat.png", chatTestPNG(t, 32, 32))
	stubChatFilePicker(t, doc, pic)
	pick, err := svc.PickChatFiles()
	if err != nil || len(pick.Files) != 2 {
		t.Fatalf("pick: %+v %v", pick, err)
	}
	refs := []string{pick.Files[0].Ref, pick.Files[1].Ref}
	reply, err := svc.SendChatWithFiles("没配 key 也发", refs)
	if err != nil {
		t.Fatalf("无 Key 应静默成功，不该报错：%v", err)
	}
	if reply.Text != "" || reply.MessageID != "" {
		t.Fatalf("无 Key 不该有回复文本/消息 id：%+v", reply)
	}
	if len(reply.Attachments) != 2 {
		t.Fatalf("附件回显丢失：%+v", reply.Attachments)
	}
	docItem := chatTestFind(t, reply.Attachments, "note.txt")
	if docItem.Status != chatAttachText {
		t.Fatalf("文档应仍提取正文：%+v", docItem)
	}
	picItem := chatTestFind(t, reply.Attachments, "cat.png")
	if picItem.Status != chatAttachStored || !strings.Contains(picItem.Note, "还没有配置模型") {
		t.Fatalf("无 Key 时图片应明确标为未读取：%+v", picItem)
	}
	if warns := strings.Join(reply.Warnings, "\n"); !strings.Contains(warns, "还没有配置模型") {
		t.Fatalf("无 Key 时图片降级提示不能被吞：%+v", reply.Warnings)
	}
	hist, _ := os.ReadFile(filepath.Join(st.AgentDir(slug), "entity", "state", "chat.jsonl"))
	var userLine ChatMessage
	for _, line := range strings.Split(strings.TrimSpace(string(hist)), "\n") {
		var m ChatMessage
		if json.Unmarshal([]byte(line), &m) == nil && m.Role == "user" {
			userLine = m
		}
	}
	if !strings.HasPrefix(userLine.Content, "没配 key 也发") {
		t.Fatalf("无 Key 时用户消息应照常落盘：%q", userLine.Content)
	}
	if got := chatTestMarkerItems(t, userLine.Content); len(got) != 2 {
		t.Fatalf("持久化清单 = %+v", got)
	}
	saved, _ := filepath.Glob(filepath.Join(st.AgentDir(slug), "entity", "state", "chat_attachments", "*", "02-cat.png"))
	if len(saved) != 1 {
		t.Fatalf("图片应已落盘：%v", saved)
	}
}

func TestChatAssembleContentBudgetAndTruncation(t *testing.T) {
	list := make([]chatPreparedAttachment, 0, 6)
	for i := 0; i < 6; i++ {
		name := fmt.Sprintf("doc%d.txt", i)
		list = append(list, chatPreparedAttachment{
			Name: name, Kind: chatKindDocument, Size: 1234,
			SavedRel:     fmt.Sprintf("entity/state/chat_attachments/turn/%02d-%s", i+1, name),
			Status:       chatAttachText,
			Content:      strings.Repeat("内容", 2000),
			ContentLabel: "正文摘录（原文已保存）",
			ContentCap:   chatFileDocRunes,
		})
	}
	userText := strings.Repeat("问题", 500)
	out, items, warnings, err := chatAssembleContent(userText, list)
	if err != nil {
		t.Fatalf("chatAssembleContent: %v", err)
	}
	if runeLen(out) > chatFileMessageRuneLimit {
		t.Fatalf("组装结果 %d 字，超过 %d", runeLen(out), chatFileMessageRuneLimit)
	}
	if !strings.HasPrefix(out, userText) {
		t.Fatal("组装结果应以用户原文开头")
	}
	if len(items) != 6 || len(warnings) != 6 {
		t.Fatalf("items=%d warnings=%d, want 6/6", len(items), len(warnings))
	}
	for i, it := range items {
		if !it.Truncated {
			t.Fatalf("第 %d 项应标记截断：%+v", i, it)
		}
	}
	if got := chatTestMarkerItems(t, out); len(got) != 6 || !got[0].Truncated {
		t.Fatalf("清单 items = %+v", got)
	}
	for i := 0; i < 6; i++ {
		if !strings.Contains(out, fmt.Sprintf("doc%d.txt", i)) {
			t.Fatalf("清单缺 doc%d", i)
		}
	}
	if !strings.Contains(strings.Join(warnings, "\n"), "只采用了开头部分") {
		t.Fatalf("warnings 缺截断提示：%v", warnings)
	}

	// 短文档不截断、没有 warning。
	short := []chatPreparedAttachment{{
		Name: "short.txt", Kind: chatKindDocument, Size: 10, SavedRel: "entity/state/chat_attachments/t/01-short.txt",
		Status: chatAttachText, Content: "短正文", ContentLabel: "正文摘录（原文已保存）", ContentCap: chatFileDocRunes,
	}}
	out2, items2, warnings2, err := chatAssembleContent("你好", short)
	if err != nil {
		t.Fatal(err)
	}
	if items2[0].Truncated || len(warnings2) != 0 || !strings.Contains(out2, "短正文") {
		t.Fatalf("短文档不该截断：%+v %v", items2, warnings2)
	}

	// 已读图被截断也要有提示。
	vision := []chatPreparedAttachment{{
		Name: "cat.png", Kind: chatKindImage, Size: 100, SavedRel: "entity/state/chat_attachments/t/01-cat.png",
		Status: chatAttachVision, Content: strings.Repeat("猫", 800), ContentLabel: "图片内容描述（视觉模型读取）", ContentCap: chatFileVisionRunes,
	}}
	_, vItems, vWarnings, err := chatAssembleContent("看图", vision)
	if err != nil || !vItems[0].Truncated || len(vWarnings) != 1 {
		t.Fatalf("视觉描述截断：%+v %v %v", vItems, vWarnings, err)
	}

	// 极长正文放不下清单：明确报错而不是偷偷丢附件。
	if _, _, _, err := chatAssembleContent(strings.Repeat("字", chatFileMessageRuneLimit-5), short); err == nil || !strings.Contains(err.Error(), "消息太长") {
		t.Fatalf("放不下时应报消息太长：%v", err)
	}
}

func TestChatFileNameSafety(t *testing.T) {
	if got := chatSafeDisplayName("..\\..\\evil<b>.txt"); strings.ContainsAny(got, "<>") || strings.Contains(got, "\\") {
		t.Fatalf("display name 没清理：%q", got)
	}
	for _, name := range []string{"..\\..\\evil.txt", "../../evil.txt", "CON.txt", "a:b*c?.txt", "  spaced  .txt"} {
		got := chatStoredName(0, name, "txt")
		if strings.ContainsAny(got, `/\`) || strings.HasPrefix(got, ".") || filepath.Base(got) != got {
			t.Fatalf("stored name 不安全：%q -> %q", name, got)
		}
	}
}

func TestChatFileCopyRejectsOversizedLateChange(t *testing.T) {
	dir := t.TempDir()
	src := chatTestWrite(t, dir, "src.txt", []byte("12345"))
	dst := filepath.Join(t.TempDir(), "dst.txt")
	if err := chatCopyFileBounded(src, dst, 4); err == nil {
		t.Fatal("超过上限应报错")
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatalf("失败后不该留下目标文件：%v", err)
	}
	if err := chatCopyFileBounded(src, dst, 5); err != nil {
		t.Fatalf("恰好等于上限应通过：%v", err)
	}
}
