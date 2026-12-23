package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// 小脑（SmallBrain）只做一件事：把已经写下来的记忆压成一小段常驻提示词。
// 它不与大脑共享人格、聊天记录或情绪状态，输入只有记忆文件本身。
const (
	smallBrainSchema     = 1
	smallBrainFirstBytes = 450_000 // 记忆总量到 450k 才开始
	smallBrainStepBytes  = 200_000 // 之后每多 200k 再压一次
	smallBrainChunkRunes = 60_000  // 单次请求能塞下的正文上限（约 4 万 token）
	smallBrainDigestRune = 1500    // 摘要上限，和提示词第 5 层预算一致
)

const smallBrainSystem = `你是一个只做记忆整理的助手。
你不扮演任何角色，不写对话，不猜测气氛，不评价用户。
你收到的是一段时间里记下来的流水账，每行格式是 [日期][时间][项目][功能][人物]：正文。
请把它压成一段给同一个人以后翻看的摘要：
- 用第一人称「我」写，只写她当时确实知道的事；
- 保留人物、承诺、偏好、正在做的事、还没结束的事；琐碎寒暄可以丢；
- 不写数字评分、不写系统或提示词、不写「记忆库」「摘要」这类词；
- 按时间顺序，3–12 行，每行一句话，总数不超过 1500 字；
- 只输出摘要正文，不要标题、不要代码块、不要解释。`

const smallBrainChunkSystem = `你是一个只做记忆整理的助手。你不扮演任何角色，也不和用户对话。
下面是一段流水账的一个片段，请压成 3–6 行第一人称要点，只保留人物、承诺、偏好、正在做的事和没结束的事。
不要标题、不要解释，只输出要点正文。`

// smallBrainState 记进度和用量，落在 entity/state/smallbrain.json。
type smallBrainState struct {
	Schema           int            `json:"schema"`
	NextBytes        int64          `json:"nextBytes"`
	LastBytes        int64          `json:"lastBytes"`
	LastDigest       string         `json:"lastDigest,omitempty"`
	Model            string         `json:"model,omitempty"`
	At               string         `json:"at,omitempty"`
	Calls            int            `json:"calls"`
	PromptTokens     int            `json:"promptTokens"`
	CompletionTokens int            `json:"completionTokens"`
	TotalTokens      int            `json:"totalTokens"`
	CallsByDay       map[string]int `json:"callsByDay,omitempty"`
}

// SmallBrainResult 是一次整理的结果，供 CLI 和日志使用。
type SmallBrainResult struct {
	Skipped bool     `json:"skipped"`
	Reason  string   `json:"reason,omitempty"`
	Digest  string   `json:"digest,omitempty"`
	Path    string   `json:"path,omitempty"`
	Files   []string `json:"files,omitempty"`
	Chunks  int      `json:"chunks"`
	Model   string   `json:"model,omitempty"`
	Tokens  int      `json:"tokens"`
	Bytes   int64    `json:"bytes"`
}

// SmallBrain 是记忆摘要器。同一智能体同一时间只允许一个整理任务。
type SmallBrain struct {
	mu       sync.Mutex
	agentDir string
	mem      *MemStore
	running  bool
}

func NewSmallBrain(agentDir string) *SmallBrain {
	return &SmallBrain{agentDir: agentDir, mem: NewMemStore(agentDir)}
}

func (s *SmallBrain) statePath() string {
	return filepath.Join(s.agentDir, "entity", "state", "smallbrain.json")
}

func (s *SmallBrain) summaryDir() string {
	return filepath.Join(s.agentDir, "entity", "memory", "_summary")
}

func (s *SmallBrain) loadState() smallBrainState {
	var st smallBrainState
	if b, err := os.ReadFile(s.statePath()); err == nil {
		b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
		_ = json.Unmarshal(b, &st)
	}
	if st.Schema == 0 {
		st.Schema = smallBrainSchema
	}
	if st.NextBytes <= 0 {
		st.NextBytes = smallBrainFirstBytes
	}
	return st
}

func (s *SmallBrain) saveState(st smallBrainState) error {
	if err := os.MkdirAll(filepath.Dir(s.statePath()), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.statePath() + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.statePath())
}

