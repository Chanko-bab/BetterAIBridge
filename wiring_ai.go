package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 保姆接线（AI 接线）：读一次探测包 → 分批调视觉模型 → 合并成行建议 → 写 result.json。
// 只产出「这一行的参数 + 要不要加负号 + 置信度 + 证据」，不碰量程、不增删行。

const (
	nannyBatchRows   = 6
	nannyMaxImagePx  = 8 << 20
	nannyVisionLimit = 120 * time.Second
)

// WiringRow 模型对一行自由度的判断。
type WiringRow struct {
	Index      int     `json:"index"`
	Param      string  `json:"param"`
	Negate     bool    `json:"negate"`
	Confidence float64 `json:"confidence"`
	Evidence   string  `json:"evidence"`
	Doubt      string  `json:"doubt"`
}

// WiringReply 一次保姆接线的结果（Text 是合并后的 rows JSON）。
type WiringReply struct {
	Text       string `json:"text"`
	Model      string `json:"model"`
	DurationMs int    `json:"durationMs"`
}

type nannyParam struct {
	ID  string  `json:"id"`
	Min float64 `json:"min"`
	Def float64 `json:"def"`
	Max float64 `json:"max"`
}

type nannyDof struct {
	Index     int        `json:"index"`
	LineID    string     `json:"lineId"`
	CN        string     `json:"cn"`
	Candidate string     `json:"candidate"`
	Range     [2]float64 `json:"range"`
	Pair      string     `json:"pair"`
	Low       float64    `json:"low"`
	High      float64    `json:"high"`
	Current   struct {
		Param  string `json:"param"`
		Negate bool   `json:"negate"`
	} `json:"current"`
}

type nannyManifest struct {
	Schema int          `json:"schema"`
	Slug   string       `json:"slug"`
	Params []nannyParam `json:"params"`
	Dofs   []nannyDof   `json:"dofs"`
}

type nannyResultFile struct {
	Model      string      `json:"model"`
	DurationMs int         `json:"durationMs"`
	Raw        []string    `json:"raw"`
	Rows       []WiringRow `json:"rows"`
}

