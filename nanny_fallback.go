package main

// 职责：模型不支持工具调用时的旧版兜底——按关键词把只读扫描结果附进提示词。
// 边界：只在 nannyChatReply 首次调用失败且像“不支持 tools”时进入；仍是只读。

import (
	"context"
	"regexp"
	"strings"
	"time"
)

var (
	nannyPathCandidateRE = regexp.MustCompile(`(?i)(?:program|agent)[/\\][A-Za-z0-9_./\\\-\p{Han}]+`)
	nannyTriggerRE       = regexp.MustCompile(`扫描|看看|看一下|看下|查|找|读|打开|目录|文件|代码|在哪|位置|搜索|列一下`)
	nannyKeywordRE       = regexp.MustCompile(`[A-Za-z0-9_\p{Han}]{2,}`)
)

// nannyChatFallback 重发一次不带 tools 的请求：人设 + 旧版式只读扫描 + 会话。
func nannyChatFallback(ctx context.Context, cfg KernelConfig, reader *nannyReader, history []NannyChatMessage, text string, now time.Time) (string, error) {
	system := nannySystemPrompt(now, reader.program, reader.agent) + nannyFallbackSystemNote
	if scan := nannyFallbackContext(ctx, reader, text); scan != "" {
		system += "\n## 按需扫描（只读，刚查的）\n" + scan
	}
	messages := make([]map[string]any, 0, len(history)+2)
	messages = append(messages, map[string]any{"role": "system", "content": system})
	for _, m := range history {
		messages = append(messages, map[string]any{"role": m.Role, "content": m.Content})
	}
	messages = append(messages, map[string]any{"role": "user", "content": text})
	res, err := nannyCallModel(ctx, cfg, messages, nil)
	if err != nil {
		return "", err
	}
	content := strings.TrimSpace(res.Content)
	if content == "" {
		return "", errEmptyChatResponse
	}
	return content, nil
}

func nannyTruncateScan(s string, maxRunes int) string {
	r := []rune(s)
	if len(r) <= maxRunes {
		return s
	}
	return string(r[:maxRunes]) + "\n…（扫描结果过长，已截断）"
}

func nannyFallbackKeywords(text string) []string {
	stop := map[string]bool{
		"扫描": true, "一下": true, "看看": true, "项目": true, "文件": true, "目录": true,
		"帮我": true, "查查": true, "检查": true, "什么": true, "怎么": true,
	}
	var out []string
	seen := map[string]bool{}
	for _, token := range nannyKeywordRE.FindAllString(text, -1) {
		if len([]rune(token)) < 2 || stop[token] || seen[token] {
			continue
		}
		if len([]rune(token)) > 12 {
			token = string([]rune(token)[:12])
		}
		seen[token] = true
		out = append(out, token)
		if len(out) >= 2 {
			break
		}
	}
	return out
}

func nannyTrimCandidate(raw string) string {
	return strings.TrimRight(strings.TrimSpace(raw), ".,;:!?，。；：！？）)】]`'\"")
}

// nannyFallbackContext 始终给两张目录地图与人格开头；只有话里带“看/查/找”等意图时
// 才照旧版做法按路径读、按关键词搜（避免普通闲聊也翻整个项目）。
func nannyFallbackContext(ctx context.Context, reader *nannyReader, text string) string {
	parts := make([]string, 0, 8)
	if out, err := reader.listDir(ctx, "program", 1); err == nil {
		parts = append(parts, "### 程序根目录\n"+nannyTruncateScan(out, 3500))
	}
	if out, err := reader.listDir(ctx, "agent", 1); err == nil {
		parts = append(parts, "### 当前智能体目录\n"+nannyTruncateScan(out, 2500))
	}
	if out, err := reader.readFile(ctx, "agent/entity/persona/persona.md", 1, 80); err == nil {
		parts = append(parts, "### 智能体人格（前 80 行）\n"+nannyTruncateScan(out, 4500))
	}
	if !nannyTriggerRE.MatchString(text) {
		return nannyTruncateScan(strings.Join(parts, "\n\n"), 30000)
	}

	seen := map[string]bool{}
	for _, raw := range nannyPathCandidateRE.FindAllString(text, 3) {
		cand := nannyTrimCandidate(raw)
		for len([]rune(cand)) > 2 && !seen[cand] {
			if _, _, err := reader.resolve(cand); err != nil {
				rr := []rune(cand)
				cand = nannyTrimCandidate(string(rr[:len(rr)-1]))
				continue
			}
			seen[cand] = true
			if out, err := reader.readFile(ctx, cand, 1, 120); err == nil {
				parts = append(parts, "### 读 "+cand+"\n"+nannyTruncateScan(out, 4500))
			} else if out, err := reader.listDir(ctx, cand, 2); err == nil {
				parts = append(parts, "### 列 "+cand+"\n"+nannyTruncateScan(out, 3500))
			}
			break
		}
	}
	for _, kw := range nannyFallbackKeywords(text) {
		out, err := reader.searchFiles(ctx, "program", kw, 5)
		if err == nil && !strings.Contains(out, "没找到") {
			parts = append(parts, "### 搜「"+kw+"」（program）\n"+nannyTruncateScan(out, 2500))
			continue
		}
		out, err = reader.searchFiles(ctx, "agent", kw, 5)
		if err == nil && !strings.Contains(out, "没找到") {
			parts = append(parts, "### 搜「"+kw+"」（agent）\n"+nannyTruncateScan(out, 2500))
		}
	}
	return nannyTruncateScan(strings.Join(parts, "\n\n"), 30000)
}
