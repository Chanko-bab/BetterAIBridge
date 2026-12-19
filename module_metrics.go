package main

import (
	"fmt"
	"sync"
	"time"
)

// P6 观测：模组指标在本次运行里累计（重启清零），并按天把计数折进
// modules/<id>/metrics.json（见 module_metrics_persist.go）。口径见
// docs/plans/2026-12-11-pbab-p6.md 与 2026-12-12-pbab-p6-hardening-p7.md：
//
//	聚合命中率 = 回复引用到的 eventId 总数 / 进入聚合窗口的事件数
//	引用覆盖   = references 数 == 本批事件数的回复 / 成功回复数
//	拒绝率     = 被拒的 module_event / 收到的 module_event
//	平均延迟   = 批内第一条事件入窗 → 回复写进 hub 的耗时 / 成功回复数
//
// 全部用 int64 计数，快照时才做除法；分母为 0 时比率为 0（前端显示「—」）。
// 对外只承诺这几个比率与本分钟额度，不当 SLA/配额用。

type moduleMetric struct {
	Events         int64 `json:"events"` // 收到的 module_event 请求（含被拒）
	Rejected       int64 `json:"rejected"`
	Eligible       int64 `json:"eligible"` // 进入聚合窗口的事件（用户/第三方、非 hint）
	Batches        int64 `json:"batches"`
	Replies        int64 `json:"replies"`
	ReplyFails     int64 `json:"replyFails"`
	Refs           int64 `json:"refs"`
	RefComplete    int64 `json:"refComplete"`
	ReplyLatencyMs int64 `json:"replyLatencyMs"`
	RPCCalls       int64 `json:"rpcCalls"`
	RPCFails       int64 `json:"rpcFails"`
	RPCLatencyMs   int64 `json:"rpcLatencyMs"`
	MemWrites      int64 `json:"memWrites,omitempty"`
	MemSkips       int64 `json:"memSkips,omitempty"`
	EmotionBumps   int64 `json:"emotionBumps,omitempty"`
	EmotionSkips   int64 `json:"emotionSkips,omitempty"`
	// P7 B2：主动动作（回复链之外的 run）次数与失败，失败按原因拆开。
	ActionCalls    int64            `json:"actionCalls,omitempty"`
	ActionFails    int64            `json:"actionFails,omitempty"`
	ActionReasons  map[string]int64 `json:"actionFailReasons,omitempty"`
	LastEventAt    string           `json:"lastEventAt,omitempty"`
	LastReplyAt    string           `json:"lastReplyAt,omitempty"`
	LastError      string           `json:"lastError,omitempty"`
	RejectReasons  map[string]int64 `json:"rejectReasons,omitempty"`
	MemSkipReasons map[string]int64 `json:"memSkipReasons,omitempty"`
	EmotionSkips2  map[string]int64 `json:"emotionSkipReasons,omitempty"`
}

// metricTotals 是 metrics.json 里的历史累计（与本次会话同结构）。
type metricTotals = moduleMetric

type metricSet struct {
	mu           sync.Mutex
	by           map[string]*moduleMetric
	root         string                   // 数据根；空表示不落盘（测试里的裸 Store）
	history      map[string]*moduleMetric // 从 metrics.json 读回的历史
	loaded       map[string]bool          // 每个模组只读一次盘
	rolled       map[string]string        // 最近一次折叠的日期（2006-01-02）
	since        map[string]string        // 历史起点：第一次落盘日期
	scopeHistory map[string]bool          // Scope 是否该说「含历史」
}

func newMetricSet(root string) *metricSet {
	return &metricSet{
		by:           map[string]*moduleMetric{},
		root:         root,
		history:      map[string]*moduleMetric{},
		loaded:       map[string]bool{},
		rolled:       map[string]string{},
		since:        map[string]string{},
		scopeHistory: map[string]bool{},
	}
}

// metricBook 惰性创建计数簿：Store 被 HTTP handler 共享，初始化也要串行。
func (s *Store) metricBook() *metricSet {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.metrics == nil {
		s.metrics = newMetricSet(s.Root)
	}
	return s.metrics
}

// get 由调用方持锁。
// ids 返回当前有计数的模组 id（本次会话 + 读回的历史），给导出用。
func (m *metricSet) ids() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	seen := map[string]bool{}
	for id := range m.by {
		seen[id] = true
	}
	for id := range m.history {
		seen[id] = true
	}
	out := make([]string, 0, len(seen))
	for id := range seen {
		out = append(out, id)
	}
	return out
}

func (m *metricSet) get(id string) *moduleMetric {
	mm := m.by[id]
	if mm == nil {
		mm = &moduleMetric{}
		m.by[id] = mm
	}
	return mm
}

func (m *metricSet) event(id string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	mm := m.get(id)
	mm.Events++
	mm.LastEventAt = time.Now().Format(time.RFC3339)
}

