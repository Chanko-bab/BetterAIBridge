package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Reflection is the agent's own afterthought. Two minutes after it said
// something, if the user has not answered and the panel is still open, the
// small brain is allowed one quiet sentence to itself. It is not a message: it
// never enters the chat, never asks for a reply, and never gets stored as
// memory — it only appears in the information hub where the agent can read it
// later, and in the bar as a hint for the user.
const (
	reflectDelay    = 2 * time.Minute  // silence after our own reply
	reflectCooldown = 10 * time.Minute // between two reflections (P1)
	reflectTick     = 20 * time.Second // how often the loop checks
	reflectBudget   = 40               // runes kept from the model
)

// reflectState remembers which reply was already reflected on, so a fixed
// silence never produces a new line every twenty seconds.
type reflectState struct {
	LastReplySeq int64 `json:"last_reply_seq,omitempty"`
	LastAt       int64 `json:"last_at,omitempty"`
}

func reflectPath(agentDir string) string {
	return filepath.Join(agentDir, "entity", "state", "reflect.json")
}

func loadReflect(agentDir string) reflectState {
	var st reflectState
	data, err := os.ReadFile(reflectPath(agentDir))
	if err != nil {
		return st
	}
	if err := json.Unmarshal(data, &st); err != nil {
		return reflectState{}
	}
	return st
}

func saveReflect(agentDir string, st reflectState) {
	path := reflectPath(agentDir)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return
	}
	_ = writeFileAtomic(path, append(data, '\n'), 0o644)
}

// reflectCandidate is the reply a reflection would be about: the newest chat
// line from the agent, provided nothing from the user came after it.
func reflectCandidate(events []HubEvent) (seq int64, at time.Time, ok bool) {
	var lastAgent, lastUser *HubEvent
	for i := range events {
		e := &events[i]
		if e.Function != FuncChat || e.Source != "chat" {
			continue
		}
		switch e.Actor {
		case ActorAgent:
			lastAgent = e
		case ActorUser:
			lastUser = e
		}
	}
	if lastAgent == nil {
		return 0, time.Time{}, false
	}
	if lastUser != nil && lastUser.Seq > lastAgent.Seq {
		return 0, time.Time{}, false
	}
	at, err := time.ParseInLocation("2006-01-02 15:04", lastAgent.At, time.Local)
	if err != nil {
		return 0, time.Time{}, false
	}
	return lastAgent.Seq, at, true
}

// reflectDue decides whether this tick should produce an inner line. It is a
// pure function so the rules (two minutes of silence, one per reply, five
// minute cooldown) can be tested without a model. Presence is not an input:
// busy/away is a soft hint and must not suppress the agent's own reflection.
func reflectDue(events []HubEvent, st reflectState, now time.Time) (int64, bool) {
	seq, at, ok := reflectCandidate(events)
	if !ok {
		return 0, false
	}
	if seq == st.LastReplySeq {
		return 0, false
	}
	if now.Sub(at) < reflectDelay {
		return 0, false
	}
	if st.LastAt > 0 && now.Sub(time.Unix(st.LastAt, 0)) < reflectCooldown {
		return 0, false
	}
	return seq, true
}

// reflectionSystem is written to the small brain, not to the main model. The
// agent's own first person is 我; the user is 对方, never 你 — inside a self
// note a stray 你 could be read as the agent talking to itself.
func reflectionSystem(a Agent) string {
	name := strings.TrimSpace(a.Name)
	if name == "" {
		name = "这个智能体"
	}
	return "你在写" + name + "的内心独白。\n" +
		"刚说完一句话，对方还没有回。\n" +
		"只写一句自己心里的问句，不超过三十个字，第一人称，用「我」和「对方」，不要用「你」「您」「她」「他」「TA」。\n" +
		"以「？」结尾；这是自言自语，不是向对方提问，不要请求回答，不要祈使句。\n" +
		"不要解释，不要旁白，不要引号，不要表情符号；不要安排下一步动作。\n" +
		"只输出这一句。"
}

