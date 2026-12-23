package main

import (
	"fmt"
	"strings"
)

// GateConflict 是一次「我要占的门已经被别人占着」的解释：安装前预检与门总览共用。
type GateConflict struct {
	Gate       string   `json:"gate"`
	Kind       string   `json:"kind"`
	Wanted     []string `json:"wanted"`
	Holder     string   `json:"holder,omitempty"`
	HolderName string   `json:"holderName,omitempty"`
	Multi      bool     `json:"multi"`
}

// text 是给 UI 用的一句话（安装对话框与 toast 共用）。
func (c GateConflict) text() string {
	holder := c.HolderName
	if holder == "" {
		holder = c.Holder
	}
	if c.Multi {
		return fmt.Sprintf("门「%s」是多实现门，当前由「%s」占用；v1 仍按单人独占，只对选中的使用者生效", c.Gate, holder)
	}
	return fmt.Sprintf("门「%s」已被「%s」占用，同一时刻只能有一个模组占这扇门", c.Gate, holder)
}

// GateConflicts 只读扫描：本模组声明的门里，哪些已被别的模组占着。
// 不写任何状态；安装预检和门总览都调它。
func (s *Store) GateConflicts(m ModuleManifest) ([]GateConflict, error) {
	if err := validateGateClaims(m); err != nil {
		return nil, err
	}
	if len(m.Gates) == 0 {
		return nil, nil
	}
	mods, err := s.ListModules()
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	for _, mod := range mods {
		names[mod.ID] = fallback(strings.TrimSpace(mod.Name), mod.ID)
	}
	var out []GateConflict
	for _, claim := range m.Gates {
		name := strings.TrimSpace(claim.Name)
		occ, ok := s.GateOccupant(name)
		if !ok || occ.Module == "" || occ.Module == m.ID {
			continue
		}
		spec, specOK := GateSpecByName(name)
		c := GateConflict{
			Gate:   name,
			Kind:   "single",
			Wanted: gateClaimsOf(m),
			Holder: occ.Module,
		}
		c.HolderName = fallback(names[occ.Module], occ.Module)
		if specOK {
			c.Kind = string(spec.Kind)
			c.Multi = spec.Kind == GateMulti
		}
		out = append(out, c)
	}
	return out, nil
}
