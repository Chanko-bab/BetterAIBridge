package main

import (
	"fmt"
	"sync"
)

// gateOccupant 是某扇门当前的占有人（运行时，不落盘）。
type gateOccupant struct {
	Module  string
	Version int
}

// gateBook 是 BAB级的门占用表：一扇门一个占有人（multi 门也是这样登记，
// 链的顺序在启用顺序里另记）。
type gateBook struct {
	mu        sync.Mutex
	occupants map[string]gateOccupant
}

func (b *gateBook) ensure() {
	if b.occupants == nil {
		b.occupants = map[string]gateOccupant{}
	}
}

// occupy 让 module 占住 name；已被别的模组占用时返回冲突错误。
// 占位门不做版本校验（契约未冻结）；system 门要求声明版本与清单一致。
func (b *gateBook) occupy(spec GateSpec, module string, version int) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.ensure()
	if cur, ok := b.occupants[spec.Name]; ok {
		if cur.Module == module {
			return nil // 幂等：启用/启动两次占同一扇门
		}
		return fmt.Errorf("%s 已被 %s 占用", spec.Name, cur.Module)
	}
	if spec.Slot == GateSystem && spec.Version > 0 && version != spec.Version {
		return fmt.Errorf("%s 契约 v%d，模组声明 v%d", spec.Name, spec.Version, version)
	}
	b.occupants[spec.Name] = gateOccupant{Module: module, Version: version}
	return nil
}

// release 只释放自己占的门；别的模组占着时不动。
func (b *gateBook) release(name, module string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	cur, ok := b.occupants[name]
	if !ok || cur.Module != module {
		return
	}
	delete(b.occupants, name)
}

func (b *gateBook) get(name string) (gateOccupant, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	cur, ok := b.occupants[name]
	return cur, ok
}

func (b *gateBook) snapshot() map[string]gateOccupant {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make(map[string]gateOccupant, len(b.occupants))
	for k, v := range b.occupants {
		out[k] = v
	}
	return out
}

func (b *gateBook) occupiedBy(module string) []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]string, 0, 4)
	for name, occ := range b.occupants {
		if occ.Module == module {
			out = append(out, name)
		}
	}
	return out
}

// OccupyGate 供启用/启动路径调用：校验门存在后登记占有人。
func (s *Store) OccupyGate(name, module string, version int) error {
	spec, ok := GateSpecByName(name)
	if !ok {
		return fmt.Errorf("未知的门：%s；现有门：%s", name, GateNamesText())
	}
	return s.gates.occupy(spec, module, version)
}

// ReleaseGate 供停用/卸载/崩溃清理调用；只释放自己占的门。
func (s *Store) ReleaseGate(name, module string) {
	s.gates.release(name, module)
}

// GateOccupant 返回某扇门当前的占有人（运行时）。
func (s *Store) GateOccupant(name string) (gateOccupant, bool) {
	return s.gates.get(name)
}
