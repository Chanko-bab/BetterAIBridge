package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// KeyProblemKind 是「智能体现在能不能调用模型」的三种状态。
//
// 缺 Key 由配置直接决定（不需要先发一次请求）；Key 失效只能从真实请求的
// 401/403 得知，并把这次观察持久化，重启后保姆栏仍能提示，直到用户改好
// Key（保存/重载）或某次模型调用成功才清除。网络错误、超时、5xx 都不是
// Key 问题，绝不写进这里。
const (
	keyProblemOK      = "ok"
	keyProblemMissing = "missing"
	keyProblemInvalid = "invalid"
)

// KeyProblem 是保姆栏与内核共用的只读视图，不含任何 Key 明文。
type KeyProblem struct {
	Kind   string `json:"kind"`
	Status int    `json:"status,omitempty"`
	At     string `json:"at,omitempty"`
}

// keyHealthState 是持久化的「最近一次鉴权失败」：只有 401/403 会落盘。
type keyHealthState struct {
	AuthFailed bool   `json:"authFailed,omitempty"`
	Status     int    `json:"status,omitempty"`
	At         string `json:"at,omitempty"`
}

// keyObserver 挂在 KernelConfig 上，让所有走内核配置的模型请求（主对话、
// 模块回传、主动发言、反思、关系观察等）在遇到 401/403 时自动落状态，
// 不必在每个调用点重复判断。走 nannyConfig 等临时配置的请求没有 observer。
type keyObserver struct {
	k *Kernel
}

func (o *keyObserver) failed(err error) {
	if o != nil && o.k != nil {
		o.k.noteModelAuthFailure(err)
	}
}

func (o *keyObserver) ok() {
	if o != nil && o.k != nil {
		o.k.noteModelSuccess()
	}
}

// modelAuthStatus 只把 401/403（或已分类为 invalid_key 的模型错误）当作
// 鉴权失败；网络错误、超时、429、5xx 一律返回 false。
func modelAuthStatus(err error) (int, bool) {
	if err == nil {
		return 0, false
	}
	var me *modelError
	if errors.As(err, &me) {
		if me.Status == 401 || me.Status == 403 || me.Code == genCodeInvalidKey {
			if me.Status == 0 {
				return 401, true
			}
			return me.Status, true
		}
	}
	return 0, false
}

func keyHealthPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "key_health.json")
}

func loadKeyHealth(agentDir string) keyHealthState {
	if strings.TrimSpace(agentDir) == "" {
		return keyHealthState{}
	}
	raw, err := os.ReadFile(keyHealthPath(agentDir))
	if err != nil {
		return keyHealthState{}
	}
	var st keyHealthState
	if json.Unmarshal(raw, &st) != nil || !st.AuthFailed {
		return keyHealthState{}
	}
	return st
}

func saveKeyHealth(agentDir string, st keyHealthState) error {
	if strings.TrimSpace(agentDir) == "" {
		return nil
	}
	path := keyHealthPath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, append(raw, '\n'), 0o644)
}

func clearKeyHealthFile(agentDir string) {
	if strings.TrimSpace(agentDir) == "" {
		return
	}
	_ = os.Remove(keyHealthPath(agentDir))
}

func (k *Kernel) newKeyObserver() *keyObserver {
	return &keyObserver{k: k}
}

// setKeyObserver 让 AppService 把「鉴权状态变了」接到保姆栏推送。
func (k *Kernel) setKeyObserver(fn func()) {
	k.keyMu.Lock()
	k.onKeyChange = fn
	k.keyMu.Unlock()
}

func (k *Kernel) notifyKeyChange() {
	k.keyMu.Lock()
	fn := k.onKeyChange
	k.keyMu.Unlock()
	if fn != nil {
		fn()
	}
}

// KeyProblem 返回当前状态：先看有没有 Key（配置事实），再看最近一次真实
// 请求是否被 401/403 拒绝（持久化观察）。没发过请求的 Key 视为正常。
func (k *Kernel) KeyProblem() KeyProblem {
	k.mu.Lock()
	hasKey := strings.TrimSpace(k.config.APIKey) != ""
	k.mu.Unlock()
	if !hasKey {
		return KeyProblem{Kind: keyProblemMissing}
	}
	k.keyMu.Lock()
	st := k.keyHealth
	k.keyMu.Unlock()
	if st.AuthFailed {
		return KeyProblem{Kind: keyProblemInvalid, Status: st.Status, At: st.At}
	}
	return KeyProblem{Kind: keyProblemOK}
}

// noteModelAuthFailure 记录一次 401/403；返回 true 表示这确实是鉴权失败。
// 其它错误原样返回 false，调用方按原有错误处理（超时/5xx 仍照常上报）。
func (k *Kernel) noteModelAuthFailure(err error) bool {
	status, ok := modelAuthStatus(err)
	if !ok {
		return false
	}
	now := time.Now().Format("2006-01-02 15:04")
	k.keyMu.Lock()
	prev := k.keyHealth
	next := keyHealthState{AuthFailed: true, Status: status, At: now}
	k.keyHealth = next
	changed := !prev.AuthFailed || prev.Status != status
	k.keyMu.Unlock()
	_ = saveKeyHealth(k.agentDir, next)
	if changed {
		k.notifyKeyChange()
	}
	return true
}

// noteModelSuccess 清掉「Key 失效」：一次成功的模型调用就是最可靠的复核。
func (k *Kernel) noteModelSuccess() {
	k.keyMu.Lock()
	was := k.keyHealth.AuthFailed
	k.keyHealth = keyHealthState{}
	k.keyMu.Unlock()
	if !was {
		return
	}
	clearKeyHealthFile(k.agentDir)
	k.notifyKeyChange()
}

// resetKeyHealth 在用户保存/重载配置后清除旧的失效状态，让下一次发送重新
// 校验；如果 Key 其实仍然不对，下一次 401/403 会重新记录。
func (k *Kernel) resetKeyHealth() {
	k.keyMu.Lock()
	was := k.keyHealth.AuthFailed
	k.keyHealth = keyHealthState{}
	k.keyMu.Unlock()
	clearKeyHealthFile(k.agentDir)
	if was {
		k.notifyKeyChange()
	}
}
