package main

import (
	"bufio"
	"bytes"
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

// 重要记忆（记事本的数据源）：entity/memory/important/important-YYYY-MM.jsonl。
//
// 只存“已经由脑模型重要记忆分支判断为重要”的事实条目；记录 append-only、不可变。
// 旧日记 entity/notes/diary-*.jsonl 是上一代数据，迁移时按 id 幂等并入，旧文件不动。
//
// 红线：读接口只读；这里不提供用户/主模型/模组的写入口。脑模型分支在 P2 接入时
// 复用 AppendImportantMemory；本文件不读任何聊天/信息统筹事件。
const (
	importantMemorySchema        = 1
	importantMemoryTextLimit     = 200
	importantMemoryTitleLimit    = 40
	importantMemoryMinImportance = 3
	importantMemoryMaxImportance = 5
	importantMemoryObjectLimit   = 8
	importantMemoryRefLimit      = 8

	importantMemoryOriginBrain  = "brain"
	importantMemoryOriginLegacy = "legacy-diary"
	importantMemorySourceBrain  = "brain.important"
)

// ImportantMemory 是一条重要记忆。字段兼容旧 DiaryEntry（id/at/title/text/
// importance/objects/refs/source/model），另加 origin 区分 brain / legacy-diary。
// at 是“记为重要记忆”的时刻，不是事件发生时间；页面只标“记为”。
type ImportantMemory struct {
	Schema     int      `json:"schema,omitempty"`
	ID         string   `json:"id"`
	At         string   `json:"at"`
	Title      string   `json:"title,omitempty"`
	Text       string   `json:"text"`
	Importance int      `json:"importance"`
	Objects    []string `json:"objects,omitempty"`
	Refs       []string `json:"refs,omitempty"`
	Origin     string   `json:"origin,omitempty"`
	Source     string   `json:"source,omitempty"`
	Model      string   `json:"model,omitempty"`
}

// importantMemoryLocks 按智能体目录串行化重要记忆的读-改-写。Store 通常每次
// 调用新建一个值，所以锁不能放在 Store 上；同一个进程内所有读写都经这里。
var importantMemoryLocks sync.Map // map[agentDir]*sync.Mutex

func importantMemoryLockFor(agentDir string) *sync.Mutex {
	key := filepath.Clean(agentDir)
	if v, ok := importantMemoryLocks.Load(key); ok {
		return v.(*sync.Mutex)
	}
	mu := &sync.Mutex{}
	actual, _ := importantMemoryLocks.LoadOrStore(key, mu)
	return actual.(*sync.Mutex)
}

// importantMemoryDir 返回重要记忆文件夹（记忆数据目录，不是 files/）。
func (s *Store) importantMemoryDir(slug string) string {
	return filepath.Join(s.AgentDir(slug), "entity", "memory", "important")
}

// AppendImportantMemory 追加一条重要记忆（append-only、幂等：同 id 已存在则返回
// 原记录、不覆盖）。供 P2 脑模型分支与测试使用；AppService 不暴露写方法。
func (s *Store) AppendImportantMemory(slug string, in ImportantMemory) (ImportantMemory, error) {
	if s == nil {
		return in, errors.New("存储未就绪")
	}
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return in, errors.New("智能体为空")
	}
	mu := importantMemoryLockFor(s.AgentDir(slug))
	mu.Lock()
	defer mu.Unlock()

	now := time.Now()
	in.ID = strings.TrimSpace(in.ID)
	in.At = strings.TrimSpace(in.At)
	if in.At == "" {
		in.At = now.Format(time.RFC3339)
	}
	at, err := time.Parse(time.RFC3339, in.At)
	if err != nil {
		return in, fmt.Errorf("重要记忆时间不合法：%s", in.At)
	}
	in.At = at.Format(time.RFC3339)
	in.Title = strings.TrimSpace(in.Title)
	in.Text = strings.TrimSpace(in.Text)
	in.Objects = cleanImportantStrings(in.Objects)
	in.Refs = cleanImportantStrings(in.Refs)
	in.Origin = strings.TrimSpace(in.Origin)
	in.Source = strings.TrimSpace(in.Source)
	in.Model = strings.TrimSpace(in.Model)
	if in.Schema == 0 {
		in.Schema = importantMemorySchema
	}
	if in.Origin == "" {
		in.Origin = importantMemoryOriginBrain
	}
	if in.Source == "" {
		in.Source = importantMemorySourceBrain
	}
	if in.Text == "" {
		return in, errors.New("重要记忆正文不能为空")
	}
	if n := utf8.RuneCountInString(in.Text); n > importantMemoryTextLimit {
		return in, fmt.Errorf("重要记忆正文超过 %d 字", importantMemoryTextLimit)
	}
	if n := utf8.RuneCountInString(in.Title); n > importantMemoryTitleLimit {
		return in, fmt.Errorf("重要记忆标题超过 %d 字", importantMemoryTitleLimit)
	}
	if in.Importance < importantMemoryMinImportance || in.Importance > importantMemoryMaxImportance {
		return in, fmt.Errorf("重要记忆重要性需在 %d–%d 之间", importantMemoryMinImportance, importantMemoryMaxImportance)
	}
	if len(in.Objects) > importantMemoryObjectLimit {
		return in, fmt.Errorf("重要记忆相关对象超过 %d 个", importantMemoryObjectLimit)
	}
	if len(in.Refs) > importantMemoryRefLimit {
		return in, fmt.Errorf("重要记忆引用超过 %d 个", importantMemoryRefLimit)
	}

	existing, err := s.readImportantMemoriesLocked(slug)
	if err != nil {
		return in, err
	}
	have := make(map[string]bool, len(existing))
	for _, e := range existing {
		have[e.ID] = true
	}
	if in.ID == "" {
		in.ID = nextImportantMemoryID(now, have)
	} else if have[in.ID] {
		for _, e := range existing {
			if e.ID == in.ID {
				return e, nil
			}
		}
	}
	if err := s.appendImportantMemoryLocked(slug, []ImportantMemory{in}); err != nil {
		return in, err
	}
	return in, nil
}

