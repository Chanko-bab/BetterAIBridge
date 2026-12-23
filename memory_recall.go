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
// The window is called [回忆] (FuncRecall); old rows that spelled it 回想 are
// mapped onto it on read.
func RecallFunctionWindow() FunctionWindow {
	return LocalFunctionWindow(FuncRecall)
}

// dispatchRecallWindow records the agent's request, answers it from the memory
// catalog (总目 / date / function), the older time layers, and notebook
// entries, and writes the recalled episodes back as first-person [回忆][我]
// lines: "什么时候，我做了什么". The result is the agent's own recollection —
// object 我, not a [结果] blob — so what the agent reads is already the first
// person sentence it can say out loud.
func (k *Kernel) dispatchRecallWindow(msg WindowMessage, now time.Time) (WindowDispatchResult, error) {
	res := WindowDispatchResult{Window: RecallFunctionWindow(), Action: "recall"}
	question := strings.TrimSpace(msg.Text)
	if question == "" {
		return res, fmt.Errorf("回忆缺少想找的内容")
	}
	reqID, ok := k.recordAgentOutbound(HubEvent{
		Function: FuncRecall, Text: question,
		Intent: IntentReply, Knowledge: KnowledgeInteroception, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "recall-window",
	}, now)
	if !ok {
		return res, fmt.Errorf("写回忆请求失败")
	}
	res.Recorded = append(res.Recorded, reqID)
	text := k.recallFromMemory(question, now)
	result := HubEvent{
		At: now.Format("2006-01-02 15:04"), Function: FuncRecall, Actor: ActorAgent,
		Text: text, Intent: IntentHint, Knowledge: KnowledgeInteroception, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip, Source: "recall-result",
		References: []string{reqID},
	}
	rid, hubOK, _ := k.recordRef(result)
	if !hubOK {
		return res, fmt.Errorf("写回忆结果失败")
	}
	res.ResultID = rid
	res.Recorded = append(res.Recorded, rid)
	return res, nil
}

// recallFromMemory answers a [回忆] question. Order:
//  1. a catalog-style question (总目 / 日期 / 功能) → the catalog;
//  2. otherwise keyword search over the recall-only older layers → first person;
//  3. notebook entries (no definite time) → "我还记得记事本上写着：…".
func (k *Kernel) recallFromMemory(question string, now time.Time) string {
	var parts []string
	catalogOverview := false
	terms := mineTerms(question)
	if k.memTimeline != nil {
		if text, kind, handled := k.memTimeline.catalogRecall(question, now, recallBudgetRunes); handled {
			catalogOverview = kind == "overview"
			if t := strings.TrimSpace(text); t != "" {
				parts = append(parts, t)
			}
		} else {
			for _, h := range k.memTimeline.RecallOlder(question, 4) {
				e := memoryEntryFromParts(h.Layer, "", h.At, "", "", "", h.Text)
				if s := memoryFirstPersonEntry(e); s != "" {
					parts = append(parts, s)
				}
			}
			// Old day logs (entity/memory/YYYY.MM.DD.txt) predate the timeline;
			// keep them reachable by keyword so old events are not lost.
			for _, e := range k.memTimeline.legacyByKeyword(terms, 2) {
				if s := memoryFirstPersonEntry(e); s != "" {
					parts = append(parts, s)
				}
			}
		}
	}
	// 记事本的条目不写「什么时候」——它没有确定时间，只在总目里顺带翻一翻
	// 最近的重要条目；其它查询照常用问题里的词去匹配。
	if catalogOverview {
		terms = nil
	}
	var notes []string
	for _, d := range k.notebookRecall(terms, 3) {
		notes = append(notes, d)
	}
	if len(parts) == 0 && len(notes) == 0 {
		return "没有想起相关的旧事。"
	}
	body := strings.Join(parts, "；")
	if len(notes) > 0 {
		noteText := "我还记得记事本上写着：" + strings.Join(notes, "；")
		if body == "" {
			return noteText
		}
		if strings.Contains(body, "\n") {
			return body + "\n" + noteText
		}
		return body + "；" + noteText
	}
	if body == "" {
		return "没有想起相关的旧事。"
	}
	return body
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
