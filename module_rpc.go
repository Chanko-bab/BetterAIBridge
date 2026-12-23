package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// P2 传输层：BAB → PBAB 的四动词客户端，以及 PBAB → BAB 的注册回调。
// 两边都只走 loopback；token 每次启动随机生成，由环境变量下发。

const (
	moduleRPCTimeout = 5 * time.Second
	// moduleGatewayHeader 是 PBAB 调用回调时带的头（也接受 Authorization: Bearer）。
	moduleGatewayHeader = "X-Bab-Token"
)

var (
	moduleTokenOnce sync.Once
	moduleToken     string
	// moduleTokenFile 非空时，token 落盘复用：进程重启后，还在跑的模组
	// （独占/服务）不会因为 token 换了而被新进程判成“token 不匹配”。
	moduleTokenFile string
)

// bindModuleTokenFile 把 token 绑到数据目录；openStore 启动时调一次。
func bindModuleTokenFile(root string) {
	if strings.TrimSpace(root) == "" {
		return
	}
	moduleTokenFile = filepath.Join(root, "module_token")
}

// readOrCreateModuleToken 读已有 token；没有就生成并落盘（0600）。
func readOrCreateModuleToken(path string) string {
	if b, err := os.ReadFile(path); err == nil {
		if v := strings.TrimSpace(string(b)); v != "" {
			return v
		}
	}
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "dev-token"
	}
	tok := hex.EncodeToString(buf)
	_ = os.WriteFile(path, []byte(tok), 0o600)
	return tok
}

// ModuleToken 返回本机的临时 token（PBAB 注册/回调都用它）。
// 绑定了数据目录就跨重启复用；没绑定（测试）就每次进程内随机。
func ModuleToken() string {
	moduleTokenOnce.Do(func() {
		if moduleTokenFile != "" {
			moduleToken = readOrCreateModuleToken(moduleTokenFile)
			return
		}
		buf := make([]byte, 16)
		if _, err := rand.Read(buf); err != nil {
			moduleToken = "dev-token"
			return
		}
		moduleToken = hex.EncodeToString(buf)
	})
	return moduleToken
}

// modulePorts 记住本次运行里每个模组实际使用的端口（manifest 没写 port 时由 BAB分配）。
type modulePorts struct {
	mu sync.Mutex
	m  map[string]int
}

func (p *modulePorts) set(id string, port int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.m == nil {
		p.m = map[string]int{}
	}
	p.m[id] = port
}

func (p *modulePorts) get(id string) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.m[id]
}

func (p *modulePorts) drop(id string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.m, id)
}

// pickFreePort 让系统分配一个空闲端口，模组通过 BAB_MODULE_PORT 拿到它。
func pickFreePort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port, nil
}

// moduleBaseURL 返回调用该模组的根地址（http://127.0.0.1:<port>）。
func (s *Store) moduleBaseURL(id string) (string, error) {
	port := s.ports.get(id)
	if port == 0 {
		// 进程重启后模组可能还在跑：running 记录里带着上次分配的端口。
		if _, ok := s.moduleRunningPID(id); ok {
			port = s.ports.get(id)
		}
	}
	if port == 0 {
		m, err := s.getModule(id)
		if err != nil {
			return "", err
		}
		port = m.Port
	}
	if port == 0 {
		return "", fmt.Errorf("模组没声明 port，也没有正在运行的端口")
	}
	return fmt.Sprintf("http://127.0.0.1:%d", port), nil
}

// rpcLogMaxBytes 是 module_rpc.log 的上限；超了整体轮转到 .1。
const rpcLogMaxBytes = 2 << 20

// rpcLog 把一次调用记到 <模块>/logs/module_rpc.log；日志失败不影响调用。
func (s *Store) rpcLog(id, line string) {
	dir := filepath.Join(s.ModuleDir(id), "logs")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	appendRotated(filepath.Join(dir, "module_rpc.log"), time.Now().Format("2006-01-02 15:04:05")+" "+line+"\n", rpcLogMaxBytes)
}

// rpcError 把网络/HTTP 错误翻译成用户能懂的一句话。
func rpcError(err error, status int, body string) error {
	if err != nil {
		if errorsIsTimeout(err) {
			return fmt.Errorf("模组 %s 内没响应（超时 %s）", moduleRPCTimeout, moduleRPCTimeout)
		}
		return fmt.Errorf("连不上模组：%v", err)
	}
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return fmt.Errorf("模组拒绝了BAB（token 不匹配，HTTP %d）", status)
	case http.StatusNotFound:
		return fmt.Errorf("模组没有实现该动词（HTTP 404）")
	}
	snippet := strings.TrimSpace(body)
	if len(snippet) > 200 {
		snippet = snippet[:200] + "…"
	}
	return fmt.Errorf("模组返回 HTTP %d：%s", status, snippet)
}

func errorsIsTimeout(err error) bool {
	type timeout interface{ Timeout() bool }
	if t, ok := err.(timeout); ok {
		return t.Timeout()
	}
	return strings.Contains(strings.ToLower(err.Error()), "timeout") ||
		strings.Contains(err.Error(), "deadline exceeded")
}