// SyncLegacyImportantMemories 显式执行旧 diary → 重要记忆文件夹的幂等迁移。
// 返回本次新增条数；已迁过的按 id 跳过；旧 diary 文件不改。
func (s *Store) SyncLegacyImportantMemories(slug string) (int, error) {
	if s == nil {
		return 0, errors.New("存储未就绪")
	}
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return 0, errors.New("智能体为空")
	}
	mu := importantMemoryLockFor(s.AgentDir(slug))
	mu.Lock()
	defer mu.Unlock()
	return s.syncLegacyImportantMemoriesLocked(slug)
}

// ImportantMemories 读全部重要记忆，按 at 倒序（同时间按 id 升序）。
//
// 读取前尽力把旧 diary 中尚未迁入的条目并入文件夹；若写入失败/未完成，本函数
// 仍把“文件夹 ∪ 未迁入旧 diary（按 id 去重，文件夹优先）”作为兜底返回，保证
// 过渡期（关系观察器仍写旧 diary）不丢。页面读到的就是这份只读快照的数据源。
func (s *Store) ImportantMemories(slug string) ([]ImportantMemory, error) {
	if s == nil {
		return nil, errors.New("存储未就绪")
	}
	slug = strings.TrimSpace(slug)
	if slug == "" {
		return nil, errors.New("智能体为空")
	}
	mu := importantMemoryLockFor(s.AgentDir(slug))
	mu.Lock()
	defer mu.Unlock()

	// 过渡期旧观察器仍可能写旧 diary；每次读都幂等补迁，不要求用户/页面操作。
	// 迁移失败不阻断读取：下面的并集兜底仍会返回旧 diary 条目。
	_, _ = s.syncLegacyImportantMemoriesLocked(slug)

	items, err := s.readImportantMemoriesLocked(slug)
	if err != nil {
		return nil, err
	}
	legacy, legacyErr := s.legacyImportantMemoriesLocked(slug)
	if legacyErr != nil {
		return items, nil
	}
	seen := make(map[string]bool, len(items))
	for _, m := range items {
		seen[m.ID] = true
	}
	for _, m := range legacy {
		if m.ID == "" || seen[m.ID] {
			continue
		}
		seen[m.ID] = true
		items = append(items, m)
	}
	sortImportantMemories(items)
	return items, nil
}

