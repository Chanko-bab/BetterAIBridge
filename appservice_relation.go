package main

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 面板只读接口：关系网与记事本。红线：模组没有任何入口，
// 这里只给当前智能体（a.slug）自己的数据。

// RelationCards 返回当前智能体的全部对象卡（按最近见面倒序）。
func (a *AppService) RelationCards() ([]RelationCard, error) {
	if a == nil || a.store == nil || a.slug == "" {
		return nil, nil
	}
	// 旧关系片补历史事件/对齐实际窗口名；只补缺、不重复，不依赖小模型。
	_ = a.store.reconcileRelationFromHub(a.slug)
	cards, err := a.store.RelationCards(a.slug)
	if err != nil {
		return nil, err
	}
	// 关系网只记录模组/功能对象；用户身份与关系在创建时的人格/关系提示词里，
	// 不属于关系网对象（也不应出现在关系网视图）。
	filtered := make([]RelationCard, 0, len(cards))
	for _, card := range cards {
		if relationUserObject(card) {
			continue
		}
		filtered = append(filtered, card)
	}
	cards = filtered
	for i := range cards {
		// 关系网页面与回复提示词共用同一生成器：API 直接下发同一段 content。
		cards[i].Content = relationObjectContent(cards[i])
	}
	sort.SliceStable(cards, func(i, j int) bool {
		return cards[i].LastSeenAt > cards[j].LastSeenAt
	})
	return cards, nil
}

// DiaryDays 返回最近有日记的日子（YYYY-MM-DD，倒序），最多 limit 天。
func (a *AppService) DiaryDays(limit int) ([]string, error) {
	if a == nil || a.store == nil || a.slug == "" {
		return nil, nil
	}
	if limit <= 0 || limit > 60 {
		limit = 7
	}
	dir := filepath.Join(a.store.AgentDir(a.slug), "entity", "notes")
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	days := make([]string, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasPrefix(name, "diary-") || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		day := strings.TrimSuffix(strings.TrimPrefix(name, "diary-"), ".jsonl")
		if _, err := time.ParseInLocation("2006-01-02", day, time.Local); err != nil {
			continue
		}
		days = append(days, day)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(days)))
	if len(days) > limit {
		days = days[:limit]
	}
	return days, nil
}

// DiaryEntries 读某一天的日记（按时间正序）。
func (a *AppService) DiaryEntries(day string) ([]DiaryEntry, error) {
	if a == nil || a.store == nil || a.slug == "" {
		return nil, nil
	}
	day = strings.TrimSpace(day)
	at, err := time.ParseInLocation("2006-01-02", day, time.Local)
	if err != nil {
		return nil, nil
	}
	return a.store.DiaryEntries(a.slug, at)
}
