package main

import (
	"context"
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"
)

// BodyActionRequest is the whole input for the action-model branch. It never
// carries chat history or memory, only what is needed to choose one shape.
type BodyActionRequest struct {
	Mode        string
	Personality string
	Emotion     string
	Scene       string
	Event       string
	Shapes      []BodyVocabEntry
}

// BodyActionChoice is the only output format accepted from the action model.
type BodyActionChoice struct {
	ShapeID  string `json:"shape"`
	Behavior string `json:"behavior"`
}

const bodyActionSystemPrompt = "你是角色的身体动作选择器。根据给出的性格、情绪、场景、事件和当前可用形，选择最合适的一个形；不需要动作时选 none。行为用简短中文描述，不超过 24 个字。只输出一个 JSON 对象，不要 Markdown，不要解释：{\"shape\":\"形id 或 none\",\"behavior\":\"简短行为\"}"

func bodyModelFor(cfg KernelConfig) string {
	for _, v := range []string{cfg.BodyModel, cfg.SmallModel, cfg.Model} {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func buildBodyActionPrompt(req BodyActionRequest) (system, user string) {
	var b strings.Builder
	b.WriteString("性格：" + strings.TrimSpace(req.Personality) + "\n")
	b.WriteString("情绪：" + strings.TrimSpace(req.Emotion) + "\n")
	b.WriteString("档位：" + strings.TrimSpace(req.Mode) + "\n")
	b.WriteString("场景：" + strings.TrimSpace(req.Scene) + "\n")
	b.WriteString("触发事件：" + strings.TrimSpace(req.Event) + "\n")
	if len(req.Shapes) == 0 {
		b.WriteString("当前可用形：无（只能选 none）\n")
	} else {
		b.WriteString("当前可用形（只能从中选，填 id）：\n")
		for _, s := range req.Shapes {
			id := strings.TrimSpace(s.ID)
			if id == "" {
				continue
			}
			b.WriteString("- " + id + "：" + strings.TrimSpace(s.Label) + "\n")
		}
	}
	b.WriteString("只返回 JSON：{\"shape\":\"形id 或 none\",\"behavior\":\"简短行为\"}。")
	return bodyActionSystemPrompt, b.String()
}

// parseBodyActionChoice accepts one JSON object (optionally fenced), validates
// the shape against the current vocabulary, and rejects empty/overlong behavior.
func parseBodyActionChoice(raw string, allowed map[string]bool) (BodyActionChoice, bool) {
	var zero BodyActionChoice
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "```json")
	s = strings.TrimPrefix(s, "```JSON")
	s = strings.TrimPrefix(s, "```")
	s = strings.TrimSuffix(s, "```")
	s = strings.TrimSpace(s)
	start := strings.IndexByte(s, '{')
	if start < 0 {
		return zero, false
	}
	dec := json.NewDecoder(strings.NewReader(s[start:]))
	var c BodyActionChoice
	if err := dec.Decode(&c); err != nil {
		return zero, false
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return zero, false
	}
	c.ShapeID = strings.TrimSpace(c.ShapeID)
	c.Behavior = strings.TrimSpace(c.Behavior)
	if c.ShapeID == "" || c.ShapeID == "none" || !allowed[c.ShapeID] {
		return zero, false
	}
	if c.Behavior == "" || utf8.RuneCountInString(c.Behavior) > 24 {
		return zero, false
	}
	return c, true
}

// chooseBodyAction runs one small-model request through the existing Chat
// Completions client. Errors or invalid output just mean "no action".
func (k *Kernel) chooseBodyAction(ctx context.Context, req BodyActionRequest) (BodyActionChoice, bool) {
	var zero BodyActionChoice
	allowed := make(map[string]bool, len(req.Shapes))
	for _, s := range req.Shapes {
		if id := strings.TrimSpace(s.ID); id != "" {
			allowed[id] = true
		}
	}
	if len(allowed) == 0 {
		return zero, false
	}
	k.mu.Lock()
	cfg := k.config
	k.mu.Unlock()
	if strings.TrimSpace(cfg.APIKey) == "" {
		return zero, false
	}
	system, user := buildBodyActionPrompt(req)
	raw, _, err := callSmallModel(ctx, cfg, bodyModelFor(cfg), system, user)
	if err != nil {
		return zero, false
	}
	return parseBodyActionChoice(raw, allowed)
}