// moduleRPC 是“BAB → 模组”的最小客户端：四个动词 + 健康检查。
type moduleRPC struct {
	store *Store
	id    string
	token string
	http  *http.Client
}

func newModuleRPC(store *Store, id string) *moduleRPC {
	return &moduleRPC{
		store: store,
		id:    id,
		token: ModuleToken(),
		http:  &http.Client{Timeout: moduleRPCTimeout},
	}
}

func (c *moduleRPC) call(verb string, payload map[string]any) (out map[string]any, err error) {
	rpcStart := time.Now()
	defer func() {
		c.store.metricBook().rpc(c.id, time.Since(rpcStart), err == nil)
	}()
	base, err := c.store.moduleBaseURL(c.id)
	if err != nil {
		return nil, err
	}
	// P6 限流：每个模组每分钟最多 rpcLimitPerMin 次；health 探活不占额度。
	if !c.store.rpcRates.get(c.id).allowAt(time.Now(), rpcLimitPerMin) {
		c.store.rpcLog(c.id, fmt.Sprintf("%s 限流：超过每分钟 %d 次", verb, rpcLimitPerMin))
		return nil, fmt.Errorf("限流：模组 %s 的模块 RPC 超过每分钟 %d 次，已拒绝", c.id, rpcLimitPerMin)
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, base+"/v1/"+verb, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(moduleGatewayHeader, c.token)
	start := time.Now()
	resp, err := c.http.Do(req)
	elapsed := time.Since(start).Round(time.Millisecond)
	if err != nil {
		c.store.rpcLog(c.id, fmt.Sprintf("%s 失败 %s：%v", verb, elapsed, err))
		return nil, rpcError(err, 0, "")
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		c.store.rpcLog(c.id, fmt.Sprintf("%s HTTP %d %s：%s", verb, resp.StatusCode, elapsed, strings.TrimSpace(string(raw))))
		return nil, rpcError(nil, resp.StatusCode, string(raw))
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		out = map[string]any{}
	} else if err := json.Unmarshal(raw, &out); err != nil {
		c.store.rpcLog(c.id, fmt.Sprintf("%s 响应不是 JSON %s：%s", verb, elapsed, string(raw)))
		return nil, fmt.Errorf("模组 %s 的响应不是 JSON", verb)
	}
	c.store.rpcLog(c.id, fmt.Sprintf("%s ok %s", verb, elapsed))
	return out, nil
}

func (c *moduleRPC) health() (map[string]any, error) {
	base, err := c.store.moduleBaseURL(c.id)
	if err != nil {
		return nil, err
	}
	req, _ := http.NewRequest(http.MethodGet, base+"/health", nil)
	req.Header.Set(moduleGatewayHeader, c.token)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, rpcError(err, 0, "")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return nil, rpcError(nil, resp.StatusCode, string(raw))
	}
	return map[string]any{"ok": true}, nil
}

// ModuleCallResult 是“测试调用”的一步结果，前端直接摆表格。
type ModuleCallResult struct {
	Verb      string         `json:"verb"`
	OK        bool           `json:"ok"`
	LatencyMs int64          `json:"latencyMs"`
	Result    map[string]any `json:"result,omitempty"`
	Error     string         `json:"error,omitempty"`
}

// ModuleCall 让面板手动跑一个动词（P2 验收用；P4/P5 会由链路内部调用）。
func (s *AppService) ModuleCall(id, verb string, payload map[string]any) (ModuleCallResult, error) {
	verb = strings.ToLower(strings.TrimSpace(verb))
	switch verb {
	case "health", "detail", "run", "append", "execute":
	default:
		return ModuleCallResult{}, fmt.Errorf("不认识的动词：%s", verb)
	}
	if payload == nil {
		payload = map[string]any{}
	}
	c := newModuleRPC(s.store, id)
	start := time.Now()
	var (
		out map[string]any
		err error
	)
	if verb == "health" {
		out, err = c.health()
	} else {
		out, err = c.call(verb, payload)
	}
	res := ModuleCallResult{Verb: verb, OK: err == nil, LatencyMs: time.Since(start).Milliseconds()}
	if err != nil {
		res.Error = err.Error()
	} else {
		res.Result = out
		// P5：run 的响应里可能带注册建议（动作发现了新会话）。
		if verb == "run" && out != nil {
			s.store.applyRegisterSuggestions(id, out)
		}
	}
	return res, nil
}

// ModuleTest 跑一遍 P2 验收脚本：health → detail → run（detail/run 失败不阻断，逐项回报）。
func (s *AppService) ModuleTest(id string) ([]ModuleCallResult, error) {
	if _, err := s.store.getModule(id); err != nil {
		return nil, err
	}
	out := make([]ModuleCallResult, 0, 3)
	for _, step := range []struct {
		verb    string
		payload map[string]any
	}{
		{"health", nil},
		{"detail", map[string]any{"view": "summary"}},
		{"run", map[string]any{"action": "ping"}},
	} {
		res, err := s.ModuleCall(id, step.verb, step.payload)
		if err != nil {
			return out, err
		}
		out = append(out, res)
		if !res.OK && step.verb == "health" {
			break // 连不上就不必再试 detail/run
		}
	}
	return out, nil
}