// RunNannyWiring 对一个已落盘的探测包跑一轮视觉接线。
func (s *AppService) RunNannyWiring(dir string) (WiringReply, error) {
	started := time.Now()
	root := s.probeRoot()
	full, err := filepath.Abs(strings.TrimSpace(dir))
	if err != nil {
		return WiringReply{}, errors.New("目录不对")
	}
	resolvedRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		resolvedRoot = root
	}
	resolvedFull, err := filepath.EvalSymlinks(full)
	if err != nil {
		return WiringReply{}, errors.New("探测包目录不存在")
	}
	if !strings.HasPrefix(resolvedFull+string(filepath.Separator), resolvedRoot+string(filepath.Separator)) {
		return WiringReply{}, errors.New("目录不在探测缓存里")
	}

	rawManifest, err := os.ReadFile(filepath.Join(resolvedFull, "manifest.json"))
	if err != nil {
		return WiringReply{}, errors.New("读不到 manifest.json")
	}
	var manifest nannyManifest
	if err := json.Unmarshal(bytes.TrimPrefix(rawManifest, []byte{0xEF, 0xBB, 0xBF}), &manifest); err != nil {
		return WiringReply{}, errors.New("manifest.json 解析失败")
	}
	prompt, err := os.ReadFile(filepath.Join(resolvedFull, "prompt.md"))
	if err != nil {
		return WiringReply{}, errors.New("读不到 prompt.md")
	}

	agentSlug := strings.TrimSpace(s.slug)
	if agentSlug == "" {
		agentSlug = strings.TrimSpace(manifest.Slug)
	}
	cfg := readKernelConfig(filepath.Join(s.store.Root, "agents", agentSlug))
	model := strings.TrimSpace(cfg.VisionModel)
	if model == "" {
		model = strings.TrimSpace(cfg.Model)
	}
	if strings.TrimSpace(cfg.APIKey) == "" || strings.TrimSpace(cfg.BaseURL) == "" || model == "" {
		return WiringReply{}, errors.New("还没有可用的模型配置 —— 先在设置里填 API Key 和模型")
	}
	if strings.TrimSpace(cfg.VisionModel) == "" {
		// 没单独配视觉模型时，用主模型试一次；不支持看图会给出明确文案。
	}
	known := map[string]bool{"": true}
	for _, p := range manifest.Params {
		known[strings.TrimSpace(p.ID)] = true
	}

	var batches [][]nannyDof
	var pending []nannyDof
	for _, d := range manifest.Dofs {
		if strings.TrimSpace(d.Pair) == "" {
			continue
		}
		pending = append(pending, d)
		if len(pending) == nannyBatchRows {
			batches = append(batches, pending)
			pending = nil
		}
	}
	if len(pending) > 0 {
		batches = append(batches, pending)
	}
	if len(batches) == 0 {
		return WiringReply{}, errors.New("这个探测包里没有可看图的自由度")
	}

	ctx := context.Background()
	merged := map[int]WiringRow{}
	var raws []string
	for i, batch := range batches {
		user, images, err := nannyBatchPrompt(resolvedFull, batch, i, len(batches))
		if err != nil {
			return WiringReply{}, err
		}
		text, err := callChatCompletionVision(ctx, cfg, model, string(prompt), user, images)
		if err != nil {
			return WiringReply{}, nannyVisionError(err)
		}
		raws = append(raws, text)
		rows, perr := parseWiringRows(text)
		if perr != nil {
			// 原始输出留着，方便人工看
			_ = writeNannyResult(resolvedFull, nannyResultFile{Model: model, DurationMs: int(time.Since(started).Milliseconds()), Raw: raws})
			return WiringReply{}, fmt.Errorf("模型没按格式返回（原始输出已存 result.json）：%w", perr)
		}
		for _, r := range rows {
			if _, ok := indexIn(batch, r.Index); !ok {
				continue
			}
			r.Param = strings.TrimSpace(r.Param)
			if !known[r.Param] {
				continue
			}
			if r.Confidence < 0 {
				r.Confidence = 0
			}
			if r.Confidence > 1 {
				r.Confidence = 1
			}
			merged[r.Index] = r
		}
	}

	out := make([]WiringRow, 0, len(merged))
	for _, r := range merged {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Index < out[j].Index })
	payload, err := json.Marshal(map[string]any{"schema": 1, "rows": out})
	if err != nil {
		return WiringReply{}, err
	}
	reply := WiringReply{Text: string(payload), Model: model, DurationMs: int(time.Since(started).Milliseconds())}
	_ = writeNannyResult(resolvedFull, nannyResultFile{Model: model, DurationMs: reply.DurationMs, Raw: raws, Rows: out})
	return reply, nil
}

func indexIn(batch []nannyDof, index int) (nannyDof, bool) {
	for _, d := range batch {
		if d.Index == index {
			return d, true
		}
	}
	return nannyDof{}, false
}

// nannyBatchPrompt 组一批的文字 + 图片（顺序与文字里的序号一致）。
func nannyBatchPrompt(dir string, batch []nannyDof, batchNo, batchTotal int) (string, [][]byte, error) {
	var b strings.Builder
	fmt.Fprintf(&b, "本批共 %d 行（第 %d/%d 批）。图的顺序与下面序号一致；每张图左边是量程低点、右边是量程高点。\n", len(batch), batchNo+1, batchTotal)
	images := make([][]byte, 0, len(batch))
	for i, d := range batch {
		fmt.Fprintf(&b, "%d) index=%d %s candidate=%q range=%g..%g 左=%g 右=%g\n",
			i+1, d.Index, d.CN, d.Candidate, d.Range[0], d.Range[1], d.Low, d.High)
		rel, err := probeRelPath(d.Pair)
		if err != nil {
			return "", nil, err
		}
		img, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(rel)))
		if err != nil {
			return "", nil, fmt.Errorf("读不到对照图 %s", rel)
		}
		if len(img) == 0 || len(img) > nannyMaxImagePx {
			return "", nil, fmt.Errorf("对照图 %s 大小不对", rel)
		}
		images = append(images, img)
	}
	return b.String(), images, nil
}

// parseWiringRows 从模型输出里抠出 {"rows":[...]}（容忍 ```json 包裹与前后废话）。
func parseWiringRows(text string) ([]WiringRow, error) {
	clean := strings.TrimSpace(text)
	// 先按原样取第一个 { 到最后一个 }；有的模型会只闭合围栏不开启（``` 在结尾），
	// 先剥围栏会把整段内容当废话切掉。
	if rows, err := unmarshalWiringRows(clean); err == nil {
		return rows, nil
	}
	if i := strings.Index(clean, "```"); i >= 0 {
		body := clean[i+3:]
		body = strings.TrimPrefix(body, "json")
		if j := strings.Index(body, "```"); j >= 0 {
			body = body[:j]
		}
		if rows, err := unmarshalWiringRows(strings.TrimSpace(body)); err == nil {
			return rows, nil
		}
	}
	return nil, errors.New("找不到 JSON 对象")
}

