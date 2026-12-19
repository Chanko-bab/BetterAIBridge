package main

import (
	"strings"
)

// relationLayerBudgetRunes 是「我对这个对象」那一层的硬上限。
// 只注入当前回复对象；回合结束即断，不做跨轮缓存。
const relationLayerBudgetRunes = 300

// RelationLayer 生成当前回复对象的一层印象，给 prompt 用；没有卡返回空。
// 红线：只读本机记忆，任何模组都拿不到这个函数。
func (s *Store) RelationLayer(slug, objectID, display string) string {
	objectID = strings.TrimSpace(objectID)
	if objectID == "" {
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
	var b strings.Builder
	b.WriteString("我对「" + name + "」的印象")
	if r := strings.TrimSpace(card.Relation); r != "" {
		b.WriteString("\n- 关系：" + r)
	}
	if f := strings.TrimSpace(card.Feel); f != "" {
		b.WriteString("\n- 感觉：" + f)
	}
	if len(card.Facts) > 0 {
		parts := make([]string, 0, 6)
		for _, fact := range card.Facts {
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
	if seen := strings.TrimSpace(card.LastSeenAt); seen != "" {
		if len(seen) >= 10 {
			seen = seen[:10]
		}
		b.WriteString("\n- 最近一次：" + seen)
	}
	return trimRunes(b.String(), relationLayerBudgetRunes)
}

// objectBlock 把关系层包成提示词段；空串整段丢弃。
func objectBlock(body string) string {
	body = strings.TrimSpace(body)
	if body == "" {
		return ""
	}
	return "# 我和这个对象\n" + body
}
