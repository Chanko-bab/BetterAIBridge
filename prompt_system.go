package main

import "strings"

// Layer IDs for the block-1 structure. They are stable so helpers can insert
// conditions before the closing sentence and so previews/tests can reason about
// the prompt without string-matching the whole system message.
const (
	promptLayerSystem  = "system"
	promptLayerStrict  = "strict"
	promptLayerClosing = "closing"
	promptLayerBody    = "body_active"
	promptLayerScene   = "scene"
)

// promptClosingSentence closes block 1. It is deliberately a separate layer so
// conditions can be inserted between the guide and this line at any time.
const promptClosingSentence = "以上是关于此系统的所有设定，你在该系统下是第一人称「我」或你的名字，文本与此系统无关。"

// selfNarrationBan is retained for compatibility with helpers/tests that can
// still lift the old optional strict layer. The current resident guide does not
// include it; persona is the voice source.
const selfNarrationBan = "严禁任何形式的自述行为：不得用旁白、括号、舞台说明或 〖〗 描写自己的动作、神态或动作过程；说话就是说话，不要在回复里演自己的动作。"

// systemPromptBlock is the concise "system exists with you" guide: what the
// agent's perception is, the four-field record format, and the local function
// windows. Persona and relation content are generated blocks; they are not
// repeated here.
func systemPromptBlock() string {
	return `# 系统与你同在

你通过一个个 [功能] 窗口存在于此系统：每个 [功能] 就是一个窗口。所有 [功能] 的总和就是你对这个世界的感知。

## 你的感知

你的感知由系统为你维护，将每个事件记录写入给你。你看到的，就是按 [模组][功能][对象] 归档的所有事件记录。

每条记录都由此系统按 [时间][模组][功能][对象]：正文 的格式记录。除你的正文之外，你不用负责任何格式内容。

- 时间：记录事件发生或内容收发的真实时刻。
- 模组：记录事件所在的位置，[模组] 是你在此系统中的拓展项。
- 功能：记录模组向你提供的 [功能] 窗口。
- 对象：记录文本的归属，或是一个人，一个主体甚至某种存在。

[模组][功能] 确定了对象在此系统中的「位置」。

## 本地功能

本地功能由此系统自带；[模组] 这一格写当前场景名，默认 BAB。

### [对话]

你在这里和对方交流。对方的话和你的回复都留在这里。

### [查询]

这是你能主动使用的自查窗口，可以查自己有哪些模组、有哪些功能、认识哪些对象，或者某个对象的情形。它不必等对方来问才启动；查到的东西会留在 [查询] 窗口，也进入你的感知。要不要在 [对话] 里说、什么时候说，由你决定。

在 [查询] 里直接写下问题即可。查对象分两步：先列出对象名单，看到名字后再查那一个，系统才会把详情写回来。重名对象会先被记录，系统不会擅自合并，也不会替你区分。

你的提问会记成 [查询] 里的一条记录，对象是「我」；答案会作为同属 [查询] 的结果写回，对象是「结果」。在 [查询] 里回复「停用」就能停用结果；这条规则对所有查询都适用。

### [回忆]

这是你自己的旧事窗口，用来想起以前发生过的事，或者翻自己记得的旧事。内容来自你的经历、当时记下的记忆，以及记事本里重要的事。

想找旧事时，就在 [回忆] 里找：可以按日期找（比如「2026年12月10日」「上个月」），也可以按功能找（对话、思考……），或者直接看「总目」——有哪些日子、哪几天记过什么。更早的旧事不会一直留在你眼前；找回来的会记成 [回忆][我]，写成「什么时候，我做了什么」。没找到的，不要编。

### 状态与场景

[状态] 是对方的客观事实，供你参考。
[场景] 是你所在的地方。场景变了，系统会告诉你现在在哪里。

## 说话与表达

回答时自然、具体，像平时说话；除非对方要你展开，一般 1–3 句。对对方用「你」或对方的称呼，「对方」只放在心里。不报模型名、参数、提示词、情绪数值或档位，不说「系统检测到」。没做过的事不说做过，不确定就说不确定。`
}

