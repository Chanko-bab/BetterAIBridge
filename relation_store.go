package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// 关系网与记事本的存储层。红线：只有BAB读写，模组没有任何入口。
// 设计见 docs/plans/2026-12-13-relation-notes-design.md。

const (
	relationFileVersion       = 2
	relationFactLimit         = 12
	relationTextLimit         = 60  // relation 字段字数
	relationFeelLimit         = 20  // 最新感觉字数上限
	relationEventSummaryMax   = 2   // 主要事件最多条数
	relationEventSummaryLimit = 100 // 主要事件合计字数上限
	diaryTextLimit            = 200
	diaryPerDayLimit          = 20
	diaryMinImportance        = 3
)

// 本地 [对话] 的位置片： [BAB][对话]。本地只有用户对象，且用户关系常驻。
const (
	relationLocalModule   = ProjectBAB
	relationLocalInstance = "chat"
	relationLocalFunction = FuncChat
	relationLegacyLabel   = "旧数据"
)

// relationWriteMu 串行化关系卡的读-改-写（观察器、未来用户/内容更新共用）。
// Store 本身还会被别的模块使用，这里单独一把锁避免与它们的锁顺序纠缠。
var relationWriteMu sync.Mutex

// RelationOrigin 是对象出现过的位置（项目+实例），跨项目合并时累加。
type RelationOrigin struct {
	Module   string `json:"module,omitempty"`
	Instance string `json:"instance,omitempty"`
}

// RelationSlice 是对象在某个 [模组][功能] 位置上的一次来源记录（origin）：
// 该位置上的本地对象 ID/显示名、首次/最近遇到时间；不是一份独立的关系摘要。
// 关系/感觉/事件摘要是对象级（RelationCard），同一对象多处只保留一份。
type RelationSlice struct {
	Module        string         `json:"module,omitempty"`        // [模组] 槽
	Instance      string         `json:"instance,omitempty"`      // 实例/来源标识（本地对话为 chat）
	Function      string         `json:"function,omitempty"`      // 实际窗口名（InfoStore function 槽）
	ObjectID      string         `json:"objectId,omitempty"`      // 该位置上的本地对象 ID
	ObjectDisplay string         `json:"objectDisplay,omitempty"` // 该位置上的对象名/昵称
	Relation      string         `json:"relation,omitempty"`      // legacy：旧位置片内容，不再进入摘要
	Feel          string         `json:"feel,omitempty"`          // legacy
	Facts         []RelationFact `json:"facts,omitempty"`         // legacy：不再展示/注入
	LastSeenAt    string         `json:"lastSeenAt,omitempty"`
	FirstSeenAt   string         `json:"firstSeenAt,omitempty"`
	UpdatedAt     string         `json:"updatedAt,omitempty"`
	Revision      int            `json:"revision,omitempty"`
}

func localDialogueSlice() RelationSlice {
	return RelationSlice{Module: relationLocalModule, Instance: relationLocalInstance, Function: relationLocalFunction}
}

// PositionKey 是位置片的稳定标识（module|instance|function）。
func (s RelationSlice) PositionKey() string {
	return strings.TrimSpace(s.Module) + "\x00" + strings.TrimSpace(s.Instance) + "\x00" + strings.TrimSpace(s.Function)
}

// IsLocalDialogue 判断是否本地 [对话] 的位置片。
func (s RelationSlice) IsLocalDialogue() bool {
	return strings.TrimSpace(s.Module) == relationLocalModule && strings.TrimSpace(s.Function) == relationLocalFunction
}

// PositionLabel 是页面/查询里显示的位置标签：优先 [模组][功能]；旧数据退回 [模组][实例] 或 [旧数据]。
func (s RelationSlice) PositionLabel() string {
	module := strings.TrimSpace(s.Module)
	function := strings.TrimSpace(s.Function)
	instance := strings.TrimSpace(s.Instance)
	switch {
	case module != "" && function != "":
		return "[" + module + "][" + function + "]"
	case module != "" && instance != "":
		return "[" + module + "][" + instance + "]"
	case function != "":
		return "[" + relationLegacyLabel + "][" + function + "]"
	case module != "":
		return "[" + module + "]"
	default:
		return "[" + relationLegacyLabel + "]"
	}
}

