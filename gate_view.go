package main

import "fmt"

// GateView 是面板显示一扇门所需的全部信息（门模组页的「换选」与 PBAB badge 共用）。
type GateView struct {
	Name         string   `json:"name"`
	Kind         string   `json:"kind"`
	Slot         string   `json:"slot"`
	Version      int      `json:"version"`
	Verb         string   `json:"verb"`
	Implemented  bool     `json:"implemented"`
	Description  string   `json:"description"`
	Occupied     bool     `json:"occupied"`
	Owner        string   `json:"owner,omitempty"`
	OwnerRunning bool     `json:"ownerRunning"`
	Adopted      []string `json:"adopted"`
	AdoptersText string   `json:"adoptersText"`
	// Declared 是「除当前占有人外，还有哪些已安装模组声明了这扇门」；只做展示。
	Declared []string `json:"declared,omitempty"`
}

// Gates 返回启动器门清单的视图；adopted 只用于模块页 badge 的“我是否采用”。
func (s *AppService) Gates() ([]GateView, error) {
	return s.gateViews("")
}

// ModuleGates 返回某模组声明的门视图（PBAB 行 badge 与模组页换选用）。
func (s *AppService) ModuleGates(id string) ([]GateView, error) {
	m, err := s.store.getModule(id)
	if err != nil {
		return nil, err
	}
	return s.gateViews(m.ID)
}

func (s *AppService) gateViews(forModule string) ([]GateView, error) {
	m, _ := s.store.getModule(forModule)
	var claims []string
	if forModule != "" {
		claims = gateClaimsOf(m)
	}
	mods, _ := s.store.ListModules()
	out := make([]GateView, 0, len(claims)+1)
	if forModule == "" {
		for _, name := range KnownGates() {
			claims = append(claims, name)
		}
	}
	for _, name := range claims {
		spec, ok := GateSpecByName(name)
		if !ok {
			continue
		}
		occ, has := s.store.GateOccupant(name)
		running := false
		if has {
			_, running = s.store.moduleRunningPID(occ.Module)
		}
		adopted := s.store.GateAdopters(name)
		v := GateView{
			Name:         spec.Name,
			Kind:         string(spec.Kind),
			Slot:         string(spec.Slot),
			Version:      spec.Version,
			Verb:         spec.Verb,
			Implemented:  spec.Implemented,
			Description:  spec.Description,
			Occupied:     has,
			Owner:        occ.Module,
			OwnerRunning: running,
			Adopted:      adopted,
			AdoptersText: adoptersText(adopted),
		}
		for _, mod := range mods {
			if mod.ID == occ.Module || mod.ID == forModule {
				continue
			}
			for _, name2 := range gateClaimsOf(mod.ModuleManifest) {
				if name2 == spec.Name {
					v.Declared = append(v.Declared, fallback(mod.Name, mod.ID))
					break
				}
			}
		}
		out = append(out, v)
	}
	return out, nil
}

func adoptersText(adopted []string) string {
	if len(adopted) == 0 {
		return "未选使用者"
	}
	return fmt.Sprintf("已选 %d 个", len(adopted))
}

// SetGateAdopters 是「换选」的写入端：哪些智能体走这扇门的新实现。
func (s *AppService) SetGateAdopters(name string, slugs []string) error {
	return s.store.SetGateAdopters(name, slugs)
}