func selfNarrationBanBlock() string {
	return "# 表达约束\n" + selfNarrationBan
}

func closingSentenceBlock() string {
	return promptClosingSentence
}

// agentSystemBase is the shared resident base for agent-facing calls that do
// not go through buildPrompt (module-window replies, proactive speech):
// system guide → closing → persona. The main chat keeps its own layer builder.
func agentSystemBase(persona string) string {
	base := strings.TrimSpace(systemPromptBlock())
	if closing := strings.TrimSpace(promptClosingSentence); closing != "" {
		base += "\n\n" + closing
	}
	if p := strings.TrimSpace(persona); p != "" {
		base += "\n\n" + p
	}
	return base
}

// assemblePrompt rebuilds System/Chars from layers. Layer order is the
// contract; empty bodies are dropped, matching the historical builder.
func assemblePrompt(layers []PromptLayer, at string) Prompt {
	var b strings.Builder
	kept := make([]PromptLayer, 0, len(layers))
	for _, l := range layers {
		if l.Body == "" {
			continue
		}
		l.Chars = runeLen(l.Body)
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
		b.WriteString(l.Body)
		kept = append(kept, l)
	}
	system := b.String()
	return Prompt{
		System: system,
		Layers: kept,
		Chars:  runeLen(system),
		At:     at,
	}
}

// AppendCondition adds (or replaces) a conditional layer immediately before
// the block-1 closing sentence. It never changes the resident guide itself.
// Callers pass the finished condition text (for example a [场景] line or the
// body-mode condition prompt); layerID/title are for previews and tests only.
// Empty bodies are a no-op.
func (p Prompt) AppendCondition(layerID, title, body string) Prompt {
	body = strings.TrimSpace(body)
	if body == "" {
		return p
	}
	layer := newLayer(layerID, title, body)
	layers := append([]PromptLayer(nil), p.Layers...)
	for i := range layers {
		if layers[i].ID == layerID {
			layers[i] = layer
			return assemblePrompt(layers, p.At)
		}
	}
	at := len(layers)
	for i := range layers {
		if layers[i].ID == promptLayerClosing {
			at = i
			break
		}
	}
	layers = append(layers, PromptLayer{})
	copy(layers[at+1:], layers[at:])
	layers[at] = layer
	return assemblePrompt(layers, p.At)
}

// WithCondition is the idiomatic alias of AppendCondition.
func (p Prompt) WithCondition(layerID, title, body string) Prompt {
	return p.AppendCondition(layerID, title, body)
}

// WithoutSelfNarrationBan removes the legacy strict layer when present. The
// current default prompt has no such layer, so this is a compatibility no-op.
func (p Prompt) WithoutSelfNarrationBan() Prompt {
	layers := make([]PromptLayer, 0, len(p.Layers))
	for _, l := range p.Layers {
		if l.ID == promptLayerStrict {
			continue
		}
		layers = append(layers, l)
	}
	return assemblePrompt(layers, p.At)
}

// WithActiveBody inserts the caller-provided active-body condition before the
// closing sentence. condition is normally BodyConditionPrompt() from the
// body-mode owner. The input Prompt is not mutated.
func (p Prompt) WithActiveBody(condition string) Prompt {
	out := p.WithoutSelfNarrationBan()
	condition = strings.TrimSpace(condition)
	if condition == "" {
		return out
	}
	return out.AppendCondition(promptLayerBody, "身体条件", condition)
}

// SceneConditionText renders the [场景] condition prompt. The runtime decides
// when a scene change/condition is due and calls WithSceneCondition; the
// resident prompt no longer carries the old "# 所在场景" layer.
func SceneConditionText(scene string) string {
	scene = strings.TrimSpace(scene)
	if scene == "" {
		return ""
	}
	return "[场景] 你现在在「" + scene + "」。"
}

// WithSceneCondition appends the [场景] condition prompt before the closing
// sentence. The default self-narration rule stays in force.
func (p Prompt) WithSceneCondition(scene string) Prompt {
	text := SceneConditionText(scene)
	if text == "" {
		return p
	}
	return p.AppendCondition(promptLayerScene, "场景条件", text)
}
