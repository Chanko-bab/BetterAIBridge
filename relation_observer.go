package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"
)

// 关系网的小模型观察器（R3）：把回合里发生的事攒起来，一次小模型调用
// 同时产出「对象卡增量」和「当天日记」。失败整批丢弃，不写半成品。
// 本地 [对话] 只有用户对象：写入落在 [BAB][对话] 位置片，并保留旧卡片级字段。
// 红线：只有BAB跑它；模组没有入口。

const (
	relationObserveBatch   = 4                // 攒够 4 条落一次
	relationObserveWindow  = 10 * time.Minute // 或首条起 10 分钟
	relationObservePerHour = 6                // 每智能体每小时最多 6 次小模型调用
)

type relationObservation struct {
	ObjectID string
	Display  string
	Text     string
	At       time.Time
}

type relationObserver struct {
	mu       sync.Mutex
	pending  []relationObservation
	firstAt  time.Time
	calls    []time.Time
	lastErr  string
	disabled bool
}

func newRelationObserver() *relationObserver {
	return &relationObserver{}
}

// add 收一条观察；返回是否应该立刻落一次。
func (o *relationObserver) add(obs relationObservation, now time.Time) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.firstAt.IsZero() {
		o.firstAt = now
	}
	o.pending = append(o.pending, obs)
	return len(o.pending) >= relationObserveBatch || now.Sub(o.firstAt) >= relationObserveWindow
}

func (o *relationObserver) take(now time.Time) []relationObservation {
	o.mu.Lock()
	defer o.mu.Unlock()
	if len(o.pending) == 0 {
		return nil
	}
	out := o.pending
	o.pending = nil
	o.firstAt = time.Time{}
	return out
}

func (o *relationObserver) allowCall(now time.Time) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	keep := o.calls[:0]
	for _, at := range o.calls {
		if now.Sub(at) < time.Hour {
			keep = append(keep, at)
		}
	}
	o.calls = keep
	if len(o.calls) >= relationObservePerHour {
		return false
	}
	o.calls = append(o.calls, now)
	return true
}

// observeReply 是内核回合结束时的入口：把「对方说了什么、我怎么回」收进观察器，
// 该落盘时调一次小模型。永远不阻塞、不返回错误（失败只记 lastErr）。
func (k *Kernel) observeRelationTurn(ctx context.Context, cfg KernelConfig, text, reply string, now time.Time) {
	if k == nil || strings.TrimSpace(text) == "" {
		return
	}
	if k.relationObserver == nil {
		k.mu.Lock()
		if k.relationObserver == nil {
			k.relationObserver = newRelationObserver()
		}
		k.mu.Unlock()
	}
	obs := relationObservation{ObjectID: "user:owner", Display: k.agent.UserNickname, Text: text, At: now}
	if strings.TrimSpace(reply) != "" {
		obs.Text += " → " + trimRunes(reply, 120)
	}
	if !k.relationObserver.add(obs, now) {
		return
	}
	batch := k.relationObserver.take(now)
	if len(batch) == 0 || !k.relationObserver.allowCall(now) {
		return
	}
	k.flushRelationBatch(ctx, cfg, batch, now)
}

