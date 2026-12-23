package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// errEmptyChatResponse means the model returned neither prose nor a tool call.
// Chat reports it; a module-window turn may treat it as choosing not to reply.
var errEmptyChatResponse = errors.New("模型返回了空回复")

// chatModelTimeout bounds one main-chat (or tool-enabled) model call. The same
// value is used for the HTTP client and the request context.
const chatModelTimeout = 60 * time.Second

// Synthetic user turn used only to satisfy providers that require a user
// message. It never contains chat.jsonl / k.history content: the real context
// lives in the system prompt (what is written to the agent + persona).
const chatUserTrigger = "（请根据系统说明与当前感知，处理这一轮。）"

// moduleReplyUserTrigger is the equivalent minimal trigger for module replies;
// the batch itself is already in the system prompt built by moduleReplySystem.
const moduleReplyUserTrigger = "（请根据上面的说明回话。）"

// proactiveUserTrigger is the equivalent minimal trigger for proactive speech;
// the active context and the "nobody is talking" instruction are in the system.
const proactiveUserTrigger = "（请按上面的说明决定此刻要不要说一句。）"

// chatFunctionCall is one tool call returned by an OpenAI-compatible model,
// normalized to plain strings. Arguments stay JSON text until the tool's own
// parser validates them.
type chatFunctionCall struct {
	ID        string
	Name      string
	Arguments string
}

// chatCompletionResult is the parsed first (and only) model response: optional
// prose content plus zero or more tool calls. The runtime executes tool calls
// locally and never makes an automatic second model call.
type chatCompletionResult struct {
	Content   string
	ToolCalls []chatFunctionCall
}

type chatCompletionWireMessage struct {
	Content   json.RawMessage `json:"content"`
	ToolCalls []struct {
		ID       string `json:"id"`
		Type     string `json:"type"`
		Function struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		} `json:"function"`
	} `json:"tool_calls"`
}

// decodeChatContent accepts plain string content, null, or the common array of
// text parts some OpenAI-compatible gateways emit.
func decodeChatContent(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return strings.TrimSpace(text)
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		var b strings.Builder
		for _, p := range parts {
			if p.Text == "" {
				continue
			}
			if p.Type != "" && p.Type != "text" && p.Type != "output_text" {
				continue
			}
			b.WriteString(p.Text)
		}
		return strings.TrimSpace(b.String())
	}
	return ""
}

// decodeToolArguments turns tool_call.function.arguments into the JSON text of
// an object. Standard providers send a JSON-encoded string; a few send the
// object directly, so both are accepted.
func decodeToolArguments(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	var encoded string
	if json.Unmarshal(raw, &encoded) == nil {
		return strings.TrimSpace(encoded)
	}
	if strings.HasPrefix(s, "{") || strings.HasPrefix(s, "[") {
		return s
	}
	return ""
}

// buildChatMessages builds the only messages a main-chat model call may see:
// the system prompt (persona + information-hub active context + conditions)
// and a minimal synthetic user trigger. User-side chat history (chat.jsonl /
// k.history) is intentionally never included here.
func buildChatMessages(system, trigger string) []map[string]string {
	msgs := make([]map[string]string, 0, 2)
	if strings.TrimSpace(system) != "" {
		msgs = append(msgs, map[string]string{"role": "system", "content": system})
	}
	if strings.TrimSpace(trigger) == "" {
		trigger = chatUserTrigger
	}
	msgs = append(msgs, map[string]string{"role": "user", "content": trigger})
	return msgs
}

// callChatCompletionWithTools sends one OpenAI-compatible chat completions
// request with optional tools. Response shapes accepted:
//   - content only (legacy text reply);
//   - tool_calls only (content null/empty);
//   - both content and tool_calls.
//
// The caller owns tool execution; no second model request is sent here.
func callChatCompletionWithTools(ctx context.Context, cfg KernelConfig, system string, tools []map[string]any) (chatCompletionResult, error) {
	return callChatCompletionWithToolsAndTrigger(ctx, cfg, system, tools, chatUserTrigger)
}

// callChatCompletionWithToolsAndTrigger is the same call with a caller-owned
// minimal trigger text. A module window turn has its own trigger because the
// batch has already been recorded into the information hub.
func callChatCompletionWithToolsAndTrigger(ctx context.Context, cfg KernelConfig, system string, tools []map[string]any, trigger string) (chatCompletionResult, error) {
	var zero chatCompletionResult
	ctx, cancel := context.WithTimeout(ctx, chatModelTimeout)
	defer cancel()

	payload := map[string]any{
		"model":    cfg.Model,
		"messages": buildChatMessages(system, trigger),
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
	client := &http.Client{Timeout: chatModelTimeout}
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
		me := &modelError{
			Code:    classifyStatus(resp.StatusCode),
			Status:  resp.StatusCode,
			Snippet: truncateRunes(string(raw), 200),
		}
		// 走内核配置的请求自动上报鉴权结果（只有 401/403 会落状态；
		// 网络错误在上面的分支，不经过这里）。
		cfg.keyObs.failed(me)
		return zero, me
	}
	// 2xx 说明 Key 已被接口接受；如果之前记过「失效」，这次成功即清除。
	cfg.keyObs.ok()
	var parsed struct {
		Choices []struct {
			Message chatCompletionWireMessage `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return zero, fmt.Errorf("模型响应格式不对: %w", err)
	}
	if len(parsed.Choices) == 0 {
		return zero, errors.New("模型返回了空回复")
	}
	msg := parsed.Choices[0].Message
	out := chatCompletionResult{Content: decodeChatContent(msg.Content)}
	for _, tc := range msg.ToolCalls {
		name := strings.TrimSpace(tc.Function.Name)
		if name == "" {
			continue
		}
		out.ToolCalls = append(out.ToolCalls, chatFunctionCall{
			ID:        strings.TrimSpace(tc.ID),
			Name:      name,
			Arguments: decodeToolArguments(tc.Function.Arguments),
		})
	}
	if out.Content == "" && len(out.ToolCalls) == 0 {
		return zero, errEmptyChatResponse
	}
	return out, nil
}
