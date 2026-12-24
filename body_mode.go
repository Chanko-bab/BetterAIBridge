package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"
)

// Two body machines only: automatic (action model controls the body) and active
// (the agent drives the body through the body window/tool). There is no third
// "off" mode. The default for an agent without a persisted choice is auto.
const (
	BodyModeAuto   = "auto"
	BodyModeActive = "active"

	bodyModeFileName = "body_mode.json"
	bodyModeSchema   = 1
)

// BodyActionInfo is one currently executable semantic action. Action is the
// human/model-facing semantic name derived from the action label (never an
// internal shape/template/resource id); Description is a short usage hint.
type BodyActionInfo struct {
	Action      string `json:"action"`
	Description string `json:"description"`
}

// bodyModeState is shared by every BodyDirector created for the same Kernel, so
// tests or helpers that construct a separate director still observe switches
// made through Kernel.SetBodyMode. The kernel pointer itself is the identity.
type bodyModeState struct {
	mu        sync.Mutex
	loaded    bool
	mode      string
	epoch     uint64
	directors []*BodyDirector
}

var bodyModeStates sync.Map // map[*Kernel]*bodyModeState

func bodyModeStateOf(k *Kernel) *bodyModeState {
	if v, ok := bodyModeStates.Load(k); ok {
		return v.(*bodyModeState)
	}
	v, _ := bodyModeStates.LoadOrStore(k, &bodyModeState{})
	return v.(*bodyModeState)
}

func normalizeBodyMode(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case BodyModeAuto:
		return BodyModeAuto, true
	case BodyModeActive:
		return BodyModeActive, true
	default:
		return "", false
	}
}

// bodyModePath is entity/config/body_mode.json under the agent directory. It is
// deliberately separate from llm.json: Kernel.SaveConfig rebuilds that struct
// and would drop unknown keys.
func (k *Kernel) bodyModePath() string {
	if k == nil || strings.TrimSpace(k.agentDir) == "" {
		return ""
	}
	return filepath.Join(k.agentDir, "entity", "config", bodyModeFileName)
}

