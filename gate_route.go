package main

// GateRoute 是一次门调用的路由结果。纯值，不读文件、不持锁。
type GateRoute struct {
	Slot   string // system | module | missing
	Module string // Slot=module 时是占有人
	Reason string // owner-down / no-owner / placeholder-missing / self-call
}

// ResolveGate 照设计文档 §10.2 的七行表算路由：
//   - 多播门：有占有人就全员走占有人（链），没有就回默认槽位；
//   - single + system：采用者含我且占有人在跑 → 门模组；否则系统；
//   - single + placeholder：有占有人 → 门模组；没有 → missing（不跨槽位回退）。
//
// 调用方负责判断“占有人是否在跑”，没在跑时传 hasOccupant=false，
// 本函数会给出 owner-down 作为审计原因（采用者仍在名单里）。
func ResolveGate(spec GateSpec, occupant gateOccupant, hasOccupant bool, agent string, adopters []string) GateRoute {
	if spec.Kind == GateMulti {
		if hasOccupant {
			return GateRoute{Slot: "module", Module: occupant.Module}
		}
		if spec.Slot == GatePlaceholder {
			return GateRoute{Slot: "missing", Reason: "placeholder-missing"}
		}
		return GateRoute{Slot: "system"}
	}
	if spec.Slot == GatePlaceholder {
		if hasOccupant {
			return GateRoute{Slot: "module", Module: occupant.Module}
		}
		return GateRoute{Slot: "missing", Reason: "placeholder-missing"}
	}
	// single + system
	if hasOccupant {
		if gateAdopted(adopters, agent) {
			return GateRoute{Slot: "module", Module: occupant.Module}
		}
		return GateRoute{Slot: "system"}
	}
	if gateAdopted(adopters, agent) {
		return GateRoute{Slot: "system", Reason: "owner-down"}
	}
	return GateRoute{Slot: "system"}
}

func gateAdopted(adopters []string, agent string) bool {
	if agent == "" {
		return false
	}
	for _, slug := range adopters {
		if slug == agent {
			return true
		}
	}
	return false
}
