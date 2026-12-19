package main

import (
	"fmt"
	"sync"
	"time"
)

// W6-T3：阈值告警。只做「本机提示」，不是 SLA；同一模组同一类告警 10 分钟内只报一次。
const (
	metricAlertCooldown  = 10 * time.Minute
	metricAlertMinSample = 20
)

type MetricAlert struct {
	ModuleID   string `json:"moduleId"`
	ModuleName string `json:"moduleName"`
	Kind       string `json:"kind"` // reject_rate / ref_complete_rate / rpc_fail_rate
	Message    string `json:"message"`
	At         string `json:"at"`
}

type alertBook struct {
	mu      sync.Mutex
	firedAt map[string]time.Time
}

func (s *Store) alertBook() *alertBook {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.alerts == nil {
		s.alerts = &alertBook{firedAt: map[string]time.Time{}}
	}
	return s.alerts
}

// MetricsAlerts 扫一遍所有模组，返回本次新命中的阈值；冷却期内重复命中会被吞掉。
func (s *Store) MetricsAlerts() ([]MetricAlert, error) {
	mods, err := s.ListModules()
	if err != nil {
		return nil, err
	}
	book := s.alertBook()
	now := time.Now()
	out := []MetricAlert{}
	for _, m := range mods {
		v := s.metricsSnapshot(m.ID, m.Name)
		kinds := map[string]string{}
		if v.Events >= metricAlertMinSample && v.RejectRate >= 0.5 {
			kinds["reject_rate"] = fmt.Sprintf("拒绝率 %.0f%%（%d/%d），最近错误：%s", v.RejectRate*100, v.Rejected, v.Events, orNone(v.LastError))
		}
		if v.Replies >= metricAlertMinSample && v.RefCompleteRate < 0.5 {
			kinds["ref_complete_rate"] = fmt.Sprintf("引用覆盖仅 %.0f%%（%d/%d），回复可能没带引用", v.RefCompleteRate*100, v.RefComplete, v.Replies)
		}
		if v.RPCCalls >= metricAlertMinSample {
			rate := ratio(v.RPCFails, v.RPCCalls)
			if rate >= 0.5 {
				kinds["rpc_fail_rate"] = fmt.Sprintf("RPC 失败率 %.0f%%（%d/%d）", rate*100, v.RPCFails, v.RPCCalls)
			}
		}
		for kind, msg := range kinds {
			key := m.ID + "|" + kind
			book.mu.Lock()
			last, seen := book.firedAt[key]
			if seen && now.Sub(last) < metricAlertCooldown {
				book.mu.Unlock()
				continue
			}
			book.firedAt[key] = now
			book.mu.Unlock()
			out = append(out, MetricAlert{
				ModuleID: m.ID, ModuleName: m.Name, Kind: kind,
				Message: msg, At: now.Format(time.RFC3339),
			})
		}
	}
	return out, nil
}

// MetricsAlerts 给页面用：进入模组页/点刷新时拉一次。
func (s *AppService) MetricsAlerts() ([]MetricAlert, error) {
	return s.store.MetricsAlerts()
}

func orNone(s string) string {
	if s == "" {
		return "无"
	}
	return s
}
