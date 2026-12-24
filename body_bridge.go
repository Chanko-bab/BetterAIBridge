package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const (
	bodyVocabPromptBudgetRunes = 2600
	bodyTextMaxRunes           = 32
	bodyIDMaxRunes             = 64
)

// BodySnapshot is the renderer's factual state. It is deliberately flat: the
// kernel never sees parameters, only the current 神/形/脸/资产 and profile.
type BodySnapshot struct {
	Spirit          string   `json:"spirit"`
	Style           string   `json:"style,omitempty"`
	EmotionSpirit   string   `json:"emotionSpirit,omitempty"`
	LowerSpirits    []string `json:"lowerSpirits,omitempty"`
	Form            string   `json:"form"`
	FormElapsedMs   float64  `json:"formElapsedMs,omitempty"`
	Scale           float64  `json:"scale"`
	Profile         string   `json:"profile"`
	ExpressionAsset string   `json:"expressionAsset,omitempty"`
	DegradedAssets  []string `json:"degradedAssets,omitempty"`
	Takeover        string   `json:"takeover"`
	Face            string   `json:"face"`
}

// BodyVocabEntry is one selectable thing in the active-machine vocabulary.
type BodyVocabEntry struct {
	Kind       string   `json:"kind"`
	ID         string   `json:"id"`
	Label      string   `json:"label"`
	Aliases    []string `json:"aliases,omitempty"`
	FromSpirit string   `json:"fromSpirit,omitempty"`
	ToSpirit   string   `json:"toSpirit,omitempty"`
	Emotion    string   `json:"emotion,omitempty"`
	Play       string   `json:"play,omitempty"`
	Legacy     bool     `json:"legacy,omitempty"`
}

type BodyVocabulary struct {
	Spirits      []BodyVocabEntry `json:"spirits"`
	Styles       []BodyVocabEntry `json:"styles,omitempty"`
	LowerSpirits []BodyVocabEntry `json:"lowerSpirits,omitempty"`
	Forms        []BodyVocabEntry `json:"forms"`
	Actions      []BodyVocabEntry `json:"actions,omitempty"`
	Speech       []BodyVocabEntry `json:"speech,omitempty"`
	Faces        []BodyVocabEntry `json:"faces"`
	Assets       []BodyVocabEntry `json:"assets"`
}

type BodyReport struct {
	Snapshot   BodySnapshot   `json:"snapshot"`
	Vocabulary BodyVocabulary `json:"vocabulary"`
	Event      *BodyEvent     `json:"event,omitempty"`
}

// BodyCommand is sent from the kernel to the renderer. Priority 0 is the
// active machine (a reply's <<body:...>>), 1..3 are automatic sources.
type BodyCommand struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
	// Value 用于 kind="detail"：目标选项的内部 id（仅由 Go 校验后下发，模型只见标签）。
	Value string `json:"value,omitempty"`
	// AutoRevertMs >0 时，该细节只是自动动作模型的瞬时叠加，到点由渲染层恢复原状态。
	AutoRevertMs int    `json:"autoRevertMs,omitempty"`
	Priority     int    `json:"priority"`
	Source       string `json:"source"`
	// At 可选：回复正文中读到哪个字/词时做这个动作（仅 kind=action 的字位触发用）。
	At string `json:"at,omitempty"`
	// 意识机/无意识自然行为：kind="conscious" 的组合指令。
	// SpiritKind 为 spirit/lower；Spirit/Action 为内部可执行 id，由意识机按语义表解析；
	// HoldMs>0 用于单神保持（2–3 秒），0 表示随形结束回正。
	SpiritKind string `json:"spiritKind,omitempty"`
	Spirit     string `json:"spirit,omitempty"`
	Action     string `json:"action,omitempty"`
	HoldMs     int    `json:"holdMs,omitempty"`
}

var (
	bodyReplyToken = regexp.MustCompile(`<<body:([a-z]+):([^>\s]+)>>`)
	bodyGateWords  = []string{
		"动作", "表情", "姿态", "姿势", "神态", "身体", "样子", "神形",
		"别过脸", "移开视线", "转身", "转过", "站直", "挺直", "低头", "抬头",
		"脸红", "害羞", "皱眉", "生气", "吓", "发抖", "蹲", "坐下", "趴",
		"抱住", "抱一下", "挥手", "点头", "点个头", "摇头", "抬起", "放下", "伸手",
		"摊手", "叉腰", "鞠躬", "跳", "跑", "伸懒腰", "打哈欠", "表演",
		"摆出", "做出", "换个", "换回", "进入", "回到", "你能", "你会",
		"可以做什么", "会做什么", "pose", "action", "expression", "motion",
	}
)

