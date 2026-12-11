package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
)

// P2 回调网关：PBAB 反过来找启动器时走的唯一入口。
// 只监听 127.0.0.1，每次启动随机 token；模组从环境变量拿到 URL 与 token。

const moduleHeader = "X-Bab-Module"

func (s *Store) gatewayToken() string { return ModuleToken() }

// ensureGateway 第一次调用时起一个 loopback HTTP 服务；重复调用返回同一地址。
func (s *Store) ensureGateway() (string, error) {
	s.mu.Lock()
	if s.gatewayURL != "" {
		url := s.gatewayURL
		s.mu.Unlock()
		return url, nil
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		s.mu.Unlock()
		return "", fmt.Errorf("起回调端口失败：%w", err)
	}
	url := "http://" + ln.Addr().String()
	s.gatewayURL = url
	s.mu.Unlock()

	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		if !s.gatewayAuth(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "app": "BetterAIbridge", "version": appVersion})
	})
	mux.HandleFunc("/v1/functions/register", func(w http.ResponseWriter, r *http.Request) {
		if !s.gatewayAuth(w, r) {
			return
		}
		var req struct {
			Kind  string `json:"kind"`
			Local string `json:"local"`
			Name  string `json:"name"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
			return
		}
		id := strings.TrimSpace(r.Header.Get(moduleHeader))
		if id == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
			return
		}
		inst, err := s.RegisterFunction(id, req.Kind, req.Local, req.Name)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, inst)
	})
	mux.HandleFunc("/v1/functions/unregister", func(w http.ResponseWriter, r *http.Request) {
		if !s.gatewayAuth(w, r) {
			return
		}
		var req struct {
			ID     string `json:"id"`
			Reason string `json:"reason"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
			return
		}
		id := strings.TrimSpace(r.Header.Get(moduleHeader))
		if err := s.UnregisterFunction(id, req.ID, req.Reason); err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error()})
		} else {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": req.ID})
		}
	})

	// P3：事件上行。校验绑定/启用/实例/权限后转给内核写 hub。
	mux.HandleFunc("/v1/modules/event", s.handleModuleEvent)

	srv := &http.Server{Handler: mux}
	go func() { _ = srv.Serve(ln) }()
	return url, nil
}

// gatewayAuth 校验 token：既认 X-Bab-Token，也认 Authorization: Bearer。
func (s *Store) gatewayAuth(w http.ResponseWriter, r *http.Request) bool {
	got := strings.TrimSpace(r.Header.Get(moduleGatewayHeader))
	if got == "" {
		auth := strings.TrimSpace(r.Header.Get("Authorization"))
		if strings.HasPrefix(strings.ToLower(auth), "bearer ") {
			got = strings.TrimSpace(auth[len("bearer "):])
		}
	}
	if got == "" || got != s.gatewayToken() {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token 不匹配"})
		return false
	}
	return true
}

// GatewayInfo 给面板显示“回调地址 / 端口”，不暴露 token。
type GatewayInfo struct {
	URL     string `json:"url"`
	Running bool   `json:"running"`
}

func (s *AppService) ModuleGateway() GatewayInfo {
	url, err := s.store.ensureGateway()
	if err != nil {
		return GatewayInfo{}
	}
	return GatewayInfo{URL: url, Running: true}
}
