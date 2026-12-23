package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

const (
	gateForwardTimeout = 30 * time.Second
	gateTTSTimeout     = 60 * time.Second
)

// callModuleGate 把门调用转发给占有人：POST /v1/gates/<name>，带模组身份与 token。
// 模组之间不直连，token 只留在 BAB与占有人之间。
func (s *AppService) callModuleGate(name string, spec GateSpec, module, agent string, args map[string]any) (map[string]any, error) {
	base, err := s.store.moduleBaseURL(module)
	if err != nil {
		return nil, fmt.Errorf("%s 的门模组没在跑：%v", name, err)
	}
	body := map[string]any{
		"agent": agent,
		"verb":  spec.Verb,
		"args":  args,
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	timeout := gateForwardTimeout
	if name == "tts" {
		timeout = gateTTSTimeout
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/v1/gates/"+name, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(moduleHeader, module)
	req.Header.Set(moduleGatewayHeader, ModuleToken())

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, rpcError(err, 0, "")
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return nil, rpcError(nil, resp.StatusCode, string(data))
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("门模组返回的不是 JSON：%s", snippetOf(data))
	}
	out["route"] = "module"
	out["module"] = module
	return out, nil
}

func snippetOf(raw []byte) string {
	s := string(raw)
	if len(s) > 200 {
		return s[:200] + "…"
	}
	return s
}