func bodyCleanText(s string, max int) string {
	s = strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
	if max <= 0 {
		return s
	}
	r := []rune(s)
	if len(r) > max {
		return string(r[:max])
	}
	return s
}

func cleanBodySnapshot(s BodySnapshot) BodySnapshot {
	s.Spirit = bodyCleanText(s.Spirit, bodyIDMaxRunes)
	s.Style = bodyCleanText(s.Style, bodyIDMaxRunes)
	s.EmotionSpirit = bodyCleanText(s.EmotionSpirit, bodyIDMaxRunes)
	if len(s.LowerSpirits) > 8 {
		s.LowerSpirits = s.LowerSpirits[:8]
	}
	for i := range s.LowerSpirits {
		s.LowerSpirits[i] = bodyCleanText(s.LowerSpirits[i], bodyIDMaxRunes)
	}
	s.Form = bodyCleanText(s.Form, bodyIDMaxRunes)
	s.Profile = bodyCleanText(s.Profile, bodyIDMaxRunes)
	s.ExpressionAsset = bodyCleanText(s.ExpressionAsset, bodyIDMaxRunes)
	s.Takeover = bodyCleanText(s.Takeover, 16)
	s.Face = bodyCleanText(s.Face, bodyIDMaxRunes)
	if len(s.DegradedAssets) > 16 {
		s.DegradedAssets = s.DegradedAssets[:16]
	}
	for i := range s.DegradedAssets {
		s.DegradedAssets[i] = bodyCleanText(s.DegradedAssets[i], bodyTextMaxRunes)
	}
	return s
}

func cleanBodyEntries(in []BodyVocabEntry, kind string, max int, play string) []BodyVocabEntry {
	out := make([]BodyVocabEntry, 0, len(in))
	seen := map[string]bool{}
	for _, e := range in {
		e.ID = bodyCleanText(e.ID, bodyIDMaxRunes)
		if e.ID == "" || seen[e.ID] {
			continue
		}
		seen[e.ID] = true
		e.Kind = kind
		e.Label = bodyCleanText(e.Label, bodyTextMaxRunes)
		if e.Label == "" {
			e.Label = e.ID
		}
		e.FromSpirit = bodyCleanText(e.FromSpirit, bodyIDMaxRunes)
		e.ToSpirit = bodyCleanText(e.ToSpirit, bodyIDMaxRunes)
		if play != "" {
			e.Play = play
		}
		if len(e.Aliases) > 6 {
			e.Aliases = e.Aliases[:6]
		}
		for i := range e.Aliases {
			e.Aliases[i] = bodyCleanText(e.Aliases[i], bodyTextMaxRunes)
		}
		out = append(out, e)
		if len(out) >= max {
			break
		}
	}
	return out
}

func cleanBodyVocabulary(v BodyVocabulary) BodyVocabulary {
	return BodyVocabulary{
		Spirits:      cleanBodyEntries(v.Spirits, "spirit", 16, ""),
		Styles:       cleanBodyEntries(v.Styles, "style", 16, ""),
		LowerSpirits: cleanBodyEntries(v.LowerSpirits, "lower", 80, ""),
		Forms:        cleanBodyEntries(v.Forms, "form", 32, ""),
		Actions:      cleanBodyEntries(v.Actions, "action", 128, ""),
		Speech:       cleanBodyEntries(v.Speech, "speech", 4, ""),
		Faces:        cleanBodyEntries(v.Faces, "face", 16, ""),
		Assets: func() []BodyVocabEntry {
			out := make([]BodyVocabEntry, 0, len(v.Assets))
			for _, e := range v.Assets {
				play := e.Play
				if play != "once" {
					play = "toggle"
				}
				e.Play = play
				out = append(out, e)
			}
			return cleanBodyEntries(out, "", 32, "")
		}(),
	}
}