func (s *Store) syncLegacyImportantMemoriesLocked(slug string) (int, error) {
	legacy, err := s.legacyImportantMemoriesLocked(slug)
	if err != nil {
		return 0, err
	}
	if len(legacy) == 0 {
		return 0, nil
	}
	existing, err := s.readImportantMemoriesLocked(slug)
	if err != nil {
		return 0, err
	}
	have := make(map[string]bool, len(existing))
	for _, m := range existing {
		have[m.ID] = true
	}
	add := make([]ImportantMemory, 0, len(legacy))
	for _, m := range legacy {
		if m.ID == "" || have[m.ID] {
			continue
		}
		have[m.ID] = true
		add = append(add, m)
	}
	if len(add) == 0 {
		return 0, nil
	}
	if err := s.appendImportantMemoryLocked(slug, add); err != nil {
		return 0, err
	}
	return len(add), nil
}

// appendImportantMemoryLocked 把一条或多条记录追加到对应月份文件。已有内容原样
// 保留（append-only）；写临时文件后 rename，避免半批/半行落在正式文件里。
func (s *Store) appendImportantMemoryLocked(slug string, records []ImportantMemory) error {
	if len(records) == 0 {
		return nil
	}
	dir := s.importantMemoryDir(slug)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	byMonth := make(map[string][]ImportantMemory)
	months := make([]string, 0, 1)
	for _, rec := range records {
		at, err := time.Parse(time.RFC3339, strings.TrimSpace(rec.At))
		if err != nil {
			return fmt.Errorf("重要记忆时间不合法：%s", rec.At)
		}
		month := at.In(time.Local).Format("2006-01")
		if _, ok := byMonth[month]; !ok {
			months = append(months, month)
		}
		byMonth[month] = append(byMonth[month], rec)
	}
	sort.Strings(months)
	for _, month := range months {
		path := filepath.Join(dir, "important-"+month+".jsonl")
		var buf bytes.Buffer
		if raw, err := os.ReadFile(path); err == nil {
			buf.Write(raw)
			if len(raw) > 0 && !bytes.HasSuffix(raw, []byte("\n")) {
				buf.WriteByte('\n')
			}
		} else if !os.IsNotExist(err) {
			return err
		}
		for _, rec := range byMonth[month] {
			line, err := json.Marshal(rec)
			if err != nil {
				return err
			}
			buf.Write(line)
			buf.WriteByte('\n')
		}
		if err := writeImportantMemoryBytesAtomic(path, buf.Bytes()); err != nil {
			return err
		}
	}
	return nil
}

// readImportantMemoriesLocked 只读重要记忆文件夹里的全部月文件；坏行跳过、不
// 阻塞其它记录；同 id（手工复制/异常并发）只取第一条。
func (s *Store) readImportantMemoriesLocked(slug string) ([]ImportantMemory, error) {
	dir := s.importantMemoryDir(slug)
	matches, err := filepath.Glob(filepath.Join(dir, "important-*.jsonl"))
	if err != nil {
		return nil, err
	}
	sort.Strings(matches)
	seen := make(map[string]bool)
	var out []ImportantMemory
	for _, path := range matches {
		f, err := os.Open(path)
		if err != nil {
			if os.IsNotExist(err) {
				continue
			}
			return nil, err
		}
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 0, 64*1024), 1<<20)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			var m ImportantMemory
			if err := json.Unmarshal([]byte(line), &m); err != nil {
				continue
			}
			m.ID = strings.TrimSpace(m.ID)
			if m.ID == "" || seen[m.ID] {
				continue
			}
			seen[m.ID] = true
			out = append(out, m)
		}
		scanErr := scanner.Err()
		_ = f.Close()
		if scanErr != nil {
			return nil, scanErr
		}
	}
	sortImportantMemories(out)
	return out, nil
}

