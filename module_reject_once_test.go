package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// P6 硬化 H2：一次拒绝只 +1。网关有多个拒绝分支，每个分支都必须
// 恰好记一次 rejected，且原因按分支拆得开。

func postModuleEvent(st *Store, body string) int {
	req := httptest.NewRequest(http.MethodPost, "/v1/modules/event", bytes.NewReader([]byte(body)))
	req.Header.Set(moduleGatewayHeader, ModuleToken())
	req.Header.Set(moduleHeader, "evt")
	rec := httptest.NewRecorder()
	st.handleModuleEvent(rec, req)
	return rec.Code
}

func TestRejectCountedOncePerBranch(t *testing.T) {
	const okBody = `{"instance":"msg:g1","actor":"user","text":"一条事件"}`
	cases := []struct {
		name       string
		body       string
		setup      func(t *testing.T, st *Store)
		wantCode   int
		wantReason string
	}{
		{
			name: "坏 JSON", body: `{`, wantCode: http.StatusBadRequest,
			wantReason: "请求体不是 JSON",
		},
		{
			name: "空文本", body: `{"instance":"msg:g1","text":"  "}`, wantCode: http.StatusBadRequest,
			wantReason: "text 不能为空",
		},
		{
			name: "权限关", body: okBody, wantCode: http.StatusForbidden,
			wantReason: "进入上下文",
			setup: func(t *testing.T, st *Store) {
				if err := st.SetFunctionPermission("evt", "msg:g1", "context", false); err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "actor 非法", body: `{"instance":"msg:g1","text":"hi","actor":"bot"}`,
			wantCode: http.StatusBadRequest, wantReason: "actor 非法",
		},
		{
			name: "visibility 非法", body: `{"instance":"msg:g1","text":"hi","visibility":"public"}`,
			wantCode:   http.StatusBadRequest,
			wantReason: "visibility 非法",
		},
		{
			name: "限流", body: okBody, wantCode: http.StatusTooManyRequests,
			wantReason: "限流",
			setup: func(t *testing.T, st *Store) {
				win := st.eventRates.get(eventRateKey("evt", "msg:g1"))
				now := time.Now()
				for i := 0; i < eventLimitPerMin; i++ {
					if !win.allowAt(now, eventLimitPerMin) {
						t.Fatalf("第 %d 条就被限流了", i+1)
					}
				}
			},
		},
		{
			name: "内核 HTTP 500", body: okBody, wantCode: http.StatusBadGateway,
			wantReason: "内核 HTTP 500",
			setup: func(t *testing.T, st *Store) {
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					http.Error(w, "boom", http.StatusInternalServerError)
				}))
				t.Cleanup(srv.Close)
				st.SetKernelURL(srv.URL)
			},
		},
		{
			name: "内核不可达", body: okBody, wantCode: http.StatusBadGateway,
			wantReason: "内核不可用",
			setup: func(t *testing.T, st *Store) {
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
				url := srv.URL
				srv.Close()
				st.SetKernelURL(url)
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			st := &Store{Root: root}
			seedEventModule(t, st)
			// 默认给一个 ok 的假内核；拦截发生在内核之前的用例用不到它。
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"ok":true,"id":"evt-1"}`))
			}))
			t.Cleanup(srv.Close)
			st.SetKernelURL(srv.URL)
			if tc.setup != nil {
				tc.setup(t, st)
			}

			if code := postModuleEvent(st, tc.body); code != tc.wantCode {
				t.Fatalf("code=%d want %d", code, tc.wantCode)
			}
			v := st.metricsSnapshot("evt", "演示")
			if v.Events != 1 {
				t.Fatalf("一次请求应只记一次 event：%+v", v)
			}
			if v.Rejected != 1 {
				t.Fatalf("一次拒绝应只记一次 rejected：%+v", v)
			}
			if len(v.RejectByReason) != 1 {
				t.Fatalf("拒绝原因应恰好一条：%+v", v.RejectByReason)
			}
			found := false
			for reason, n := range v.RejectByReason {
				if n != 1 {
					t.Fatalf("原因计数应为 1：%q=%d", reason, n)
				}
				if strings.Contains(reason, tc.wantReason) {
					found = true
				}
			}
			if !found {
				t.Fatalf("原因里找不到 %q：%+v", tc.wantReason, v.RejectByReason)
			}
		})
	}
}

func TestAcceptedEventNotCountedAsReject(t *testing.T) {
	root := t.TempDir()
	st := &Store{Root: root}
	seedEventModule(t, st)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"id":"evt-9"}`))
	}))
	defer srv.Close()
	st.SetKernelURL(srv.URL)

	if code := postModuleEvent(st, `{"instance":"msg:g1","actor":"user","text":"正常"}`); code != http.StatusOK {
		t.Fatalf("code=%d", code)
	}
	v := st.metricsSnapshot("evt", "演示")
	if v.Events != 1 || v.Rejected != 0 || len(v.RejectByReason) != 0 {
		t.Fatalf("正常事件不该算拒绝：%+v", v)
	}
}
