package main

import (
	"strings"
	"time"
)

// module_relation.go：模组对象进入宿主关系网，以及再次遇到时按位置片取回提示。
//
// 红线不变：关系网只由宿主读写，模组没有关系网接口。模组只提供稳定对象
// ID、昵称和可选的宿主身份映射；写入/读取提示都在宿主侧完成。

// moduleObjectRelationID 把模组对象映射为关系网卡片 ID。
// self=false 表示这个对象就是当前智能体自己，不建关系卡。
func moduleObjectRelationID(moduleID, currentAgent string, o ModuleObject) (id string, usable bool) {
	ref := strings.TrimSpace(o.HostRef)
	if kind, slug, ok := strings.Cut(ref, ":"); ok {
		kind, slug = strings.ToLower(strings.TrimSpace(kind)), strings.TrimSpace(slug)
		switch kind {
		case "agent", "member":
			if slug == "current" {
				slug = currentAgent
			}
			if slug == "" || slug == currentAgent {
				return "", false
			}
			return "agent:" + slug, true
		case "user":
			// 用户关系在创建智能体时就已在人格/关系提示词里；用户不是模组
			// 功能对象，也不该被拉进关系网或作为功能对象提示词注入。
			return "", false
		}
	}
	local := strings.TrimSpace(o.ID)
	if local == "" {
		return "", false
	}
	// 模块内普通对象加命名空间，避免与宿主对象卡（agent:/user:/third: 等）撞 ID。
	return "third:pbab:" + strings.TrimSpace(moduleID) + ":" + local, true
}

func moduleObjectDisplay(o ModuleObject) string {
	if d := strings.TrimSpace(o.Display); d != "" {
		return d
	}
	return strings.TrimSpace(o.ID)
}

// moduleEventRelationObjects 把一条房间/模组事件里的对象身份解析成可登记的
// ModuleObject：显式 object 走功能声明对象；否则用户跳过，成员按宿主身份映射。
// 只做身份解析，不写关系网，供入站登记与回复提示词共用。
func (s *Store) moduleEventRelationObjects(targetSlug string, inst FunctionInstance, e moduleReplyEvent) []ModuleObject {
	if s == nil {
		return nil
	}
	if raw := strings.TrimSpace(e.Object); raw != "" {
		if o, ok := resolveModuleObject(inst, raw); ok {
			return []ModuleObject{o}
		}
		display := strings.TrimSpace(e.ObjectDisplay)
		if display == "" {
			display = strings.TrimSpace(e.Name)
		}
		if display == "" {
			display = strings.TrimSpace(e.Actor)
		}
		if display == "" {
			display = raw
		}
		return []ModuleObject{{ID: raw, Display: display, HostRef: strings.TrimSpace(e.HostRef)}}
	}
	if moduleEventKind(e) == "user" {
		return nil
	}
	slug := strings.TrimSpace(e.Slug)
	name := strings.TrimSpace(e.Name)
	if name == "" {
		name = strings.TrimSpace(e.Actor)
	}
	hostRef := strings.TrimSpace(e.HostRef)
	if strings.HasPrefix(strings.ToLower(hostRef), "user:") {
		return nil
	}
	if hostRef == "" && slug != "" {
		if _, err := s.Get(slug); err == nil {
			hostRef = "agent:" + slug
		}
	}
	if slug == targetSlug && (hostRef == "" || hostRef == "agent:"+targetSlug) {
		return nil
	}
	id := slug
	if id == "" {
		id = name
	}
	if id == "" {
		return nil
	}
	if name == "" {
		name = id
	}
	return []ModuleObject{{ID: id, Display: name, HostRef: hostRef}}
}

