package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// seedMemory writes one day file with roughly n bytes of valid memory lines.
func seedMemory(t *testing.T, agentDir string, day string, n int) string {
	t.Helper()
	dir := filepath.Join(agentDir, "entity", "memory")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	line := "[" + strings.ReplaceAll(day, ".", "-") + "][10:00][BAB][对话][用户]：今天说了一件很长的事，我记下来了。\n"
	var b strings.Builder
	b.WriteString(day + "\n\n")
	for b.Len() < n {
		b.WriteString(line)
	}
	path := filepath.Join(dir, day+".txt")
	if err := os.WriteFile(path, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func writeLLM(t *testing.T, agentDir, baseURL, model, smallModel string) {
	t.Helper()
	dir := filepath.Join(agentDir, "entity", "config")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	cfg := map[string]string{"api_key": "test-key", "base_url": baseURL, "model": model}
	if smallModel != "" {
		cfg["small_model"] = smallModel
	}
	b, _ := json.Marshal(cfg)
	if err := os.WriteFile(filepath.Join(dir, "llm.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
}

type fakeModel struct {
	mu     sync.Mutex
	models []string
	bodies []string
	reply  string
	status int
	calls  int
}

func (f *fakeModel) handler(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Model    string `json:"model"`
		Messages []struct {
			Content string `json:"content"`
		} `json:"messages"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	f.mu.Lock()
	f.calls++
	f.models = append(f.models, req.Model)
	if len(req.Messages) > 0 {
		f.bodies = append(f.bodies, req.Messages[len(req.Messages)-1].Content)
	}
	status, reply := f.status, f.reply
	f.mu.Unlock()
	if status != 0 && status != 200 {
		http.Error(w, "boom", status)
		return
	}
	if reply == "" {
		reply = "我记得最近在忙一件事，还没做完。"
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"choices": []map[string]any{{"message": map[string]string{"content": reply}}},
		"usage":   map[string]int{"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120},
	})
}

func TestSmallBrainSkipsBelowThreshold(t *testing.T) {
	dir := t.TempDir()
	seedMemory(t, dir, "2026.11.19", 2000)
	sb := NewSmallBrain(dir)
	ok, total := sb.ShouldRun()
	if ok || total <= 0 {
		t.Fatalf("ShouldRun = %v (total %d), want false with a small memory", ok, total)
	}
	res, err := sb.Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !res.Skipped {
		t.Fatalf("Run should skip below threshold, got %+v", res)
	}
	if _, err := os.Stat(filepath.Join(dir, "entity", "state", "smallbrain.json")); err == nil {
		t.Fatal("skipped run must not write state")
	}
}

func TestSmallBrainRunsOnceAndRecordsState(t *testing.T) {
	dir := t.TempDir()
	seedMemory(t, dir, "2026.11.19", smallBrainFirstBytes+20_000)
	fake := &fakeModel{reply: "最近在整理记忆，也在等一件事的结果。"}
	srv := httptest.NewServer(http.HandlerFunc(fake.handler))
	defer srv.Close()
	writeLLM(t, dir, srv.URL, "main-x", "")

	sb := NewSmallBrain(dir)
	res, err := sb.Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Skipped || res.Path == "" || res.Tokens != 120*fake.calls {
		t.Fatalf("result = %+v (calls %d)", res, fake.calls)
	}
	if !strings.Contains(res.Digest, "整理记忆") {
		t.Fatalf("digest = %q", res.Digest)
	}
	raw, err := os.ReadFile(res.Path)
	if err != nil {
		t.Fatalf("digest file: %v", err)
	}
	if !strings.Contains(string(raw), "小脑整理") || !strings.Contains(string(raw), res.Digest) {
		t.Fatalf("digest file content = %q", string(raw))
	}
	if fake.models[0] != "main-x" {
		t.Fatalf("model = %q, want main-x (no small_model)", fake.models[0])
	}

	var st smallBrainState
	b, _ := os.ReadFile(filepath.Join(dir, "entity", "state", "smallbrain.json"))
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatalf("state: %v", err)
	}
	calls := fake.calls
	if st.Calls != 1 || st.TotalTokens != 120*calls || st.LastBytes == 0 {
		t.Fatalf("state = %+v (calls %d)", st, calls)
	}
	if st.NextBytes != st.LastBytes+smallBrainStepBytes {
		t.Fatalf("nextBytes = %d, want last+%d", st.NextBytes, smallBrainStepBytes)
	}
	if st.CallsByDay[time.Now().Format("2006-01-02")] != 1 {
		t.Fatalf("callsByDay = %v", st.CallsByDay)
	}

	again, err := sb.Run(context.Background())
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	if !again.Skipped {
		t.Fatalf("second run should skip until +200k, got %+v", again)
	}
	if fake.calls != calls {
		t.Fatalf("second run called the model %d extra times", fake.calls-calls)
	}
}

func TestSmallBrainUsesSmallModel(t *testing.T) {
	dir := t.TempDir()
	seedMemory(t, dir, "2026.11.19", smallBrainFirstBytes+1)
	fake := &fakeModel{}
	srv := httptest.NewServer(http.HandlerFunc(fake.handler))
	defer srv.Close()
	writeLLM(t, dir, srv.URL, "main-x", "small-x")

	if _, err := NewSmallBrain(dir).Run(context.Background()); err != nil {
		t.Fatalf("Run: %v", err)
	}
	if fake.models[0] != "small-x" {
		t.Fatalf("model = %q, want small-x", fake.models[0])
	}
}

func TestSmallBrainChunksLargeMemory(t *testing.T) {
	dir := t.TempDir()
	seedMemory(t, dir, "2026.11.19", 500_000)
	fake := &fakeModel{}
	srv := httptest.NewServer(http.HandlerFunc(fake.handler))
	defer srv.Close()
	writeLLM(t, dir, srv.URL, "main-x", "")

	res, err := NewSmallBrain(dir).Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if fake.calls < 3 {
		t.Fatalf("500k memory should be chunked, calls = %d", fake.calls)
	}
	if res.Chunks < 2 {
		t.Fatalf("chunks = %d, want >= 2", res.Chunks)
	}
	if runeLen(res.Digest) > smallBrainDigestRune {
		t.Fatalf("digest too long: %d", runeLen(res.Digest))
	}
}

func TestSmallBrainFailureKeepsStateAndMemory(t *testing.T) {
	dir := t.TempDir()
	memPath := seedMemory(t, dir, "2026.11.19", smallBrainFirstBytes+1)
	before, _ := os.ReadFile(memPath)
	fake := &fakeModel{status: 500}
	srv := httptest.NewServer(http.HandlerFunc(fake.handler))
	defer srv.Close()
	writeLLM(t, dir, srv.URL, "main-x", "")

	if _, err := NewSmallBrain(dir).Run(context.Background()); err == nil {
		t.Fatal("Run should fail on HTTP 500")
	}
	if _, err := os.Stat(filepath.Join(dir, "entity", "state", "smallbrain.json")); err == nil {
		t.Fatal("failed run must not advance state")
	}
	summary, _ := os.ReadDir(filepath.Join(dir, "entity", "memory", "_summary"))
	if len(summary) != 0 {
		t.Fatalf("failed run wrote %d summaries", len(summary))
	}
	after, _ := os.ReadFile(memPath)
	if string(before) != string(after) {
		t.Fatal("memory file was modified by a digest")
	}
}

func TestSmallBrainWithoutKeyFails(t *testing.T) {
	dir := t.TempDir()
	seedMemory(t, dir, "2026.11.19", smallBrainFirstBytes+1)
	_, err := NewSmallBrain(dir).Run(context.Background())
	if err == nil || !strings.Contains(err.Error(), "API Key") {
		t.Fatalf("err = %v, want API Key error", err)
	}
}

func TestSmallBrainDigestNeverOverwrites(t *testing.T) {
	dir := t.TempDir()
	seedMemory(t, dir, "2026.11.19", smallBrainFirstBytes+1)
	fake := &fakeModel{}
	srv := httptest.NewServer(http.HandlerFunc(fake.handler))
	defer srv.Close()
	writeLLM(t, dir, srv.URL, "main-x", "")

	sb := NewSmallBrain(dir)
	now := time.Now()
	p1, err := sb.writeDigest("第一份", now)
	if err != nil {
		t.Fatal(err)
	}
	p2, err := sb.writeDigest("第二份", now)
	if err != nil {
		t.Fatal(err)
	}
	if p1 == p2 {
		t.Fatal("second digest overwrote the first")
	}
	if _, err := os.Stat(p2); err != nil {
		t.Fatal("second digest missing")
	}
}

func TestChunkTextSplitsOnLines(t *testing.T) {
	line := strings.Repeat("字", 40) + "\n"
	text := strings.Repeat(line, 10) // 400 runes
	chunks := chunkText(text, 100)
	if len(chunks) < 4 {
		t.Fatalf("chunks = %d, want >= 4", len(chunks))
	}
	for _, c := range chunks {
		if runeLen(c) > 100 {
			t.Fatalf("chunk of %d runes exceeds 100", runeLen(c))
		}
	}
	if joined := strings.Join(chunks, ""); strings.Count(joined, "字") != 400 {
		t.Fatal("chunking lost text")
	}
}

func TestCollectSinceWholeFilesNewestFirst(t *testing.T) {
	dir := t.TempDir()
	seedMemory(t, dir, "2026.11.18", 1000)
	seedMemory(t, dir, "2026.11.19", 1000)
	sb := NewSmallBrain(dir)
	files, text := sb.collectSince(0, 2000)
	if len(files) != 2 || files[0] != "2026.11.19.txt" || files[1] != "2026.11.18.txt" {
		t.Fatalf("files = %v", files)
	}
	if !strings.Contains(text, "2026.11.19") || !strings.Contains(text, "2026.11.18") {
		t.Fatal("text should include both day files")
	}
}

func TestIsDayFileName(t *testing.T) {
	cases := map[string]bool{
		"2026.11.19.txt": true,
		"2026.11.19.md":  false,
		"226.11.19.txt":  false,
		"_summary.txt":   false,
		"2026-11-19.txt": false,
	}
	for name, want := range cases {
		if got := isDayFileName(name); got != want {
			t.Fatalf("isDayFileName(%q) = %v, want %v", name, got, want)
		}
	}
}