func (k *Kernel) flushRelationBatch(ctx context.Context, cfg KernelConfig, batch []relationObservation, now time.Time) {
	model := strings.TrimSpace(cfg.SmallModel)
	if model == "" || strings.TrimSpace(cfg.APIKey) == "" {
		return
	}
	st := &Store{Root: k.dataRoot}
	cards, _ := st.RelationCards(k.slug)
	var lines []string
	for _, obs := range batch {
		lines = append(lines, fmt.Sprintf("- [%s] %s：%s", obs.At.Format("15:04"), obs.ObjectID, obs.Text))
	}
	current := relationCardsBrief(cards)
	system := "你是记忆整理器。只输出一个 JSON 对象，不要解释、不要代码块。\n" +
		`格式：{"cards":[{"id":"user:owner","display":"称呼","relation":"关系（≤60字，可空）","feel":"感觉（可空）","facts":[{"k":"要点","v":"值"}]}],"diary":{"title":"标题（可空）","text":"当天值得记住的一段（≤200字）","importance":3}}` + "\n" +
		"规则：facts 只写有证据的新事实，每条一个要点；没有新事实就不写 cards；日记只写重要的事，importance 取 3-5，普通寒暄返回 null。"
	user := "对象卡现状：\n" + current + "\n\n这一批观察：\n" + strings.Join(lines, "\n")
	out, err := callChatCompletion(ctx, callCfg(cfg, model), system, []ChatMessage{{Role: "user", Content: user}})
	if err != nil {
		k.noteRelationObserverError(err)
		return
	}
	var payload struct {
		Cards []struct {
			ID       string         `json:"id"`
			Display  string         `json:"display"`
			Relation string         `json:"relation"`
			Feel     string         `json:"feel"`
			Facts    []RelationFact `json:"facts"`
		} `json:"cards"`
		Diary *DiaryEntry `json:"diary"`
	}
	clean := strings.TrimSpace(stripCodeFence(out))
	if err := json.Unmarshal([]byte(clean), &payload); err != nil {
		k.noteRelationObserverError(err)
		return
	}
	nowStr := now.Format(time.RFC3339)
	for _, c := range payload.Cards {
		id := strings.TrimSpace(c.ID)
		if id == "" {
			continue
		}
		// 本地 [对话] 只有用户对象：位置固定 [BAB][对话]；模型给出别的 id 不写。
		if id != "user:owner" {
			continue
		}
		display := strings.TrimSpace(c.Display)
		if nick := strings.TrimSpace(k.agent.UserNickname); nick != "" {
			display = nick
		}
		if display == "" {
			display = "对方"
		}
		slice := localDialogueSlice()
		slice.Relation, slice.Feel, slice.Facts, slice.LastSeenAt = c.Relation, c.Feel, c.Facts, nowStr
		// 旧字段照旧写（RelationLayer/旧读取方兼容），位置片同时写。
		card := RelationCard{ID: id, Display: display, Kind: relationKindOf(id), Relation: c.Relation, Feel: c.Feel, Facts: c.Facts, LastSeenAt: nowStr, Slices: []RelationSlice{slice}}
		if _, err := st.UpsertRelationCard(k.slug, card); err != nil {
			k.noteRelationObserverError(err)
		}
	}
	if d := payload.Diary; d != nil && strings.TrimSpace(d.Text) != "" {
		entry := *d
		if entry.At == "" {
			entry.At = now.Format(time.RFC3339)
		}
		entry.Source = "observer"
		entry.Model = model
		if _, err := st.AppendDiary(k.slug, entry); err != nil {
			k.noteRelationObserverError(err)
		}
	}
}

func callCfg(cfg KernelConfig, model string) KernelConfig {
	cfg.Model = model
	return cfg
}

func (k *Kernel) noteRelationObserverError(err error) {
	k.mu.Lock()
	k.relationDegraded = err.Error()
	k.mu.Unlock()
	debugLog(&Store{Root: k.dataRoot}, "relation observer: %v", err)
}

func relationKindOf(id string) string {
	if i := strings.Index(id, ":"); i > 0 {
		return id[:i]
	}
	return "third"
}

func relationCardsBrief(cards []RelationCard) string {
	if len(cards) == 0 {
		return "（暂无）"
	}
	var b strings.Builder
	for _, c := range cards {
		fmt.Fprintf(&b, "「%s」(%s) 关系：%s；感觉：%s\n", c.Display, c.ID, c.Relation, c.Feel)
	}
	return trimRunes(b.String(), 800)
}

func stripCodeFence(s string) string {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "```") {
		s = strings.TrimPrefix(s, "```json")
		s = strings.TrimPrefix(s, "```")
		s = strings.TrimSuffix(strings.TrimSpace(s), "```")
	}
	return strings.TrimSpace(s)
}
