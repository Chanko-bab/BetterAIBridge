package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

type nannyChatCapture struct {
	mu     sync.Mutex
	bodies []map[string]any
	raws   []string
}

func (c *nannyChatCapture) add(raw []byte, body map[string]any) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.bodies = append(c.bodies, body)
	c.raws = append(c.raws, string(raw))
	return len(c.bodies) - 1
}

func (c *nannyChatCapture) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.bodies)
}

func (c *nannyChatCapture) at(i int) map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	if i < 0 || i >= len(c.bodies) {
		return nil
	}
	return c.bodies[i]
}

func (c *nannyChatCapture) rawAt(i int) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if i < 0 || i >= len(c.raws) {
		return ""
	}
	return c.raws[i]
}

func nannyMessagesOf(t *testing.T, body map[string]any) []map[string]any {
	t.Helper()
	raw, ok := body["messages"].([]any)
	if !ok {
		t.Fatalf("模型请求没有 messages 数组：%#v", body)
	}
	out := make([]map[string]any, 0, len(raw))
	for i, item := range raw {
		m, ok := item.(map[string]any)
		if !ok {
			t.Fatalf("messages[%d] 不是对象：%#v", i, item)
		}
		out = append(out, m)
	}
	return out
}

func nannyRequestRoles(messages []map[string]any) []string {
	roles := make([]string, 0, len(messages))
	for _, m := range messages {
		role, _ := m["role"].(string)
		roles = append(roles, role)
	}
	return roles
}

func nannyToolNames(t *testing.T, body map[string]any) []string {
	t.Helper()
	raw, _ := body["tools"].([]any)
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		tool, _ := item.(map[string]any)
		fn, _ := tool["function"].(map[string]any)
		name, _ := fn["name"].(string)
		out = append(out, name)
	}
	return out
}

func nannyTreeSnapshot(t *testing.T, root string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		out[filepath.ToSlash(rel)] = fmt.Sprintf("%x", sha256.Sum256(raw))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func newNannyChatTestService(t *testing.T, respond func(i int) (int, string)) (*AppService, *nannyChatCapture) {
	t.Helper()
	capture := &nannyChatCapture{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		idx := capture.add(raw, body)
		status, resp := respond(idx)
		w.Header().Set("Content-Type", "application/json")
		if status == 0 {
			status = http.StatusOK
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, resp)
	}))
	t.Cleanup(srv.Close)
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateWithProfile(Agent{Name: "小兰", Style: "温柔共情", UserNickname: "阿辰"},
		"你是小兰。", "test-key", srv.URL+"/v1", "test-model")
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"BAB_API_KEY", "BAB_BASE_URL", "BAB_MODEL", "BAB_SMALL_MODEL", "BAB_BODY_MODEL", "BAB_VISION_MODEL"} {
		t.Setenv(key, "")
	}
	program := t.TempDir()
	nannyTestWriteFile(t, filepath.Join(program, "docs", "guide.md"), "# Guide\nneedle in docs\n")
	oldRoot := nannyProgramRootOverride
	nannyProgramRootOverride = program
	t.Cleanup(func() { nannyProgramRootOverride = oldRoot })
	return &AppService{store: st, mode: "agent", slug: a.Slug}, capture
}

