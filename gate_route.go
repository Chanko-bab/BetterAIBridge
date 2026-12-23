package main

// GateRoute 是一次门调用的路由结果。纯值，不读文件、不持锁。
type GateRoute struct {
	Slot   string // system | module | missing
	Module string // Slot=module 时是占有人
	Reason string // owner-down / no-owner / placeholder-missing / self-call
}

// ResolveGate 按“选中的使用者”统一算路由（所有门类型同一规则）：
//   - 选中且占有人在跑 → 门模组；未选中 → 默认槽位；
//   - placeholder：选中但无占有人 → missing（不跨槽位回退）；
//   - system：选中但占有人没跑 → 系统（owner-down）；
//   - multi 仍按单人独占，不按使用者分实现。
//
// 调用方负责判断“占有人是否在跑”，没在跑时传 hasOccupant=false，
// 本函数会给出 owner-down 作为审计原因（使用者仍在名单里）。
func ResolveGate(spec GateSpec, occupant gateOccupant, hasOccupant bool, agent string, adopters []string) GateRoute {
	// 四类门统一：只有被选中的使用者才走新门；未选中者走默认槽位。
	// placeholder 没有系统实现：未选中者（以及选中但无占有人）都是 missing。
	adopted := gateAdopted(adopters, agent)
	if hasOccupant {
		if adopted {
			return GateRoute{Slot: "module", Module: occupant.Module}
		}
		if spec.Slot == GatePlaceholder {
			return GateRoute{Slot: "missing", Reason: "placeholder-missing"}
		}
		return GateRoute{Slot: "system"}
	}
	if spec.Slot == GatePlaceholder {
		return GateRoute{Slot: "missing", Reason: "placeholder-missing"}
	}
	if adopted {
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
