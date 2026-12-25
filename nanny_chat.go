package main

// 职责：保姆本体的可互动对话——会话落盘、模型工具回路、失败的中文说明。
// 边界：只读工具由 nanny_read*.go 提供；本文件不写智能体目录、不进 chat/hub/memory。

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	nannyChatTTL          = 2 * time.Hour
	nannyChatMaxTurns     = 40
	nannyChatMaxMessages  = nannyChatMaxTurns * 2
	nannyChatMaxModelCall = 6
	nannyChatMaxToolCalls = 24
	nannyChatModelTimeout = 90 * time.Second
	nannyChatTurnTimeout  = 4 * time.Minute
)

// NannyChatMessage 是保姆对话里的一条消息（只属于保姆，不是智能体的聊天）。
type NannyChatMessage struct {
	Role    string `json:"role"` // user | assistant
	Content string `json:"content"`
	At      string `json:"at"`
}

// NannyChatState 是打开保姆窗时读到的会话；没有历史时 Opening 才是非空。
type NannyChatState struct {
	Messages []NannyChatMessage `json:"messages"`
	Opening  string             `json:"opening,omitempty"`
}

// NannyChatReply 是一次成功回答（user+assistant 已落盘）。
type NannyChatReply struct {
	Reply string `json:"reply"`
	At    string `json:"at"`
}

type nannyChatDisk struct {
	Version   int                `json:"version"`
	UpdatedAt time.Time          `json:"updatedAt"`
	Messages  []NannyChatMessage `json:"messages"`
}

// nannyChatSendMu 串行化一次「提问→读→回答」，防止连点两下并发写同一份会话。
var nannyChatSendMu sync.Mutex

// nannyProgramRootOverride 只给测试用；生产走可执行文件推导。
var nannyProgramRootOverride string

// nannyProgramRoot 在开发态沿 exe 往上找本仓库的 go.mod（bin 或试跑目录都认）；
// 安装态没有 go.mod，退回 exe 所在目录。
func nannyProgramRoot() string {
	if v := strings.TrimSpace(nannyProgramRootOverride); v != "" {
		return v
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		cursor := dir
		for depth := 0; depth < 5; depth++ {
			if raw, readErr := os.ReadFile(filepath.Join(cursor, "go.mod")); readErr == nil &&
				strings.Contains(string(raw), "module betteraibridge") {
				return cursor
			}
			parent := filepath.Dir(cursor)
			if parent == cursor {
				break
			}
			cursor = parent
		}
		if strings.EqualFold(filepath.Base(dir), "bin") {
			parent := filepath.Dir(dir)
			if _, statErr := os.Stat(filepath.Join(parent, "frontend")); statErr == nil {
				return parent
			}
		}
		return dir
	}
	if cwd, err := os.Getwd(); err == nil {
		return cwd
	}
	return "."
}

func (s *AppService) nannyChatPath() string {
	return filepath.Join(s.store.Root, "nanny", s.slug, "chat.json")
}

// nannyChatLoad 读保姆自己的会话：过期或损坏就当没有，不碰智能体资料。
func (s *AppService) nannyChatLoad(now time.Time) nannyChatDisk {
	var d nannyChatDisk
	raw, err := os.ReadFile(s.nannyChatPath())
	if err != nil {
		return nannyChatDisk{}
	}
	if json.Unmarshal(raw, &d) != nil || d.Version != 1 {
		return nannyChatDisk{}
	}
	if d.UpdatedAt.IsZero() || now.Sub(d.UpdatedAt) > nannyChatTTL {
		return nannyChatDisk{}
	}
	kept := make([]NannyChatMessage, 0, len(d.Messages))
	for _, m := range d.Messages {
		if (m.Role == "user" || m.Role == "assistant") && strings.TrimSpace(m.Content) != "" {
			kept = append(kept, m)
		}
	}
	if len(kept) > nannyChatMaxMessages {
		kept = kept[len(kept)-nannyChatMaxMessages:]
	}
	d.Messages = kept
	return d
}

func (s *AppService) nannyChatSave(d nannyChatDisk) error {
	path := s.nannyChatPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(raw, '\n'), 0o644)
}

func nannyChatLabel(now time.Time) string { return now.Format("01-02 15:04") }

// NannyChatOpen 打开保姆会话：读保姆自有的 chat.json（不是智能体的记忆/聊天）。
// 没有历史（或超过 2 小时不活跃）时只给开场白；此时不写盘。
func (s *AppService) NannyChatOpen() (NannyChatState, error) {
	if s == nil || s.store == nil || strings.TrimSpace(s.slug) == "" {
		return NannyChatState{}, errors.New("当前窗口不能打开保姆")
	}
	d := s.nannyChatLoad(time.Now())
	state := NannyChatState{Messages: append([]NannyChatMessage{}, d.Messages...)}
	if len(state.Messages) == 0 {
		state.Opening = nannyOpeningLine
	}
	return state, nil
}