// SetBodyEmitter installs the callback used to push commands to the renderer.
func (k *Kernel) SetBodyEmitter(fn func(BodyCommand)) {
	if k == nil {
		return
	}
	k.bodyMu.Lock()
	k.bodyEmitter = fn
	k.bodyMu.Unlock()
}

// BodyReport stores the renderer's latest snapshot/vocabulary and applies an
// optional 形 execution event to the two resident body slots. Snapshot/vocabulary
// always sync (so state changes are visible to the debug view), but only real
// foreground 形 events may enter the context and produce a [身体] Hub line;
// state changes such as 神/风格/表情/姿态/档位/上线 are dropped here as a guard.
func (k *Kernel) BodyReport(report BodyReport) bool {
	if k == nil {
		return false
	}
	snapshot := cleanBodySnapshot(report.Snapshot)
	vocab := cleanBodyVocabulary(report.Vocabulary)
	var ev *BodyEvent
	if report.Event != nil && strings.TrimSpace(report.Event.Label) != "" && isShapeBodyEvent(*report.Event) {
		copyEv := *report.Event
		if copyEv.At.IsZero() {
			copyEv.At = time.Now()
		}
		if strings.TrimSpace(copyEv.Scene) == "" {
			copyEv.Scene = k.scene
		}
		ev = &copyEv
	}
	k.bodyMu.Lock()
	k.bodySnapshot = snapshot
	k.bodyVocab = vocab
	k.bodyLoaded = true
	k.bodyMu.Unlock()
	if ev != nil && k.body != nil {
		applied := k.body.Apply(*ev)
		if applied {
			k.record(HubEvent{
				At:        ev.At.Format("2006-01-02 15:04"),
				Function:  FuncBody,
				Actor:     ActorAgent,
				Text:      ev.Label,
				Knowledge: KnowledgeInteroception,
				Memory:    MemorySkip,
				Source:    "body",
			})
		}
		return applied
	}
	return false
}

// BodyState is a read-only debug view (also used by /body/state).
func (k *Kernel) BodyState() map[string]any {
	if k == nil {
		return map[string]any{}
	}
	k.bodyMu.Lock()
	snapshot := k.bodySnapshot
	vocab := k.bodyVocab
	loaded := k.bodyLoaded
	lastCommand := k.bodyLastCommand
	lastReject := k.bodyLastReject
	k.bodyMu.Unlock()
	older, newer := "", ""
	if k.body != nil {
		older, newer = k.body.Slots()
	}
	return map[string]any{
		"loaded":      loaded,
		"snapshot":    snapshot,
		"vocabulary":  vocab,
		"slots":       map[string]string{"older": older, "newer": newer},
		"lastCommand": lastCommand,
		"lastReject":  lastReject,
	}
}

func bodyGate(text string) bool {
	text = strings.ToLower(strings.TrimSpace(text))
	if text == "" {
		return false
	}
	for _, word := range bodyGateWords {
		if strings.Contains(text, word) {
			return true
		}
	}
	return false
}

// BodyVocabularyPrompt returns the per-turn active-machine vocabulary block.
// It is empty unless the turn explicitly asks for/changes the body, so the
// resident prompt stays quiet on ordinary chat.
func (k *Kernel) BodyVocabularyPrompt(userText string) string {
	if k == nil || !bodyGate(userText) {
		return ""
	}
	k.bodyMu.Lock()
	loaded := k.bodyLoaded
	snapshot := k.bodySnapshot
	vocab := k.bodyVocab
	k.bodyMu.Unlock()
	if !loaded || (len(vocab.Spirits) == 0 && len(vocab.Forms) == 0 && len(vocab.Actions) == 0 && len(vocab.Speech) == 0 && len(vocab.Faces) == 0 && len(vocab.Assets) == 0) {
		return ""
	}
	return trimRunes(renderBodyVocabulary(snapshot, vocab), bodyVocabPromptBudgetRunes)
}

func bodyEntryLabel(entries []BodyVocabEntry, id string) string {
	for _, e := range entries {
		if e.ID == id && e.Label != "" {
			return e.Label
		}
	}
	return id
}

func bodyAliasText(e BodyVocabEntry) string {
	if len(e.Aliases) == 0 {
		return ""
	}
	return "（别名:" + strings.Join(e.Aliases, "/") + "）"
}

