package main

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// reconcileRelationFromHub 只用 InfoStore 历史校对「来源位置」和「结识日期」：
//   - 旧关系片的位置名对齐到实际窗口名（如 [minichat][MiniChat] 而不是功能名 [共处聊天]）；
//   - 旧对象没有 FirstSeenAt 时，用 Hub 中该对象最早一条历史取“结识于”日期；
//   - 绝不把聊天原文/逐条事件写进关系网（关系网只保存简要摘要）。
//
// 只处理非用户对象、只补缺；没有变化不写盘。
func (s *Store) reconcileRelationFromHub(slug string) error {
	slug = strings.TrimSpace(slug)
	if s == nil || slug == "" {
		return nil
	}
	hubPath := filepath.Join(s.AgentDir(slug), "entity", "state", "message_hub.jsonl")
	f, err := os.Open(hubPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer f.Close()
	rows := make([]HubEvent, 0, 128)
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 4<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var e HubEvent
		if json.Unmarshal([]byte(line), &e) == nil {
			rows = append(rows, e)
		}
	}
	if len(rows) == 0 {
		return nil
	}

	relationWriteMu.Lock()
	defer relationWriteMu.Unlock()
	file, err := s.loadRelationFile(slug)
	if err != nil {
		return err
	}
	now := time.Now()
	changed := false
	for i := range file.Objects {
		card := &file.Objects[i]
		if relationUserObject(*card) {
			continue
		}
		if !strings.HasPrefix(strings.TrimSpace(card.ID), "agent:") {
			continue
		}
		display := strings.TrimSpace(card.Display)
		if display == "" {
			continue
		}
		for j := range card.Slices {
			sl := &card.Slices[j]
			module := strings.TrimSpace(sl.Module)
			if module == "" {
				continue
			}
			source := "pbab:" + module
			matched := make([]HubEvent, 0, 8)
			for _, e := range rows {
				if strings.TrimSpace(e.Source) != source {
					continue
				}
				actor := strings.TrimSpace(e.Actor)
				// 只取该其他成员自己的历史；本智能体/用户的行不是该对象的位置证据。
				if actor != display || actor == ActorAgent || actor == "我" || actor == ActorUser {
					continue
				}
				matched = append(matched, e)
			}
			if len(matched) == 0 {
				continue
			}
			newFunction := ""
			earliest, latest := "", ""
			for _, e := range matched {
				if fn := strings.TrimSpace(e.Function); fn != "" {
					newFunction = fn
				}
				at := relationEventAt(e.At, now)
				if earliest == "" || at < earliest {
					earliest = at
				}
				if latest == "" || at > latest {
					latest = at
				}
			}
			if newFunction != "" && newFunction != strings.TrimSpace(sl.Function) {
				sl.Function = newFunction
				changed = true
			}
			if sl.ObjectDisplay == "" {
				sl.ObjectDisplay = display
				changed = true
			}
			if earliest != "" && pickEarlier(sl.FirstSeenAt, earliest) != sl.FirstSeenAt {
				sl.FirstSeenAt = earliest
				changed = true
			}
			if latest != "" && pickLater(sl.LastSeenAt, latest) != sl.LastSeenAt {
				sl.LastSeenAt = latest
				changed = true
			}
		}
	}
	if !changed {
		return nil
	}
	for i := range file.Objects {
		card := &file.Objects[i]
		card.FirstSeenAt = relationCardFirstSeen(*card)
		card.UpdatedAt = now.Format(time.RFC3339)
	}
	file.Version = relationFileVersion
	return writeJSONAtomic(s.relationPath(slug), file, 0o644)
}