// legacyImportantMemoriesLocked 读旧 entity/notes/diary-*.jsonl，映射成重要记忆
// 视图（不写盘）。旧源缺失/单行坏不报错；重复 id 只取第一条。
func (s *Store) legacyImportantMemoriesLocked(slug string) ([]ImportantMemory, error) {
	notesDir := filepath.Join(s.AgentDir(slug), "entity", "notes")
	matches, err := filepath.Glob(filepath.Join(notesDir, "diary-*.jsonl"))
	if err != nil {
		return nil, err
	}
	sort.Strings(matches)
	seen := make(map[string]bool)
	var out []ImportantMemory
	for _, path := range matches {
		dayText := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(path), "diary-"), ".jsonl")
		day, derr := time.ParseInLocation("2006-01-02", dayText, time.Local)
		if derr != nil {
			day = time.Time{}
		}
		entries, rerr := s.diaryEntriesAt(path)
		if rerr != nil {
			continue
		}
		for i, e := range entries {
			m := importantMemoryFromLegacyDiary(e, day, i+1, dayText)
			if m.ID == "" || seen[m.ID] {
				continue
			}
			seen[m.ID] = true
			out = append(out, m)
		}
	}
	return out, nil
}

func importantMemoryFromLegacyDiary(e DiaryEntry, day time.Time, index int, dayText string) ImportantMemory {
	id := strings.TrimSpace(e.ID)
	if id == "" {
		if strings.TrimSpace(dayText) == "" {
			dayText = day.Format("2006-01-02")
		}
		id = fmt.Sprintf("legacy-%s-%d", dayText, index)
	}
	at := strings.TrimSpace(e.At)
	if _, err := time.Parse(time.RFC3339, at); err != nil {
		base := day
		if base.IsZero() {
			base = time.Now()
		}
		at = time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, time.Local).Format(time.RFC3339)
	}
	return ImportantMemory{
		Schema:     importantMemorySchema,
		ID:         id,
		At:         at,
		Title:      e.Title,
		Text:       e.Text,
		Importance: e.Importance,
		Objects:    append([]string(nil), e.Objects...),
		Refs:       append([]string(nil), e.Refs...),
		Origin:     importantMemoryOriginLegacy,
		Source:     e.Source,
		Model:      e.Model,
	}
}

// sortImportantMemories 按 at 倒序；同一时刻按 id 升序；坏 at 排最后。
func sortImportantMemories(items []ImportantMemory) {
	sort.SliceStable(items, func(i, j int) bool {
		ti, oki := parseImportantMemoryTime(items[i].At)
		tj, okj := parseImportantMemoryTime(items[j].At)
		if oki && okj && !ti.Equal(tj) {
			return ti.After(tj)
		}
		if oki != okj {
			return oki
		}
		if items[i].At != items[j].At {
			return items[i].At > items[j].At
		}
		return items[i].ID < items[j].ID
	})
}

func parseImportantMemoryTime(at string) (time.Time, bool) {
	at = strings.TrimSpace(at)
	if at == "" {
		return time.Time{}, false
	}
	if t, err := time.Parse(time.RFC3339, at); err == nil {
		return t, true
	}
	if t, err := time.ParseInLocation("2006-01-02 15:04", at, time.Local); err == nil {
		return t, true
	}
	return time.Time{}, false
}

func nextImportantMemoryID(now time.Time, have map[string]bool) string {
	base := fmt.Sprintf("im-%d", now.UnixNano())
	id := base
	for i := 1; have[id]; i++ {
		id = fmt.Sprintf("%s-%d", base, i)
	}
	return id
}

func cleanImportantStrings(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(values))
	out := make([]string, 0, len(values))
	for _, v := range values {
		v = strings.TrimSpace(v)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

func writeImportantMemoryBytesAtomic(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