// moduleObjectRelationForEvents 给模块回复构造「功能对象提示词」：只取当前
// 定位下非用户、非自己的对象关系片；没有内容时返回空，不注入空壳。
func (s *Store) moduleObjectRelationForEvents(m ModuleManifest, inst FunctionInstance, targetSlug string, events []moduleReplyEvent) string {
	if s == nil {
		return ""
	}
	// 旧对象片先补 Hub 历史事件/对齐窗口名，保证页面与提示词内容一致。
	_ = s.reconcileRelationFromHub(targetSlug)
	seen := map[string]bool{}
	parts := make([]string, 0, 2)
	for _, e := range events {
		for _, o := range s.moduleEventRelationObjects(targetSlug, inst, e) {
			relID, usable := moduleObjectRelationID(m.ID, targetSlug, o)
			if !usable || seen[relID] || strings.HasPrefix(relID, "user:") {
				continue
			}
			seen[relID] = true
			card, ok, err := s.RelationCard(targetSlug, relID)
			if err != nil || !ok {
				continue
			}
			// 关系网内容与回复提示词同源：整段对象（所有位置）原样注入，首次也带。
			if content := strings.TrimSpace(relationObjectContent(card)); content != "" {
				parts = append(parts, content)
			}
		}
	}
	return strings.Join(parts, "\n\n")
}

// moduleReplyObjectsForEvents 去重列出本轮/房间历史里可观察的非用户对象（供回复后
// 异步关系观察器更新对象级简要摘要）。用户与自己不在列。
func (s *Store) moduleReplyObjectsForEvents(m ModuleManifest, inst FunctionInstance, targetSlug string, events []moduleReplyEvent) []moduleReplyObject {
	if s == nil {
		return nil
	}
	seen := map[string]bool{}
	out := make([]moduleReplyObject, 0, 2)
	for _, e := range events {
		for _, o := range s.moduleEventRelationObjects(targetSlug, inst, e) {
			relID, usable := moduleObjectRelationID(m.ID, targetSlug, o)
			if !usable || strings.HasPrefix(relID, "user:") || seen[relID] {
				continue
			}
			seen[relID] = true
			out = append(out, moduleReplyObject{ID: relID, Display: moduleObjectDisplay(o)})
		}
	}
	return out
}

// observeModuleObject 在一次模组事件投递时登记对象位置片。第一次只创建，
// 第二次同位置 Upsert 会把片 revision 增到 2，供之后的关系层判断“再次遇到”。
func (s *Store) observeModuleObject(m ModuleManifest, inst FunctionInstance, agentSlug string, o ModuleObject) error {
	return s.observeModuleObjectAt(m, inst, agentSlug, o, "", "")
}

// observeModuleObjectAt 登记对象在某个位置上的来源（origin）：实际窗口名、该位置上的
// 本地对象 ID/显示名、首次遇到时间。关系/感觉/事件摘要是对象级，不在这里写。
// function 为空用功能名；firstSeenAt 为空用当前时间。
func (s *Store) observeModuleObjectAt(m ModuleManifest, inst FunctionInstance, agentSlug string, o ModuleObject, function, firstSeenAt string) error {
	agentSlug = strings.TrimSpace(agentSlug)
	if agentSlug == "" {
		return nil
	}
	relID, ok := moduleObjectRelationID(m.ID, agentSlug, o)
	if !ok {
		return nil
	}
	display := moduleObjectDisplay(o)
	if display == "" {
		return nil
	}
	now := time.Now()
	nowStr := now.Format(time.RFC3339)
	function = strings.TrimSpace(function)
	if function == "" {
		function = moduleWindowLabel(inst)
	}
	slice := RelationSlice{
		Module: m.ID, Instance: inst.ID, Function: function,
		ObjectID: strings.TrimSpace(o.ID), ObjectDisplay: display,
		UpdatedAt: nowStr,
	}
	if strings.TrimSpace(firstSeenAt) != "" {
		slice.FirstSeenAt = relationEventAt(firstSeenAt, now)
	}
	_, err := s.UpsertRelationSlice(agentSlug, relID, display, relationKindOf(relID), slice)
	return err
}