func unmarshalWiringRows(clean string) ([]WiringRow, error) {
	start := strings.Index(clean, "{")
	end := strings.LastIndex(clean, "}")
	if start < 0 || end <= start {
		return nil, errors.New("找不到 JSON 对象")
	}
	var parsed struct {
		Rows []WiringRow `json:"rows"`
	}
	if err := json.Unmarshal([]byte(clean[start:end+1]), &parsed); err != nil {
		return nil, err
	}
	if len(parsed.Rows) == 0 {
		return nil, errors.New("rows 是空的")
	}
	for i := range parsed.Rows {
		parsed.Rows[i].Evidence = strings.TrimSpace(parsed.Rows[i].Evidence)
		parsed.Rows[i].Doubt = strings.TrimSpace(parsed.Rows[i].Doubt)
	}
	return parsed.Rows, nil
}

func writeNannyResult(dir string, res nannyResultFile) error {
	data, err := json.MarshalIndent(res, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "result.json"), append(data, '\n'), 0o644)
}

// nannyVisionError 把底层模型错误翻译成给人看的一句话。
func nannyVisionError(err error) error {
	var me *modelError
	if errors.As(err, &me) {
		switch {
		case me.Code == genCodeTimeout:
			return errors.New("模型超时了 —— 稍后再试，或换一个快一点的视觉模型")
		case me.Status == 401 || me.Status == 403:
			return errors.New("模型鉴权失败 —— 检查设置里的 API Key")
		case me.Status == 400 && looksLikeVisionUnsupported(me.Snippet):
			return errors.New("当前模型不支持看图 —— 换一个视觉模型，或用人工接线")
		case me.Status == 400 || me.Status == 404:
			return fmt.Errorf("模型拒绝了请求（%d）：%s", me.Status, truncateRunes(me.Snippet, 120))
		}
		return fmt.Errorf("模型调用失败：%s", truncateRunes(me.Snippet, 160))
	}
	return err
}

func looksLikeVisionUnsupported(snippet string) bool {
	s := strings.ToLower(snippet)
	for _, k := range []string{"image", "vision", "multimodal", "content type", "unsupported"} {
		if strings.Contains(s, k) {
			return true
		}
	}
	return false
}

// callChatCompletionVision 与 callChatCompletion 同一套 HTTP 管道，只是 content 用数组塞图。
func callChatCompletionVision(ctx context.Context, cfg KernelConfig, model, system, user string, images [][]byte) (string, error) {
	parts := []map[string]any{{"type": "text", "text": user}}
	for _, img := range images {
		mime := "image/jpeg"
		if len(img) >= 8 && string(img[:8]) == "\x89PNG\r\n\x1a\n" {
			mime = "image/png"
		}
		url := "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(img)
		parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]any{"url": url}})
	}
	msgs := []map[string]any{}
	if strings.TrimSpace(system) != "" {
		msgs = append(msgs, map[string]any{"role": "system", "content": system})
	}
	msgs = append(msgs, map[string]any{"role": "user", "content": parts})
	// DeepSeek V4 系列默认会先跑思维链，6 张图的判断会被思维链吃满 max_tokens 导致正文为空；
	// 这个任务只是「看两帧位移方向」，关掉思维链又快又够用。
	payload := map[string]any{"model": model, "messages": msgs, "stream": false, "max_tokens": 2000, "thinking": map[string]any{"type": "disabled"}}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	url := base + "/chat/completions"
	if strings.HasSuffix(base, "/chat/completions") {
		url = base
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	client := &http.Client{Timeout: nannyVisionLimit}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", &modelError{Code: classifyStatus(resp.StatusCode), Status: resp.StatusCode, Snippet: truncateRunes(string(raw), 300)}
	}
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", fmt.Errorf("返回的不是 JSON：%s", truncateRunes(string(raw), 160))
	}
	if len(parsed.Choices) == 0 {
		return "", errors.New("模型没有返回内容")
	}
	content := strings.TrimSpace(parsed.Choices[0].Message.Content)
	if content == "" {
		return "", errors.New("模型返回空内容")
	}
	return content, nil
}