func renderBodyVocabulary(snapshot BodySnapshot, vocab BodyVocabulary) string {
	var b strings.Builder
	b.WriteString("需要改变身体时，只在回复最后单独一行写 <<body:类型:id>>（类型=spirit/lower/form/action/speech/face/expr/profile；例 <<body:spirit:confident>>、<<body:action:small_nod>>）。")
	b.WriteString("每轮最多一个；只用下列 id；关闭脸/表情用 id=none，结束形用 <<body:form:none>>，结束形库动作/说话用 <<body:action:none>>，说话开关 <<body:speech:on>> / <<body:speech:off>>。不给数字参数，不解释标记，不需要时不要写。\n")
	styleID := snapshot.Style
	if styleID == "" {
		styleID = snapshot.Spirit
	}
	lowerNames := make([]string, 0, len(snapshot.LowerSpirits))
	for _, id := range snapshot.LowerSpirits {
		lowerNames = append(lowerNames, bodyEntryLabel(vocab.LowerSpirits, id)+"["+id+"]")
	}
	lowerText := "无"
	if len(lowerNames) > 0 {
		lowerText = strings.Join(lowerNames, "/")
	}
	fmt.Fprintf(&b, "当前：神=%s[%s]；风格=%s；下位神=%s；形=%s；脸=%s；表情=%s；档位=%s\n",
		bodyEntryLabel(vocab.Spirits, snapshot.Spirit), snapshot.Spirit,
		bodyEntryLabel(vocab.Styles, styleID),
		lowerText,
		bodyLabelOrNone(vocab.Forms, snapshot.Form),
		bodyLabelOrNone(vocab.Faces, snapshot.Face),
		bodyLabelOrNone(vocab.Assets, snapshot.ExpressionAsset),
		snapshot.Profile)

	b.WriteString("神：")
	for i, e := range vocab.Spirits {
		if i > 0 {
			b.WriteString("；")
		}
		fmt.Fprintf(&b, "%s[%s]%s", e.Label, e.ID, bodyAliasText(e))
	}
	b.WriteString("\n当前神可进入的形：")
	forms := 0
	for _, e := range vocab.Forms {
		if e.Legacy {
			continue
		}
		if e.FromSpirit != "" && styleID != "" && e.FromSpirit != styleID {
			continue
		}
		if forms > 0 {
			b.WriteString("；")
		}
		forms++
		fmt.Fprintf(&b, "%s[%s]%s", e.Label, e.ID, bodyAliasText(e))
		if e.ToSpirit != "" {
			toLabel := bodyEntryLabel(vocab.Styles, e.ToSpirit)
			if toLabel == e.ToSpirit {
				toLabel = bodyEntryLabel(vocab.Spirits, e.ToSpirit)
			}
			fmt.Fprintf(&b, "→去%s[%s]", toLabel, e.ToSpirit)
		}
	}
	if forms == 0 {
		b.WriteString("（无）")
	}
	b.WriteString("\n形库动作（动作/说话冲突时按前景优先级排队；结束用 action:none）：")
	actionCount := 0
	for _, e := range vocab.Actions {
		if actionCount > 0 {
			b.WriteString("；")
		}
		actionCount++
		fmt.Fprintf(&b, "%s[%s]", e.Label, e.ID)
	}
	if actionCount == 0 {
		b.WriteString("（无）")
	}
	b.WriteString("\n说话形(开关)：")
	speechCount := 0
	for _, e := range vocab.Speech {
		if speechCount > 0 {
			b.WriteString("；")
		}
		speechCount++
		fmt.Fprintf(&b, "%s[%s]", e.Label, e.ID)
	}
	if speechCount == 0 {
		b.WriteString("（无）")
	}
	b.WriteString("\n脸：")
	for i, e := range vocab.Faces {
		if i > 0 {
			b.WriteString("；")
		}
		fmt.Fprintf(&b, "%s[%s]%s", e.Label, e.ID, bodyAliasText(e))
	}
	b.WriteString("\n自带表情(开关)：")
	exprCount := 0
	for _, e := range vocab.Assets {
		if e.Play != "once" {
			if exprCount > 0 {
				b.WriteString("；")
			}
			exprCount++
			fmt.Fprintf(&b, "%s[%s]", e.Label, e.ID)
		}
	}
	b.WriteString("\n自带动作(一次)：")
	motionCount := 0
	for _, e := range vocab.Assets {
		if e.Play == "once" {
			if motionCount > 0 {
				b.WriteString("；")
			}
			motionCount++
			fmt.Fprintf(&b, "%s[%s]", e.Label, e.ID)
		}
	}
	return b.String()
}

