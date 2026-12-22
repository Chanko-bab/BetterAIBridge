package main

import (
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

// replyKernel 假内核：/v1/modules/reply 回一句，并记下请求体。
func replyKernel(t *testing.T) (*httptest.Server, func() []map[string]any) {
	t.Helper()
	var mu sync.Mutex
	var bodies []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/modules/event" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"id":"hub-e1","memory":false,"emotion":false}`))
			return
		}
		if r.URL.Path != "/v1/modules/reply" {
			http.NotFound(w, r)
			return
		}
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		mu.Lock()
		bodies = append(bodies, b)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"reply":"收到","id":"hub-r1","refs":1}`))
	}))
	t.Cleanup(srv.Close)
	return srv, func() []map[string]any {
		mu.Lock()
		defer mu.Unlock()
		return append([]map[string]any(nil), bodies...)
	}
}

func TestReplyToValidation(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	st.SetKernelAgent(a.Slug)
	seedDispatchPack(t, st, "rt-bad", "bound", a.Slug, nil)

	code, _ := postEvent(t, st, "rt-bad", map[string]any{
		"instance": "msg:g1", "text": "你好", "replyTo": "bogus",
	})
	if code != http.StatusBadRequest {
		t.Fatalf("非法 replyTo 应 400，得到 %d", code)
	}
}

func TestReplyToHostSkipsModuleForward(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	srv, bodies := replyKernel(t)
	st.SetKernelURL(srv.URL)
	st.SetKernelAgent(a.Slug)
	seedDispatchPack(t, st, "rt-host", "bound", a.Slug, nil)

	code, out := postEvent(t, st, "rt-host", map[string]any{
		"instance": "msg:g1", "text": "在吗", "replyTo": "host", "importance": 5,
	})
	if code != http.StatusOK {
		t.Fatalf("应收下：%d %v", code, out)
	}
	deadline := time.Now().Add(3 * time.Second)
	for len(bodies()) == 0 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if len(bodies()) != 1 {
		t.Fatalf("内核应收到一次回复请求，得到 %d", len(bodies()))
	}
	// host 模式不回传模组：日志里不应出现「回传模组失败」。
	raw, _ := os.ReadFile(filepath.Join(st.moduleLogDir("rt-host"), "module_rpc.log"))
	if strings.Contains(string(raw), "回传模组失败") {
		t.Fatalf("host 模式不该回传模组：%s", raw)
	}
	if !strings.Contains(string(raw), "reply host") {
		t.Fatalf("日志应记 reply host：%s", raw)
	}
}

func TestAggregateBucketPerMember(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	b, _ := st.Create("阿渺")
	srv, bodies := replyKernel(t)
	st.SetKernelURL(srv.URL)
	st.SetKernelAgent(a.Slug)
	seedDispatchPack(t, st, "rt-mem", "shared-coexist", "", []string{a.Slug, b.Slug})

	st.enqueueModuleEvent("rt-mem", "演示 PBAB", "msg", "msg:g1", "h1", ActorUser, "给阿渺的话", "", 5, b.Slug, "module", "演示群", "")
	st.enqueueModuleEvent("rt-mem", "演示 PBAB", "msg", "msg:g1", "h2", ActorUser, "给小兰的话", "", 5, a.Slug, "module", "演示群", "")

	deadline := time.Now().Add(3 * time.Second)
	for len(bodies()) < 2 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	got := bodies()
	if len(got) != 2 {
		t.Fatalf("两个成员应各成一桶（2 次内核调用），得到 %d", len(got))
	}
	seen := map[string]bool{}
	for _, body := range got {
		m, _ := body["member"].(string)
		seen[m] = true
	}
	if !seen[a.Slug] || !seen[b.Slug] {
		t.Fatalf("两次调用应分别带 member：%v", seen)
	}
}