func TestNannyChatToolLoopPersistsOwnSession(t *testing.T) {
	const reply1 = "先读了你的人格。"
	const reply2 = "第二句回答。"
	svc, capture := newNannyChatTestService(t, func(i int) (int, string) {
		switch i {
		case 0:
			return http.StatusOK, chatToolResponse(nil, chatToolCall("read_file",
				`{"path":"agent/entity/persona/persona.md","max_lines":20}`))
		case 1:
			return http.StatusOK, chatTextResponse(reply1)
		case 2:
			return http.StatusOK, chatTextResponse(reply2)
		default:
			return http.StatusOK, chatTextResponse("更多")
		}
	})
	agentDir := svc.store.AgentDir(svc.slug)
	nannyTestWriteFile(t, filepath.Join(agentDir, "entity", "persona", "persona.md"),
		"你是小兰。\n这是人格里的独特句子。\n")
	before := nannyTreeSnapshot(t, agentDir)

	reply, err := svc.NannyChatSend("我下一句该怎么回我的智能体？")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Reply != reply1 || reply.At == "" {
		t.Fatalf("回答不对：%+v", reply)
	}
	if capture.count() != 2 {
		t.Fatalf("应走 2 次模型调用（要工具→答），实际 %d", capture.count())
	}
	first := capture.at(0)
	names := nannyToolNames(t, first)
	if len(names) != 3 || names[0] != "list_dir" || names[1] != "read_file" || names[2] != "search_files" {
		t.Fatalf("首轮工具声明不对：%v", names)
	}
	firstMessages := nannyMessagesOf(t, first)
	roles1 := nannyRequestRoles(firstMessages)
	if len(roles1) != 2 || roles1[0] != "system" || roles1[1] != "user" {
		t.Fatalf("首轮消息角色不对：%v", roles1)
	}
	system1, _ := firstMessages[0]["content"].(string)
	if !strings.Contains(system1, "保姆程序") || !strings.Contains(system1, "program") {
		t.Fatalf("系统提示没带人设/程序根：%s", system1)
	}
	if strings.Contains(system1, "这是人格里的独特句子") {
		t.Fatalf("人格不该被自动塞进提示词，应由工具读：%s", system1)
	}
	if strings.Contains(capture.rawAt(0), "test-key") {
		t.Fatalf("模型请求正文不该带 API Key")
	}

	secondMessages := nannyMessagesOf(t, capture.at(1))
	roles2 := nannyRequestRoles(secondMessages)
	if len(roles2) != 4 || roles2[2] != "assistant" || roles2[3] != "tool" {
		t.Fatalf("第二轮消息应含 assistant(tool_calls) + tool 结果：%v", roles2)
	}
	toolMsg := secondMessages[3]
	toolContent, _ := toolMsg["content"].(string)
	if !strings.Contains(toolContent, "这是人格里的独特句子") || !strings.Contains(toolContent, "agent/entity/persona/persona.md") {
		t.Fatalf("tool 结果没带人格内容/虚拟路径：%s", toolContent)
	}
	asst, _ := secondMessages[2]["tool_calls"].([]any)
	if len(asst) != 1 {
		t.Fatalf("assistant 消息缺 tool_calls：%#v", secondMessages[2])
	}

	raw, err := os.ReadFile(svc.nannyChatPath())
	if err != nil {
		t.Fatalf("保姆自己的会话没落盘：%v", err)
	}
	var saved nannyChatDisk
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Version != 1 || len(saved.Messages) != 2 || saved.Messages[0].Role != "user" ||
		saved.Messages[0].Content != "我下一句该怎么回我的智能体？" || saved.Messages[1].Content != reply1 {
		t.Fatalf("落盘会话不对：%+v", saved)
	}
	if strings.HasPrefix(svc.nannyChatPath(), agentDir+string(filepath.Separator)) {
		t.Fatalf("保姆会话不该写进当前智能体目录：%s", svc.nannyChatPath())
	}
	if after := nannyTreeSnapshot(t, agentDir); !reflect.DeepEqual(before, after) {
		t.Fatalf("问答后当前智能体目录被动过：\nbefore=%v\nafter=%v", before, after)
	}

	state, err := svc.NannyChatOpen()
	if err != nil {
		t.Fatal(err)
	}
	if state.Opening != "" || len(state.Messages) != 2 || state.Messages[0].Content != saved.Messages[0].Content {
		t.Fatalf("重开应续上次会话：%+v", state)
	}

	replyAgain, err := svc.NannyChatSend("再问一个")
	if err != nil {
		t.Fatal(err)
	}
	if replyAgain.Reply != reply2 {
		t.Fatalf("第二轮回答不对：%+v", replyAgain)
	}
	if capture.count() != 3 {
		t.Fatalf("第二次提问应只多 1 次模型调用，实际总 %d", capture.count())
	}
	thirdMessages := nannyMessagesOf(t, capture.at(2))
	roles3 := nannyRequestRoles(thirdMessages)
	if len(roles3) != 4 || roles3[0] != "system" || roles3[1] != "user" || roles3[2] != "assistant" || roles3[3] != "user" {
		t.Fatalf("第二次提问应带上一次 user/assistant：%v", roles3)
	}
	prevAssistant, _ := thirdMessages[2]["content"].(string)
	if prevAssistant != reply1 {
		t.Fatalf("历史 assistant 内容不对：%q", prevAssistant)
	}
	raw, _ = os.ReadFile(svc.nannyChatPath())
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.Messages) != 4 || saved.Messages[3].Content != reply2 {
		t.Fatalf("第二轮后会话应有 4 条：%+v", saved.Messages)
	}
	if after := nannyTreeSnapshot(t, agentDir); !reflect.DeepEqual(before, after) {
		t.Fatalf("两轮问答后当前智能体目录被动过")
	}
}

