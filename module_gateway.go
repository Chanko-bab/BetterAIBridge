package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
)

// P2 回调网关：PBAB 反过来找BAB时走的唯一入口。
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

	srv := &http.Server{Handler: s.gatewayMux()}
	go func() { _ = srv.Serve(ln) }()
	return url, nil
}

// gatewayMux 组装回调路由。抽出来是为了让压测直接挂 httptest，不必真监听端口。
func (s *Store) gatewayMux() *http.ServeMux {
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
			Kind         string           `json:"kind"`
			Local        string           `json:"local"`
			Name         string           `json:"name"`
			Description  string           `json:"description,omitempty"`
			AgentPrompt  string           `json:"agentPrompt,omitempty"`
			Endpoint     string           `json:"endpoint,omitempty"`
			Capabilities []string         `json:"capabilities,omitempty"`
			Aggregate    *AggregatePolicy `json:"aggregate,omitempty"`
			Objects      []ModuleObject   `json:"objects,omitempty"`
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
		decl := ModuleFunction{Key: req.Kind, Name: req.Name, Description: req.Description, AgentPrompt: req.AgentPrompt, Endpoint: req.Endpoint, Capabilities: req.Capabilities, Aggregate: req.Aggregate, Objects: req.Objects}
		inst, err := s.RegisterFunctionDynamic(id, decl, req.Local, req.Name, req.Objects)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, inst)
	})
	mux.HandleFunc("/v1/functions/objects", func(w http.ResponseWriter, r *http.Request) {
		if !s.gatewayAuth(w, r) {
			return
		}
		var req struct {
			Instance string         `json:"instance"`
			Add      []ModuleObject `json:"add,omitempty"`
			Update   []ModuleObject `json:"update,omitempty"`
			Remove   []string       `json:"remove,omitempty"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
			return
		}
		id := strings.TrimSpace(r.Header.Get(moduleHeader))
		if id == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
			return
		}
		inst, err := s.UpdateFunctionObjects(id, strings.TrimSpace(req.Instance), req.Add, req.Update, req.Remove)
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
	// 桥模型：来源快照、模组侧身份绑定、宿主身份资料。
	mux.HandleFunc("/v1/sources/sync", s.handleSourceSync)
	mux.HandleFunc("/v1/identities/sync", s.handleIdentitySync)
	mux.HandleFunc("/v1/modules/host-context", s.handleHostContext)

	// P3：事件上行。校验绑定/启用/实例/权限后转给内核写 hub。
	mux.HandleFunc("/v1/modules/event", s.handleModuleEvent)
	// W3：群聊成员/回合/发言。成员表与回执号由 BAB统一维护。
	mux.HandleFunc("/v1/modules/members", s.handleMembersList)
	mux.HandleFunc("/v1/modules/turn", s.handleMemberTurn)
	mux.HandleFunc("/v1/modules/respond", s.handleMemberRespond)
	mux.HandleFunc("/v1/modules/deliver", s.handleMemberDeliver)
	mux.HandleFunc("/v1/modules/inbox", s.handleMemberInbox)
	// 共处聊天：按“选中成员 ∩ 此时在线”取名单，并把回复转给成员自己的内核。
	mux.HandleFunc("/v1/modules/roster", s.handleModuleRoster)
	mux.HandleFunc("/v1/modules/agent-reply", s.handleModuleAgentReply)
	mux.HandleFunc("/v1/modules/room-round", s.handleModuleRoomRound)
	// G1：门调用入口。模组不直连门模组，统一走BAB。
	mux.HandleFunc("/v1/gates/", s.handleGateCall)
	return mux
}

// SetGateCaller 由面板在 agent 模式启动时注入门调用实现。
func (s *Store) SetGateCaller(fn func(caller, name string, args map[string]any) (map[string]any, error)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.gateFn = fn
}

func (s *Store) gateCaller() func(caller, name string, args map[string]any) (map[string]any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.gateFn
}

// handleGateCall 处理 POST /v1/gates/<name>：token + 模组身份 + {agent,args}。
func (s *Store) handleGateCall(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	name := strings.TrimSpace(strings.TrimPrefix(r.URL.Path, "/v1/gates/"))
	if name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少门名字"})
		return
	}
	var req struct {
		Agent string         `json:"agent"`
		Args  map[string]any `json:"args"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	fn := s.gateCaller()
	if fn == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "门服务还没就绪"})
		return
	}
	args := req.Args
	if args == nil {
		args = map[string]any{}
	}
	if req.Agent != "" {
		args["agent"] = req.Agent
	}
	res, err := fn(strings.TrimSpace(r.Header.Get(moduleHeader)), name, args)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, res)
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