// NannyChatSend 让保姆回答一个问题。失败返回中文 error（不落盘）；成功才把
// user+assistant 这一轮追加到保姆自己的 chat.json，绝不写智能体的 chat/hub/memory。
func (s *AppService) NannyChatSend(text string) (NannyChatReply, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return NannyChatReply{}, errors.New("您还没说事。")
	}
	if s == nil || s.store == nil || strings.TrimSpace(s.slug) == "" {
		return NannyChatReply{}, errors.New("当前窗口不能打开保姆")
	}
	nannyChatSendMu.Lock()
	defer nannyChatSendMu.Unlock()

	now := time.Now()
	d := s.nannyChatLoad(now)
	agentDir := s.store.AgentDir(s.slug)
	cfg := readKernelConfig(agentDir)
	if strings.TrimSpace(cfg.APIKey) == "" {
		return NannyChatReply{}, errors.New("我这边没接上模型：还没有配置 API Key。请到设置页填上后再问我。")
	}
	reader := newNannyReader(nannyProgramRoot(), agentDir, cfg.APIKey)
	ctx, cancel := context.WithTimeout(context.Background(), nannyChatTurnTimeout)
	defer cancel()
	reply, err := nannyChatReply(ctx, cfg, reader, d.Messages, text, now)
	if err != nil {
		return NannyChatReply{}, nannyChatError(err)
	}

	at := nannyChatLabel(now)
	d.Version = 1
	d.UpdatedAt = now
	d.Messages = append(d.Messages,
		NannyChatMessage{Role: "user", Content: text, At: at},
		NannyChatMessage{Role: "assistant", Content: reply, At: at},
	)
	if len(d.Messages) > nannyChatMaxMessages {
		d.Messages = d.Messages[len(d.Messages)-nannyChatMaxMessages:]
	}
	if saveErr := s.nannyChatSave(d); saveErr != nil {
		debugLog(s.store, "nanny chat: save failed: %v", saveErr)
	}
	return NannyChatReply{Reply: reply, At: at}, nil
}

// nannyChatReply 是工具回路：模型要工具就执行只读工具、把结果作为 tool 消息追加，
// 直到它给出最终回答；最后一轮不再给工具，逼它用已读内容收尾。
func nannyChatReply(ctx context.Context, cfg KernelConfig, reader *nannyReader, history []NannyChatMessage, text string, now time.Time) (string, error) {
	messages := make([]map[string]any, 0, len(history)+2)
	messages = append(messages, map[string]any{"role": "system", "content": nannySystemPrompt(now, reader.program, reader.agent)})
	for _, m := range history {
		messages = append(messages, map[string]any{"role": m.Role, "content": m.Content})
	}
	messages = append(messages, map[string]any{"role": "user", "content": text})
	tools := nannyReadToolDefs()
	totalToolCalls := 0

	for step := 0; step < nannyChatMaxModelCall; step++ {
		allowTools := step < nannyChatMaxModelCall-1 && totalToolCalls < nannyChatMaxToolCalls
		var defs []map[string]any
		if allowTools {
			defs = tools
		}
		res, err := nannyCallModel(ctx, cfg, messages, defs)
		if err != nil {
			if step == 0 && allowTools && nannyToolsUnsupported(err) {
				return nannyChatFallback(ctx, cfg, reader, history, text, now)
			}
			return "", err
		}
		if len(res.ToolCalls) == 0 {
			content := strings.TrimSpace(res.Content)
			if content == "" {
				return "", errEmptyChatResponse
			}
			return content, nil
		}
		if !allowTools {
			if content := strings.TrimSpace(res.Content); content != "" {
				return content, nil
			}
			return "", errors.New("我查得太久了，还是没答上来。请您把问题再缩小一点。")
		}

		wireCalls := make([]map[string]any, 0, len(res.ToolCalls))
		ids := make([]string, 0, len(res.ToolCalls))
		for i, call := range res.ToolCalls {
			id := strings.TrimSpace(call.ID)
			if id == "" {
				id = fmt.Sprintf("nanny_call_%d_%d", step+1, i+1)
			}
			args := strings.TrimSpace(call.Arguments)
			if args == "" {
				args = "{}"
			}
			ids = append(ids, id)
			wireCalls = append(wireCalls, map[string]any{
				"id": id, "type": "function",
				"function": map[string]any{"name": call.Name, "arguments": args},
			})
		}
		messages = append(messages, map[string]any{
			"role": "assistant", "content": res.Content, "tool_calls": wireCalls,
		})
		for i, call := range res.ToolCalls {
			out := "（本轮工具调用次数已达上限，没有执行这个调用。请根据已读内容作答。）"
			if totalToolCalls < nannyChatMaxToolCalls {
				out = callNannyReadTool(ctx, reader, call.Name, call.Arguments)
			}
			totalToolCalls++
			messages = append(messages, map[string]any{
				"role": "tool", "tool_call_id": ids[i], "content": out,
			})
		}
	}
	return "", errors.New("我查得太久了，还是没答上来。请您把问题再缩小一点。")
}