// collapseBreaks joins wrapped lines. Two Chinese characters separated by a
// newline belong to the same sentence and must not grow a space; anything else
// (English words, punctuation) keeps one.
func collapseBreaks(s string) string {
	runes := []rune(s)
	var b strings.Builder
	for i, r := range runes {
		if r != '\n' && r != '\r' {
			b.WriteRune(r)
			continue
		}
		var prev, next rune
		if i > 0 {
			prev = runes[i-1]
		}
		if i+1 < len(runes) {
			next = runes[i+1]
		}
		if unicode.Is(unicode.Han, prev) && unicode.Is(unicode.Han, next) {
			continue
		}
		if next == '\n' || next == '\r' || i+1 == len(runes) {
			continue
		}
		b.WriteRune(' ')
	}
	return b.String()
}

// sanitizeReflection keeps the hub readable: one line, no quotes, no pronouns

// unwrapModelJSON 拆掉模型自作主张包的一层 JSON。小模型偶尔会把一句内心话
// 写成 {"output":"…"}、{"line":"…"}，以前会原样写进信息统筹；这里只认字符串
// 字段，别的形状一律原样返回，避免把正常句子弄坏。
func unwrapModelJSON(s string) string {
	t := strings.TrimSpace(s)
	t = strings.TrimPrefix(t, "```json")
	t = strings.TrimPrefix(t, "```")
	t = strings.TrimSuffix(t, "```")
	t = strings.TrimSpace(t)
	if !strings.HasPrefix(t, "{") {
		return s
	}
	var m map[string]any
	if json.Unmarshal([]byte(t), &m) != nil {
		return s
	}
	for _, key := range []string{"output", "line", "text", "content", "reply", "message"} {
		if v, ok := m[key].(string); ok && strings.TrimSpace(v) != "" {
			return v
		}
	}
	return s
}

// that would break the 我/对方 rule, no runaway length.
func sanitizeReflection(s string) string {
	s = unwrapModelJSON(s)
	s = strings.TrimSpace(s)
	if looksLikeStructuredModelOutput(s) {
		return ""
	}
	s = strings.Trim(s, "\"'“”‘’「」『』")
	s = collapseBreaks(s)
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > reflectBudget {
		runes := []rune(s)
		s = string(runes[:reflectBudget])
	}
	for _, bad := range []string{"你", "您", "她", "他", "TA", "ta"} {
		if strings.Contains(s, bad) {
			return ""
		}
	}
	return s
}

// Self-talk and reflection are plain first-person sentences. A small model
// occasionally answers with a JSON object or a fenced data block instead; that
// is not a thought and must never be recorded as one.
func looksLikeStructuredModelOutput(s string) bool {
	t := strings.ToLower(strings.TrimSpace(s))
	if t == "" {
		return false
	}
	if strings.Contains(t, "```") || strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[") {
		return true
	}
	for _, key := range []string{`"anger"`, `"anxiety"`, `"changes"`, `"reason"`, `"why"`, `"line"`, `"joy"`, `"sadness"`} {
		if strings.Contains(t, key) {
			return true
		}
	}
	return false
}

func isCorruptSelfExcite(e HubEvent) bool {
	return e.Source == "self" && e.Function == FuncBrain && looksLikeStructuredModelOutput(e.Text)
}

// ensureQuestion 把反思收尾成问句（模型偶尔写成陈述句）。
func ensureQuestion(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	s = strings.TrimRight(s, "。.！!… ")
	if !strings.HasSuffix(s, "？") && !strings.HasSuffix(s, "?") {
		s += "？"
	}
	return s
}

