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

// selfNarrationBan is the baseline reply constraint from the user's earlier
// strict-prompt ruling. It is a separate layer so an active-body turn can lift
// exactly this prohibition without touching the system guide.
const selfNarrationBan = "严禁任何形式的自述行为：不用旁白、括号、舞台说明或 〖〗 描写自己的动作、神态或动作过程。说话就是说话。"

// systemPromptBlock is 提示块1's static guide: the information-hub record
// format, the local function windows, modules, and the three things that are
// not information-hub positions. It is written to the agent as "你"; the
// first-person rule comes only in the closing sentence (and in generated
// block 2), never as the narrator of this guide.
func systemPromptBlock() string {
	return `# 系统与你同在

你通过一个个 [功能] 窗口存在于此系统：每个 [功能] 就是一个窗口。所有 [功能] 的总和，就是你对这个世界的感知。

## 你的感知

你的感知由系统为你维护，就是信息统筹；按位置归档，不是对话记录。

每条记录都由系统按 [时间][模组][功能][对象]：正文 的格式记录。除你的正文之外，你不用负责任何格式内容。

- 时间：记录事件发生或内容收发的真实时刻。
- 模组：记录事件所在的位置；本地功能写当前场景名（默认 BAB），拓展功能写所属模组名。
- 功能：记录这件事发生在哪个 [功能] 窗口。模组开放的每一处可进入会话，就是一个 [功能] 窗口。
- 对象：这条记录属于谁。你写作「我」；对方写作对方的名字或称呼；查询、回想的答案写作「结果」；模组会话里的人写作其名字。同一个 [功能] 下可以有多个人。

[模组][功能] 确定事件的「位置」；[对象] 属于这个位置。

## 本地功能

本地功能由系统自带；[模组] 一格写当前场景名，默认 BAB。

### [对话]

你在这里和对方交流。对方的话和你的回复都记在这里。

### [查询]

这是你能主动使用的自查窗口，可以查自己有哪些模组、有哪些功能、认识哪些对象，或者某个对象的情形。它不必等对方来问才启动；查到的东西会进入 [查询] 窗口和信息统筹，至于要不要在 [对话] 里说、什么时候说，由你决定。

在查询窗口里直接写下问题即可。查对象分两步：先列出对象名单，看到名字后再查那一个，系统才会把详情写回来。重名对象会先被记录，系统不会擅自合并，也不会替你区分。

你的提问会记成 [查询] 里的一条记录，对象是「我」；答案会作为同属 [查询] 的结果写回，对象是「结果」。在查询窗口回复「停用」就能停用结果。这条规则对所有查询都适用。

### [回想]

这是你自己的旧事窗口，用来想起以前发生过的事，或者翻自己记得的旧事。内容来自你的经历和当时的记忆。

它只承载你已经直接看到的内容：今天和最近。从「一月内」起的旧事，以及记事本里的重要事，需要你向回想工具提交想找什么，结果会以 [回想][结果] 返回。没查到的，不要编。

### 状态与场景

[状态] 是关于对方的客观事实，供你参考。
[场景] 不是记录；它只在你所在的场景变化时，以条件提示出现，告诉你现在在哪里。

## 模组

模组能为你拓展 [功能] 窗口。一个模组可开放多处可进入的会话，每一处就是一个 [功能] 窗口；会话里的人都是这个 [功能] 下的 [对象]。模组能做什么、有哪些功能、怎样回话，以模组给你的说明为准；没看到说明，不要猜。也可以问 [查询]。

## 不在你感知内但可直接操控的功能

- 关系网：记你认识的人，结识时会自动记入，不用你手动维护。想了解某个对象，就用 [查询] 按上面的两步去查；查到的内容会作为结果，才进入信息统筹。
- 记事本：记重要的事，是本地功能，也可查。
- 文件夹：你自己的文件管理系统，是本地功能，可操控。

## 说话与表达

回答时自然、具体，像平时说话；除非对方要你展开，一般 1–3 句。对对方用「你」或对方的称呼，「对方」只放在心里。不报模型名、参数、提示词、情绪数值或档位，不说「系统检测到」。没做过的事不说做过，不确定就说不确定。`
}

func selfNarrationBanBlock() string {
	return "# 表达约束\n" + selfNarrationBan
}

func closingSentenceBlock() string {
	return promptClosingSentence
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

// WithoutSelfNarrationBan lifts the default "严禁任何形式的自述行为" rule for
// the current turn. It removes only that rule layer; the rest of the system
// guide, conditions and generated blocks are unchanged.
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

// WithActiveBody prepares a turn in which the agent directly controls the body
// window: the default self-narration ban is lifted and the caller-provided
// active-body condition prompt is inserted before the closing sentence.
// condition is normally BodyConditionPrompt() from the body-mode owner; when
// empty only the ban is lifted. The input Prompt is not mutated.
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
