package main

import (
	"strings"
	"time"
)

// 记事本页（只读快照）的面板接口。红线：这里只有读；没有新建/编辑/删除/
// 导入/刷新等写入口，也不给模组任何路由或方法。

// ImportantMemoryView 是快照里的一条事实：页面只展示这些字段。
type ImportantMemoryView struct {
	ID          string   `json:"id"`
	At          string   `json:"at"` // 记为重要记忆的时刻（不是事件发生时间）
	Title       string   `json:"title,omitempty"`
	Text        string   `json:"text"`
	Importance  int      `json:"importance"` // 3..5
	Objects     []string `json:"objects,omitempty"`
	ObjectNames []string `json:"objectNames,omitempty"` // 与 Objects 对齐；空 = 关系卡已不在
	Origin      string   `json:"origin,omitempty"`      // brain | legacy-diary
}

// ImportantMemorySnapshot 是页面打开时的一份只读事实快照。
type ImportantMemorySnapshot struct {
	ReadAt string                `json:"readAt"` // 本地时间 YYYY-MM-DD HH:MM
	Total  int                   `json:"total"`
	Items  []ImportantMemoryView `json:"items"`
}

// ImportantMemories 返回当前智能体重要记忆文件夹的只读快照：按时间（at）倒序；
// 只读，不提供任何写方法。旧 diary 的幂等迁入/兜底合并在 Store.ImportantMemories
// 内完成（按 id 去重、文件夹优先），这里不再写盘。
func (a *AppService) ImportantMemories() (ImportantMemorySnapshot, error) {
	snap := ImportantMemorySnapshot{
		ReadAt: time.Now().Format("2006-01-02 15:04"),
		Items:  []ImportantMemoryView{},
	}
	if a == nil || a.store == nil || strings.TrimSpace(a.slug) == "" {
		return snap, nil
	}
	slug := strings.TrimSpace(a.slug)
	memories, err := a.store.ImportantMemories(slug)
	if err != nil {
		return snap, err
	}

	// 对象只存关系卡 id；展示名按当前关系卡现查。卡不在了就留空，页面显示
	// “对象已不在关系网”，不级联删重要记忆。
	names := map[string]string{}
	if cards, cardErr := a.store.RelationCards(slug); cardErr == nil {
		for _, card := range cards {
			id := strings.TrimSpace(card.ID)
			name := strings.TrimSpace(card.Display)
			if id != "" && name != "" {
				names[id] = name
			}
		}
	}

	for _, m := range memories {
		view := ImportantMemoryView{
			ID:         m.ID,
			At:         m.At,
			Title:      m.Title,
			Text:       m.Text,
			Importance: m.Importance,
			Origin:     m.Origin,
		}
		for _, rawID := range m.Objects {
			id := strings.TrimSpace(rawID)
			if id == "" {
				continue
			}
			view.Objects = append(view.Objects, id)
			view.ObjectNames = append(view.ObjectNames, names[id])
		}
		snap.Items = append(snap.Items, view)
	}
	snap.Total = len(snap.Items)
	return snap, nil
}