// reflectOnEval 由评估的 reflect=true 触发；P1 起不再自己计时。
func (k *Kernel) reflectOnEval(now time.Time) {
	if k.hub == nil {
		return
	}
	events := k.hub.RecentSince(200, now.Add(-24*time.Hour))
	seq, _, ok := reflectCandidate(events)
	if !ok {
		return
	}
	state := loadReflect(k.agentDir)
	if state.LastReplySeq == seq {
		return
	}
	if state.LastAt > 0 && now.Unix()-state.LastAt < int64(reflectCooldown/time.Second) {
		return
	}
	k.mu.Lock()
	cfg := k.config
	k.mu.Unlock()
	go func() {
		if strings.TrimSpace(cfg.APIKey) == "" {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		line, err := callChatCompletion(ctx, cfg, reflectionSystem(k.agent), []ChatMessage{{
			Role: "user", Content: "（对方没有再说话。）",
		}})
		line = ensureQuestion(sanitizeReflection(line))
		if err != nil || line == "" {
			return
		}
		// 想的时候对方回话了：这次沉默已经不成立。
		if newer, _, ok := reflectCandidate(k.hub.RecentSince(200, now.Add(-24*time.Hour))); !ok || newer != seq {
			return
		}
		k.record(HubEvent{
			At: now.Format("2006-01-02 15:04"), Function: FuncBrain, Actor: ActorAgent,
			Text: line, Knowledge: KnowledgeInteroception, Importance: 1,
			Memory: MemorySkip, Visibility: VisibilityAgent, Source: "reflect",
		})
		st := loadReflect(k.agentDir)
		st.LastReplySeq = seq
		st.LastAt = now.Unix()
		saveReflect(k.agentDir, st)
	}()
}

// StartReflection runs the ticker that gives the agent its afterthought. It
// stops when stopped() reports the process is quitting.
func (k *Kernel) StartReflection(stopped func() bool) {
	go func() {
		ticker := time.NewTicker(reflectTick)
		defer ticker.Stop()
		for range ticker.C {
			if stopped() {
				return
			}
			k.reflectOnce()
		}
	}()
}

// reflectOnce does at most one model call and returns whether a line was
// written. Failures are silent: an inner thought that cannot be produced is
// simply not had.
func (k *Kernel) reflectOnce() bool {
	now := time.Now()
	events := k.hub.RecentSince(200, now.Add(-24*time.Hour))
	state := loadReflect(k.agentDir)
	seq, ok := reflectDue(events, state, now)
	if !ok {
		return false
	}

	k.mu.Lock()
	cfg := k.config
	agent := k.agent
	k.mu.Unlock()
	// Without a key there is no small brain to have a thought with; the local
	// echo path must not fabricate one.
	if strings.TrimSpace(cfg.APIKey) == "" {
		state.LastReplySeq = seq
		saveReflect(k.agentDir, state)
		return false
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	line, err := callChatCompletion(ctx, cfg, reflectionSystem(agent), []ChatMessage{{
		Role: "user", Content: "（对方没有再说话。）",
	}})
	line = ensureQuestion(sanitizeReflection(line))
	if err != nil || line == "" {
		// Mark the reply anyway: retrying every twenty seconds would spend the
		// user's quota on a sentence that will not arrive.
		state.LastReplySeq = seq
		state.LastAt = now.Unix()
		saveReflect(k.agentDir, state)
		return false
	}

	// The user may have answered while the model was thinking. In that case the
	// silence this line was about no longer exists.
	if newer, _, ok := reflectCandidate(k.hub.RecentSince(200, now.Add(-24*time.Hour))); !ok || newer != seq {
		return false
	}

	k.record(HubEvent{
		At: now.Format("2006-01-02 15:04"), Function: FuncBrain, Actor: ActorAgent,
		Text: line, Knowledge: KnowledgeInteroception, Importance: 1,
		Memory: MemorySkip, Visibility: VisibilityAgent, Source: "reflect",
	})
	state.LastReplySeq = seq
	state.LastAt = now.Unix()
	saveReflect(k.agentDir, state)
	return true
}

// reflectLine is used by tests and logs.
func reflectLine(a Agent, text string) string {
	now := time.Now()
	return formatEventLine(now.Format("2006-01-02"), "00:00", ProjectBAB, FuncSmallBrain, a.Name, text)
}
