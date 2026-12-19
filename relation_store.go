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
	"time"
	"unicode/utf8"
)

// 关系网与记事本的存储层。红线：只有启动器读写，模组没有任何入口。
// 设计见 docs/plans/2026-12-13-relation-notes-design.md。

const (
	relationFileVersion = 1
	relationFactLimit   = 12
	relationTextLimit   = 60 // relation 字段字数
	diaryTextLimit      = 200
	diaryPerDayLimit    = 20
	diaryMinImportance  = 3
)

// RelationOrigin 是对象出现过的位置（项目+实例），跨项目合并时累加。
type RelationOrigin struct {
	Module   string `json:"module,omitempty"`
	Instance string `json:"instance,omitempty"`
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
	ID         string           `json:"id"`
	Display    string           `json:"display"`
	Kind       string           `json:"kind"`
	Origin     []RelationOrigin `json:"origin,omitempty"`
	Relation   string           `json:"relation,omitempty"`
	Feel       string           `json:"feel,omitempty"`
	Facts      []RelationFact   `json:"facts,omitempty"`
	LastSeenAt string           `json:"lastSeenAt,omitempty"`
	UpdatedAt  string           `json:"updatedAt,omitempty"`
	Locked     bool             `json:"locked"`
	Revision   int              `json:"revision"`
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

func normalizeRelationCard(card RelationCard, now time.Time) (RelationCard, error) {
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
	seen := map[string]bool{}
	facts := make([]RelationFact, 0, len(card.Facts))
	for _, f := range card.Facts {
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
	card.Facts = facts
	if card.LastSeenAt == "" {
		card.LastSeenAt = now.Format(time.RFC3339)
	}
	card.UpdatedAt = now.Format(time.RFC3339)
	if card.Revision < 0 {
		card.Revision = 0
	}
	return card, nil
}

// RelationCards 返回某智能体的全部对象卡，按最近更新倒序。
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

// UpsertRelationCard 合并一张卡：facts 去重追加；locked 卡不改 relation；revision 自增。
func (s *Store) UpsertRelationCard(slug string, in RelationCard) (RelationCard, error) {
	if strings.TrimSpace(slug) == "" {
		return RelationCard{}, errors.New("智能体为空")
	}
	now := time.Now()
	card, err := normalizeRelationCard(in, now)
	if err != nil {
		return RelationCard{}, err
	}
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
		if old.Locked {
			card.Relation = old.Relation
		}
		if card.Relation == "" && old.Relation != "" {
			card.Relation = old.Relation
		}
		if card.Feel == "" && old.Feel != "" {
			card.Feel = old.Feel
		}
		card.Facts = append(old.Facts, card.Facts...)
		card.Locked = old.Locked || card.Locked
		card.Revision = old.Revision + 1
		card.LastSeenAt = pickLater(old.LastSeenAt, card.LastSeenAt)
		// 合并后重新去重/裁剪
		card, err = normalizeRelationCard(card, now)
		if err != nil {
			return RelationCard{}, err
		}
		card.Revision = old.Revision + 1
		file.Objects[idx] = card
	} else {
		card.Revision = 1
		file.Objects = append(file.Objects, card)
	}
	file.Version = relationFileVersion
	if err := writeJSONAtomic(s.relationPath(slug), file, 0o644); err != nil {
		return RelationCard{}, err
	}
	return card, nil
}

// DeleteRelationCard 删一张卡。
func (s *Store) DeleteRelationCard(slug, id string) error {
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
	return file, nil
}

func pickLater(a, b string) string {
	if b > a {
		return b
	}
	return a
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
