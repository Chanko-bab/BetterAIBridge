package main

import (
	"fmt"
	"strings"
)

// GateClaim 是模组在 module.json 里声明要占的门。
type GateClaim struct {
	Name    string `json:"name"`
	Version int    `json:"version,omitempty"`
}

// validateGateClaims 在安装/启用时校验：门必须已声明、不能重复声明；
// 带门的模组必须是“非绑定类”（门模组 = 非绑定类里 framework.type=gate 的那支）。
func validateGateClaims(m ModuleManifest) error {
	if len(m.Gates) == 0 {
		return nil
	}
	if m.Class() != ClassUnbound {
		return fmt.Errorf("带门的模组必须是非绑定类（门模组），当前是 %s", m.Class())
	}
	seen := map[string]bool{}
	for _, c := range m.Gates {
		name := strings.TrimSpace(c.Name)
		if name == "" {
			return fmt.Errorf("gates 里有空名字")
		}
		if seen[name] {
			return fmt.Errorf("门 %s 重复声明", name)
		}
		seen[name] = true
		if _, ok := GateSpecByName(name); !ok {
			return fmt.Errorf("未知的门：%s；现有门：%s", name, GateNamesText())
		}
	}
	return nil
}

// occupyGateClaims 逐个占门；任何一个失败就回滚已占的，保证没有半占状态。
func (s *Store) occupyGateClaims(m ModuleManifest) error {
	occupied := make([]string, 0, len(m.Gates))
	for _, c := range m.Gates {
		name := strings.TrimSpace(c.Name)
		ver := c.Version
		if ver == 0 {
			if spec, ok := GateSpecByName(name); ok {
				ver = spec.Version
			}
		}
		if err := s.OccupyGate(name, m.ID, ver); err != nil {
			for _, got := range occupied {
				s.ReleaseGate(got, m.ID)
			}
			return fmt.Errorf("占门失败：%v", err)
		}
		occupied = append(occupied, name)
	}
	return nil
}

// releaseGateClaims 释放某模组占的所有门（停用/停止/卸载都走它）。
func (s *Store) releaseGateClaims(id string) {
	for _, name := range s.gates.occupiedBy(id) {
		s.ReleaseGate(name, id)
	}
}

// gateClaimsOf 返回模组声明的门名字（给视图与审计用）。
func gateClaimsOf(m ModuleManifest) []string {
	out := make([]string, 0, len(m.Gates))
	for _, c := range m.Gates {
		if name := strings.TrimSpace(c.Name); name != "" {
			out = append(out, name)
		}
	}
	return out
}
