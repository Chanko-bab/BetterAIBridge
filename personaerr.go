package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"time"
)

// personaLogSeq keeps log file names unique even when two failures land in the
// same clock tick (Windows time resolution is coarser than a nanosecond).
var personaLogSeq atomic.Int64

// persona_gen errors are split into a stage (which half of the two-pass
// generation failed) and a code (why). The UI shows one plain sentence plus an
// optional "查看详情" block with a short raw snippet, so a failure can be
// diagnosed without asking the user to read a wall of HTTP text.

const (
	genCodeNetwork    = "network"
	genCodeTimeout    = "timeout"
	genCodeInvalidKey = "invalid_key"
	genCodeQuota      = "quota"
	genCodeRate       = "rate"
	genCodeServer     = "server"
	genCodeHTTP       = "http_other"
	genCodeEmpty      = "empty"
	genCodeShort      = "short"
	genCodeStructure  = "structure"
	genCodeNoKey      = "no_key"
)

// modelError keeps the HTTP status and a bounded body snippet so callers can
// classify a failure. Error() still returns the same text older callers expect.
type modelError struct {
	Code    string
	Status  int
	Snippet string
	Err     error
}

func (e *modelError) Error() string {
	if e.Status > 0 {
		if e.Snippet != "" {
			return fmt.Sprintf("模型返回 HTTP %d: %s", e.Status, e.Snippet)
		}
		return fmt.Sprintf("模型返回 HTTP %d", e.Status)
	}
	if e.Err != nil {
		return "调用模型失败: " + e.Err.Error()
	}
	return "调用模型失败"
}

func (e *modelError) Unwrap() error { return e.Err }

// personaError is what CompilePersona reports. Error() is the user-facing
// sentence; the part after the separator is the optional detail block.
type personaError struct {
	Stage   string
	Code    string
	Message string
	Snippet string
}

func (e *personaError) Error() string {
	msg := e.Message
	if e.Snippet != "" {
		msg += "\n---\n" + e.Snippet
	}
	return msg
}

func truncateRunes(s string, n int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

func classifyStatus(status int) string {
	switch {
	case status == 401 || status == 403:
		return genCodeInvalidKey
	case status == 402:
		return genCodeQuota
	case status == 429:
		return genCodeRate
	case status >= 500:
		return genCodeServer
	default:
		return genCodeHTTP
	}
}

func classifyModelErr(err error) (code string, snippet string) {
	var me *modelError
	if errors.As(err, &me) {
		return me.Code, truncateRunes(me.Snippet, 200)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return genCodeTimeout, ""
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return genCodeTimeout, ""
	}
	if errors.Is(err, context.Canceled) {
		return genCodeTimeout, ""
	}
	return genCodeNetwork, truncateRunes(err.Error(), 200)
}

// stageMessage turns a stage+code into one sentence a person can act on.
func stageMessage(stage, code string) string {
	head := map[string]string{
		"voice":    "第 1 段没写成",
		"sections": "第 2 段没写成",
		"assemble": "四节没拼起来",
		"draft":    "信息不完整",
	}[stage]
	if head == "" {
		head = "生成没成功"
	}
	tail := map[string]string{
		genCodeNetwork:    "网络没连上，检查一下 Base URL。",
		genCodeTimeout:    "等太久了，接口没有回应。可以再试一次。",
		genCodeInvalidKey: "接口返回 401/403，Key 可能不对。",
		genCodeQuota:      "接口返回 402，额度用完了。",
		genCodeRate:       "接口返回 429，请求太密，等一会儿再试。",
		genCodeServer:     "接口返回 5xx，是服务端的问题。",
		genCodeHTTP:       "接口返回了意外的状态码。",
		genCodeEmpty:      "模型返回了空内容。可以再试一次。",
		genCodeShort:      "模型写得太短，凑不成四节。可以再试一次。",
		genCodeStructure:  "缺「我是谁」或「我的性格」。可以再试一次。",
		genCodeNoKey:      "还没填 API Key。",
	}[code]
	if tail == "" {
		tail = "原因不明，可以再试一次。"
	}
	return head + "：" + tail
}

// newStageError builds a personaError from any model-side failure.
func newStageError(stage string, err error) *personaError {
	code, snippet := classifyModelErr(err)
	return &personaError{Stage: stage, Code: code, Message: stageMessage(stage, code), Snippet: snippet}
}

// personaLogRecord is written only when generation fails. It never contains the
// API key, and only the host part of the base URL is kept.
type personaLogRecord struct {
	At      string `json:"at"`
	Stage   string `json:"stage"`
	Code    string `json:"code"`
	Model   string `json:"model"`
	BaseURL string `json:"base_host"`
	Status  int    `json:"status,omitempty"`
	Chars   int    `json:"chars,omitempty"`
	Snippet string `json:"snippet,omitempty"`
}

// writePersonaGenLog keeps the last 10 failure records under
// <data root>/logs/persona_gen/. Best effort: a logging failure must never
// replace the real error.
func writePersonaGenLog(root string, rec personaLogRecord) {
	if root == "" {
		return
	}
	dir := filepath.Join(root, "logs", "persona_gen")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	if rec.At == "" {
		rec.At = time.Now().Format("2006-01-02 15:04:05")
	}
	raw, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return
	}
	name := fmt.Sprintf("%s-%06d.json", time.Now().Format("20060102-150405.000000000"), personaLogSeq.Add(1))
	_ = os.WriteFile(filepath.Join(dir, name), raw, 0o644)
	prunePersonaGenLogs(dir, 10)
}

func prunePersonaGenLogs(dir string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") {
			names = append(names, e.Name())
		}
	}
	if len(names) <= keep {
		return
	}
	sort.Strings(names)
	for _, n := range names[:len(names)-keep] {
		_ = os.Remove(filepath.Join(dir, n))
	}
}