func TestNannyChatMissingKeyAndModelErrorDoNotPersist(t *testing.T) {
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.Create("Nova")
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"BAB_API_KEY", "BAB_BASE_URL", "BAB_MODEL"} {
		t.Setenv(key, "")
	}
	oldRoot := nannyProgramRootOverride
	nannyProgramRootOverride = t.TempDir()
	t.Cleanup(func() { nannyProgramRootOverride = oldRoot })
	noKey := &AppService{store: st, mode: "agent", slug: a.Slug}
	if _, err := noKey.NannyChatSend("在吗"); err == nil || !strings.Contains(err.Error(), "API Key") {
		t.Fatalf("没 Key 应给中文提示，拿到：%v", err)
	}
	if _, statErr := os.Stat(noKey.nannyChatPath()); !os.IsNotExist(statErr) {
		t.Fatalf("失败的一轮不该落盘：%v", statErr)
	}

	svc, capture := newNannyChatTestService(t, func(int) (int, string) {
		return http.StatusInternalServerError, `{"error":"boom"}`
	})
	if _, err := svc.NannyChatSend("问个会报错的问题"); err == nil || !strings.Contains(err.Error(), "HTTP 500") {
		t.Fatalf("模型 500 应翻成中文提示，拿到：%v", err)
	}
	if capture.count() != 1 {
		t.Fatalf("500 不该触发兜底重试，调用次数 %d", capture.count())
	}
	if _, statErr := os.Stat(svc.nannyChatPath()); !os.IsNotExist(statErr) {
		t.Fatalf("失败的一轮不该落盘：%v", statErr)
	}
}

func TestNannyChatTTLTrimAndExpiredRestart(t *testing.T) {
	svc, capture := newNannyChatTestService(t, func(i int) (int, string) {
		if i == 0 {
			return http.StatusOK, chatTextResponse("回答一")
		}
		return http.StatusOK, chatTextResponse("重新开始后的回答")
	})
	now := time.Now()
	old := make([]NannyChatMessage, 0, 80)
	for i := 0; i < 80; i++ {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		old = append(old, NannyChatMessage{Role: role, Content: fmt.Sprintf("旧消息 %d", i), At: "12-25 04:00"})
	}
	if err := svc.nannyChatSave(nannyChatDisk{Version: 1, UpdatedAt: now, Messages: old}); err != nil {
		t.Fatal(err)
	}
	reply, err := svc.NannyChatSend("新一轮")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Reply != "回答一" {
		t.Fatalf("回答不对：%+v", reply)
	}
	saved := svc.nannyChatLoad(time.Now())
	if len(saved.Messages) != nannyChatMaxMessages {
		t.Fatalf("上下文应裁到 %d 条，实际 %d", nannyChatMaxMessages, len(saved.Messages))
	}
	if saved.Messages[0].Content != "旧消息 2" {
		t.Fatalf("裁剪应丢最旧的一轮，第一条是 %q", saved.Messages[0].Content)
	}
	if saved.Messages[len(saved.Messages)-2].Content != "新一轮" || saved.Messages[len(saved.Messages)-1].Content != "回答一" {
		t.Fatalf("最新一轮没在末尾：%+v", saved.Messages[len(saved.Messages)-4:])
	}
	sent := nannyMessagesOf(t, capture.at(0))
	if len(sent) != 1+len(old)+1 {
		t.Fatalf("第一次请求应带 80 条旧消息 + 人设 + 新问题，实际 %d 条消息", len(sent))
	}

	expired := old[:3]
	if err := svc.nannyChatSave(nannyChatDisk{Version: 1, UpdatedAt: time.Now().Add(-nannyChatTTL - time.Minute), Messages: expired}); err != nil {
		t.Fatal(err)
	}
	state, err := svc.NannyChatOpen()
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Messages) != 0 || state.Opening != nannyOpeningLine {
		t.Fatalf("过期会话应只剩开场白：%+v", state)
	}
	restarted, err := svc.NannyChatSend("重新开始")
	if err != nil {
		t.Fatal(err)
	}
	if restarted.Reply != "重新开始后的回答" {
		t.Fatalf("过期后回答不对：%+v", restarted)
	}
	if capture.count() != 2 {
		t.Fatalf("过期后应该只发一次新请求，总调用 %d", capture.count())
	}
	sentAfter := nannyMessagesOf(t, capture.at(1))
	if len(sentAfter) != 2 {
		t.Fatalf("过期后不该带上旧上下文，实际 %v", nannyRequestRoles(sentAfter))
	}
	saved = svc.nannyChatLoad(time.Now())
	if len(saved.Messages) != 2 || saved.Messages[0].Content != "重新开始" || saved.Messages[1].Content != "重新开始后的回答" {
		t.Fatalf("过期后会话应被新对话覆盖：%+v", saved.Messages)
	}
}