// nannyCallModel 是保姆专用的多轮 chat-completions 调用：要能带 assistant 的
// tool_calls 与 role=tool 的结果，现有 callChatCompletionWithTools* 只吃 system+trigger。
func nannyCallModel(ctx context.Context, cfg KernelConfig, messages []map[string]any, tools []map[string]any) (chatCompletionResult, error) {
	var zero chatCompletionResult
	ctx, cancel := context.WithTimeout(ctx, nannyChatModelTimeout)
	defer cancel()
	payload := map[string]any{
		"model":    cfg.Model,
		"messages": messages,
		"stream":   false,
	}
	if len(tools) > 0 {
		payload["tools"] = tools
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return zero, err
	}
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	url := base + "/chat/completions"
	if strings.HasSuffix(base, "/chat/completions") {
		url = base
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return zero, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	client := &http.Client{Timeout: nannyChatModelTimeout}
	resp, err := client.Do(req)
	if err != nil {
		code := genCodeNetwork
		var ne net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()) {
			code = genCodeTimeout
		}
		return zero, &modelError{Code: code, Snippet: truncateRunes(err.Error(), 200), Err: err}
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return zero, &modelError{
			Code: classifyStatus(resp.StatusCode), Status: resp.StatusCode,
			Snippet: truncateRunes(string(raw), 200),
		}
	}
	var parsed struct {
		Choices []struct {
			Message chatCompletionWireMessage `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return zero, fmt.Errorf("模型响应格式不对：%w", err)
	}
	if len(parsed.Choices) == 0 {
		return zero, errEmptyChatResponse
	}
	msg := parsed.Choices[0].Message
	out := chatCompletionResult{Content: decodeChatContent(msg.Content)}
	for _, tc := range msg.ToolCalls {
		name := strings.TrimSpace(tc.Function.Name)
		if name == "" {
			continue
		}
		out.ToolCalls = append(out.ToolCalls, chatFunctionCall{
			ID: strings.TrimSpace(tc.ID), Name: name,
			Arguments: decodeToolArguments(tc.Function.Arguments),
		})
	}
	if out.Content == "" && len(out.ToolCalls) == 0 {
		return zero, errEmptyChatResponse
	}
	return out, nil
}

func nannyToolsUnsupported(err error) bool {
	var me *modelError
	if !errors.As(err, &me) || me.Status == 0 {
		return false
	}
	switch me.Status {
	case 400, 404, 405, 415, 422, 500, 501:
	default:
		return false
	}
	snippet := strings.ToLower(me.Snippet)
	for _, word := range []string{"tool", "function", "unsupported", "not support", "不支持", "invalid schema"} {
		if strings.Contains(snippet, word) {
			return true
		}
	}
	return false
}

// nannyChatError 把底层错误翻成保姆口吻的中文；不把 Key 或整段响应带到界面。
func nannyChatError(err error) error {
	if errors.Is(err, errEmptyChatResponse) {
		return errors.New("模型那头没回话。等一下再问我。")
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return errors.New("我这边想得太久，超时了。请您再问一次，或把问题缩小一点。")
	}
	var me *modelError
	if errors.As(err, &me) {
		switch me.Status {
		case 401, 403:
			return fmt.Errorf("模型接口拒绝了这个 Key（HTTP %d）。请到设置页检查 API Key。", me.Status)
		case 429:
			return errors.New("我被模型接口限流了，请稍等一下再问。")
		}
		if me.Code == genCodeTimeout || me.Code == genCodeNetwork {
			return errors.New("我这边连不上模型，稍后再问我。")
		}
		if me.Status > 0 {
			return fmt.Errorf("模型那边出了点问题（HTTP %d），稍后再问我。", me.Status)
		}
		return errors.New("我这边连不上模型，稍后再问我。")
	}
	return fmt.Errorf("我这边出了点问题：%s", err.Error())
}