func bodyLabelOrNone(entries []BodyVocabEntry, id string) string {
	if strings.TrimSpace(id) == "" {
		return "无"
	}
	return bodyEntryLabel(entries, id) + "[" + id + "]"
}

// validateBodyCommandLocked canonicalizes an id against the current
// vocabulary/snapshot. Caller must hold bodyMu.
func (k *Kernel) validateBodyCommandLocked(kind, id string) (string, bool) {
	kind = strings.ToLower(strings.TrimSpace(kind))
	if kind == "god" {
		kind = "spirit"
	}
	id = strings.TrimSpace(id)
	clear := id == "none" || id == "off" || id == "cancel"
	match := func(entries []BodyVocabEntry) (string, bool) {
		for _, e := range entries {
			if e.ID == id {
				return e.ID, true
			}
			for _, a := range e.Aliases {
				if a == id {
					return e.ID, true
				}
			}
		}
		return "", false
	}
	switch kind {
	case "spirit":
		if canon, ok := match(k.bodyVocab.Spirits); ok {
			return canon, true
		}
		return match(k.bodyVocab.Styles)
	case "lower":
		return match(k.bodyVocab.LowerSpirits)
	case "form":
		if clear {
			return "none", true
		}
		canon, ok := match(k.bodyVocab.Forms)
		if !ok {
			return "", false
		}
		for _, e := range k.bodyVocab.Forms {
			if e.ID == canon {
				currentStyle := k.bodySnapshot.Style
				if currentStyle == "" {
					currentStyle = k.bodySnapshot.Spirit
				}
				if e.FromSpirit != "" && currentStyle != "" && e.FromSpirit != currentStyle {
					return "", false
				}
				break
			}
		}
		return canon, true
	case "action":
		if clear {
			return "none", true
		}
		return match(k.bodyVocab.Actions)
	case "speech":
		switch strings.ToLower(id) {
		case "on", "start", "true", "off", "stop", "false":
			if len(k.bodyVocab.Speech) == 0 {
				return "", false
			}
			return id, true
		}
		if clear {
			if len(k.bodyVocab.Speech) == 0 {
				return "", false
			}
			return "off", true
		}
		return "", false
	case "face":
		if clear {
			return "none", true
		}
		return match(k.bodyVocab.Faces)
	case "expr":
		if clear {
			return "none", true
		}
		canon, ok := match(k.bodyVocab.Assets)
		if !ok {
			return "", false
		}
		for _, e := range k.bodyVocab.Assets {
			if e.ID == canon {
				return canon, e.Play != "once"
			}
		}
		return "", false
	case "motion":
		canon, ok := match(k.bodyVocab.Assets)
		if !ok {
			return "", false
		}
		for _, e := range k.bodyVocab.Assets {
			if e.ID == canon {
				return canon, e.Play == "once"
			}
		}
		return "", false
	default:
		return "", false
	}
}

