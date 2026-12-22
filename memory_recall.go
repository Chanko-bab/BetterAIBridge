package main

import (
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// RecallFunctionWindow is the agent's own old-memory window. It is separate
// from the directly-read 今天/最近 layers in the prompt: layers from 一月内
// onward and notebook importance items are only available through this window.
func RecallFunctionWindow() FunctionWindow {
	return LocalFunctionWindow(FuncRecall)
}

// dispatchRecallWindow records the agent's request, searches the older time
// layers plus notebook entries, and records one result line.
func (k *Kernel) dispatchRecallWindow(msg WindowMessage, now time.Time) (WindowDispatchResult, error) {
	res := WindowDispatchResult{Window: RecallFunctionWindow(), Action: "recall"}
	question := strings.TrimSpace(msg.Text)
	if question == "" {
		return res, fmt.Errorf("回想缺少想找的内容")
	}
	reqID, ok := k.recordAgentOutbound(HubEvent{
		Function: FuncRecall, Text: question,
		Intent: IntentReply, Knowledge: KnowledgeInteroception, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "recall-window",
	}, now)
	if !ok {
		return res, fmt.Errorf("写回想请求失败")
	}
	res.Recorded = append(res.Recorded, reqID)
	text := k.recallFromMemory(question, now)
	result := HubEvent{
		At: now.Format("2006-01-02 15:04"), Function: FuncRecall, Actor: ActorResult,
		Text: text, Intent: IntentHint, Knowledge: KnowledgeObserved, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "recall-result",
		References: []string{reqID},
	}
	rid, hubOK, _ := k.recordRef(result)
	if !hubOK {
		return res, fmt.Errorf("写回想结果失败")
	}
	res.ResultID = rid
	res.Recorded = append(res.Recorded, rid)
	return res, nil
}

func (k *Kernel) recallFromMemory(question string, now time.Time) string {
	var lines []string
	if k.memTimeline != nil {
		for _, h := range k.memTimeline.RecallOlder(question, 4) {
			lines = append(lines, "- ["+h.Layer+"] "+strings.TrimSpace(h.Text))
		}
	}
	terms := mineTerms(question)
	for _, d := range k.notebookRecall(terms, 3) {
		lines = append(lines, "- [记事本] "+d)
	}
	if len(lines) == 0 {
		return "没有想起相关的旧事。"
	}
	return "我想起这些：\n" + strings.Join(lines, "\n")
}

// notebookRecall reads notebook entries (entity/notes/diary-*.jsonl), not old
// memory files. Importance is only a notebook property. Entries are returned
// without a definite timestamp; the writer's At is not treated as event time.
func (k *Kernel) notebookRecall(terms []string, limit int) []string {
	if k == nil || k.dataRoot == "" || k.slug == "" || limit <= 0 {
		return nil
	}
	dir := filepath.Join((&Store{Root: k.dataRoot}).AgentDir(k.slug), "entity", "notes")
	files, err := filepath.Glob(filepath.Join(dir, "diary-*.jsonl"))
	if err != nil || len(files) == 0 {
		return nil
	}
	sort.Sort(sort.Reverse(sort.StringSlice(files)))
	var out []string
	seen := map[string]bool{}
	for _, path := range files {
		dayText := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(path), "diary-"), ".jsonl")
		day, err := time.ParseInLocation("2006-01-02", dayText, time.Local)
		if err != nil {
			continue
		}
		entries, err := k.storeDiaryEntries(day)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if e.Importance < diaryMinImportance || strings.TrimSpace(e.Text) == "" {
				continue
			}
			hay := strings.ToLower(e.Title + " " + e.Text)
			match := len(terms) == 0
			for _, t := range terms {
				if strings.Contains(hay, strings.ToLower(t)) {
					match = true
					break
				}
			}
			if !match {
				continue
			}
			text := strings.TrimSpace(e.Text)
			if title := strings.TrimSpace(e.Title); title != "" {
				text = title + "：" + text
			}
			if seen[text] {
				continue
			}
			seen[text] = true
			out = append(out, text)
			if len(out) >= limit {
				return out
			}
		}
	}
	return out
}

func (k *Kernel) storeDiaryEntries(day time.Time) ([]DiaryEntry, error) {
	st := &Store{Root: k.dataRoot}
	return st.DiaryEntries(k.slug, day)
}
