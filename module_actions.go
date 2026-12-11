package main

import (
	"fmt"
	"strings"
)

// P5：动作响应里的注册建议。
//
// 模组对 run 的响应可以带 `register: [{kind, local, name}]`，表示“这个动作让我发现了
// 一个新会话”。启动器按清单的 registration 策略落成实例（approval → 待审批，
// auto → 直接生效），不替模组决定名字以外的任何东西。

type registerSuggestion struct {
	Kind  string `json:"kind"`
	Local string `json:"local"`
	Name  string `json:"name"`
}

// applyRegisterSuggestions 解析 run 响应里的 register 数组并逐条注册。
// 返回新建/已有的实例 id（失败项跳过并记日志，不影响调用本身）。
func (s *Store) applyRegisterSuggestions(moduleID string, out map[string]any) []string {
	if out == nil {
		return nil
	}
	raw, ok := out["register"]
	if !ok {
		return nil
	}
	list, ok := raw.([]any)
	if !ok {
		return nil
	}
	ids := make([]string, 0, len(list))
	for _, item := range list {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		sug := registerSuggestion{
			Kind:  strings.TrimSpace(asString(m["kind"])),
			Local: strings.TrimSpace(asString(m["local"])),
			Name:  strings.TrimSpace(asString(m["name"])),
		}
		if sug.Kind == "" || sug.Local == "" {
			s.logModuleEvent(moduleID, "REJECT", "register 建议缺 kind/local")
			continue
		}
		inst, err := s.RegisterFunction(moduleID, sug.Kind, sug.Local, sug.Name)
		if err != nil {
			s.logModuleEvent(moduleID, "REJECT", "register 失败："+err.Error())
			continue
		}
		ids = append(ids, inst.ID)
		s.logModuleEvent(moduleID, "OK", fmt.Sprintf("register %s (%s)", inst.ID, inst.Status))
	}
	return ids
}

func asString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}