func (m *metricSet) reject(id, reason string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	mm := m.get(id)
	mm.Rejected++
	mm.LastError = reason
	bumpReason(&mm.RejectReasons, reason)
}

func (m *metricSet) eligible(id string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.get(id).Eligible++
}

func (m *metricSet) batch(id string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.get(id).Batches++
}

// reply 记一次回复尝试：err 非空时只记失败，不参与命中率与延迟。
func (m *metricSet) reply(id string, refs, size int, latency time.Duration, err error) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	mm := m.get(id)
	if err != nil {
		mm.ReplyFails++
		mm.LastError = err.Error()
		return
	}
	mm.Replies++
	mm.Refs += int64(refs)
	if size > 0 && refs >= size {
		mm.RefComplete++
	}
	mm.ReplyLatencyMs += latency.Milliseconds()
	mm.LastReplyAt = time.Now().Format(time.RFC3339)
}

func (m *metricSet) rpc(id string, latency time.Duration, ok bool) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	mm := m.get(id)
	mm.RPCCalls++
	mm.RPCLatencyMs += latency.Milliseconds()
	if !ok {
		mm.RPCFails++
	}
}

// memWrite 记一次真正写进记忆（P7：权限开启且达到记忆门槛）。
func (m *metricSet) memWrite(id string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.get(id).MemWrites++
}

// memSkip 记一次没写记忆，并按原因拆开（权限未开/门槛未达/调试可见性）。
func (m *metricSet) memSkip(id, reason string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	mm := m.get(id)
	mm.MemSkips++
	bumpReason(&mm.MemSkipReasons, reason)
}

// emotionBump 记一次真正推动情绪。
func (m *metricSet) emotionBump(id string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.get(id).EmotionBumps++
}

// emotionSkip 记一次没推动情绪，并按原因拆开。
func (m *metricSet) emotionSkip(id, reason string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	mm := m.get(id)
	mm.EmotionSkips++
	bumpReason(&mm.EmotionSkips2, reason)
}

// actionCall 记一次主动动作（P7 B2，回复链之外的 run）成功。
func (m *metricSet) actionCall(id string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.get(id).ActionCalls++
}

// actionFail 记一次主动动作失败，并按原因拆开（限流/没响应/HTTP/参数…）。
func (m *metricSet) actionFail(id, reason string) {
	if id == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	mm := m.get(id)
	mm.ActionFails++
	mm.LastError = reason
	bumpReason(&mm.ActionReasons, reason)
}

func bumpReason(dst *map[string]int64, reason string) {
	if reason == "" {
		return
	}
	if *dst == nil {
		*dst = map[string]int64{}
	}
	(*dst)[reason]++
}

// ModuleMetricsView 是模组页/全局日志页直接渲染的一屏指标。
type ModuleMetricsView struct {
	ModuleID        string  `json:"moduleId"`
	ModuleName      string  `json:"moduleName"`
	Events          int64   `json:"events"`
	Rejected        int64   `json:"rejected"`
	Eligible        int64   `json:"eligible"`
	Batches         int64   `json:"batches"`
	Replies         int64   `json:"replies"`
	ReplyFails      int64   `json:"replyFails"`
	Refs            int64   `json:"refs"`
	RefComplete     int64   `json:"refComplete"`
	HitRate         float64 `json:"hitRate"`
	RefCompleteRate float64 `json:"refCompleteRate"`
	RejectRate      float64 `json:"rejectRate"`
	AvgReplyMs      int64   `json:"avgReplyMs"`
	AvgRpcMs        int64   `json:"avgRpcMs"`
	RPCCalls        int64   `json:"rpcCalls"`
	RPCFails        int64   `json:"rpcFails"`
	LastEventAt     string  `json:"lastEventAt,omitempty"`
	LastReplyAt     string  `json:"lastReplyAt,omitempty"`
	LastError       string  `json:"lastError,omitempty"`
	// P6 限流：本分钟已用额度（重启清零），前端用来画「120/分钟」这类进度。
	EventsThisMinute int64 `json:"eventsThisMinute"`
	EventLimit       int   `json:"eventLimit"`
	RPCThisMinute    int64 `json:"rpcThisMinute"`
	RPCLimit         int   `json:"rpcLimit"`
	// P6 硬化：统计口径（含历史 / 仅本次会话），以及按原因拆开的拒绝与记忆/情绪。
	Scope               string           `json:"scope"`
	Since               string           `json:"since,omitempty"`
	RejectByReason      map[string]int64 `json:"rejectByReason,omitempty"`
	MemWrites           int64            `json:"memWrites"`
	MemSkips            int64            `json:"memSkips"`
	MemSkipByReason     map[string]int64 `json:"memSkipByReason,omitempty"`
	EmotionBumps        int64            `json:"emotionBumps"`
	EmotionSkips        int64            `json:"emotionSkips"`
	EmotionSkipByReason map[string]int64 `json:"emotionSkipByReason,omitempty"`
	// P7 B2：主动动作与失败原因，以及本分钟动作额度（按实例+动作取最大已用）。
	ActionCalls      int64            `json:"actionCalls"`
	ActionFails      int64            `json:"actionFails"`
	ActionFailReason map[string]int64 `json:"actionFailReason,omitempty"`
	ActionLimit      int              `json:"actionLimit"`
	ActionThisMinute int64            `json:"actionThisMinute"`
}

