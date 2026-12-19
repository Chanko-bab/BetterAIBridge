package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// gateRatePerMinute 是每扇门每分钟的调用上限（按门不按人，避免一个门被
// N 个智能体各放一份配额）。
const gateRatePerMinute = 240

// CallGate 是门调用的唯一入口（启动器内部用）：先查路由，再走系统实现或转发给占有人。
// args 必须带 agent（哪个智能体在用这扇门），其余字段原样交给实现方。
func (s *AppService) CallGate(name string, args map[string]any) (map[string]any, error) {
	return s.CallGateFrom("", name, args)
}

// CallGateFrom 带调用方模块（网关转发时用）：门模组调自己占的门会递归，直接拒绝。
func (s *AppService) CallGateFrom(caller, name string, args map[string]any) (map[string]any, error) {
	spec, ok := GateSpecByName(name)
	if !ok {
		return nil, fmt.Errorf("未知的门：%s；现有门：%s", name, GateNamesText())
	}
	if args == nil {
		args = map[string]any{}
	}
	agent, _ := args["agent"].(string)
	agent = strings.TrimSpace(agent)
	if agent == "" {
		return nil, errors.New("门调用必须带 agent（哪个智能体在用这扇门）")
	}
	store := s.store
	now := time.Now()
	if !store.gateRates.get("gate|"+name).allowAt(now, gateRatePerMinute) {
		store.auditGate(name, agent, "rejected", "", "rate")
		return nil, fmt.Errorf("限流：门 %s 超过每分钟 %d 次，已拒绝", name, gateRatePerMinute)
	}

	occ, has := store.GateOccupant(name)
	if has {
		// 占有人没在跑 = 这一轮没有“新门”，按 owner-down 回落。
		if _, alive := store.moduleRunningPID(occ.Module); !alive {
			has = false
		}
	}
	// 门模组调自己占的门会递归（被转发回自己），v1 直接拒绝，让它走系统门或别调。
	if caller != "" && has && occ.Module == caller {
		store.auditGate(name, agent, "rejected", caller, "self-call")
		return nil, fmt.Errorf("不能调用自己声明的门：%s（门模组请直接实现，或改用系统门）", name)
	}
	route := ResolveGate(spec, occ, has, agent, store.GateAdopters(name))
	switch route.Slot {
	case "missing":
		store.auditGate(name, agent, "missing", "", route.Reason)
		return nil, fmt.Errorf("%s 未开放（占位门，还没有模组提供）", name)
	case "module":
		res, err := s.callModuleGate(name, spec, route.Module, agent, args)
		if err != nil {
			store.auditGate(name, agent, "module", route.Module, "error")
			return nil, err
		}
		store.auditGate(name, agent, "module", route.Module, "")
		return res, nil
	default:
		res, err := s.callSystemGate(name, spec, agent, args)
		if err != nil {
			store.auditGate(name, agent, "system", "", "error:"+err.Error())
			return nil, err
		}
		store.auditGate(name, agent, "system", "", route.Reason)
		return res, nil
	}
}

// callSystemGate 走启动器自带实现；只有 Implemented 的门真的能调。
func (s *AppService) callSystemGate(name string, spec GateSpec, agent string, args map[string]any) (map[string]any, error) {
	if !spec.Implemented {
		return nil, fmt.Errorf("%s 还没有系统实现（门只声明了契约，等模组接）", name)
	}
	switch name {
	case "tts":
		return s.speakGate(agent, args)
	}
	return nil, fmt.Errorf("%s 的系统实现还没接", name)
}

// speakGate 是 tts 的系统门：把现有 synthesize 包一层，返回结果与耗时。
func (s *AppService) speakGate(agent string, args map[string]any) (map[string]any, error) {
	text, _ := args["text"].(string)
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, errors.New("tts 需要 text")
	}
	voice, _ := args["voice"].(string)
	voice = strings.TrimSpace(voice)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	started := time.Now()
	res, err := s.synthesize(ctx, text, voice)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok":          true,
		"gate":        "tts",
		"agent":       agent,
		"path":        res.Path,
		"engine":      res.Engine,
		"cached":      res.Cached,
		"ms":          time.Since(started).Milliseconds(),
		"contentType": res.ContentType,
	}, nil
}

// auditGate 记一行门审计（debug.log），失败不影响调用。
func (s *Store) auditGate(name, agent, route, module, reason string) {
	if reason == "" {
		reason = "-"
	}
	debugLog(s, "gate %s agent=%s route=%s module=%s reason=%s", name, agent, route, module, reason)
}
