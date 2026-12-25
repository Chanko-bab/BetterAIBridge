package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"
)

// 关系网/记事本观察器（R3）是“智能体脑模型”下的观察分支：把回合里发生的事攒起来，
// 走脑模型解析（small_model 优先，空则主 model，同一把用户 Key），整理对象级简要摘要
// 和当天日记。失败整批丢弃，不写半成品；用户不是关系网对象，本地只保留日记。

const (
	relationObserveBatch   = 4                // 攒够 4 条落一次
	relationObserveWindow  = 10 * time.Minute // 或首条起 10 分钟
	relationObservePerHour = 6                // 每智能体每小时最多 6 次脑模型分支调用
)

type relationObservation struct {
	ObjectID string
	Display  string
	Text     string
	At       time.Time
	// 空位置表示本地 [BAB][对话]；模组观察必须带齐三者。
	Module   string
	Instance string
	Function string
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

// relationObserverForModule 懒建模组对象观察队列；与本地用户批分开计额度和落盘。
func (k *Kernel) relationObserverForModule() *relationObserver {
	if k.relationObserverModule == nil {
		k.mu.Lock()
		if k.relationObserverModule == nil {
			k.relationObserverModule = newRelationObserver()
		}
		k.mu.Unlock()
	}
	return k.relationObserverModule
}

// observeModuleRelationTurn 是模组回复成功后的异步观察入口。对象和位置由宿主给出，
// 观察文本只用于智能体脑模型的观察分支整理摘要；不阻塞回复、失败不回滚 hub。
func (k *Kernel) observeModuleRelationTurn(ctx context.Context, cfg KernelConfig, moduleID, instance, function, objectID, display, text, reply string, now time.Time) {
	if k == nil || strings.TrimSpace(text) == "" || strings.TrimSpace(objectID) == "" ||
		strings.TrimSpace(moduleID) == "" || strings.TrimSpace(instance) == "" || strings.TrimSpace(function) == "" {
		return
	}
	o := k.relationObserverForModule()
	obsText := strings.TrimSpace(text)
	if strings.TrimSpace(reply) != "" {
		obsText += " → " + trimRunes(reply, 120)
	}
	obs := relationObservation{
		ObjectID: strings.TrimSpace(objectID), Display: strings.TrimSpace(display), Text: obsText, At: now,
		Module: strings.TrimSpace(moduleID), Instance: strings.TrimSpace(instance), Function: strings.TrimSpace(function),
	}
	if !o.add(obs, now) {
		return
	}
	if !o.allowCall(now) {
		return // 超额度时保留 pending，下一轮还有机会整理。
	}
	batch := o.take(now)
	if len(batch) == 0 {
		return
	}
	k.flushModuleRelationBatch(ctx, cfg, batch, now)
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
	model := relationBrainModel(cfg)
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
	// 用户不是关系网对象：本地观察器不再写 user:owner 关系卡。用户关系来自创建时
	// 的关系提示词 relationBlock/人格；此观察器如保留，只继续产出日记等非关系网内容。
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

func moduleObservationKey(id, module, instance, function string) string {
	return strings.TrimSpace(id) + "\x00" + strings.TrimSpace(module) + "\x00" +
		strings.TrimSpace(instance) + "\x00" + strings.TrimSpace(function)
}

func moduleObservationPosition(o relationObservation) string {
	return strings.TrimSpace(o.ObjectID) + " @ [" + strings.TrimSpace(o.Module) + "][" +
		strings.TrimSpace(o.Function) + "] / " + strings.TrimSpace(o.Instance)
}

// flushModuleRelationBatch 用智能体脑模型的关系摘要分支整理对象简要摘要，只允许写回本批真实
// 出现过的 (对象, 模组, 实例, 功能) 位置片；不写本地用户卡，也不写日记。
func (k *Kernel) flushModuleRelationBatch(ctx context.Context, cfg KernelConfig, batch []relationObservation, now time.Time) {
	model := relationBrainModel(cfg)
	if model == "" || strings.TrimSpace(cfg.APIKey) == "" {
		return
	}
	st := &Store{Root: k.dataRoot}
	allowed := map[string]relationObservation{}
	order := make([]string, 0, len(batch))
	lines := make([]string, 0, len(batch))
	for _, o := range batch {
		id := strings.TrimSpace(o.ObjectID)
		if id == "" || !validObjectKind(id) {
			continue
		}
		o.ObjectID = id
		o.Module, o.Instance, o.Function = strings.TrimSpace(o.Module), strings.TrimSpace(o.Instance), strings.TrimSpace(o.Function)
		if o.Module == "" || o.Instance == "" || o.Function == "" {
			continue
		}
		key := moduleObservationKey(id, o.Module, o.Instance, o.Function)
		if _, ok := allowed[key]; !ok {
			allowed[key] = o
			order = append(order, key)
		}
		display := o.Display
		if display == "" {
			display = id
		}
		lines = append(lines, fmt.Sprintf("- [%s] id=%s，昵称=%s，模组=%s，实例=%s，功能=%s：%s",
			o.At.Format("15:04"), id, display, o.Module, o.Instance, o.Function, o.Text))
	}
	if len(allowed) == 0 {
		return
	}
	cards, _ := st.RelationCards(k.slug)
	cardByID := map[string]RelationCard{}
	for _, c := range cards {
		cardByID[c.ID] = c
	}
	var current strings.Builder
	for _, key := range order {
		o := allowed[key]
		fmt.Fprintf(&current, "- %s，昵称=%s", moduleObservationPosition(o), o.Display)
		if c, ok := cardByID[o.ObjectID]; ok {
			fmt.Fprintf(&current, "；关系=%s；感觉=%s；事件=%s", c.Relation, c.Feel, strings.Join(c.Events, "；"))
		}
		current.WriteString("\n")
	}
	system := "你是记忆整理器。只输出一个 JSON 对象，不要解释、不要代码块。\n" +
		`格式：{"cards":[{"id":"对象ID","display":"昵称","module":"模组ID","instance":"功能实例ID","function":"实际窗口名","relation":"与我的关系|与用户的关系|不认识或还不熟","feel":"最新感觉，≤20字","events":["主要事件1","主要事件2"]}]}` + "\n" +
		"规则：关系网只是简要解释，不是聊天记录。只能为“本批观察”里真实出现过的 id 与位置写内容；id/module/instance/function 必须与观察行完全一致，不能猜、不能改。relation 只能从三种里选一个；feel 只写一个最新的感觉，不超过20字；events 只写一到两件主要的事，最多2条、合计不超过100字（不要逐句复述聊天、不要写facts列表）；没有新内容可返回空字段保留旧摘要。摘要整体覆盖更新，不追加历史。只写对象级摘要一次，不要为同一对象的不同位置重复写。普通寒暄返回 {\"cards\":[]}。"
	user := "对象位置片现状（只作参考，不完整）：\n" + strings.TrimSpace(current.String()) +
		"\n\n本批观察：\n" + strings.Join(lines, "\n")
	out, err := callChatCompletion(ctx, callCfg(cfg, model), system, []ChatMessage{{Role: "user", Content: user}})
	if err != nil {
		k.noteRelationObserverError(err)
		return
	}
	var payload struct {
		Cards []struct {
			ID       string   `json:"id"`
			Display  string   `json:"display"`
			Module   string   `json:"module"`
			Instance string   `json:"instance"`
			Function string   `json:"function"`
			Relation string   `json:"relation"`
			Feel     string   `json:"feel"`
			Events   []string `json:"events"`
		} `json:"cards"`
	}
	clean := strings.TrimSpace(stripCodeFence(out))
	if err := json.Unmarshal([]byte(clean), &payload); err != nil {
		k.noteRelationObserverError(err)
		return
	}
	seenObjects := map[string]bool{}
	for _, c := range payload.Cards {
		key := moduleObservationKey(c.ID, c.Module, c.Instance, c.Function)
		expected, ok := allowed[key]
		if !ok {
			continue // 模型改 ID/位置/写未见对象都丢弃，避免跨位置串写。
		}
		if seenObjects[expected.ObjectID] {
			continue
		}
		seenObjects[expected.ObjectID] = true
		display := strings.TrimSpace(expected.Display)
		if display == "" {
			display = expected.ObjectID
		}
		if _, err := st.UpdateRelationBrief(k.slug, expected.ObjectID, display, relationKindOf(expected.ObjectID), c.Relation, c.Feel, c.Events); err != nil {
			k.noteRelationObserverError(err)
		}
	}
}

// relationBrainModel 解析“智能体脑模型”的关系摘要分支：与其它脑分支同一口径，
// small_model 显式配置时优先，为空则回落主 model；仍使用用户唯一的一把 Key/Base URL。
// 不读动作模型/保姆模型，也不是独立的第五种模型配置。
func relationBrainModel(cfg KernelConfig) string {
	model := strings.TrimSpace(cfg.SmallModel)
	if model == "" {
		model = strings.TrimSpace(cfg.Model)
	}
	return model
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
