package main

import (
	"fmt"
	"strings"
)

// relationObjectContent 是关系网对象内容与“功能对象提示词”的唯一生成器。
// 页面直接渲染该文本；回复对象时也注入同一段文本。
// 一个对象一份简要摘要：主来源结识日期/位置、其他位置上的同一对象别名、关系、最新感觉、
// 一到两件主要事件。不展示聊天流水、facts、类型徽章或逐位置摘要。
func relationObjectContent(card RelationCard) string {
	ensureRelationSlices(&card)
	name := strings.TrimSpace(card.Display)
	if name == "" {
		name = strings.TrimSpace(card.ID)
	}
	if name == "" {
		name = "对象"
	}
	origins := card.Slices
	primaryIdx := 0
	primarySeen := ""
	for i := range origins {
		seen := relationSliceFirstSeen(origins[i])
		if seen == "" {
			continue
		}
		if primarySeen == "" || seen < primarySeen {
			primarySeen = seen
			primaryIdx = i
		}
	}
	primary := origins[primaryIdx]
	first := relationSeenDate(relationSliceFirstSeen(primary))
	if first == "" {
		first = "—"
	}
	primaryLabel := primary.PositionLabel()
	var b strings.Builder
	b.WriteString("对象：" + name)
	fmt.Fprintf(&b, "\n结识于 %s，来自 %s", first, primaryLabel)
	// 其他位置只说明“与那个位置下的具体对象是同一个”，不重复摘要。
	seenPositions := map[string]bool{primaryLabel: true}
	for i, sl := range origins {
		if i == primaryIdx {
			continue
		}
		label := sl.PositionLabel()
		if seenPositions[label] {
			continue
		}
		seenPositions[label] = true
		otherDisplay := strings.TrimSpace(sl.ObjectDisplay)
		if otherDisplay == "" {
			otherDisplay = name
		}
		fmt.Fprintf(&b, "\n与 %s 下的「%s」是同一个", label, otherDisplay)
	}
	relation := normalizeBriefRelation(card.Relation)
	if relation == "" {
		relation = "不认识或还不熟"
	}
	feel := trimRunes(strings.TrimSpace(card.Feel), relationFeelLimit)
	if feel == "" {
		feel = "暂无"
	}
	events := normalizeRelationBriefEvents(card.Events)
	eventText := strings.Join(events, "；")
	if eventText == "" {
		eventText = "暂无"
	}
	b.WriteString("\n与关系是：" + relation)
	b.WriteString("\n对其的感觉是：" + feel)
	b.WriteString("\n有关的事件有：" + eventText)
	return b.String()
}