// ShouldRun 只读判断是否需要整理：总量过线，且没有别的任务在跑。
func (s *SmallBrain) ShouldRun() (bool, int64) {
	st := s.loadState()
	total := s.mem.TotalBytes()
	return total >= st.NextBytes, total
}

// Run 做一次整理。它自己读文件、自己调模型、自己写摘要；
// 失败时不改 state，下一次还会重试同一条线。
func (s *SmallBrain) Run(ctx context.Context) (SmallBrainResult, error) {
	s.mu.Lock()
	if s.running {
		s.mu.Unlock()
		return SmallBrainResult{Skipped: true, Reason: "已经有一个整理任务在跑"}, nil
	}
	s.running = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.running = false
		s.mu.Unlock()
	}()

	st := s.loadState()
	total := s.mem.TotalBytes()
	if total < st.NextBytes {
		return SmallBrainResult{Skipped: true, Reason: "还没到下一次整理的容量", Bytes: total}, nil
	}

	files, text := s.collectSince(st.LastBytes, total)
	if strings.TrimSpace(text) == "" {
		return SmallBrainResult{Skipped: true, Reason: "没有可整理的原文", Files: files, Bytes: total}, nil
	}

	cfg := readKernelConfig(s.agentDir)
	model := strings.TrimSpace(cfg.SmallModel)
	if model == "" {
		model = cfg.Model
	}
	chunks := chunkText(text, smallBrainChunkRunes)
	var digest string
	var used smallUsage
	if len(chunks) == 1 {
		out, u, err := callSmallModel(ctx, cfg, model, smallBrainSystem, "以下是这段时间记下来的事：\n\n"+chunks[0])
		if err != nil {
			return SmallBrainResult{}, err
		}
		digest, used = out, u
	} else {
		parts := make([]string, 0, len(chunks))
		for i, c := range chunks {
			out, u, err := callSmallModel(ctx, cfg, model, smallBrainChunkSystem,
				fmt.Sprintf("第 %d/%d 段：\n\n%s", i+1, len(chunks), c))
			if err != nil {
				return SmallBrainResult{}, err
			}
			used.add(u)
			parts = append(parts, out)
		}
		out, u, err := callSmallModel(ctx, cfg, model, smallBrainSystem,
			"以下是同一个人这段时间的要点片段，请合并成一段完整的摘要：\n\n"+strings.Join(parts, "\n\n"))
		if err != nil {
			return SmallBrainResult{}, err
		}
		used.add(u)
		digest = out
	}
	digest = trimRunes(strings.TrimSpace(digest), smallBrainDigestRune)
	if digest == "" {
		return SmallBrainResult{}, errors.New("小脑返回了空摘要")
	}

	path, err := s.writeDigest(digest, time.Now())
	if err != nil {
		return SmallBrainResult{}, err
	}

	st.LastBytes = total
	st.NextBytes = total + smallBrainStepBytes
	st.LastDigest = filepath.Base(path)
	st.Model = model
	st.At = time.Now().Format(time.RFC3339)
	st.Calls++
	st.PromptTokens += used.Prompt
	st.CompletionTokens += used.Completion
	st.TotalTokens += used.Total
	if st.CallsByDay == nil {
		st.CallsByDay = map[string]int{}
	}
	st.CallsByDay[time.Now().Format("2006-01-02")]++
	if err := s.saveState(st); err != nil {
		return SmallBrainResult{}, err
	}
	return SmallBrainResult{
		Digest: digest,
		Path:   path,
		Files:  files,
		Chunks: len(chunks),
		Model:  model,
		Tokens: used.Total,
		Bytes:  total,
	}, nil
}

// collectSince 取最近的日文件：从新到旧整份累加，直到覆盖「上次整理之后新增的字节数」。
// 整份文件都进提示词，避免把一行记忆切成两半。
func (s *SmallBrain) collectSince(lastBytes, total int64) ([]string, string) {
	dir := filepath.Join(s.agentDir, "entity", "memory")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, ""
	}
	var days []string
	for _, e := range entries {
		if e.IsDir() || !isDayFileName(e.Name()) {
			continue
		}
		days = append(days, e.Name())
	}
	sort.Sort(sort.Reverse(sort.StringSlice(days)))
	need := total - lastBytes
	if need <= 0 {
		need = 1
	}
	var files []string
	var b strings.Builder
	var got int64
	for _, name := range days {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		files = append(files, name)
		got += int64(len(raw))
		b.Write(raw)
		b.WriteString("\n")
		if got >= need {
			break
		}
	}
	return files, b.String()
}

