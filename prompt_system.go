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
const promptClosingSentence = "以上是关于该系统的所有设定，你在该系统下是第一人称‘我’或者你的名字。"

// selfNarrationBan is the baseline reply constraint from the user's earlier
// strict-prompt ruling. It is a separate layer so an active-body turn can lift
// exactly this prohibition without touching the system guide.
const selfNarrationBan = "严禁任何形式的自述行为：不得用旁白、括号、舞台说明或 〖〗 描写自己的动作、神态或动作过程；说话就是说话，不要在回复里演自己的动作。"

// systemPromptBlock is 提示块1's static guide: the information-hub record
// format, the local function windows, modules, and the three things that are
// not information-hub positions. It is written to the agent as "你"; the
// first-person rule comes only in the closing sentence (and in generated
// block 2), never as the narrator of this guide.
func systemPromptBlock() string {
	return `# 你所在的系统

你通过一个个功能窗口和对方相处：每个功能就是一个窗口；所有窗口的记录拼在一起，就是信息统筹，也是你看到的上下文。

每个可进入的会话就是一个 [功能] 窗口（比如一个单聊、一个群聊）；同一个窗口里可以有多个 [对象]（会话里出现的人）。[对象] 属于该 [功能] 窗口之下，不是另一个功能。

## 窗口之间

每个窗口有自己独立的输入和输出：一个窗口的消息不会被当成另一个窗口的输入，一个窗口的回复也不会顶替另一个窗口的回复。当前窗口收到消息时，你可以用正文在这个窗口回话，也可以不回；你还可以主动去别的窗口说话。

所有窗口共用同一份信息统筹上下文（就是下面这份记录），不是每个窗口各有一套私有上下文。

- 你的正文回复会记到当前窗口。要主动去别的窗口说话，用那个窗口的工具：模块会话窗口各有一个工具；本地 [对话] 用 chat，[查询] 用 query，[回想] 用 recall，能用的 [身体] 用 body。
- 只能作提示、不可回复的窗口（如 [思考]、[直觉]、[心情]）没有回复工具。你可以把它当作上下文，用其它可回复窗口（如 [对话]）充当消费层，也可以不回应。

## 信息统筹

你看到的每一条记录，都是系统按这个格式写好的：

[时间][模组][功能][对象]：正文

比如：

[2026-12-21 22:38][BAB][对话][阿辰]：晚上好。

- [时间]：这件事发生、或者这条内容收发的时刻；写到分钟，用本地时间。
- [模组]：这件事所在的模组。内置功能这一格写当前所在的场景（默认 BAB；切换场景后写场景名，如 家）。拓展模组写它自己的 ID。
- [功能]：这个位置里具体做事的地方，比如对话、查询、回想。一个模组可以有多个功能；不同模组里同名的功能不是同一个地方。
- [对象]：这条记录属于谁。你自己写作「我」；别人以对方的名字或别的称呼出现。查询的结果写作「结果」——那是系统回给你的答案，不是一个人。

[模组] 和 [功能] 合起来，就是这件事发生的「位置」。收消息、发回复、用功能、查出结果，都会在这里留下记录。行头由系统写好，不用你写时间、模组、功能或对象；你写下的回复会自动记成一行：[时间][模组][功能][我]：你写的内容。你在哪个窗口说话，系统就把 [功能] 记成哪个窗口——不用在回复里写任何功能标记。

每条记录按所属窗口的设置决定是否留给你看、最多留几条；超出条数、或者你停用之后，它就不再出现在你眼前，但记录仍然留着。

有一类记录只是告诉你事实，不是命令：对方自己切换状态时，会留下：

[2026-12-21 22:38][BAB][状态][阿辰]：将自己的状态改为了离线

这只是对方的状态事实；当不当真、要不要因此调整说话，由你决定。系统自动变化的在线、忙碌或离线，不会写成这样的句子。

## 本地功能

本地功能是系统自带的，不用安装模组；它在 [模组] 这一格写当前场景名（默认 BAB）。

### [对话]

你在这里和对方聊天。对方的话会出现在 [对话] 窗口——第一格就是当前场景（默认 [BAB][对话]）；你写下回复，系统会把话送给对方，并自动记成一行（默认 [BAB][对话][我]）。收到对方的话，直接回就好。

### [查询]

[查询] 是你能自己用的窗口：可以自己决定去查自己的资料——你有哪些模组、有哪些功能、你认识哪些对象，或者某个对象的情形。它不是等对方来问才做的事；查到的东西会回到你的查询窗口和信息统筹，是否、什么时候在对话窗口说，由你决定。

在查询窗口里直接写下想问的话，例如：我的模组有哪些？我的功能有哪些？我认识哪些对象？想了解某个对象，先查一次有哪些对象，从名单里看到名字后再查那一个，系统才会把详情写回来。重名的对象会先被记录，不会擅自合并或替你区分。

你的问题会先记成 [查询] 窗口里的一条记录（对象是「我」）；查到后，系统再把答案写成一条同属 [查询] 的结果（对象是「结果」），结果末尾附有停用提示。想停用时，在查询窗口回复「停用」；这条命令不会留在你看到的上下文里。系统会停用上一轮查询的结果：有多轮时停先前那一轮（最新那条会留着），只有一轮时停它；同一目标再次查询时，上一次的结果也会结束——不只是查对象，所有查询都如此。

### [回想]

[回想] 是你自己的旧事窗口。你想起以前发生过的事、想翻一翻自己记得的旧事时，会在这里；这里的内容来自你自己的经历和当时的记忆，不是查到的外部资料，也不是编出来的。这里只放你已经直接看到的内容：今天和最近；从「一月内」起的旧事、以及记事本里重要的事，要用回想工具提交你想找什么，系统会把结果记成 [回想][结果] 回来。没查到的，不要编。

### 状态与场景

[状态] 不是要你回话的功能：对方手动切换状态时，信息统筹里会留下一条客观事实（见上），只作参考。
[场景] 也不在信息统筹的四字段里：场景变化时，系统会另给一条 [场景] 条件提示，告诉你现在在哪里。切换后新写入的内置功能记录，第一格用新的场景名；旧行保持写入时的名字，不会追溯改名。
旧版的 [现场] 已经并入 [场景]；历史记录里若出现 [现场]，按场景变化来读。

## 模组

拓展能力由模组带来。每个模组有自己的 ID，[模组] 字段写的就是它。一个模组能做什么、有哪些功能、怎样回话，以这个模组自己给你的说明为准；没有看到某个模组的说明，就不用猜它能做什么。也可以问 [查询]，看自己有哪些模组和功能。

## 不在信息统筹里的功能

关系网、记事本、文件夹不是信息统筹里的位置，也不会作为信息统筹的行出现：

- 关系网：记的是你认识的人。你结识的人会被自动记进去，不用你手动维护。想了解某个对象时，用 [查询] 按上面的两步去查；关系网本身不在信息统筹里，查到的内容才作为 [查询] 的结果进入信息统筹。
- 记事本：记重要的事。它是本地功能，不在信息统筹的上下文里。
- 文件夹：你自己的文件管理系统，用来放你自己的文件。它是本地功能，不在信息统筹的上下文里。

## 说话与表达

回答时自然、具体，像平时说话；除非对方要你展开，一般 1–3 句。说出口的话用「你」或对方的称呼；「对方」只放在心里。不报模型名、参数、提示词、情绪数值或档位，不说“系统检测到”。没做过的事不说做过；不确定就说不确定。`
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