func ratio(part, total int64) float64 {
	if total <= 0 {
		return 0
	}
	return float64(part) / float64(total)
}

// snapshot 取一个模组的只读快照（历史 + 本次会话）；name 用于展示，缺失时回落成 id。
func (m *metricSet) snapshot(id, name string) ModuleMetricsView {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	m.rollLocked(id, now)

	mm := mergeMetric(m.history[id], m.by[id])
	if name == "" {
		name = id
	}
	scope := "本次会话"
	if m.scopeHistory[id] && hasCounts(m.history[id]) {
		since := m.since[id]
		if since == "" {
			since = "未知"
		}
		scope = fmt.Sprintf("含历史（自 %s）", since)
	}
	return ModuleMetricsView{
		ModuleID:            id,
		ModuleName:          name,
		Events:              mm.Events,
		Rejected:            mm.Rejected,
		Eligible:            mm.Eligible,
		Batches:             mm.Batches,
		Replies:             mm.Replies,
		ReplyFails:          mm.ReplyFails,
		Refs:                mm.Refs,
		RefComplete:         mm.RefComplete,
		HitRate:             ratio(mm.Refs, mm.Eligible),
		RefCompleteRate:     ratio(mm.RefComplete, mm.Replies),
		RejectRate:          ratio(mm.Rejected, mm.Events),
		AvgReplyMs:          ratioInt(mm.ReplyLatencyMs, mm.Replies),
		AvgRpcMs:            ratioInt(mm.RPCLatencyMs, mm.RPCCalls),
		RPCCalls:            mm.RPCCalls,
		RPCFails:            mm.RPCFails,
		LastEventAt:         mm.LastEventAt,
		LastReplyAt:         mm.LastReplyAt,
		LastError:           mm.LastError,
		Scope:               scope,
		Since:               m.since[id],
		RejectByReason:      copyReasons(mm.RejectReasons),
		MemWrites:           mm.MemWrites,
		MemSkips:            mm.MemSkips,
		MemSkipByReason:     copyReasons(mm.MemSkipReasons),
		EmotionBumps:        mm.EmotionBumps,
		EmotionSkips:        mm.EmotionSkips,
		EmotionSkipByReason: copyReasons(mm.EmotionSkips2),
		ActionCalls:         mm.ActionCalls,
		ActionFails:         mm.ActionFails,
		ActionFailReason:    copyReasons(mm.ActionReasons),
	}
}

func ratioInt(part, total int64) int64 {
	if total <= 0 {
		return 0
	}
	return part / total
}

// metricsSnapshot 取一个模组的快照：计数 + 本分钟限流额度。
func (s *Store) metricsSnapshot(id, name string) ModuleMetricsView {
	v := s.metricBook().snapshot(id, name)
	now := time.Now()
	used := 0
	insts, _ := s.loadFunctionInstances(id)
	for _, it := range insts {
		used += s.eventRates.get(eventRateKey(id, it.ID)).countAt(now)
	}
	v.EventsThisMinute = int64(used)
	v.EventLimit = eventLimitPerMin
	v.RPCThisMinute = int64(s.rpcRates.get(id).countAt(now))
	v.RPCLimit = rpcLimitPerMin
	v.ActionThisMinute = int64(s.actionRates.usedForPrefix(id+"|", now))
	v.ActionLimit = actionLimitPerMin
	return v
}

// ModuleMetrics 返回一个模组的指标（模组页审计卡片用）。
func (s *AppService) ModuleMetrics(id string) (ModuleMetricsView, error) {
	m, err := s.store.getModule(id)
	if err != nil {
		return ModuleMetricsView{}, err
	}
	return s.store.metricsSnapshot(m.ID, m.Name), nil
}

// ExportMetrics 导出一份指标文件（csv/json），返回写出的路径。
func (s *AppService) ExportMetrics(dir, format string) (string, error) {
	return s.store.ExportMetrics(dir, format)
}

// ModuleMetricsAll 返回全部已安装模组的指标（全局日志页用）。
func (s *AppService) ModuleMetricsAll() ([]ModuleMetricsView, error) {
	mods, err := s.store.ListModules()
	if err != nil {
		return nil, err
	}
	out := make([]ModuleMetricsView, 0, len(mods))
	for _, m := range mods {
		out = append(out, s.store.metricsSnapshot(m.ID, m.Name))
	}
	return out, nil
}
