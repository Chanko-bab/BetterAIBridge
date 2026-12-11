package main

import (
	"bytes"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// fakeModule 起一个只实现 P2 动词的假 PBAB，并把端口登记进 Store。
func fakeModule(t *testing.T, st *Store, id string, token string) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	auth := func(w http.ResponseWriter, r *http.Request) bool {
		if r.Header.Get(moduleGatewayHeader) != token {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"bad token"}`))
			return false
		}
		return true
	}
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		if !auth(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	mux.HandleFunc("/v1/detail", func(w http.ResponseWriter, r *http.Request) {
		if !auth(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"rows": []any{map[string]any{"group": "测试群", "count": 3}}})
	})
	mux.HandleFunc("/v1/run", func(w http.ResponseWriter, r *http.Request) {
		if !auth(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sent": 1})
	})
	mux.HandleFunc("/v1/append", func(w http.ResponseWriter, r *http.Request) {
		if !auth(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	port := srv.Listener.Addr().(*net.TCPAddr).Port
	st.ports.set(id, port)
	return srv
}

func TestModuleCallAndTest(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	writeFunctionModule(t, st.modulesRoot(), "demo", "")
	token := ModuleToken()
	fakeModule(t, st, "demo", token)
	svc := &AppService{store: st}

	res, err := svc.ModuleCall("demo", "health", nil)
	if err != nil || !res.OK {
		t.Fatalf("health = %+v err=%v", res, err)
	}
	res, err = svc.ModuleCall("demo", "detail", map[string]any{"view": "summary"})
	if err != nil || !res.OK {
		t.Fatalf("detail = %+v err=%v", res, err)
	}
	if rows, ok := res.Result["rows"].([]any); !ok || len(rows) != 1 {
		t.Fatalf("detail 结果不对：%v", res.Result)
	}
	steps, err := svc.ModuleTest("demo")
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 3 || !steps[0].OK || !steps[1].OK || !steps[2].OK {
		t.Fatalf("ModuleTest = %+v", steps)
	}
}

func TestModuleCallErrors(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	writeFunctionModule(t, st.modulesRoot(), "demo", "")
	svc := &AppService{store: st}
	// 没有端口：明确提示，而不是空指针。
	res, err := svc.ModuleCall("demo", "health", nil)
	if err != nil {
		t.Fatalf("ModuleCall 不该返回 error：%v", err)
	}
	if res.OK || !strings.Contains(res.Error, "port") {
		t.Fatalf("未运行时应报端口缺失：%+v", res)
	}
	// 占一个没人监听的端口：连接失败要有人话。
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	st.ports.set("demo", port)
	res, _ = svc.ModuleCall("demo", "health", nil)
	if res.OK || !strings.Contains(res.Error, "连不上") {
		t.Fatalf("连接失败提示不对：%+v", res)
	}
}

func TestGatewayRegisterAndAuth(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	writeFunctionModule(t, st.modulesRoot(), "demo", "approval")
	url, err := st.ensureGateway()
	if err != nil {
		t.Fatal(err)
	}
	post := func(path, token string, body map[string]any, moduleID string) (int, map[string]any) {
		raw, _ := json.Marshal(body)
		req, _ := http.NewRequest(http.MethodPost, url+path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set(moduleGatewayHeader, token)
		}
		if moduleID != "" {
			req.Header.Set(moduleHeader, moduleID)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}
	// 没 token：401。
	if code, _ := post("/v1/functions/register", "", map[string]any{"kind": "msg", "local": "qq-1"}, "demo"); code != http.StatusUnauthorized {
		t.Fatalf("缺 token 应 401，得到 %d", code)
	}
	// 有 token：进待审批。
	code, out := post("/v1/functions/register", ModuleToken(), map[string]any{"kind": "msg", "local": "qq-1", "name": "群 1"}, "demo")
	if code != http.StatusOK {
		t.Fatalf("注册应 200，得到 %d %v", code, out)
	}
	list, err := (&AppService{store: st}).ModuleFunctions("demo")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Instances) != 1 || list.Instances[0].Status != FunctionPending {
		t.Fatalf("注册后应为待审批：%+v", list)
	}
	// 注销。
	code, _ = post("/v1/functions/unregister", ModuleToken(), map[string]any{"id": "msg:qq-1"}, "demo")
	if code != http.StatusOK {
		t.Fatalf("注销应 200，得到 %d", code)
	}
}