// DispatchBodyCommand validates a command against the renderer's latest
// vocabulary and forwards it. It returns false plus a short reject reason.
func (k *Kernel) DispatchBodyCommand(cmd BodyCommand) (bool, string) {
	if k == nil {
		return false, "没有内核"
	}
	cmd.Kind = strings.ToLower(strings.TrimSpace(cmd.Kind))
	if cmd.Kind == "god" {
		cmd.Kind = "spirit"
	}
	cmd.ID = strings.TrimSpace(cmd.ID)
	cmd.Source = strings.TrimSpace(cmd.Source)
	if cmd.Source == "" {
		cmd.Source = "active"
	}
	if cmd.Priority < 0 {
		cmd.Priority = 0
	}
	if cmd.Priority > 3 {
		cmd.Priority = 3
	}
	if cmd.Kind == "conscious" {
		if cmd.Source != "conscious" && cmd.Source != "natural" {
			return false, "意识机指令来源不正确"
		}
		// 组合行为由前端意识执行器按 spiritKind/spirit/action 字段处理，不套用
		// 旧自动机/主动机的词表校验，也不进入旧说话字位门控。
		if cmd.Spirit == "" && cmd.Action == "" {
			return false, "意识机指令没有选择神或形"
		}
	} else if cmd.Kind == "profile" {
		if cmd.Source == "active" {
			return false, "主动机不能改档位"
		}
		if cmd.ID != "realistic" && cmd.ID != "anime" && cmd.ID != "streamer" {
			return false, "未知档位：" + cmd.ID
		}
	} else if cmd.Kind == "detail" {
		// 细节开关不走旧身体词表；由 Go 侧工具先按当前模型目录校验，再交页面写状态。
		if cmd.ID == "" || cmd.Value == "" {
			return false, "细节指令缺少开关或选项"
		}
	} else {
		k.bodyMu.Lock()
		canon, ok := k.validateBodyCommandLocked(cmd.Kind, cmd.ID)
		if ok {
			cmd.ID = canon
		}
		k.bodyMu.Unlock()
		if !ok {
			reason := "未知身体指令：" + cmd.Kind + ":" + cmd.ID
			k.bodyMu.Lock()
			k.bodyLastReject = reason
			k.bodyMu.Unlock()
			return false, reason
		}
	}
	k.bodyMu.Lock()
	emitter := k.bodyEmitter
	copyCmd := cmd
	k.bodyLastCommand = &copyCmd
	k.bodyLastReject = ""
	k.bodyMu.Unlock()
	if emitter == nil {
		return false, "渲染器未连接"
	}
	emitter(cmd)
	if k.conscious != nil && (cmd.Kind == "action" || cmd.Kind == "form" || cmd.Kind == "conscious") {
		k.conscious.NoteAction()
	}
	return true, ""
}

// parseReplyBody extracts at most one <<body:kind:id>> marker from the last
// standalone line and strips markers from the rest of the reply. Like the
// action parser it refuses to return an empty bubble.
func parseReplyBody(reply string) (clean, kind, id string) {
	text := strings.ReplaceAll(reply, "\r\n", "\n")
	if strings.TrimSpace(text) == "" {
		return reply, "", ""
	}
	lines := strings.Split(text, "\n")
	last := len(lines) - 1
	for last >= 0 && strings.TrimSpace(lines[last]) == "" {
		last--
	}
	if last >= 0 {
		line := strings.TrimSpace(lines[last])
		tokens := bodyReplyToken.FindAllStringSubmatch(line, -1)
		if len(tokens) == 1 {
			rest := bodyReplyToken.ReplaceAllString(line, "")
			if replyActionSep.MatchString(rest) {
				kind = strings.ToLower(tokens[0][1])
				id = tokens[0][2]
				lines = append(lines[:last], lines[last+1:]...)
			}
		}
	}
	// Inline markers: delete only the marker, keep the sentence.
	clean = bodyReplyToken.ReplaceAllString(strings.Join(lines, "\n"), "")
	clean = strings.TrimSpace(clean)
	if clean == "" {
		return reply, "", ""
	}
	return clean, kind, id
}

// applyReplyBody validates and dispatches a model-issued body command.
func (k *Kernel) applyReplyBody(kind, id string) bool {
	if strings.TrimSpace(kind) == "" || strings.TrimSpace(id) == "" {
		return false
	}
	ok, _ := k.DispatchBodyCommand(BodyCommand{
		Kind: kind, ID: id, Priority: 0, Source: "active",
	})
	return ok
}

func (k *Kernel) handleBodyReport(w http.ResponseWriter, r *http.Request) {
	if bodyCORS(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "只支持 POST"})
		return
	}
	var report BodyReport
	if err := json.NewDecoder(io.LimitReader(r.Body, 256<<10)).Decode(&report); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "身体报告格式不对"})
		return
	}
	applied := k.BodyReport(report)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "applied": applied})
}

func (k *Kernel) handleBodyState(w http.ResponseWriter, r *http.Request) {
	if bodyCORS(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "只支持 GET"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "body": k.BodyState()})
}

// bodyCORS lets the Wails renderer (a different origin from the loopback
// kernel) post reports and preflight them. These routes carry no credentials.
func bodyCORS(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
	w.Header().Set("Access-Control-Allow-Private-Network", "true")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return true
	}
	return false
}

// BodyCommandError is kept for callers/tests that need a typed error.
var BodyCommandError = errors.New("身体指令无效")
