// action_schedule.go —— P3：计划任务触发的主动 run。
//
// 面板上的「动作」卡是手动入口；计划任务是同一出口的定时版：智能体目录下
// entity/config/action_schedule.json 里列任务，后台每 30 秒看一次哪些到点了，
// 到期就走 RunProactiveAction（与面板、<<act:…>> 共用 runAction：限流 60/分钟、
// 失败只回一句话、actionCalls/actionFails 照常记账）。
//
// 任务文件默认不存在 = 什么都不做；失败也写 lastRun，避免坏任务每 30 秒重试。
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const actionScheduleTick = 30 * time.Second

// actionTask 是 action_schedule.json 里的一条计划任务。
type actionTask struct {
	ID       string         `json:"id,omitempty"`
	Module   string         `json:"module"`
	Instance string         `json:"instance"`
	Action   string         `json:"action"`
	Params   map[string]any `json:"params,omitempty"`
	// EverySec 是最小间隔（秒）；缺省/<=0 按 60 秒算。
	EverySec int    `json:"everySec,omitempty"`
	Enabled  bool   `json:"enabled"`
	LastRun  string `json:"lastRun,omitempty"`
}

type actionScheduleFile struct {
	Tasks []actionTask `json:"tasks"`
}

func actionSchedulePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "config", "action_schedule.json")
}

func loadActionSchedule(agentDir string) (actionScheduleFile, error) {
	var f actionScheduleFile
	if strings.TrimSpace(agentDir) == "" {
		return f, nil
	}
	raw, err := os.ReadFile(actionSchedulePath(agentDir))
	if os.IsNotExist(err) {
		return f, nil
	}
	if err != nil {
		return f, err
	}
	if err := json.Unmarshal(trimBOM(raw), &f); err != nil {
		return f, err
	}
	return f, nil
}

func saveActionSchedule(agentDir string, f actionScheduleFile) error {
	path := actionSchedulePath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, raw, 0o644)
}

// runDueScheduledActions 跑一轮到期的任务，返回实际执行条数。
func (a *AppService) runDueScheduledActions(agentDir string, now time.Time) int {
	f, err := loadActionSchedule(agentDir)
	if err != nil {
		debugLog(a.store, "action schedule: 读 %s 失败：%v", actionSchedulePath(agentDir), err)
		return 0
	}
	ran := 0
	changed := false
	for i := range f.Tasks {
		t := &f.Tasks[i]
		if !t.Enabled || strings.TrimSpace(t.Module) == "" || strings.TrimSpace(t.Instance) == "" || strings.TrimSpace(t.Action) == "" {
			continue
		}
		every := t.EverySec
		if every <= 0 {
			every = 60
		}
		if last, err := time.Parse(time.RFC3339, t.LastRun); err == nil && now.Sub(last) < time.Duration(every)*time.Second {
			continue
		}
		res := a.RunProactiveAction(t.Module, t.Instance, t.Action, t.Params)
		// 成功失败都记 lastRun：失败任务不该每 30 秒重打一次。
		t.LastRun = now.Format(time.RFC3339)
		changed = true
		ran++
		if !res.OK {
			debugLog(a.store, "action schedule: %s/%s %s 失败：%s", t.Module, t.Instance, t.Action, res.Message)
		}
	}
	if changed {
		if err := saveActionSchedule(agentDir, f); err != nil {
			debugLog(a.store, "action schedule: 回写 lastRun 失败：%v", err)
		}
	}
	return ran
}

// actionScheduleLoop 每 30 秒检查一次计划任务。
func (a *AppService) actionScheduleLoop() {
	t := time.NewTicker(actionScheduleTick)
	defer t.Stop()
	for range t.C {
		dir := a.store.AgentDir(a.slug)
		if strings.TrimSpace(dir) == "" {
			continue
		}
		if n := a.runDueScheduledActions(dir, time.Now()); n > 0 {
			debugLog(a.store, "action schedule: ran %d task(s)", n)
		}
	}
}