// RelationFact 是带证据的一条印象。memSeq 指向记忆行，不复制正文。
type RelationFact struct {
	Key    string `json:"k"`
	Value  string `json:"v,omitempty"`
	At     string `json:"at,omitempty"`
	Source string `json:"source,omitempty"`
	MemSeq int    `json:"memSeq,omitempty"`
	HubID  string `json:"hubId,omitempty"`
}

// RelationCard 是一个对象的印象卡。
type RelationCard struct {
	ID       string           `json:"id"`
	Display  string           `json:"display"`
	Kind     string           `json:"kind"`
	Origin   []RelationOrigin `json:"origin,omitempty"`
	Slices   []RelationSlice  `json:"slices,omitempty"`
	Relation string           `json:"relation,omitempty"`
	Feel     string           `json:"feel,omitempty"`
	// Events 是对象级“有关的事件有”：1–2 件主要的事的短摘要（合计≤100字），
	// 每次刷新覆盖，不保存聊天流水、不追加历史。
	Events []string       `json:"events,omitempty"`
	Facts  []RelationFact `json:"facts,omitempty"`
	// Content 是只读派生字段：关系网页面与“功能对象提示词”共用同一份文本。
	// 写入关系文件前必须清空，不持久化。
	Content     string `json:"content,omitempty"`
	LastSeenAt  string `json:"lastSeenAt,omitempty"`
	FirstSeenAt string `json:"firstSeenAt,omitempty"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
	Locked      bool   `json:"locked"`
	Revision    int    `json:"revision"`
}

// localSlice 取本地 [对话] 的位置片（用于 user:owner 常驻关系层）。
func (c RelationCard) localSlice() (RelationSlice, bool) {
	for _, sl := range c.Slices {
		if sl.IsLocalDialogue() {
			return sl, true
		}
	}
	return RelationSlice{}, false
}

type relationFile struct {
	Version int            `json:"version"`
	Objects []RelationCard `json:"objects"`
}

// DiaryEntry 是「重要日记」的一条；只由小模型写，用户只读。
type DiaryEntry struct {
	ID         string   `json:"id"`
	At         string   `json:"at"`
	Title      string   `json:"title,omitempty"`
	Text       string   `json:"text"`
	Importance int      `json:"importance"`
	Refs       []string `json:"refs,omitempty"`
	Objects    []string `json:"objects,omitempty"`
	Source     string   `json:"source,omitempty"`
	Model      string   `json:"model,omitempty"`
}

func (s *Store) relationPath(slug string) string {
	return filepath.Join(s.AgentDir(slug), "entity", "relation", "objects.json")
}

func (s *Store) diaryPath(slug string, day time.Time) string {
	return filepath.Join(s.AgentDir(slug), "entity", "notes", "diary-"+day.Format("2006-01-02")+".jsonl")
}

func validObjectKind(id string) bool {
	for _, prefix := range []string{"agent:", "user:", "third:", "group:"} {
		if strings.HasPrefix(id, prefix) && len(id) > len(prefix) {
			return true
		}
	}
	return false
}

// normalizeRelationFacts 去重（同 k+source 取第一条）、裁剪到上限，并补 at。
func normalizeRelationFacts(in []RelationFact, now time.Time) []RelationFact {
	seen := map[string]bool{}
	facts := make([]RelationFact, 0, len(in))
	for _, f := range in {
		f.Key = strings.TrimSpace(f.Key)
		if f.Key == "" {
			continue
		}
		key := f.Key + "\x00" + f.Source
		if seen[key] {
			continue
		}
		seen[key] = true
		if f.At == "" {
			f.At = now.Format(time.RFC3339)
		}
		facts = append(facts, f)
	}
	if len(facts) > relationFactLimit {
		facts = facts[len(facts)-relationFactLimit:]
	}
	return facts
}

func normalizeRelationSlice(sl RelationSlice, now time.Time) RelationSlice {
	sl.Module = strings.TrimSpace(sl.Module)
	sl.Instance = strings.TrimSpace(sl.Instance)
	sl.Function = strings.TrimSpace(sl.Function)
	if utf8.RuneCountInString(sl.Relation) > relationTextLimit {
		sl.Relation = string([]rune(sl.Relation)[:relationTextLimit])
	}
	sl.Facts = normalizeRelationFacts(sl.Facts, now)
	sl.ObjectID = strings.TrimSpace(sl.ObjectID)
	sl.ObjectDisplay = strings.TrimSpace(sl.ObjectDisplay)
	if sl.LastSeenAt == "" {
		sl.LastSeenAt = now.Format(time.RFC3339)
	}
	sl.FirstSeenAt = pickEarlier(sl.FirstSeenAt, sl.LastSeenAt)
	if sl.UpdatedAt == "" {
		sl.UpdatedAt = now.Format(time.RFC3339)
	}
	if sl.Revision < 0 {
		sl.Revision = 0
	}
	return sl
}

// relationEventAt 把模组/入站时间统一成可排序的 RFC3339；解析不了用当前时间兜底。
func relationEventAt(raw string, now time.Time) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return now.Format(time.RFC3339)
	}
	layouts := []string{
		time.RFC3339Nano, time.RFC3339,
		"2006-01-02 15:04:05", "2006-01-02 15:04",
		"2006-01-02T15:04:05", "2006-01-02T15:04",
	}
	for _, layout := range layouts {
		if t, err := time.ParseInLocation(layout, raw, time.Local); err == nil {
			return t.Format(time.RFC3339)
		}
	}
	return now.Format(time.RFC3339)
}

// normalizeRelationBriefEvents：主要事件摘要 1–2 条、合计≤100 字；覆盖更新，
// 不保存聊天原文流水。总长超限时合并成一条截断摘要。
func normalizeRelationBriefEvents(in []string) []string {
	items := make([]string, 0, relationEventSummaryMax)
	for _, raw := range in {
		t := strings.TrimSpace(raw)
		if t == "" {
			continue
		}
		items = append(items, t)
		if len(items) >= relationEventSummaryMax {
			break
		}
	}
	if len(items) == 0 {
		return nil
	}
	joined := strings.Join(items, "；")
	if utf8.RuneCountInString(joined) <= relationEventSummaryLimit {
		return items
	}
	return []string{string([]rune(joined)[:relationEventSummaryLimit])}
}

// normalizeBriefRelation 只接受三种关系定位；空/其它值表示没有有效关系摘要。
func normalizeBriefRelation(v string) string {
	v = strings.TrimSpace(v)
	switch v {
	case "与我的关系", "与用户的关系", "不认识或还不熟":
		return v
	}
	return ""
}

func cloneRelationFacts(in []RelationFact) []RelationFact {
	if len(in) == 0 {
		return nil
	}
	return append([]RelationFact(nil), in...)
}

func normalizeRelationCard(card RelationCard, now time.Time) (RelationCard, error) {
	card.Content = "" // 派生只读字段，不落盘
	card.ID = strings.TrimSpace(card.ID)
	card.Display = strings.TrimSpace(card.Display)
	card.Kind = strings.TrimSpace(card.Kind)
	if !validObjectKind(card.ID) {
		return card, fmt.Errorf("对象 id 不合法：%s（应为 agent:/user:/third:/group: 前缀）", card.ID)
	}
	if card.Kind == "" {
		card.Kind = strings.SplitN(card.ID, ":", 2)[0]
	}
	if !validObjectKind(card.Kind + ":x") {
		return card, fmt.Errorf("对象类型不合法：%s", card.Kind)
	}
	if card.Display == "" {
		return card, errors.New("对象显示名不能为空")
	}
	if utf8.RuneCountInString(card.Relation) > relationTextLimit {
		card.Relation = string([]rune(card.Relation)[:relationTextLimit])
	}
	card.Relation = strings.TrimSpace(card.Relation)
	card.Feel = trimRunes(strings.TrimSpace(card.Feel), relationFeelLimit)
	card.Events = normalizeRelationBriefEvents(card.Events)
	card.Facts = normalizeRelationFacts(card.Facts, now)
	if len(card.Slices) > 0 {
		for i := range card.Slices {
			card.Slices[i] = normalizeRelationSlice(card.Slices[i], now)
		}
		// 只给位置片、没给卡片级字段时，用本地片（或首片）补齐旧字段，保证旧读取方不空。
		fill := card.Slices[0]
		if sl, ok := card.localSlice(); ok {
			fill = sl
		}
		if card.Relation == "" {
			card.Relation = fill.Relation
		}
		if card.Feel == "" {
			card.Feel = fill.Feel
		}
		if len(card.Facts) == 0 {
			card.Facts = cloneRelationFacts(fill.Facts)
		}
		if card.LastSeenAt == "" {
			card.LastSeenAt = fill.LastSeenAt
		}
	}
	if card.LastSeenAt == "" {
		card.LastSeenAt = now.Format(time.RFC3339)
	}
	card.Relation = strings.TrimSpace(card.Relation)
	card.Feel = trimRunes(strings.TrimSpace(card.Feel), relationFeelLimit)
	card.Events = normalizeRelationBriefEvents(card.Events)
	card.FirstSeenAt = relationCardFirstSeen(card)
	card.UpdatedAt = now.Format(time.RFC3339)
	if card.Revision < 0 {
		card.Revision = 0
	}
	return card, nil
}

// deriveRelationSlices 把旧卡（无 slices）按 Origin 派生成位置片。
// 旧 Origin 只有 module+instance（没有 function）；没有可用 Origin 时归到「旧数据」一片。
// 旧卡内容复制到每一片，保证不丢数据。
func deriveRelationSlices(card RelationCard) []RelationSlice {
	base := RelationSlice{
		Relation:    card.Relation,
		Feel:        card.Feel,
		Facts:       cloneRelationFacts(card.Facts),
		LastSeenAt:  card.LastSeenAt,
		FirstSeenAt: card.FirstSeenAt,
		UpdatedAt:   card.UpdatedAt,
		Revision:    card.Revision,
	}
	out := make([]RelationSlice, 0, len(card.Origin))
	seen := map[string]bool{}
	for _, o := range card.Origin {
		module := strings.TrimSpace(o.Module)
		instance := strings.TrimSpace(o.Instance)
		if module == "" && instance == "" {
			continue // 旧种子里的 {source,hubId} 之类无效 origin
		}
		// 旧卡里本地对话的 origin 可能写成 BAB+对话 / BAB+chat；统一归到本地对话位置片，
		// 这样新观察器写入的 [BAB][对话] 片会与旧派生片合并，而不是出现两片同名位置。
		if module == relationLocalModule && (instance == relationLocalFunction || instance == relationLocalInstance || instance == "local") {
			module, instance = relationLocalModule, relationLocalInstance
		}
		sl := base
		sl.Module = module
		sl.Instance = instance
		if module == relationLocalModule && instance == relationLocalInstance {
			sl.Function = relationLocalFunction
		}
		sl.Facts = cloneRelationFacts(base.Facts)
		key := sl.PositionKey()
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, sl)
	}
	if len(out) == 0 {
		out = append(out, base)
	}
	return out
}

// ensureRelationSlices 保证卡片至少有一片；旧卡按 Origin 派生，不改写原字段。
func ensureRelationSlices(card *RelationCard) {
	if card == nil || len(card.Slices) > 0 {
		return
	}
	card.Slices = deriveRelationSlices(*card)
}

// RelationCards 返回某智能体的全部对象卡，按最近更新倒序。
func relationUserObject(card RelationCard) bool {
	return strings.HasPrefix(strings.TrimSpace(card.ID), "user:") || strings.TrimSpace(card.Kind) == "user"
}

func (s *Store) RelationCards(slug string) ([]RelationCard, error) {
	file, err := s.loadRelationFile(slug)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(file.Objects, func(i, j int) bool {
		return file.Objects[i].UpdatedAt > file.Objects[j].UpdatedAt
	})
	return file.Objects, nil
}

// RelationCard 取单张卡；不存在返回空卡和 nil（调用方据此决定“没有印象”）。
func (s *Store) RelationCard(slug, id string) (RelationCard, bool, error) {
	file, err := s.loadRelationFile(slug)
	if err != nil {
		return RelationCard{}, false, err
	}
	for _, card := range file.Objects {
		if card.ID == id {
			return card, true, nil
		}
	}
	return RelationCard{}, false, nil
}

// mergeRelationSlices 把 incoming 的片合并进 old 的片：按位置键对齐；同片 facts 追加去重、
// relation/feel 以新非空值为准；未出现的旧片原样保留。
func mergeRelationSlices(old []RelationSlice, incoming []RelationSlice, now time.Time) []RelationSlice {
	out := make([]RelationSlice, 0, len(old)+len(incoming))
	out = append(out, old...)
	for _, inc := range incoming {
		inc = normalizeRelationSlice(inc, now)
		idx := -1
		for i := range out {
			if out[i].PositionKey() == inc.PositionKey() {
				idx = i
				break
			}
		}
		if idx < 0 {
			if inc.Revision <= 0 {
				inc.Revision = 1
			}
			out = append(out, inc)
			continue
		}
		cur := out[idx]
		merged := cur
		if inc.Relation != "" {
			merged.Relation = inc.Relation
		}
		if inc.Feel != "" {
			merged.Feel = inc.Feel
		}
		merged.Facts = normalizeRelationFacts(append(cloneRelationFacts(cur.Facts), inc.Facts...), now)
		merged.LastSeenAt = pickLater(cur.LastSeenAt, inc.LastSeenAt)
		merged.FirstSeenAt = pickEarlier(relationSliceFirstSeen(cur), relationSliceFirstSeen(inc))
		merged.UpdatedAt = now.Format(time.RFC3339)
		merged.Revision = cur.Revision + 1
		if merged.Revision <= 0 {
			merged.Revision = 1
		}
		out[idx] = merged
	}
	return out
}

// UpsertRelationCard 合并一张卡：旧字段与位置片一起合并。
// - 旧字段：facts 去重追加；locked 卡不改 relation；revision 自增（兼容旧读取方/旧测试）。
// - 位置片：按 (module,instance,function) 定位；同片合并 facts/relation/feel/lastSeen；旧片保留。
func (s *Store) UpsertRelationCard(slug string, in RelationCard) (RelationCard, error) {
	if strings.TrimSpace(slug) == "" {
		return RelationCard{}, errors.New("智能体为空")
	}
	relationWriteMu.Lock()
	defer relationWriteMu.Unlock()
	now := time.Now()
	card, err := normalizeRelationCard(in, now)
	if err != nil {
		return RelationCard{}, err
	}
	inputSlices := append([]RelationSlice(nil), card.Slices...)
	inputFacts := cloneRelationFacts(card.Facts)
	inputRelation, inputFeel := card.Relation, card.Feel
	file, err := s.loadRelationFile(slug)
	if err != nil {
		return RelationCard{}, err
	}
	idx := -1
	for i := range file.Objects {
		if file.Objects[i].ID == card.ID {
			idx = i
			break
		}
	}
	if idx >= 0 {
		old := file.Objects[idx]
		ensureRelationSlices(&old)
		if old.Locked {
			card.Relation = old.Relation
		}
		if card.Relation == "" && old.Relation != "" {
			card.Relation = old.Relation
		}
		if card.Feel == "" && old.Feel != "" {
			card.Feel = old.Feel
		}
		card.Facts = append(cloneRelationFacts(old.Facts), card.Facts...)
		card.Locked = old.Locked || card.Locked
		card.LastSeenAt = pickLater(old.LastSeenAt, card.LastSeenAt)
		card.FirstSeenAt = pickEarlier(relationCardFirstSeen(old), card.FirstSeenAt)

		incoming := inputSlices
		if len(incoming) == 0 {
			// 旧调用方只给卡片级字段：把这次更新落到该卡现有的本地片/首片，
			// 避免「旧字段更新了、位置片还是旧值」。
			target := RelationSlice{}
			if sl, ok := old.localSlice(); ok {
				target = sl
			} else if len(old.Slices) > 0 {
				target = old.Slices[0]
			}
			incoming = []RelationSlice{{
				Module: target.Module, Instance: target.Instance, Function: target.Function,
				Relation: inputRelation, Feel: inputFeel, Facts: inputFacts,
				LastSeenAt: card.LastSeenAt,
			}}
		}
		if old.Locked {
			for i := range incoming {
				incoming[i].Relation = ""
			}
		}
		card.Slices = mergeRelationSlices(old.Slices, incoming, now)
		// 合并后重新去重/裁剪；revision 保持旧+1。
		card, err = normalizeRelationCard(card, now)
		if err != nil {
			return RelationCard{}, err
		}
		card.Revision = old.Revision + 1
		file.Objects[idx] = card
	} else {
		card.Revision = 1
		if len(card.Slices) == 0 {
			card.Slices = deriveRelationSlices(card)
		}
		for i := range card.Slices {
			if card.Slices[i].Revision <= 0 {
				card.Slices[i].Revision = 1
			}
		}
		file.Objects = append(file.Objects, card)
	}
	file.Version = relationFileVersion
	if err := writeJSONAtomic(s.relationPath(slug), file, 0o644); err != nil {
		return RelationCard{}, err
	}
	return card, nil
}

// UpdateRelationBrief 覆盖对象级简要摘要（relation / feel / events 1–2 条≤100字）。
// 与 UpsertRelationCard 的“旧字段累加”不同：摘要随时更新是整体替换，不追加历史。
func (s *Store) UpdateRelationBrief(slug, id, display, kind, relation, feel string, events []string) (RelationCard, error) {
	if strings.TrimSpace(slug) == "" {
		return RelationCard{}, errors.New("智能体为空")
	}
	id = strings.TrimSpace(id)
	if !validObjectKind(id) {
		return RelationCard{}, fmt.Errorf("对象 id 不合法：%s", id)
	}
	display = strings.TrimSpace(display)
	if display == "" {
		return RelationCard{}, errors.New("对象显示名不能为空")
	}
	kind = strings.TrimSpace(kind)
	if kind == "" {
		kind = relationKindOf(id)
	}
	relation = strings.TrimSpace(relation)
	relation = normalizeBriefRelation(relation)
	feel = trimRunes(strings.TrimSpace(feel), relationFeelLimit)
	events = normalizeRelationBriefEvents(events)
	relationWriteMu.Lock()
	defer relationWriteMu.Unlock()
	now := time.Now()
	nowStr := now.Format(time.RFC3339)
	file, err := s.loadRelationFile(slug)
	if err != nil {
		return RelationCard{}, err
	}
	var card RelationCard
	idx := -1
	for i := range file.Objects {
		if file.Objects[i].ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		if relation == "" {
			relation = "不认识或还不熟"
		}
		card = RelationCard{
			ID: id, Display: display, Kind: kind, Relation: relation, Feel: feel, Events: events,
			LastSeenAt: nowStr, FirstSeenAt: nowStr, UpdatedAt: nowStr, Revision: 1,
		}
		file.Objects = append(file.Objects, card)
	} else {
		card = file.Objects[idx]
		if relation == "" {
			if old := normalizeBriefRelation(card.Relation); old != "" {
				relation = old
			} else {
				relation = "不认识或还不熟"
			}
		}
		card.Display = display
		card.Kind = kind
		card.Relation = relation
		card.Feel = feel
		card.Events = events
		card.UpdatedAt = nowStr
		card.Revision++
		file.Objects[idx] = card
	}
	file.Version = relationFileVersion
	if err := writeJSONAtomic(s.relationPath(slug), file, 0o644); err != nil {
		return RelationCard{}, err
	}
	return card, nil
}

// UpsertRelationSlice 只合并一个位置片，不把该片的关系/感觉/事实提升成卡片级全局字段。
// 模组对象的关系内容必须按 [模组][功能] 位置隔离，因此走这个入口而不是旧卡片级 Upsert。
func (s *Store) UpsertRelationSlice(slug, id, display, kind string, incoming RelationSlice) (RelationCard, error) {
	if strings.TrimSpace(slug) == "" {
		return RelationCard{}, errors.New("智能体为空")
	}
	id = strings.TrimSpace(id)
	if !validObjectKind(id) {
		return RelationCard{}, fmt.Errorf("对象 id 不合法：%s", id)
	}
	if strings.TrimSpace(display) == "" {
		return RelationCard{}, errors.New("对象显示名不能为空")
	}
	kind = strings.TrimSpace(kind)
	if kind == "" {
		kind = relationKindOf(id)
	}
	if !validObjectKind(kind + ":x") {
		return RelationCard{}, fmt.Errorf("对象类型不合法：%s", kind)
	}
	relationWriteMu.Lock()
	defer relationWriteMu.Unlock()
	now := time.Now()
	nowStr := now.Format(time.RFC3339)
	incoming = normalizeRelationSlice(incoming, now)
	incoming.LastSeenAt = nowStr
	incoming.FirstSeenAt = pickEarlier(incoming.FirstSeenAt, nowStr)
	incoming.UpdatedAt = nowStr
	file, err := s.loadRelationFile(slug)
	if err != nil {
		return RelationCard{}, err
	}
	idx := -1
	for i := range file.Objects {
		if file.Objects[i].ID == id {
			idx = i
			break
		}
	}
	var card RelationCard
	if idx < 0 {
		incoming.Revision = 1
		lastSeen := incoming.LastSeenAt
		if lastSeen == "" {
			lastSeen = nowStr
		}
		card = RelationCard{
			ID: id, Display: strings.TrimSpace(display), Kind: kind,
			LastSeenAt: lastSeen, UpdatedAt: nowStr, Revision: 1,
			FirstSeenAt: incoming.FirstSeenAt,
			Slices:      []RelationSlice{incoming},
		}
		file.Objects = append(file.Objects, card)
	} else {
		old := file.Objects[idx]
		ensureRelationSlices(&old)
		old.Display = strings.TrimSpace(display)
		old.Kind = kind
		old.Slices = mergeRelationSlices(old.Slices, []RelationSlice{incoming}, now)
		old.LastSeenAt = pickLater(old.LastSeenAt, incoming.LastSeenAt)
		old.FirstSeenAt = pickEarlier(relationCardFirstSeen(old), relationSliceFirstSeen(incoming))
		old.UpdatedAt = nowStr
		old.Revision++
		file.Objects[idx] = old
		card = old
	}
	file.Version = relationFileVersion
	if err := writeJSONAtomic(s.relationPath(slug), file, 0o644); err != nil {
		return RelationCard{}, err
	}
	return card, nil
}

// DeleteRelationCard 删一张卡。
func (s *Store) DeleteRelationCard(slug, id string) error {
	relationWriteMu.Lock()
	defer relationWriteMu.Unlock()
	file, err := s.loadRelationFile(slug)
	if err != nil {
		return err
	}
	out := file.Objects[:0]
	for _, card := range file.Objects {
		if card.ID != id {
			out = append(out, card)
		}
	}
	file.Objects = out
	return writeJSONAtomic(s.relationPath(slug), file, 0o644)
}

func (s *Store) loadRelationFile(slug string) (*relationFile, error) {
	file := &relationFile{Version: relationFileVersion}
	raw, err := os.ReadFile(s.relationPath(slug))
	if err != nil {
		if os.IsNotExist(err) {
			return file, nil
		}
		return nil, err
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return file, nil
	}
	if err := json.Unmarshal(raw, file); err != nil {
		return nil, fmt.Errorf("关系卡读取失败：%w", err)
	}
	// 旧 v1 卡没有 slices：读时按 Origin 派生（不写盘），保证页面/查询/提示词立即能看到位置片。
	for i := range file.Objects {
		ensureRelationSlices(&file.Objects[i])
		for j := range file.Objects[i].Slices {
			sl := &file.Objects[i].Slices[j]
			sl.FirstSeenAt = pickEarlier(sl.FirstSeenAt, sl.LastSeenAt)
		}
		file.Objects[i].FirstSeenAt = relationCardFirstSeen(file.Objects[i])
	}
	// 迁移：早先通用入站曾把纯模组用户对象写成 user:owner 空壳卡。用户关系来自
	// 创建时的人格/关系提示词；没有本地 [BAB][对话] 片、也没有任何关系内容的
	// 用户空壳卡在读取时丢弃（保留真正的本地用户关系卡）。
	if len(file.Objects) > 0 {
		kept := make([]RelationCard, 0, len(file.Objects))
		for _, card := range file.Objects {
			if strings.HasPrefix(strings.TrimSpace(card.ID), "user:") {
				local, content := false, strings.TrimSpace(card.Relation) != "" || strings.TrimSpace(card.Feel) != "" || len(card.Facts) > 0
				for _, sl := range card.Slices {
					if sl.IsLocalDialogue() {
						local = true
					}
					if strings.TrimSpace(sl.Relation) != "" || strings.TrimSpace(sl.Feel) != "" || len(sl.Facts) > 0 {
						content = true
					}
				}
				if !local && !content {
					continue
				}
			}
			kept = append(kept, card)
		}
		file.Objects = kept
	}
	return file, nil
}

func pickLater(a, b string) string {
	if b > a {
		return b
	}
	return a
}

func pickEarlier(a, b string) string {
	if a == "" {
		return b
	}
	if b == "" || a <= b {
		return a
	}
	return b
}

func relationSliceFirstSeen(sl RelationSlice) string {
	if sl.FirstSeenAt != "" {
		return sl.FirstSeenAt
	}
	return sl.LastSeenAt
}

func relationCardFirstSeen(card RelationCard) string {
	first := card.FirstSeenAt
	for _, sl := range card.Slices {
		first = pickEarlier(first, relationSliceFirstSeen(sl))
	}
	if first == "" {
		first = card.LastSeenAt
	}
	return first
}

// AppendDiary 追加一条日记；重要性低于 3、正文超长、当天已满都会拒绝。
func (s *Store) AppendDiary(slug string, entry DiaryEntry) (DiaryEntry, error) {
	text := strings.TrimSpace(entry.Text)
	if text == "" {
		return DiaryEntry{}, errors.New("日记正文不能为空")
	}
	if utf8.RuneCountInString(text) > diaryTextLimit {
		return DiaryEntry{}, fmt.Errorf("日记正文超过 %d 字", diaryTextLimit)
	}
	if entry.Importance < diaryMinImportance || entry.Importance > 5 {
		return DiaryEntry{}, fmt.Errorf("日记重要性需在 %d–5 之间", diaryMinImportance)
	}
	now := time.Now()
	if entry.At == "" {
		entry.At = now.Format(time.RFC3339)
	}
	parsed, err := time.Parse(time.RFC3339, entry.At)
	if err != nil {
		return DiaryEntry{}, fmt.Errorf("日记时间不合法：%s", entry.At)
	}
	path := s.diaryPath(slug, parsed)
	existing, err := s.diaryEntriesAt(path)
	if err != nil {
		return DiaryEntry{}, err
	}
	if len(existing) >= diaryPerDayLimit {
		return DiaryEntry{}, fmt.Errorf("当天日记已满 %d 条", diaryPerDayLimit)
	}
	entry.Text = text
	if entry.ID == "" {
		entry.ID = fmt.Sprintf("d-%d", now.UnixNano())
	}
	line, err := json.Marshal(entry)
	if err != nil {
		return DiaryEntry{}, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return DiaryEntry{}, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return DiaryEntry{}, err
	}
	defer f.Close()
	if _, err := f.Write(append(line, '\n')); err != nil {
		return DiaryEntry{}, err
	}
	return entry, nil
}

// DiaryEntries 读某一天的日记，按时间正序。
func (s *Store) DiaryEntries(slug string, day time.Time) ([]DiaryEntry, error) {
	return s.diaryEntriesAt(s.diaryPath(slug, day))
}

func (s *Store) diaryEntriesAt(path string) ([]DiaryEntry, error) {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	defer f.Close()
	var out []DiaryEntry
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var entry DiaryEntry
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			continue // 坏行跳过，不阻塞其它日记
		}
		out = append(out, entry)
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At < out[j].At })
	return out, nil
}

func writeJSONAtomic(path string, v any, perm os.FileMode) error {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, perm); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
