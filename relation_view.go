package main

import (
	"strings"
)

// relationLayerBudgetRunes 是「我对这个对象」那一层的硬上限。
// 用户（user:owner）常驻；模组对象暂未接入（R2），先保留他人层旧行为。
const relationLayerBudgetRunes = 300

// RelationLayer 生成当前回复对象的一层印象，给 prompt 用；没有卡返回空。
// 本地 user:owner：优先取 [BAB][对话] 位置片（常驻关系）；没有该片时退回卡片旧字段。
// 其他对象（他人/模组层）：保持旧行为，用卡片级字段，不因位置片改造丢内容。
// 红线：只读本机记忆，任何模组都拿不到这个函数。
func (s *Store) RelationLayer(slug, objectID, display string) string {
	objectID = strings.TrimSpace(objectID)
	if objectID == "" {
		return ""
	}
	// 用户不是关系网对象；用户关系由创建时 relationBlock/人格提示词提供。
	if strings.HasPrefix(objectID, "user:") {
		return ""
	}
	card, ok, err := s.RelationCard(slug, objectID)
	if err != nil || !ok {
		return ""
	}
	name := strings.TrimSpace(display)
	if name == "" {
		name = strings.TrimSpace(card.Display)
	}
	if name == "" {
		name = "对方"
	}

	slice, useSlice := relationLayerSlice(card, objectID)
	relation, feel, facts, seen := card.Relation, card.Feel, card.Facts, card.LastSeenAt
	var b strings.Builder
	b.WriteString("我对「" + name + "」的印象")
	if useSlice {
		// 带位置片：标明这一片来自哪个 [模组][功能]（本地片为 [BAB][对话]）。
		if label := slice.PositionLabel(); label != "" {
			b.WriteString("（" + label + "）")
		}
		relation, feel, facts, seen = slice.Relation, slice.Feel, slice.Facts, slice.LastSeenAt
	}
	if r := strings.TrimSpace(relation); r != "" {
		b.WriteString("\n- 关系：" + r)
	}
	if f := strings.TrimSpace(feel); f != "" {
		b.WriteString("\n- 感觉：" + f)
	}
	if len(facts) > 0 {
		parts := make([]string, 0, 6)
		for _, fact := range facts {
			k := strings.TrimSpace(fact.Key)
			v := strings.TrimSpace(fact.Value)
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
	if seenAt := strings.TrimSpace(seen); seenAt != "" {
		if len(seenAt) >= 10 {
			seenAt = seenAt[:10]
		}
		b.WriteString("\n- 最近一次：" + seenAt)
	}
	return trimRunes(b.String(), relationLayerBudgetRunes)
}

// relationLayerSlice 决定这一层用哪一片：
//   - user:owner：本地 [BAB][对话] 片优先；没有本地片时用现有首片（旧卡派生），再不行用旧字段；
//   - 其他对象：保持旧行为（用卡片级字段），不改变他人/模组层。
func relationLayerSlice(card RelationCard, objectID string) (RelationSlice, bool) {
	if objectID != "user:owner" {
		return RelationSlice{}, false
	}
	if sl, ok := card.localSlice(); ok {
		return sl, true
	}
	if len(card.Slices) > 0 {
		return card.Slices[0], true
	}
	return RelationSlice{}, false
}

// objectBlock 把关系层包成提示词段；空串整段丢弃。
func objectBlock(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	return "# 我和这个对象\n" + body
}