// moduleObjectRelationLayer 读取某对象在当前 [模组][功能] 位置的关系片。
// 首次遇到（片 revision=1 且没有实义内容）不注入；再次遇到或已有内容时才注入。
func (s *Store) moduleObjectRelationLayer(agentSlug, relID, display, moduleID, instanceID, function string) string {
	card, ok, err := s.RelationCard(agentSlug, relID)
	if err != nil || !ok || len(card.Slices) == 0 {
		return ""
	}
	var slice RelationSlice
	found := false
	for _, sl := range card.Slices {
		if strings.TrimSpace(sl.Module) == strings.TrimSpace(moduleID) &&
			strings.TrimSpace(sl.Instance) == strings.TrimSpace(instanceID) &&
			strings.TrimSpace(sl.Function) == strings.TrimSpace(function) {
			slice, found = sl, true
			break
		}
	}
	if !found {
		return ""
	}
	if slice.Revision < 2 && strings.TrimSpace(slice.Relation) == "" &&
		strings.TrimSpace(slice.Feel) == "" && len(slice.Facts) == 0 {
		return ""
	}
	name := strings.TrimSpace(display)
	if name == "" {
		name = strings.TrimSpace(card.Display)
	}
	if name == "" {
		name = "对方"
	}
	var b strings.Builder
	b.WriteString("我对「" + name + "」的印象")
	if label := slice.PositionLabel(); label != "" {
		b.WriteString("（" + label + "）")
	}
	if r := strings.TrimSpace(slice.Relation); r != "" {
		b.WriteString("\n- 关系：" + r)
	}
	if f := strings.TrimSpace(slice.Feel); f != "" {
		b.WriteString("\n- 感觉：" + f)
	}
	if len(slice.Facts) > 0 {
		parts := make([]string, 0, 6)
		for _, fact := range slice.Facts {
			k, v := strings.TrimSpace(fact.Key), strings.TrimSpace(fact.Value)
			if k == "" && v == "" {
				continue
			}
			switch {
			case k == "":
				parts = append(parts, v)
			case v == "":
				parts = append(parts, k)
			default:
				parts = append(parts, k+"："+v)
			}
			if len(parts) >= 6 {
				break
			}
		}
		if len(parts) > 0 {
			b.WriteString("\n- 知道的：" + strings.Join(parts, "；"))
		}
	}
	if seenAt := strings.TrimSpace(slice.LastSeenAt); seenAt != "" {
		if len(seenAt) >= 10 {
			seenAt = seenAt[:10]
		}
		b.WriteString("\n- 最近一次：" + seenAt)
	}
	return trimRunes(b.String(), relationLayerBudgetRunes)
}

// moduleObjectRelationsForBatch 给本批事件里出现的对象取关系提示；同一对象只取一次。
func (s *Store) moduleObjectRelationsForBatch(m ModuleManifest, b *aggBatch, inst FunctionInstance, window string, events []aggEvent) string {
	if m.Protocol < 2 || strings.TrimSpace(b.key.Member) == "" {
		return ""
	}
	seen := map[string]bool{}
	parts := make([]string, 0, 2)
	for _, e := range events {
		rawID := strings.TrimSpace(e.ObjectID)
		if rawID == "" || seen[rawID] {
			continue
		}
		seen[rawID] = true
		o, ok := resolveModuleObject(inst, rawID)
		if !ok {
			continue
		}
		relID, usable := moduleObjectRelationID(m.ID, b.key.Member, o)
		if !usable {
			continue
		}
		layer := s.moduleObjectRelationLayer(b.key.Member, relID, moduleObjectDisplay(o), m.ID, inst.ID, window)
		if layer != "" {
			parts = append(parts, layer)
		}
	}
	return strings.Join(parts, "\n\n")
}

// moduleReplyObject 是宿主交给内核的已映射对象引用（供回复后的异步关系观察）。
type moduleReplyObject struct {
	ID      string `json:"id"`
	Display string `json:"display,omitempty"`
}

// moduleReplyObjectsForBatch 去重列出本批事件里可观察的宿主对象身份。
func (s *Store) moduleReplyObjectsForBatch(m ModuleManifest, b *aggBatch, inst FunctionInstance, events []aggEvent) []moduleReplyObject {
	if m.Protocol < 2 || strings.TrimSpace(b.key.Member) == "" {
		return nil
	}
	seen := map[string]bool{}
	out := make([]moduleReplyObject, 0, len(events))
	for _, e := range events {
		rawID := strings.TrimSpace(e.ObjectID)
		if rawID == "" || seen[rawID] {
			continue
		}
		seen[rawID] = true
		o, ok := resolveModuleObject(inst, rawID)
		if !ok {
			continue
		}
		relID, usable := moduleObjectRelationID(m.ID, b.key.Member, o)
		if !usable {
			continue
		}
		out = append(out, moduleReplyObject{ID: relID, Display: moduleObjectDisplay(o)})
	}
	return out
}
