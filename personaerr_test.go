package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClassifyStatus(t *testing.T) {
	cases := []struct {
		status int
		want   string
	}{
		{401, genCodeInvalidKey},
		{403, genCodeInvalidKey},
		{402, genCodeQuota},
		{429, genCodeRate},
		{500, genCodeServer},
		{503, genCodeServer},
		{418, genCodeHTTP},
	}
	for _, c := range cases {
		if got := classifyStatus(c.status); got != c.want {
			t.Fatalf("classifyStatus(%d)=%q, want %q", c.status, got, c.want)
		}
	}
}

func TestClassifyModelErr(t *testing.T) {
	code, snippet := classifyModelErr(&modelError{Code: genCodeInvalidKey, Status: 401, Snippet: strings.Repeat("x", 400)})
	if code != genCodeInvalidKey {
		t.Fatalf("code=%q", code)
	}
	if len([]rune(snippet)) > 201 {
		t.Fatalf("snippet not truncated: %d runes", len([]rune(snippet)))
	}
	if code, _ := classifyModelErr(context.DeadlineExceeded); code != genCodeTimeout {
		t.Fatalf("deadline classified as %q", code)
	}
	if code, _ := classifyModelErr(errors.New("dial tcp: refused")); code != genCodeNetwork {
		t.Fatalf("network classified as %q", code)
	}
}

func TestPersonaErrorTextHasDetailBlock(t *testing.T) {
	pe := &personaError{Stage: "sections", Code: genCodeServer, Message: stageMessage("sections", genCodeServer), Snippet: "HTTP body"}
	msg := pe.Error()
	head, detail, ok := strings.Cut(msg, "\n---\n")
	if !ok {
		t.Fatalf("detail separator missing: %q", msg)
	}
	if !strings.Contains(head, "第 2 段没写成") || !strings.Contains(head, "5xx") {
		t.Fatalf("head=%q", head)
	}
	if detail != "HTTP body" {
		t.Fatalf("detail=%q", detail)
	}
}

func TestStageMessageAlwaysActionable(t *testing.T) {
	for _, stage := range []string{"voice", "sections", "assemble", "draft"} {
		for _, code := range []string{
			genCodeNetwork, genCodeTimeout, genCodeInvalidKey, genCodeQuota, genCodeRate,
			genCodeServer, genCodeHTTP, genCodeEmpty, genCodeShort, genCodeStructure, genCodeNoKey,
		} {
			msg := stageMessage(stage, code)
			if strings.TrimSpace(msg) == "" || !strings.Contains(msg, "：") {
				t.Fatalf("empty message for %s/%s", stage, code)
			}
		}
	}
}

func TestWritePersonaGenLogKeepsLastTen(t *testing.T) {
	dir := t.TempDir()
	for i := 0; i < 14; i++ {
		writePersonaGenLog(dir, personaLogRecord{
			At:      "2026-12-05 03:00:00",
			Stage:   "sections",
			Code:    genCodeEmpty,
			Model:   "deepseek-chat",
			BaseURL: "api.deepseek.com",
			Snippet: "片段",
		})
	}
	entries, err := os.ReadDir(filepath.Join(dir, "logs", "persona_gen"))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 10 {
		t.Fatalf("kept %d logs, want 10", len(entries))
	}
	raw, err := os.ReadFile(filepath.Join(dir, "logs", "persona_gen", entries[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "sk-") {
		t.Fatalf("log leaked an api key: %s", raw)
	}
}
