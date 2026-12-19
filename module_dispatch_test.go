package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// seedDispatchPack 落一个带 framework 与 msg 功能的包，并按类写绑定。
func seedDispatchPack(t *testing.T, st *Store, id, class, agent string, members []string) FunctionInstance {
	t.Helper()
	dir := t.TempDir()
	manifest := `{
  "app": "` + appVersion + `", "id": "` + id + `", "name": "演示 PBAB", "version": "0.2.0",
  "description": "P4 投递演示", "author": {"name": "开发者"},
  "framework": {"type": "` + class + `"},
  "registration": "auto",
  "functions": [
    {"key": "msg", "name": "发消息", "description": "往会话里发一条", "capabilities": ["replyable"]}
  ],
  "page": [{"slot": "functions"}]
}`
	if err := os.WriteFile(filepath.Join(dir, "module.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InstallModuleWith(dir, false, agent, members); err != nil {
		t.Fatal(err)
	}
	inst, err := st.RegisterFunction(id, "msg", "g1", "演示群")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleEnabled(id, true, agent); err != nil {
		t.Fatal(err)
	}
	bindings := st.loadBindings()
	b := bindings[id]
	if b.Permissions == nil {
		b.Permissions = map[string]FunctionPermission{}
	}
	b.Permissions[inst.ID] = FunctionPermission{Context: true}
	bindings[id] = b
	if err := st.saveBindings(bindings); err != nil {
		t.Fatal(err)
	}
	return inst
}

// kernelSink 记录内核收到的 payload。
type kernelSink struct {
	mu       sync.Mutex
	payloads []map[string]any
}

func (k *kernelSink) server(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var p map[string]any
		_ = json.NewDecoder(r.Body).Decode(&p)
		k.mu.Lock()
		k.payloads = append(k.payloads, p)
		k.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"id":"hub-1"}`))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func (k *kernelSink) count() int {
	k.mu.Lock()
	defer k.mu.Unlock()
	return len(k.payloads)
}

func postEvent(t *testing.T, st *Store, moduleID string, body map[string]any) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/event", bytes.NewReader(raw))
	req.Header.Set(moduleGatewayHeader, ModuleToken())
	req.Header.Set(moduleHeader, moduleID)
	rec := httptest.NewRecorder()
	st.handleModuleEvent(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestPlanEventRecipients(t *testing.T) {
	bound := ModuleManifest{ID: "b", Framework: &ModuleFramework{Type: string(ClassBound)}}
	common := ModuleManifest{ID: "c", Framework: &ModuleFramework{Type: string(ClassSharedCommon)}}
	coexist := ModuleManifest{ID: "x", Framework: &ModuleFramework{Type: string(ClassSharedCoexist)}}
	unbound := ModuleManifest{ID: "u", Framework: &ModuleFramework{Type: string(ClassUnbound)}}

	st := &Store{Root: t.TempDir()}
	cases := []struct {
		name    string
		m       ModuleManifest
		b       ModuleBinding
		member  string
		want    []string
		wantErr string
	}{
		{"绑定无主人", bound, ModuleBinding{}, "", nil, "绑定"},
		{"绑定主人", bound, ModuleBinding{Agent: "a"}, "", []string{"a"}, ""},
		{"共用唯一成员缺省", common, ModuleBinding{Members: []string{"a"}}, "", []string{"a"}, ""},
		{"共用没点名", common, ModuleBinding{Members: []string{"a", "b"}}, "", nil, "member"},
		{"共用点名不在名单", common, ModuleBinding{Members: []string{"a"}}, "z", nil, "不在成员名单"},
		{"共处取在场", coexist, ModuleBinding{Members: []string{"a", "b"}}, "", []string{"a", "b"}, ""},
		{"非绑定拒写 hub", unbound, ModuleBinding{Enabled: true}, "", nil, "非绑定类"},
	}
	for _, c := range cases {
		plan, err := st.planEventRecipients(c.m, c.b, c.member)
		if c.wantErr != "" {
			if err == nil || !strings.Contains(err.Error(), c.wantErr) {
				t.Fatalf("%s：应报 %q，得到 %v", c.name, c.wantErr, err)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s：不应报错：%v", c.name, err)
		}
		if strings.Join(plan.Recipients, ",") != strings.Join(c.want, ",") {
			t.Fatalf("%s：收件人 %v，想要 %v", c.name, plan.Recipients, c.want)
		}
	}
}

func TestUnboundEventRejected(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	sink := &kernelSink{}
	srv := sink.server(t)
	st.SetKernelURL(srv.URL)
	st.SetKernelAgent("a")
	seedDispatchPack(t, st, "p4-unbound", "unbound", "", nil)

	code, out := postEvent(t, st, "p4-unbound", map[string]any{
		"instance": "msg:g1", "actor": "user", "text": "谁在吗",
	})
	if code != http.StatusForbidden {
		t.Fatalf("非绑定类应 403，得到 %d %v", code, out)
	}
	if sink.count() != 0 {
		t.Fatal("非绑定类不该写 hub")
	}
}

func TestCoexistFanOutQueuesOfflineRefs(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	b, _ := st.Create("阿渺")
	sink := &kernelSink{}
	srv := sink.server(t)
	st.SetKernelURL(srv.URL)
	st.SetKernelAgent(a.Slug)
	seedDispatchPack(t, st, "p4-coexist", "shared-coexist", "", []string{a.Slug, b.Slug})

	code, out := postEvent(t, st, "p4-coexist", map[string]any{
		"instance": "msg:g1", "actor": "user", "text": "今晚有空吗", "object": "我",
	})
	if code != http.StatusOK || out["ok"] != true {
		t.Fatalf("应投递成功：%d %v", code, out)
	}
	if sink.count() != 1 {
		t.Fatalf("内核应收到 1 次，得到 %d", sink.count())
	}
	if got := strings.Join(anyStrings(out["delivered"]), ","); got != a.Slug {
		t.Fatalf("delivered=%q，想要 %q", got, a.Slug)
	}
	if got := strings.Join(anyStrings(out["queued"]), ","); got != b.Slug {
		t.Fatalf("queued=%q，想要 %q", got, b.Slug)
	}
	inbox := filepath.Join(st.AgentDir(b.Slug), "entity", "modules", "inbox.jsonl")
	raw, err := os.ReadFile(inbox)
	if err != nil {
		t.Fatalf("离线成员应有收件箱：%v", err)
	}
	if strings.Count(string(raw), "\n") != 1 {
		t.Fatalf("收件箱应 1 行：%s", raw)
	}
	if strings.Contains(string(raw), "今晚有空吗") {
		t.Fatal("收件箱只存引用，不复制正文")
	}
	body, err := os.ReadFile(filepath.Join(st.ModuleDir("p4-coexist"), "data", "events.jsonl"))
	if err != nil || !strings.Contains(string(body), "今晚有空吗") {
		t.Fatalf("事件正文应落模组：%v %s", err, body)
	}
}

func TestCommonRoutesToNamedMember(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	b, _ := st.Create("阿渺")
	sink := &kernelSink{}
	srv := sink.server(t)
	st.SetKernelURL(srv.URL)
	st.SetKernelAgent(a.Slug)
	seedDispatchPack(t, st, "p4-common", "shared-common", "", []string{a.Slug, b.Slug})

	code, out := postEvent(t, st, "p4-common", map[string]any{
		"instance": "msg:g1", "actor": "user", "text": "算阿渺的", "member": b.Slug,
	})
	if code != http.StatusOK {
		t.Fatalf("应收下：%d %v", code, out)
	}
	if sink.count() != 0 {
		t.Fatal("点名别人时不该写本机 hub")
	}
	if got := strings.Join(anyStrings(out["queued"]), ","); got != b.Slug {
		t.Fatalf("queued=%q，想要 %q", got, b.Slug)
	}
	code, _ = postEvent(t, st, "p4-common", map[string]any{
		"instance": "msg:g1", "text": "算谁的", "member": "nope",
	})
	if code != http.StatusBadRequest {
		t.Fatalf("点名不在名单应 400，得到 %d", code)
	}
}

func TestEventIDDedup(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := st.Create("小兰")
	sink := &kernelSink{}
	srv := sink.server(t)
	st.SetKernelURL(srv.URL)
	st.SetKernelAgent(a.Slug)
	seedDispatchPack(t, st, "p4-dedup", "bound", a.Slug, nil)

	body := map[string]any{"instance": "msg:g1", "actor": "user", "text": "重试一次", "eventId": "e-1"}
	code, _ := postEvent(t, st, "p4-dedup", body)
	if code != http.StatusOK {
		t.Fatalf("第一次应成功：%d", code)
	}
	code, out := postEvent(t, st, "p4-dedup", body)
	if code != http.StatusOK || out["duplicate"] != true {
		t.Fatalf("第二次应判重：%d %v", code, out)
	}
	if sink.count() != 1 {
		t.Fatalf("重试不该再写 hub：%d", sink.count())
	}
}

func anyStrings(v any) []string {
	if s, ok := v.([]string); ok {
		return s
	}
	raw, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, x := range raw {
		out = append(out, strings.TrimSpace(x.(string)))
	}
	return out
}
