package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 场景（Scene）：智能体现在“在哪”。默认 BAB 表示宿主机本身；
// 用户可以在创建向导末页或设置页改成一个具体的场景名（家、学校……）。
//
// 场景是更迭性的：改一次就在 entity/state/scene.json 追加一段，同名改回
// 也算新的一段。历史段用来解释“那时在哪”，也给日志摘要加一行“当天场景”。
//
// 文件：<agent>/entity/state/scene.json
//
//	{"current":"BAB","segments":[{"name":"BAB","startedAt":"2026-12-11T19:50:00+08:00"}]}
const sceneDefault = "BAB"

type SceneSegment struct {
	Name      string `json:"name"`
	StartedAt string `json:"startedAt"`
}

type SceneState struct {
	Current  string         `json:"current"`
	Segments []SceneSegment `json:"segments,omitempty"`
}

func scenePath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "scene.json")
}

// LoadScene 缺文件、坏文件、空名字都回落到 BAB：场景不该挡住启动。
func LoadScene(agentDir string) SceneState {
	st := SceneState{Current: sceneDefault}
	b, err := os.ReadFile(scenePath(agentDir))
	if err != nil {
		return st
	}
	if err := json.Unmarshal(b, &st); err != nil {
		return SceneState{Current: sceneDefault}
	}
	st.Current = strings.TrimSpace(st.Current)
	if st.Current == "" {
		st.Current = sceneDefault
	}
	return st
}

func SaveScene(agentDir string, st SceneState) error {
	if err := os.MkdirAll(filepath.Join(agentDir, "entity", "state"), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(scenePath(agentDir), append(b, '\n'), 0o644)
}

func (s *Store) Scene(slug string) SceneState {
	return LoadScene(s.AgentDir(slug))
}

// SetScene 追加一段。同名不算一次修改（不产生空段）。
func (s *Store) SetScene(slug, name string) (SceneState, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return SceneState{}, fmt.Errorf("场景名不能为空")
	}
	dir := s.AgentDir(slug)
	st := LoadScene(dir)
	if name == st.Current {
		return st, nil
	}
	if len(st.Segments) == 0 {
		started := time.Now().Format(time.RFC3339)
		if a, err := s.Get(slug); err == nil && strings.TrimSpace(a.Created) != "" {
			started = a.Created
		}
		st.Segments = append(st.Segments, SceneSegment{Name: st.Current, StartedAt: started})
	}
	st.Segments = append(st.Segments, SceneSegment{Name: name, StartedAt: time.Now().Format(time.RFC3339)})
	st.Current = name
	return st, SaveScene(dir, st)
}

// sceneTitle 是窗口标题与左上角的品牌串：BAB 显示产品名，别的场景显示场景名。
func sceneTitle(name string) string {
	name = strings.TrimSpace(name)
	if name == "" || name == sceneDefault {
		return "BetterAIBridge"
	}
	return name
}

// sceneLayerText 只在 BAB 之外加进提示词：默认场景不需要额外的“你在哪”。
func sceneLayerText(name string) string {
	name = strings.TrimSpace(name)
	if name == "" || name == sceneDefault {
		return ""
	}
	return "你所在的场景叫「" + name + "」。"
}

// sceneStart 解析一段的开始时刻；坏值按“很久以前”处理，不影响别的段。
func sceneStart(seg SceneSegment) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339, seg.StartedAt)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

// DaySceneHeader 给日摘要一行“当天场景：BAB → 家”。
// 跨天沿用旧场景的那一段带“（延续）”；只有一段时也照样给出。
func (st SceneState) DaySceneHeader(day time.Time) string {
	if len(st.Segments) == 0 {
		return ""
	}
	dayStart := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, day.Location())
	dayEnd := dayStart.Add(24 * time.Hour)

	at := func(t time.Time) string {
		name := sceneDefault
		for _, seg := range st.Segments {
			if start, ok := sceneStart(seg); ok && !start.After(t) {
				name = seg.Name
			}
		}
		return name
	}

	var names []string
	first := at(dayStart)
	inherited := false
	if start, ok := sceneStart(st.Segments[0]); ok && start.Before(dayStart) {
		inherited = true
	}
	if inherited {
		names = append(names, first+"（延续）")
	} else {
		names = append(names, first)
	}
	for _, seg := range st.Segments {
		start, ok := sceneStart(seg)
		if !ok || start.Before(dayStart) || !start.Before(dayEnd) {
			continue
		}
		if len(names) > 0 && strings.TrimSuffix(names[len(names)-1], "（延续）") == seg.Name {
			continue
		}
		names = append(names, seg.Name)
	}
	return "当天场景：" + strings.Join(names, " → ")
}
