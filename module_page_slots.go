package main

// W4-T3：运行时加栏。作者声明的栏是静态的；用户/模组运行期加的栏落 modules/<id>/page.json，
// 与清单合并后由前端渲染。上限 20；删除后的空位优先复用。

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const modulePageSlotsMax = 20

// ModuleSlotView 是运行期加的一栏；ID 形如 slot-1。
type ModuleSlotView struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type pageSlotsFile struct {
	Version int              `json:"version"`
	Slots   []ModuleSlotView `json:"slots"`
}

func (s *Store) pageSlotsPath(id string) string {
	return filepath.Join(s.moduleStateBase(id), "page.json")
}

// ModulePageSlots 读运行期加栏；坏文件退回空表（不阻断页面）。
func (s *Store) ModulePageSlots(id string) ([]ModuleSlotView, error) {
	id = strings.TrimSpace(id)
	if _, err := s.getModule(id); err != nil {
		return nil, err
	}
	f := pageSlotsFile{Version: 1}
	raw, err := os.ReadFile(s.pageSlotsPath(id))
	if err != nil {
		if os.IsNotExist(err) {
			return []ModuleSlotView{}, nil
		}
		return nil, err
	}
	if err := json.Unmarshal(trimBOM(raw), &f); err != nil || f.Slots == nil {
		return []ModuleSlotView{}, nil
	}
	return f.Slots, nil
}

func (s *Store) saveModulePageSlots(id string, slots []ModuleSlotView) error {
	f := pageSlotsFile{Version: 1, Slots: slots}
	if f.Slots == nil {
		f.Slots = []ModuleSlotView{}
	}
	raw, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(s.pageSlotsPath(id), raw, 0o644)
}

// AddModulePageSlot 加一栏：ID 用最小的空闲 slot-N，标题必填且去空白。
func (s *Store) AddModulePageSlot(id, title string) (ModuleSlotView, error) {
	id = strings.TrimSpace(id)
	title = strings.TrimSpace(title)
	if title == "" {
		return ModuleSlotView{}, fmt.Errorf("栏标题为空")
	}
	if utf8Len := len([]rune(title)); utf8Len > 40 {
		return ModuleSlotView{}, fmt.Errorf("栏标题过长（最多 40 字）")
	}
	slots, err := s.ModulePageSlots(id)
	if err != nil {
		return ModuleSlotView{}, err
	}
	if len(slots) >= modulePageSlotsMax {
		return ModuleSlotView{}, fmt.Errorf("运行期加栏已达上限 %d", modulePageSlotsMax)
	}
	used := map[string]bool{}
	for _, it := range slots {
		used[it.ID] = true
	}
	next := 1
	for used[fmt.Sprintf("slot-%d", next)] {
		next++
	}
	slot := ModuleSlotView{ID: fmt.Sprintf("slot-%d", next), Title: title}
	slots = append(slots, slot)
	sort.Slice(slots, func(i, j int) bool { return slots[i].ID < slots[j].ID })
	if err := s.saveModulePageSlots(id, slots); err != nil {
		return ModuleSlotView{}, err
	}
	return slot, nil
}

// RemoveModulePageSlot 删一栏；不存在报错。
func (s *Store) RemoveModulePageSlot(id, slotID string) error {
	slotID = strings.TrimSpace(slotID)
	slots, err := s.ModulePageSlots(id)
	if err != nil {
		return err
	}
	out := make([]ModuleSlotView, 0, len(slots))
	found := false
	for _, it := range slots {
		if it.ID == slotID {
			found = true
			continue
		}
		out = append(out, it)
	}
	if !found {
		return fmt.Errorf("没有这一栏：%s", slotID)
	}
	return s.saveModulePageSlots(id, out)
}

// ---- AppService 包装 ----

func (s *AppService) ModulePageSlots(id string) ([]ModuleSlotView, error) {
	return s.store.ModulePageSlots(id)
}

func (s *AppService) AddModulePageSlot(id, title string) (ModuleSlotView, error) {
	return s.store.AddModulePageSlot(id, title)
}

func (s *AppService) RemoveModulePageSlot(id, slotID string) error {
	return s.store.RemoveModulePageSlot(id, slotID)
}