func (s *bodyModeState) ensureLoadedLocked(k *Kernel) {
	if s.loaded {
		return
	}
	s.loaded = true
	s.mode = BodyModeAuto
	path := k.bodyModePath()
	if path == "" {
		return
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var file struct {
		Schema int    `json:"schema"`
		Mode   string `json:"mode"`
	}
	if json.Unmarshal(b, &file) != nil {
		return
	}
	if mode, ok := normalizeBodyMode(file.Mode); ok {
		s.mode = mode
	}
}

func writeBodyModeFile(path, mode string) error {
	if path == "" {
		return nil
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(struct {
		Schema int    `json:"schema"`
		Mode   string `json:"mode"`
	}{Schema: bodyModeSchema, Mode: mode}, "", "  ")
	if err != nil {
		return err
	}
	b = append(b, '\n')
	tmp, err := os.CreateTemp(dir, ".body_mode-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

// BodyMode returns the current body machine mode ("auto" or "active"). The
// default for a fresh agent is auto; a malformed or missing file also falls
// back to auto.
func (k *Kernel) BodyMode() string {
	if k == nil {
		return BodyModeAuto
	}
	st := bodyModeStateOf(k)
	st.mu.Lock()
	defer st.mu.Unlock()
	st.ensureLoadedLocked(k)
	return st.mode
}

// bodyModeSnapshot returns the mode and its generation. The generation advances
// on every successful switch so a late result from the old mode can be rejected
// even after switching back.
func (k *Kernel) bodyModeSnapshot() (string, uint64) {
	if k == nil {
		return BodyModeAuto, 0
	}
	st := bodyModeStateOf(k)
	st.mu.Lock()
	defer st.mu.Unlock()
	st.ensureLoadedLocked(k)
	return st.mode, st.epoch
}

// SetBodyMode persists and applies the mode. Persistence happens before the
// in-memory switch: a write failure leaves the old mode, epoch and in-flight
// work untouched. A successful switch increments the epoch and cancels any
// in-flight automatic action request.
func (k *Kernel) SetBodyMode(mode string) error {
	if k == nil {
		return errors.New("内核还没启动")
	}
	norm, ok := normalizeBodyMode(mode)
	if !ok {
		return errors.New("身体模式只能是 auto 或 active")
	}
	st := bodyModeStateOf(k)
	st.mu.Lock()
	st.ensureLoadedLocked(k)
	if st.mode == norm {
		st.mu.Unlock()
		return nil
	}
	if err := writeBodyModeFile(k.bodyModePath(), norm); err != nil {
		st.mu.Unlock()
		return fmt.Errorf("保存身体模式失败：%w", err)
	}
	directors := append([]*BodyDirector(nil), st.directors...)
	st.mode = norm
	st.epoch++
	st.mu.Unlock()
	// Cancel every director registered for this kernel (normally just
	// k.bodyDirector, but tests/helpers may hold their own NewBodyDirector).
	for _, d := range directors {
		d.cancelAutoInFlight()
	}
	return nil
}

func (s *bodyModeState) registerDirector(d *BodyDirector) {
	if s == nil || d == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, existing := range s.directors {
		if existing == d {
			return
		}
	}
	s.directors = append(s.directors, d)
}

// --- semantic action catalog (derived from the current allowed action labels) ---

type bodyActionBinding struct {
	Info    BodyActionInfo
	ShapeID string // internal executable action-template id; never model-visible
	Label   string // original label (semantic alias for RunBodyAction tolerance)
}

// splitBodyActionLabel turns a current runtime label such as "轻点头（应和）"
// into the semantic action name "轻点头" and usage hint "应和". Labels without
// parentheses keep the whole text as the name.
func splitBodyActionLabel(label string) (name, hint string) {
	label = strings.Join(strings.Fields(strings.TrimSpace(label)), " ")
	if i := strings.IndexAny(label, "（("); i >= 0 {
		name = strings.TrimSpace(label[:i])
		// IndexAny returns a byte index; skip the whole opening rune (the
		// full-width "（" is three bytes) before looking for the closing one.
		rest := label[i:]
		_, size := utf8.DecodeRuneInString(rest)
		rest = rest[size:]
		if j := strings.IndexAny(rest, "）)"); j >= 0 {
			hint = strings.TrimSpace(rest[:j])
		} else {
			hint = strings.TrimSpace(rest)
		}
	} else {
		name = label
	}
	trim := "。.!！?？，,；;：: "
	name = strings.TrimSpace(strings.Trim(name, trim))
	hint = strings.TrimSpace(strings.Trim(hint, trim))
	return name, hint
}

// buildBodyActionBindings is the single mapping from the current allowed shape
// templates to semantic actions. Both the automatic model table and the active
// body tool use it, so the visible action names are always derived from the
// runtime vocabulary labels, never from shape ids. Entries whose label is
// missing or equals its shape id are skipped rather than leaking an internal id.
// Duplicate semantic names keep the first entry in vocabulary order.
func buildBodyActionBindings(entries []BodyVocabEntry) []bodyActionBinding {
	out := make([]bodyActionBinding, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	shapeIDs := make(map[string]bool, len(entries))
	for _, e := range entries {
		if id := strings.ToLower(strings.TrimSpace(e.ID)); id != "" {
			shapeIDs[id] = true
		}
	}
	// containsShapeID guards against a label/parenthetical accidentally carrying
	// any internal template id (not only its own). Internal ids are ASCII snake
	// case strings; current runtime labels are Chinese semantic phrases.
	containsShapeID := func(text string) bool {
		lower := strings.ToLower(text)
		for id := range shapeIDs {
			if len(id) >= 2 && strings.Contains(lower, id) {
				return true
			}
		}
		return false
	}
	for _, e := range entries {
		if kind := strings.ToLower(strings.TrimSpace(e.Kind)); kind != "" && kind != "action" {
			continue
		}
		shapeID := strings.TrimSpace(e.ID)
		if shapeID == "" {
			continue
		}
		label := strings.Join(strings.Fields(strings.TrimSpace(e.Label)), " ")
		if label == "" || strings.EqualFold(label, shapeID) {
			continue
		}
		name, hint := splitBodyActionLabel(label)
		if name == "" || strings.EqualFold(name, shapeID) || containsShapeID(name) {
			continue
		}
		// A parenthetical hint must not smuggle an internal id into the prompt.
		if hint != "" && containsShapeID(hint) {
			hint = ""
		}
		key := strings.ToLower(name)
		if seen[key] {
			continue
		}
		seen[key] = true
		desc := hint
		if desc == "" {
			desc = "做出「" + name + "」的动作"
		}
		out = append(out, bodyActionBinding{
			Info:    BodyActionInfo{Action: name, Description: desc},
			ShapeID: shapeID,
			Label:   label,
		})
	}
	return out
}

func bodyActionInfos(bindings []bodyActionBinding) []BodyActionInfo {
	if len(bindings) == 0 {
		return nil
	}
	out := make([]BodyActionInfo, 0, len(bindings))
	for _, b := range bindings {
		out = append(out, b.Info)
	}
	return out
}

// bodyActionBindings snapshots the current runtime vocabulary. Only allowed
// action templates are reported by the renderer, so no extra spirit/profile
// policy is duplicated here.
func (k *Kernel) bodyActionBindings() []bodyActionBinding {
	if k == nil {
		return nil
	}
	k.bodyMu.Lock()
	defer k.bodyMu.Unlock()
	if !k.bodyLoaded {
		return nil
	}
	return buildBodyActionBindings(k.bodyVocab.Actions)
}

// ActiveBodyActions returns the currently executable semantic actions. It is
// the shared catalog for the active body tool/condition prompt; it does not
// itself switch modes. The tool layer exposes it only in active mode.
func (k *Kernel) ActiveBodyActions() []BodyActionInfo {
	return bodyActionInfos(k.bodyActionBindings())
}

func bodyActionBindingFor(bindings []bodyActionBinding, action string) (bodyActionBinding, bool) {
	raw := strings.Join(strings.Fields(strings.TrimSpace(action)), " ")
	raw = strings.TrimSpace(strings.Trim(raw, "。.!！?？\"'“”‘’ "))
	if raw == "" {
		return bodyActionBinding{}, false
	}
	for _, b := range bindings {
		if b.Info.Action == raw {
			return b, true
		}
	}
	// Tolerate the complete runtime label ("轻点头（应和）") but never an id.
	for _, b := range bindings {
		if b.Label == raw {
			return b, true
		}
	}
	return bodyActionBinding{}, false
}

// BodyConditionPrompt is the conditional [身体] instruction appended to the
// agent prompt only while the body machine is active. It lists the currently
// available semantic actions and tells the agent how to submit a target action
// through the body window/tool. It is empty in auto mode. No internal shape id
// or template id is ever rendered.
func (k *Kernel) BodyConditionPrompt() string {
	if k == nil || k.BodyMode() != BodyModeActive {
		return ""
	}
	actions := k.ActiveBodyActions()
	var b strings.Builder
	b.WriteString("## [身体]\n")
	b.WriteString("这是你在荧幕上的化身。\n")
	if len(actions) == 0 {
		b.WriteString("当前没有可用的动作，先不要提交动作。\n")
	} else {
		b.WriteString("可用动作（动作名：说明）：\n")
		for _, a := range actions {
			if desc := strings.TrimSpace(a.Description); desc != "" {
				b.WriteString("- " + a.Action + "：" + desc + "\n")
			} else {
				b.WriteString("- " + a.Action + "\n")
			}
		}
		b.WriteString("需要做动作时，在 [身体] 窗口提交一个目标动作；动作名只能从上面的列表里选。没有合适的动作就不做，不要勉强。一次只提交一个动作。\n")
	}
	details := k.activeLive2DDetails()
	if len(details.Switches) > 0 {
		current := make([]string, 0, len(details.Switches))
		for _, sw := range details.Switches {
			optID := details.State[sw.ID]
			if optID == "" || optID == sw.DefaultState {
				continue
			}
			label := strings.TrimSpace(sw.Label)
			if sw.Kind == "choice" {
				label += "=" + detailOptionLabel(sw, optID)
			}
			current = append(current, label)
		}
		b.WriteString("## 细节开关\n")
		if len(current) > 0 {
			b.WriteString("当前非默认的细节：" + strings.Join(current, "、") + "。\n")
		} else {
			b.WriteString("当前细节全部为默认。\n")
		}
		b.WriteString("用户明确要求改变外观细节时，用 body_detail 设置；可用细节和状态见工具说明，一次只设一个，不要主动试探或反复改。\n")
	}
	return strings.TrimSpace(b.String())
}

// RunBodyAction is the active machine's execution seam. It validates that the
// mode is active, resolves a semantic action name to the current executable
// internal shape template, and dispatches one BodyCommand. It never calls the
// action model and never writes [身体][我] itself (the runtime tool layer owns
// that record); the actual shape event is still reported later by BodyReport.
func (k *Kernel) RunBodyAction(action string) (string, error) {
	return k.RunBodyActionWithCue(action, "")
}

// RunBodyActionWithCue 是身体动作的统一入口；at 为可选触发词（回复正文中读到它时再播）。
func (k *Kernel) RunBodyActionWithCue(action, at string) (string, error) {
	if k == nil {
		return "", errors.New("身体还没接入")
	}
	var d *BodyDirector
	if k.bodyDirector != nil {
		d = k.bodyDirector
		d.mu.Lock()
		defer d.mu.Unlock()
	}
	if mode, _ := k.bodyModeSnapshot(); mode != BodyModeActive {
		return "", errors.New("当前不是主动机，不能直接执行身体动作")
	}
	b, ok := bodyActionBindingFor(k.bodyActionBindings(), action)
	if !ok {
		return "", errors.New("当前没有这个可用的身体动作")
	}
	// Re-check after reading the vocabulary: a switch racing with this call must
	// win, and the dispatch itself stays serialized with mode switching.
	if mode, _ := k.bodyModeSnapshot(); mode != BodyModeActive {
		return "", errors.New("当前不是主动机，不能直接执行身体动作")
	}
	if d != nil {
		d.cancelHoldLocked()
	}
	if dispatched, _ := k.DispatchBodyCommand(BodyCommand{Kind: "action", ID: b.ShapeID, Priority: 0, Source: "active", At: strings.TrimSpace(at)}); !dispatched {
		return "", errors.New("这个身体动作现在无法执行")
	}
	return "已提交身体动作：" + b.Info.Action, nil
}