func TestNannyChatFallsBackWhenToolsRejected(t *testing.T) {
	svc, capture := newNannyChatTestService(t, func(i int) (int, string) {
		if i == 0 {
			return http.StatusBadRequest, `{"error":{"message":"tools are not supported by this model"}}`
		}
		return http.StatusOK, chatTextResponse("兜底回答")
	})
	reply, err := svc.NannyChatSend("查一下 docs 目录里的内容")
	if err != nil {
		t.Fatal(err)
	}
	if reply.Reply != "兜底回答" {
		t.Fatalf("兜底回答不对：%+v", reply)
	}
	if capture.count() != 2 {
		t.Fatalf("应重试一次无 tools 请求，实际 %d", capture.count())
	}
	first := capture.at(0)
	second := capture.at(1)
	if len(nannyToolNames(t, first)) != 3 {
		t.Fatalf("第一次应带 3 个 tools")
	}
	if _, hasTools := second["tools"]; hasTools {
		t.Fatalf("兜底重试不该再带 tools")
	}
	systemSecond, _ := nannyMessagesOf(t, second)[0]["content"].(string)
	if !strings.Contains(systemSecond, "按需扫描") || !strings.Contains(systemSecond, "程序根目录") {
		t.Fatalf("兜底提示词没带旧版式扫描结果：%s", systemSecond)
	}
	if saved := svc.nannyChatLoad(time.Now()); len(saved.Messages) != 2 || saved.Messages[1].Content != "兜底回答" {
		t.Fatalf("兜底成功也应落盘：%+v", saved.Messages)
	}
}

func TestNannyChatToolLoopHasStepLimit(t *testing.T) {
	svc, capture := newNannyChatTestService(t, func(int) (int, string) {
		return http.StatusOK, chatToolResponse(nil, chatToolCall("list_dir", `{"path":"program"}`))
	})
	if _, err := svc.NannyChatSend("一直查下去"); err == nil || !strings.Contains(err.Error(), "查得太久") {
		t.Fatalf("一直要工具应在步数上限停下并给中文提示，拿到：%v", err)
	}
	if capture.count() != nannyChatMaxModelCall {
		t.Fatalf("应刚好调用 %d 次模型，实际 %d", nannyChatMaxModelCall, capture.count())
	}
	last := capture.at(nannyChatMaxModelCall - 1)
	if _, hasTools := last["tools"]; hasTools {
		t.Fatalf("最后一轮不该再给工具，逼它收尾")
	}
	if _, statErr := os.Stat(svc.nannyChatPath()); !os.IsNotExist(statErr) {
		t.Fatalf("没答上来的一轮不该落盘：%v", statErr)
	}
}
