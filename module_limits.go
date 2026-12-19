// module_limits.go —— PBAB 冷却与限流（P6）：事件与 RPC 的每分钟速率。
// 计数只存在内存里（重启清零），不落盘；窗口天然按分钟对齐，不需要 ticker。
package main

import (
	"strings"
	"sync"
	"time"
)

const (
	// eventLimitPerMin 是每个「模组|实例」每分钟最多投递给内核的事件数。
	eventLimitPerMin = 120
	// rpcLimitPerMin 是每个模组每分钟最多发起的模块 RPC 次数。
	rpcLimitPerMin = 240
	// actionLimitPerMin 是 P7 B2 的主动动作额度：每个「实例|动作」每分钟 60 次。
	// 主动 run 不是回复链的副产物，单独限流，避免智能体/计划任务把模组打爆。
	actionLimitPerMin = 60
)

// rateWindow 是一个固定分钟窗口的计数器。
type rateWindow struct {
	mu     sync.Mutex
	bucket int64
	count  int
}

// allowAt 记一次并回答是否放行；跨分钟自动换桶。
func (r *rateWindow) allowAt(now time.Time, limit int) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	b := now.Unix() / 60
	if r.bucket != b {
		r.bucket = b
		r.count = 0
	}
	if r.count >= limit {
		return false
	}
	r.count++
	return true
}

// countAt 只读本分钟已用次数（给指标用，不计数）。
func (r *rateWindow) countAt(now time.Time) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.bucket != now.Unix()/60 {
		return 0
	}
	return r.count
}

// rateBook 按 key 懒建 rateWindow；key 用「模组|实例」或「模组」。
type rateBook struct {
	mu sync.Mutex
	by map[string]*rateWindow
}

func (b *rateBook) get(key string) *rateWindow {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.by == nil {
		b.by = map[string]*rateWindow{}
	}
	w, ok := b.by[key]
	if !ok {
		w = &rateWindow{}
		b.by[key] = w
	}
	return w
}

// usedForPrefix 汇总某前缀下所有窗口的本分钟已用次数（指标展示用）。
func (b *rateBook) usedForPrefix(prefix string, now time.Time) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	total := 0
	for key, w := range b.by {
		if strings.HasPrefix(key, prefix) {
			total += w.countAt(now)
		}
	}
	return total
}

// eventRateKey 是事件限流键：同一模组的不同实例各算各的。
func eventRateKey(moduleID, instanceID string) string {
	return moduleID + "|" + instanceID
}

// actionRateKey 是主动动作限流键：同一实例的不同动作各自计数（实例级隔离，
// 免得一个「刷新」动作把「回复」动作的额度吃光）。
func actionRateKey(moduleID, instanceID, action string) string {
	return moduleID + "|" + instanceID + "|" + action
}
