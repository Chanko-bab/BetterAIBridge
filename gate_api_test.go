package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// gateStubModule 起一个假门模组：/health 200，/v1/gates/tts 返回固定 JSON。
func gateStubModule(t *testing.T) (*httptest.Server, string) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health":
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		case "/v1/gates/tts":
			if r.Header.Get(moduleHeader) == "" {
				http.Error(w, "missing module", http.StatusBadRequest)
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":     true,
				"from":   "stub",
				"agent":  body["agent"],
				"route2": "module",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	return srv, strings.TrimPrefix(srv.URL, "http://")
}

func seedGateModule(t *testing.T, st *Store, id, hostPort string) {
	t.Helper()
	writeFunctionModule(t, st.modulesRoot(), id, "auto")
	port := 0
	host, p, _ := strings.Cut(hostPort, ":")
	_ = host
	fmt.Sscanf(p, "%d", &port)
	st.ports.set(id, port)
	rec := moduleRunning{PID: os.Getpid(), Agent: "agent-x", Started: "2026-12-12T00:00:00+08:00", Port: port}
	raw, _ := json.Marshal(rec)
	if err := os.MkdirAll(filepath.Join(st.Root, "module_running"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(st.moduleRunningPath(id), raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestCallGateRoutesToGateModule(t *testing.T) {
	srv, hostPort := gateStubModule(t)
	defer srv.Close()
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	seedGateModule(t, st, "gate-x", hostPort)
	agent, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.Create("阿库")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.OccupyGate("tts", "gate-x", 1); err != nil {
		t.Fatal(err)
	}
	if err := st.SetGateAdopters("tts", []string{agent.Slug}); err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: agent.Slug}
	res, err := svc.CallGate("tts", map[string]any{"agent": agent.Slug, "text": "你好"})
	if err != nil {
		t.Fatalf("使用者应走门模组：%v", err)
	}
	if res["from"] != "stub" || res["route"] != "module" {
		t.Fatalf("没转发到门模组：%+v", res)
	}
	// 未采用的智能体仍走系统门（本机语音没开 → 具体报错，但不是 stub）。
	// 新智能体默认启用 Edge TTS；这里显式关掉当前 AppService 使用的语音，隔离网络并保留断言。
	voiceDir := st.AgentDir(agent.Slug)
	if err := os.MkdirAll(filepath.Join(voiceDir, "entity", "config"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := saveVoiceConfig(voiceDir, VoiceConfig{Enabled: false}); err != nil {
		t.Fatalf("save voice config: %v", err)
	}
	if _, err := svc.CallGate("tts", map[string]any{"agent": other.Slug, "text": "你好"}); err == nil {
		t.Fatal("未使用者不该走门模组")
	}
	// 占有人被停：使用者回落系统门（owner-down）。
	st.ReleaseGate("tts", "gate-x")
	_, err = svc.CallGate("tts", map[string]any{"agent": agent.Slug, "text": "你好"})
	if err == nil || strings.Contains(err.Error(), "stub") {
		t.Fatalf("占有人没了应回落系统门：%v", err)
	}
}

func TestCallGatePlaceholderMissing(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.Create("小枫")
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st, mode: "agent", slug: agent.Slug}
	_, err = svc.CallGate("tools.web", map[string]any{"agent": agent.Slug})
	if err == nil || !strings.Contains(err.Error(), "未开放") {
		t.Fatalf("占位门无占有人应明确失败：%v", err)
	}
}

func TestGatewayGateEndpoint(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	st.SetGateCaller(func(caller, name string, args map[string]any) (map[string]any, error) {
		if name != "tts" {
			return nil, fmt.Errorf("未知的门：%s", name)
		}
		return map[string]any{"ok": true, "agent": args["agent"], "text": args["text"]}, nil
	})
	srv := httptest.NewServer(st.gatewayMux())
	defer srv.Close()

	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/gates/tts", strings.NewReader(`{"agent":"agent-a","args":{"text":"你好"}}`))
	req.Header.Set(moduleHeader, "mod-a")
	req.Header.Set(moduleGatewayHeader, ModuleToken())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("HTTP %d：%s", resp.StatusCode, body)
	}
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if out["agent"] != "agent-a" || out["text"] != "你好" {
		t.Fatalf("透传字段不对：%+v", out)
	}

	// 没 token 的请求一律 401。
	bad, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/gates/tts", strings.NewReader(`{}`))
	bad.Header.Set(moduleHeader, "mod-a")
	resp2, err := http.DefaultClient.Do(bad)
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("无 token 应 401，实际 %d", resp2.StatusCode)
	}
}

func TestCallGateRequiresAgent(t *testing.T) {
	root := t.TempDir()
	st, err := openStore(root)
	if err != nil {
		t.Fatal(err)
	}
	svc := &AppService{store: st}
	_, err = svc.CallGate("tts", map[string]any{"text": "你好"})
	if err == nil || !strings.Contains(err.Error(), "agent") {
		t.Fatalf("缺 agent 应拒绝：%v", err)
	}
}
