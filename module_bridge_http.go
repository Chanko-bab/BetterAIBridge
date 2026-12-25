package main

import (
	"encoding/json"
	"net/http"
	"strings"
)

// moduleHeaderID 取已通过网关 token 校验的模块 id。
func moduleHeaderID(r *http.Request) string {
	return strings.TrimSpace(r.Header.Get(moduleHeader))
}

// handleHostContext GET /v1/modules/host-context：
// 给桥提供它自己的使用者的宿主身份资料，用于绑定模组侧新身份。
func (s *Store) handleHostContext(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 GET"})
		return
	}
	id := moduleHeaderID(r)
	if id == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	m, agents, err := s.hostContextAgents(id)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true,
		"module": map[string]any{
			"id": m.ID, "name": m.Name, "version": m.Version, "description": m.Description,
		},
		"agents": agents,
	})
}

// handleSourceSync POST /v1/sources/sync：
// 桥只交「这个来源现在有什么」；新增、移除、对象变化由宿主自己对比。
func (s *Store) handleSourceSync(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	id := moduleHeaderID(r)
	if id == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	var req struct {
		Source string             `json:"source"`
		Items  []BridgeSourceItem `json:"items"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	list, err := s.SyncModuleSource(id, req.Source, req.Items)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "source": req.Source, "instances": list})
}

// handleIdentitySync POST /v1/identities/sync：
// 桥提交自己这边的账号昵称与宿主身份映射，宿主验证后保存并用于提示词。
func (s *Store) handleIdentitySync(w http.ResponseWriter, r *http.Request) {
	if !s.gatewayAuth(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	id := moduleHeaderID(r)
	if id == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 " + moduleHeader})
		return
	}
	var req struct {
		Identities []ModuleIdentity `json:"identities"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	if err := s.SyncModuleIdentities(id, req.Identities); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "identities": s.moduleIdentitiesView(id)})
}