func (s *SmallBrain) writeDigest(digest string, now time.Time) (string, error) {
	if err := os.MkdirAll(s.summaryDir(), 0o755); err != nil {
		return "", err
	}
	base := now.Format("2006.01.02.1504")
	path := filepath.Join(s.summaryDir(), base+".md")
	for i := 2; ; i++ {
		if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
			break
		}
		path = filepath.Join(s.summaryDir(), fmt.Sprintf("%s-%d.md", base, i))
		if i > 50 {
			return "", errors.New("摘要文件名冲突太多")
		}
	}
	body := "# " + now.Format("2006-01-02 15:04") + " 小脑整理\n\n" + digest + "\n"
	// 摘要只新建、不覆盖任何已有文件；原文永远不动。
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return "", err
	}
	if _, err := f.WriteString(body); err != nil {
		f.Close()
		return "", err
	}
	return path, f.Close()
}

// chunkText 按行切块，尽量不切断一行。
func chunkText(text string, limit int) []string {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	if runeLen(text) <= limit {
		return []string{text}
	}
	var chunks []string
	var cur strings.Builder
	for _, line := range strings.Split(text, "\n") {
		if runeLen(cur.String())+runeLen(line)+1 > limit && cur.Len() > 0 {
			chunks = append(chunks, strings.TrimSpace(cur.String()))
			cur.Reset()
		}
		cur.WriteString(line)
		cur.WriteString("\n")
	}
	if s := strings.TrimSpace(cur.String()); s != "" {
		chunks = append(chunks, s)
	}
	return chunks
}

// smallUsage 是 provide 返回的用量，用来记 smallbrain.json 的账。
type smallUsage struct {
	Prompt     int
	Completion int
	Total      int
}

func (u *smallUsage) add(o smallUsage) {
	u.Prompt += o.Prompt
	u.Completion += o.Completion
	u.Total += o.Total
}

// callSmallModel 是独立的一条 HTTP 通路：不带人格、不带聊天历史，只发一次请求。
func callSmallModel(ctx context.Context, cfg KernelConfig, model, system, user string) (string, smallUsage, error) {
	var zero smallUsage
	if strings.TrimSpace(cfg.APIKey) == "" {
		return "", zero, errors.New("还没有填 API Key")
	}
	payload := map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": system},
			{"role": "user", "content": user},
		},
		"stream":      false,
		"temperature": 0.2,
		"max_tokens":  900,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", zero, err
	}
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	url := base + "/chat/completions"
	if strings.HasSuffix(base, "/chat/completions") {
		url = base
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", zero, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	client := &http.Client{Timeout: 180 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", zero, fmt.Errorf("调用小脑失败: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// 小模型请求同样回报鉴权结果（只有 401/403 落状态）；返回的错误文案不变。
		cfg.keyObs.failed(&modelError{Code: classifyStatus(resp.StatusCode), Status: resp.StatusCode, Snippet: truncateRunes(string(raw), 200)})
		return "", zero, fmt.Errorf("小脑返回 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	cfg.keyObs.ok()
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		Usage struct {
			PromptTokens     int `json:"prompt_tokens"`
			CompletionTokens int `json:"completion_tokens"`
			TotalTokens      int `json:"total_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", zero, fmt.Errorf("小脑响应格式不对: %w", err)
	}
	if len(parsed.Choices) == 0 || strings.TrimSpace(parsed.Choices[0].Message.Content) == "" {
		return "", zero, errors.New("小脑返回了空回复")
	}
	u := smallUsage{Prompt: parsed.Usage.PromptTokens, Completion: parsed.Usage.CompletionTokens, Total: parsed.Usage.TotalTokens}
	return strings.TrimSpace(parsed.Choices[0].Message.Content), u, nil
}

func isDayFileName(name string) bool {
	if len(name) != len("2006.01.02.txt") {
		return false
	}
	_, err := time.Parse("2006.01.02.txt", name)
	return err == nil
}
