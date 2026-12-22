package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// 立绘动作：注册表、执行记录、忙闸门、动作记忆采样。
// P1 只做「能被点、能播、能记、能防卡」，提示词接入在 P2。
const (
	live2DActionsFile       = "actions.json"
	live2DActionLogFile     = "action.jsonl"
	live2DActionStatsFile   = "action.stats.json"
	live2DActionsVersion    = 3
	live2DActionsMaxBytes   = 256 << 10
	live2DActionLogMaxBytes = 512 << 10
	live2DActionMaxSpecs    = 96
	live2DActionMemoryProb  = 0.24 // 每个完成的 exec 动作写记忆的概率
	live2DActionMemoryPerDy = 5    // 每个智能体每天最多写几条动作记忆
	live2DActionBusyTTL     = 8 * time.Second
)

var live2DActionIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{1,23}$`)

// ActionSpec 同时用于 actions.json、绑定返回值与提示词清单（P2）。
type ActionSpec struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Class   string `json:"class"` // exec | state
	Kind    string `json:"kind"`  // motion | expression | procedural
	Group   string `json:"group,omitempty"`
	Index   int    `json:"index,omitempty"`
	Name    string `json:"name,omitempty"`
	Preset  string `json:"preset,omitempty"`
	Ms      int    `json:"ms,omitempty"`
	Emotion string `json:"emotion,omitempty"`
	Memory  string `json:"memory,omitempty"`
}

type actionMaxPerReply struct {
	Exec  int `json:"exec"`
	State int `json:"state"`
}

type actionFile struct {
	Version     int               `json:"version"`
	MaxPerReply actionMaxPerReply `json:"maxPerReply"`
	Actions     []ActionSpec      `json:"actions"`
}

type actionStats struct {
	Date  string `json:"date"`
	Count int    `json:"count"`
}

// 忙闸门只在内存里，进程重启自动清零；带 TTL 防前端崩溃后永久忙。
const live2DPendingTTL = 10 * time.Second

// pendingAction 是 kernel 要求控制面板播的动作；只活在内存里，不落盘。
type pendingAction struct {
	Spec ActionSpec
	At   time.Time
}

var live2DPending = struct {
	sync.Mutex
	bySlug map[string][]pendingAction
}{bySlug: map[string][]pendingAction{}}

var live2DActionBusy = struct {
	sync.Mutex
	at map[string]time.Time
}{at: map[string]time.Time{}}

func proceduralActions() []ActionSpec {
	return []ActionSpec{
		{ID: "nod", Label: "点头", Class: "exec", Kind: "procedural", Preset: "nod", Ms: 700, Memory: "我点了点头。"},
		{ID: "shake", Label: "摇头", Class: "exec", Kind: "procedural", Preset: "shake", Ms: 900, Memory: "我摇了摇头。"},
		{ID: "look_left", Label: "左看", Class: "exec", Kind: "procedural", Preset: "look_left", Ms: 900, Memory: "我朝左边看了看。"},
		{ID: "look_right", Label: "右看", Class: "exec", Kind: "procedural", Preset: "look_right", Ms: 900, Memory: "我朝右边看了看。"},
		{ID: "sway", Label: "晃一下", Class: "exec", Kind: "procedural", Preset: "sway", Ms: 2400, Memory: "我轻轻晃了一下。"},
	}
}

// poseActions 返回「两维九线」49 姿态 + 回正。
// class=state：保持型姿态，不占动作忙闸门；kind=pose：走前端 tether.setPose/clearPose。
// Preset 形如 "h:e"（头态:眼态，h/e ∈ C|N|NE|E|SE|S|SW|W|NW），"none" 表示回正。
// 49 = 9 头态 × 9 眼态，按眼线锁线入侵公式过滤（每轴 |e-h| ≤ 1）。
func poseActions() []ActionSpec {
	type st struct {
		id   string
		x, y int
	}
	states := []st{
		{"C", 0, 0}, {"N", 0, 1}, {"NE", 1, 1}, {"E", 1, 0}, {"SE", 1, -1},
		{"S", 0, -1}, {"SW", -1, -1}, {"W", -1, 0}, {"NW", -1, 1},
	}
	names := map[string]string{
		"C:C": "正视前方", "C:N": "头正·眼上", "C:S": "头正·眼下", "C:W": "头正·眼左", "C:E": "头正·眼右",
		"C:NW": "头正·眼左上", "C:SW": "头正·眼左下", "C:NE": "头正·眼右上", "C:SE": "头正·眼右下",
		"N:C": "头上·眼正", "N:N": "头上·眼上", "N:W": "头上·眼左", "N:E": "头上·眼右", "N:NW": "头上·眼左上", "N:NE": "头上·眼右上",
		"S:C": "头下·眼正", "S:S": "头下·眼下", "S:W": "头下·眼左", "S:E": "头下·眼右", "S:SW": "头下·眼左下", "S:SE": "头下·眼右下",
		"W:C": "头左·眼正", "W:N": "头左·眼上", "W:S": "头左·眼下", "W:W": "头左·眼左", "W:NW": "头左·眼左上", "W:SW": "头左·眼左下",
		"E:C": "头右·眼正", "E:N": "头右·眼上", "E:S": "头右·眼下", "E:E": "头右·眼右", "E:NE": "头右·眼右上", "E:SE": "头右·眼右下",
		"NW:C": "头左上·眼正", "NW:N": "头左上·眼上", "NW:W": "头左上·眼左", "NW:NW": "头左上·眼左上",
		"NE:C": "头右上·眼正", "NE:N": "头右上·眼上", "NE:E": "头右上·眼右", "NE:NE": "头右上·眼右上",
		"SW:C": "头左下·眼正", "SW:S": "头左下·眼下", "SW:W": "头左下·眼左", "SW:SW": "头左下·眼左下",
		"SE:C": "头右下·眼正", "SE:S": "头右下·眼下", "SE:E": "头右下·眼右", "SE:SE": "头右下·眼右下",
	}
	out := make([]ActionSpec, 0, 50)
	abs := func(v int) int {
		if v < 0 {
			return -v
		}
		return v
	}
	for _, h := range states {
		for _, e := range states {
			if abs(e.x-h.x) > 1 || abs(e.y-h.y) > 1 { // 入侵：每轴 |e-h| ≤ 1
				continue
			}
			name := names[h.id+":"+e.id]
			out = append(out, ActionSpec{
				ID:     "pose_" + h.id + "_" + e.id,
				Label:  name,
				Class:  "state",
				Kind:   "pose",
				Preset: h.id + ":" + e.id,
				Memory: fmt.Sprintf("我摆出了「%s」的姿势。", name),
			})
		}
	}
	out = append(out, ActionSpec{
		ID:     "pose_none",
		Label:  "回正",
		Class:  "state",
		Kind:   "pose",
		Preset: "none",
		Memory: "我收回了姿势。",
	})
	return out
}

// Live2DActions 返回当前动作表。任何失败都返回空表：动作不是聊天必需能力。
func (s *AppService) Live2DActions(slug string) []ActionSpec {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return []ActionSpec{}
	}
	meta, err := readLive2DMeta(s.store.live2DRoot(slug))
	if err != nil {
		return []ActionSpec{}
	}
	if _, err := os.Stat(filepath.Join(s.store.live2DModelDir(slug), filepath.FromSlash(strings.TrimPrefix(meta.Model3, "model/")))); err != nil {
		return []ActionSpec{}
	}
	specs, err := s.ensureActions(slug, meta)
	if err != nil {
		return []ActionSpec{}
	}
	return specs
}

// RecordAction 记录一次执行；返回是否顺带写了一条动作记忆。
func (s *AppService) RecordAction(slug, id, class, source string, ms int, completed bool) bool {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return false
	}
	spec, ok := s.findAction(slug, id)
	if !ok {
		return false
	}
	if strings.TrimSpace(class) == "" {
		class = spec.Class
	}
	source = strings.TrimSpace(source)
	if source == "" {
		source = "model"
	}
	entry := map[string]any{
		"at":        time.Now().Format(time.RFC3339),
		"id":        spec.ID,
		"label":     spec.Label,
		"class":     spec.Class,
		"source":    source,
		"ms":        ms,
		"completed": completed,
	}
	if err := appendActionLog(s.store.live2DRoot(slug), entry); err != nil {
		return false
	}
	if spec.Class != "exec" || !completed || source != "model" {
		return false
	}
	return s.maybeRememberAction(slug, spec)
}

func (s *AppService) SetActionBusy(slug string, busy bool) error {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return err
	}
	live2DActionBusy.Lock()
	defer live2DActionBusy.Unlock()
	if busy {
		live2DActionBusy.at[slug] = time.Now()
	} else {
		delete(live2DActionBusy.at, slug)
	}
	return nil
}

func (s *AppService) ActionBusy(slug string) bool {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return false
	}
	return actionBusyFor(slug)
}

// actionBusyFor 是给 kernel 用的无 AppService 版本：提示词侧要知道身体是否正忙。
func actionBusyFor(slug string) bool {
	live2DActionBusy.Lock()
	defer live2DActionBusy.Unlock()
	at, ok := live2DActionBusy.at[slug]
	if !ok {
		return false
	}
	if time.Since(at) > live2DActionBusyTTL {
		delete(live2DActionBusy.at, slug)
		return false
	}
	return true
}

// TakePendingActions 取走模型这一轮要求播的动作；取走即清空，过期的不补播。
func (s *AppService) TakePendingActions(slug string) []ActionSpec {
	slug, err := s.resolveLive2DSlug(slug)
	if err != nil {
		return nil
	}
	return takePendingActions(slug)
}

func queuePendingActions(slug string, specs []ActionSpec) {
	if slug == "" || len(specs) == 0 {
		return
	}
	now := time.Now()
	live2DPending.Lock()
	defer live2DPending.Unlock()
	kept := make([]pendingAction, 0, len(specs))
	for _, p := range live2DPending.bySlug[slug] {
		if now.Sub(p.At) <= live2DPendingTTL {
			kept = append(kept, p)
		}
	}
	for _, spec := range specs {
		kept = append(kept, pendingAction{Spec: spec, At: now})
	}
	live2DPending.bySlug[slug] = kept
}

func takePendingActions(slug string) []ActionSpec {
	live2DPending.Lock()
	defer live2DPending.Unlock()
	items := live2DPending.bySlug[slug]
	delete(live2DPending.bySlug, slug)
	now := time.Now()
	out := make([]ActionSpec, 0, len(items))
	for _, p := range items {
		if now.Sub(p.At) <= live2DPendingTTL {
			out = append(out, p.Spec)
		}
	}
	return out
}

// AppendActionMemory 由动作采样调用：走唯一的信息统筹事件路径。之后它和
// 其他写入记忆事件一样，只有退出上下文后才进入记忆的今天层。
func (k *Kernel) AppendActionMemory(text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	if k == nil || k.hub == nil {
		return errors.New("信息统筹未就绪")
	}
	_, ok := k.record(HubEvent{
		At: time.Now().Format("2006-01-02 15:04"), Project: k.sceneName(),
		Function: FuncBody, Actor: ActorAgent, Text: text, Intent: IntentHint,
		Knowledge: KnowledgeInteroception, Importance: 2,
		Visibility: VisibilityAgent, Memory: MemoryWrite, Source: "action-memory",
	})
	if !ok {
		return errors.New("动作记忆写入信息统筹失败")
	}
	return nil
}

// ---- 内部 ----

func (s *AppService) findAction(slug, id string) (ActionSpec, bool) {
	for _, spec := range s.Live2DActions(slug) {
		if spec.ID == id {
			return spec, true
		}
	}
	return ActionSpec{}, false
}

func (s *AppService) ensureActions(slug string, meta live2DMeta) ([]ActionSpec, error) {
	root := s.store.live2DRoot(slug)
	path := filepath.Join(root, live2DActionsFile)
	if fi, err := os.Stat(path); err == nil && fi.Size() > 0 && fi.Size() <= live2DActionsMaxBytes {
		if b, err := os.ReadFile(path); err == nil {
			if specs, err := parseActionFile(b); err == nil && len(specs) > 0 {
				// 旧动作表里可能还留着已下线的内置动作（如 tilt）：过滤掉并回写一次。
				if filtered := pruneStaleActions(specs); len(filtered) != len(specs) {
					_ = writeActionFile(path, filtered)
					return filtered, nil
				}
				return specs, nil
			}
		}
	}
	specs := buildActionSkeleton(s.store.live2DModelDir(slug), meta)
	if len(specs) == 0 {
		return nil, errors.New("没有可用的动作")
	}
	_ = writeActionFile(path, specs)
	return specs, nil
}

// pruneStaleActions 去掉动作表里已下线的内置动作（例如 tilt：头线已改由头捕 θ 五档承担）。
// 只裁 procedural/pose 两类内置动作；模型自带的 motion/expression 一律保留。
func pruneStaleActions(specs []ActionSpec) []ActionSpec {
	valid := make(map[string]bool, 32)
	for _, s := range proceduralActions() {
		valid[s.ID] = true
	}
	for _, s := range poseActions() {
		valid[s.ID] = true
	}
	out := specs[:0]
	for _, s := range specs {
		if (s.Kind == "procedural" || s.Kind == "pose") && !valid[s.ID] {
			continue
		}
		out = append(out, s)
	}
	return out
}

func buildActionSkeleton(modelDir string, meta live2DMeta) []ActionSpec {
	specs := append(proceduralActions(), poseActions()...)
	model3Path := filepath.Join(modelDir, filepath.FromSlash(strings.TrimPrefix(meta.Model3, "model/")))
	b, err := os.ReadFile(model3Path)
	if err != nil {
		return specs
	}
	var m3 live2DModel3
	if err := json.Unmarshal(b, &m3); err != nil {
		return specs
	}
	groups := make([]string, 0, len(m3.FileReferences.Motions))
	for g := range m3.FileReferences.Motions {
		if strings.EqualFold(strings.TrimSpace(g), "idle") {
			continue
		}
		groups = append(groups, g)
	}
	sort.Strings(groups)
	for _, g := range groups {
		for i := range m3.FileReferences.Motions[g] {
			if len(specs) >= live2DActionMaxSpecs {
				return specs
			}
			id := actionIDFromGroup(g, i)
			if id == "" {
				continue
			}
			var motionRef struct {
				File string `json:"File"`
			}
			_ = json.Unmarshal(m3.FileReferences.Motions[g][i], &motionRef)
			specs = append(specs, ActionSpec{
				ID:     id,
				Label:  fmt.Sprintf("%s %d", g, i+1),
				Class:  "exec",
				Kind:   "motion",
				Group:  g,
				Index:  i,
				Ms:     motionDurationMS(modelDir, motionRef.File),
				Memory: fmt.Sprintf("我做了一个「%s」的动作。", g),
			})
		}
	}
	for _, e := range m3.FileReferences.Expressions {
		if len(specs) >= live2DActionMaxSpecs {
			break
		}
		name := strings.TrimSpace(e.Name)
		id := actionIDFromName("expr_", name)
		if id == "" {
			continue
		}
		specs = append(specs, ActionSpec{
			ID:      id,
			Label:   name,
			Class:   "state",
			Kind:    "expression",
			Name:    name,
			Emotion: emotionForExpression(name),
			Memory:  fmt.Sprintf("我露出了「%s」的表情。", name),
		})
	}
	return dedupeActions(specs)
}

// motionDurationMS 读 Cubism motion3.json 的 Meta.Duration，拿不到就给 2500 ms。
// 引擎的 model.motion() 只在「动作开始」时 resolve，所以时长只能从文件里读。
func motionDurationMS(modelDir, rel string) int {
	if strings.TrimSpace(rel) == "" {
		return 2500
	}
	var payload struct {
		Meta struct {
			Duration float64 `json:"Duration"`
		} `json:"Meta"`
	}
	b, err := os.ReadFile(filepath.Join(modelDir, filepath.FromSlash(rel)))
	if err != nil {
		return 2500
	}
	if err := json.Unmarshal(b, &payload); err != nil {
		return 2500
	}
	ms := int(payload.Meta.Duration * 1000)
	if ms < 300 {
		return 2500
	}
	if ms > 12000 {
		return 12000
	}
	return ms
}

func actionIDFromGroup(group string, index int) string {
	base := slugifyAction(group)
	if base == "" {
		return ""
	}
	return fmt.Sprintf("%s_%d", base, index)
}

func actionIDFromName(prefix, name string) string {
	base := slugifyAction(name)
	if base == "" {
		return ""
	}
	return prefix + base
}

func slugifyAction(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == ' ' || r == '_' || r == '-':
			b.WriteRune('_')
		}
	}
	out := strings.Trim(b.String(), "_")
	if len(out) > 18 {
		out = out[:18]
	}
	if out == "" || out[0] < 'a' || out[0] > 'z' {
		out = "act_" + out
	}
	return out
}

// emotionForExpression 把模型作者起的表情名粗略映射到 12 维情绪。
func emotionForExpression(name string) string {
	n := strings.ToLower(name)
	switch {
	case strings.Contains(n, "smile"), strings.Contains(n, "happy"), strings.Contains(n, "joy"), strings.Contains(n, "笑"):
		return "joy"
	case strings.Contains(n, "angry"), strings.Contains(n, "anger"), strings.Contains(n, "怒"):
		return "anger"
	case strings.Contains(n, "sad"), strings.Contains(n, "cry"), strings.Contains(n, "悲"):
		return "sadness"
	case strings.Contains(n, "shy"), strings.Contains(n, "blush"), strings.Contains(n, "羞"):
		return "shame"
	case strings.Contains(n, "surprise"), strings.Contains(n, "惊讶"):
		return "surprise"
	case strings.Contains(n, "fear"), strings.Contains(n, "怕"):
		return "fear"
	case strings.Contains(n, "wink"), strings.Contains(n, "眨眼"):
		return ""
	}
	return ""
}

func dedupeActions(specs []ActionSpec) []ActionSpec {
	seen := map[string]bool{}
	out := make([]ActionSpec, 0, len(specs))
	for _, spec := range specs {
		if !live2DActionIDPattern.MatchString(spec.ID) || seen[spec.ID] {
			continue
		}
		seen[spec.ID] = true
		out = append(out, spec)
	}
	return out
}

func parseActionFile(b []byte) ([]ActionSpec, error) {
	if len(b) >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF {
		b = b[3:]
	}
	var f actionFile
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, err
	}
	if f.Version < live2DActionsVersion {
		return nil, fmt.Errorf("动作表版本过旧：%d", f.Version)
	}
	out := make([]ActionSpec, 0, len(f.Actions))
	for _, spec := range f.Actions {
		spec.Class = strings.TrimSpace(spec.Class)
		spec.Kind = strings.TrimSpace(spec.Kind)
		spec.Label = strings.TrimSpace(spec.Label)
		if spec.Label == "" {
			spec.Label = spec.ID
		}
		switch spec.Class {
		case "exec", "state":
		default:
			continue
		}
		switch spec.Kind {
		case "motion", "expression", "procedural", "pose":
		default:
			continue
		}
		if spec.Kind == "expression" && strings.TrimSpace(spec.Emotion) == "" {
			name := strings.TrimSpace(spec.Name)
			if name == "" {
				name = spec.Label
			}
			spec.Emotion = emotionForExpression(name)
		}
		out = append(out, spec)
	}
	out = dedupeActions(out)
	if len(out) > live2DActionMaxSpecs {
		out = out[:live2DActionMaxSpecs]
	}
	return out, nil
}

func writeActionFile(path string, specs []ActionSpec) error {
	f := actionFile{
		Version:     live2DActionsVersion,
		MaxPerReply: actionMaxPerReply{Exec: 1, State: 1},
		Actions:     specs,
	}
	b, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, append(b, '\n'), 0o644)
}

func appendActionLog(root string, entry map[string]any) error {
	if err := os.MkdirAll(root, 0o755); err != nil {
		return err
	}
	path := filepath.Join(root, live2DActionLogFile)
	if fi, err := os.Stat(path); err == nil && fi.Size() > live2DActionLogMaxBytes {
		_ = os.Remove(path + ".1")
		_ = os.Rename(path, path+".1")
	}
	line, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(line, '\n'))
	return err
}

func (s *AppService) maybeRememberAction(slug string, spec ActionSpec) bool {
	if spec.Class != "exec" {
		return false
	}
	stats := readActionStats(s.store.live2DRoot(slug))
	if !sampleActionMemory(rand.Float64(), stats.Count, live2DActionMemoryProb, live2DActionMemoryPerDy) {
		return false
	}
	if s.kernel == nil {
		return false
	}
	sentence := strings.TrimSpace(spec.Memory)
	if sentence == "" {
		sentence = fmt.Sprintf("我%s了。", spec.Label)
	}
	if err := s.kernel.AppendActionMemory(sentence); err != nil {
		return false
	}
	writeActionStats(s.store.live2DRoot(slug), stats.Count+1)
	return true
}

// sampleActionMemory 抽出来便于单测：概率与每日上限同时满足才写。
func sampleActionMemory(roll float64, count int, prob float64, cap int) bool {
	if count >= cap {
		return false
	}
	return roll < prob
}

func readActionStats(root string) actionStats {
	var st actionStats
	today := time.Now().Format("2006-01-02")
	b, err := os.ReadFile(filepath.Join(root, live2DActionStatsFile))
	if err != nil {
		return actionStats{Date: today}
	}
	if err := json.Unmarshal(b, &st); err != nil || st.Date != today {
		return actionStats{Date: today}
	}
	return st
}

func writeActionStats(root string, count int) {
	st := actionStats{Date: time.Now().Format("2006-01-02"), Count: count}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return
	}
	_ = writeFileAtomic(filepath.Join(root, live2DActionStatsFile), append(b, '\n'), 0o644)
}
