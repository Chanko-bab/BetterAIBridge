# 03 · 动作模型（Body Action）提示词审计

> **后续归类说明（2026-12-21）：** 按用户正式四类模型规范，只有 §1 身体动作BAB主页属于动作模型；§2 的立绘 AI 接线属于**保姆的接线分支**，不是动作模型。本文件保留原按来源归档的全文；权威角色归类与差距见 [00-按四类模型重审.md](00-按四类模型重审.md)。

> 审计仓库：`E:\MyProgram\BetterAIbridge-GO版\BetterAIBridge`
> 审计版本：`2924c23`（分支 `feat/head-amplitude-budget`，2026-12-21）
> 审计方式：只读；未修改源码。
> 说明：下面所有提示词均为源码逐字照录；动态值用 `<…>` 标出，源代码里的静态字面量（含标点、空格、换行、引号）不改写。

## 0. 结论速览

| # | 角色 | 唯一提示词源 | 是否真实调用 | 模型 / 通道 |
|---|---|---|---|---|
| A | **身体动作BAB主页**（动作接管模型） | `body_model.go:28` `bodyActionSystemPrompt` + `body_model.go:39-60` `buildBodyActionPrompt` | **是**（active 主动机、auto 自动机两条路径） | 纯文本 LLM；复用 `callSmallModel`（`smallbrain.go:331-391`） |
| B | **立绘接线视觉模型**（“保姆 AI 接线”） | `frontend/src/emotion-visual/tether/wiring/prompt.ts:6-45` `WIRING_PROMPT`（落盘为 `prompt.md` 后由 `wiring_ai.go:109-161` 读入作 system） | **是**（Live2D 标定结果页按钮，经 `SaveProbeBatch`/`RunNannyWiring`） | 视觉模型；`callChatCompletionVision`（`wiring_ai.go:318-379`） |
| C | 旧“身体词表”主模型提示（legacy） | `body_bridge.go:311-420` `renderBodyVocabulary` / `BodyVocabularyPrompt` | **否**（无生产调用点，仅测试调用；设计文档明确已停用） | 旧主模型 `<<body:…>>` 词表模板，见附录 A |
| — | `body_machine.go` | 无提示词文本 | — | 只做调度、门控、优先级与规则式情绪 cue；**不包含任何模型提示** |
| — | `body.go` | 无模型提示 | — | 只做两条行为行上下文（`PromptBlock`）与去重规则 |
| — | `reply_actions.go` | 无模型提示 | — | 只做 `<<act:id>>` 正则解析；**不是**动作模型的提示词来源 |
| — | `live2d_prompt.go` / `live2d_actions.go` | 无提示词 | — | 只有旧 `actions.json` 读取与动作池抽取；文件名带 prompt 但无提示文本 |

---

## 1. 角色 A：身体动作BAB主页（动作接管模型）

### 1.1 角色定位

`body_model.go` 把“从当前可用形里选一个形”交给一个只做单次判断的小模型。注释明确：请求**不带聊天历史、不带记忆**，只带选形所需的字段（`body_model.go:11-12`）。模型只输出 JSON，由 Go 校验 `shape` 后再下发 `BodyCommand`；`behavior` 只参与合法性校验，不会直接进入上下文（见 §1.9）。

### 1.2 请求结构 `BodyActionRequest`

`body_model.go:13-20`：

```go
type BodyActionRequest struct {
	Mode        string
	Personality string
	Emotion     string
	Scene       string
	Event       string
	Shapes      []BodyVocabEntry
}
```

`BodyVocabEntry`（`body_bridge.go:37-47`）的字段为：

```go
type BodyVocabEntry struct {
	Kind       string   `json:"kind"`
	ID         string   `json:"id"`
	Label      string   `json:"label"`
	Aliases    []string `json:"aliases,omitempty"`
	FromSpirit string   `json:"fromSpirit,omitempty"`
	ToSpirit   string   `json:"toSpirit,omitempty"`
	Play       string   `json:"play,omitempty"`
	Legacy     bool     `json:"legacy,omitempty"`
}
```

动作模型只读取其中的 `ID` 与 `Label`（`body_model.go:50-56`）；`Kind/Aliases/FromSpirit/ToSpirit/Play/Legacy` 不渲染。

### 1.3 system prompt 全文（逐字）

来源：`body_model.go:28`（Go 双引号字符串，实际值如下）：

```text
你是角色的身体动作BAB主页。根据给出的性格、情绪、场景、事件和当前可用形，选择最合适的一个形；不需要动作时选 none。行为用简短中文描述，不超过 24 个字。只输出一个 JSON 对象，不要 Markdown，不要解释：{"shape":"形id 或 none","behavior":"简短行为"}
```

### 1.4 user prompt 的完整拼装格式

来源：`body_model.go:39-60` `buildBodyActionPrompt(req)`，返回 `(system, user)`。

固定顺序及逐字字面量：

```text
性格：<strings.TrimSpace(req.Personality)>
情绪：<strings.TrimSpace(req.Emotion)>
档位：<strings.TrimSpace(req.Mode)>
场景：<strings.TrimSpace(req.Scene)>
触发事件：<strings.TrimSpace(req.Event)>
当前可用形（只能从中选，填 id）：
- <strings.TrimSpace(s.ID)>：<strings.TrimSpace(s.Label)>
- <strings.TrimSpace(s.ID)>：<strings.TrimSpace(s.Label)>
…
只返回 JSON：{"shape":"形id 或 none","behavior":"简短行为"}。
```

要点（均为源码事实）：

- 五个字段依次是 `性格/情绪/档位/场景/触发事件`，每个字段后都有一个 `\n`，字段值做 `strings.TrimSpace`；没有额外引号、转义或长度限制。
- 每行候选形格式为 `- ` + `id` + `：`（**全角冒号 U+FF1A**）+ `label` + `\n`。
- `s.ID` 经 `TrimSpace` 后为空的候选被跳过（`body_model.go:51-54`）；`Label` 经 `TrimSpace`，空则渲染成 `- id：`（无额外兜底）。
- 候选列表**不去重、不排序、不截断**，按 `req.Shapes` 原顺序渲染。
- 末尾固定为 `只返回 JSON：{"shape":"形id 或 none","behavior":"简短行为"}。`，后面无换行（构建器最后一条 `WriteString` 的字符串以 `。` 结尾）。
- 当 `len(req.Shapes) == 0` 时，候选段改为唯一一行：`当前可用形：无（只能选 none）`，随后仍接末尾固定 JSON 行（`body_model.go:46-48,58`）。**注意：通过正常调用路径不会走到这里**，见 §1.8。
- 当 `req.Shapes` 非空但所有 `ID` 经 Trim 后都为空时，会输出“当前可用形（只能从中选，填 id）：”标题却没有候选行——但正常调用路径在更早的 `allowed` 判空处就返回了，同样到不了构建器（`body_model.go:100-108`）。

#### 样例渲染（仅为格式演示，非固定内容）

假设：`Mode="active"`、`Personality="温柔共情"`、`Emotion="joy"`、`Scene="房间"`、`Event="请点个头"`、`Shapes=[{ID:"small_nod",Label:"轻点头（应和）"},{ID:"tilt_head_left",Label:"歪头向左"}]`：

```text
性格：温柔共情
情绪：joy
档位：active
场景：房间
触发事件：请点个头
当前可用形（只能从中选，填 id）：
- small_nod：轻点头（应和）
- tilt_head_left：歪头向左
只返回 JSON：{"shape":"形id 或 none","behavior":"简短行为"}。
```

### 1.5 所有动态字段的来源与渲染

`requestBase(mode, event)` 在 `body_machine.go:99-115` 组装；`HandleUserText` 传 `"active"` + 用户原文，`HandleHubEvent` 传 `"auto"` + `e.Text`。

| 提示字段 | 请求字段 | 运行时来源 | 渲染 | 备注 |
|---|---|---|---|---|
| `性格：` | `Personality` | `k.agent.Personality`；若为空串则回退 `k.agent.Style`（`body_machine.go:104-108`） | `strings.TrimSpace` 后整段拼接，不截断/不转义 | 不是人格全文；只是 agent 记录里的字段 |
| `情绪：` | `Emotion` | `d.dominant()`，默认取自 `k.emotion.DominantEmotionKey()`（`body_machine.go:30-36,111-113`）；为 nil/无引擎时固定 `"calm"` | 原样拼接 | 返回的是**情绪 key**：`joy/love/pride/anger/anxiety/fear/sadness/shame/disgust/envy/surprise/confusion` 或 `"calm"`（`emotion.go:63-66,324-345`），不是中文情绪名；“主导情绪”是当前 `state.Values` 最大且高于中性线者，否则 calm |
| `档位：` | `Mode` | `HandleUserText` 固定 `"active"`；`HandleHubEvent` 固定 `"auto"` | 原样拼接 | 不是 `Profile` 档位；真正的渲染档位未传入 |
| `场景：` | `Scene` | `k.agent.Scene`（`body_machine.go:109`）；内核启动时由 `LoadScene(agentDir).Current` 注入（`kernel.go:178`），缺省/空为 `"BAB"`（`scene.go:21,37-49`） | `TrimSpace` 后拼接 | `bodyDefaultScene = "房间"` 只用于 `BodyContext` 行为行，不是本字段默认值 |
| `触发事件：` | `Event` | active：`Kernel.Chat` 的用户消息原文 `text`（`kernel.go:521` → `body_machine.go:130`）；auto：被处理的 `HubEvent.Text`（`body_machine.go:162`） | `TrimSpace` 后拼接 | 未做转义；文本中的换行会原样进入 user 消息结构里 |
| 当前可用形 | `Shapes` | `d.actions()`（`body_machine.go:85-97`）：在 `bodyLoaded == true` 时复制 `k.bodyVocab.Actions` 全量；未加载返回 nil | 非空时逐行 `- id：label`；空时输出“无（只能选 none）” | 候选是**当前档位 × 当前神**过滤后的库动作；不是全部动作，也不是旧 `actions.json` |

补充：

- 请求不包含：聊天历史、记忆、当前形/神/风格/表情、情绪数值/档位、场景之外的状态、用户昵称；也没有把 `BodySnapshot` 传入。
- `Personality` 字段是否为空、`Emotion` 是否为空都不拦截；模型照常调用（除非候选集为空或 APIKey 为空）。
- 字段值不会转义，`mode/event` 由调用方传入的是固定/原始文本；提示注入防护不在构建器里。

### 1.6 候选形从哪来、怎么拼

1. **前端词汇表**：`frontend/src/emotion-visual/body/runtime/bridge.ts:84-141` `buildBodyVocabulary(stage)`：
   ```ts
   const actions: BodyVocabEntry[] = body.libraryActionList().filter((a) => a.allowed).map((a) => ({
       kind: "action",
       id: a.id,
       label: a.label,
       aliases: [a.label],
   }));
   ```
   即只上报**当前可用**的库动作（`kind:"action"`）；`label` 来自 `tether/form-library.json` 的 `templates.actions[id].label || id`（`form-library.ts:686-705`）。`allowed` 由当前档位 × 神策略算出（`form-library.ts:685-705`）。
2. **上报与清洗**：前端经 `POST /body/report` 上报 `BodyReport`；Go 的 `cleanBodyVocabulary` 对 `Actions` 做：ID `TrimSpace` 并去重、空 ID 丢弃；`Label` 折叠空白并截到 32 个 rune，空 label 回退为 ID；最多保留 128 条（`body_bridge.go:124-164`）。`BodyReport` 把 `bodyLoaded=true` 并保存 `k.bodyVocab`（`body_bridge.go:213-217`）。
3. **取候选**：`BodyDirector.actions()` 只在 `k.bodyLoaded == true` 时返回 `k.bodyVocab.Actions` 的拷贝，否则 nil（`body_machine.go:85-97`）。`HandleUserText` / `HandleHubEvent` 在 `len(req.Shapes) == 0` 时直接返回，不调用模型。
4. **候选全集规模（静态）**：`tether/form-library.json` 的 `templates.actions` 共 78 个动作模板（`small_nod`、`chin_raise`、…、`tilt_and_wink`）；运行时经当前档位×神策略过滤后才是实际上报的 `allowed` 子集。`body_bridge.go` 的 128 上限不会截到这 78 个。
5. **提示词里的拼接**：同上 §1.4；每条是 `- <id>：<label>\n`，不包含别名、不包含 summary/时长/分类、不包含当前是否正在播放。
6. **旧 `actions.json` 不是候选源**：`loadActionSpecs` / `pickActionPool`（`live2d_prompt.go:25-79`）只服务旧 `<<act:id>>` 回复路径；动作模型的候选只来自 `k.bodyVocab.Actions`。旧回复路径见 §4.3。

### 1.7 模型选择、HTTP 请求与响应结构

#### 模型选择

`bodyModelFor(cfg)`（`body_model.go:30-37`）按顺序取第一个 `TrimSpace` 非空的：

```text
BodyModel → SmallModel → Model
```

- 配置来源：`KernelConfig` 的 `body_model`（`kernel.go:36`，`json:"body_model,omitempty"`），设置文件为 `agents/<slug>/entity/config/llm.json`；环境变量 `BAB_BODY_MODEL` 可覆盖（`kernel.go:232-234`）。
- 三者全空时返回 `""`（正常 `readKernelConfig` 会给 `Model` 填默认 `gpt-4o-mini`，`kernel.go:238-240`）。
- `BodyModel` 没有独立 UI 输入项（前端搜索未见 `body_model` 绑定），目前靠 llm.json/环境变量配置。

#### HTTP 请求（复用 `callSmallModel`，`smallbrain.go:331-391`）

`chooseBodyAction` 调 `callSmallModel(ctx, cfg, bodyModelFor(cfg), system, user)`（`body_model.go:115-116`）；payload：

```json
{
  "model": "<bodyModelFor(cfg)>",
  "messages": [
    {"role": "system", "content": "<bodyActionSystemPrompt>"},
    {"role": "user", "content": "<buildBodyActionPrompt 生成的 user>"}
  ],
  "stream": false,
  "temperature": 0.2,
  "max_tokens": 900
}
```

- URL：`strings.TrimRight(cfg.BaseURL, "/") + "/chat/completions"`；若 BaseURL 已以 `/chat/completions` 结尾则直接用（`smallbrain.go:350-354`）。
- 头：`Content-Type: application/json`、`Authorization: Bearer <APIKey>`（`smallbrain.go:359-360`）。
- `http.Client{Timeout: 180 * time.Second}`（`smallbrain.go:361`）；动作调用方的 `ctx` 另设 **15 秒**超时（`body_machine.go:134-135,166-167`，`bodyDirectorTimeout`），因此实际受 15s ctx 约束。
- 只有两条消息，无多轮历史、无工具、无 response_format。
- 返回：取 `choices[0].message.content`，`TrimSpace` 后返回；无 choices/空内容 → 错误（`smallbrain.go:371-390`）。`usage` 在动作模型调用方被丢弃（`_`），不记账到 `smallbrain.json`。

#### 响应结构 `BodyActionChoice`

`body_model.go:22-26`：

```go
type BodyActionChoice struct {
	ShapeID  string `json:"shape"`
	Behavior string `json:"behavior"`
}
```

即期望模型返回：`{"shape":"<形id 或 none>","behavior":"<简短行为>"}`。

#### 解析与校验（`parseBodyActionChoice`，`body_model.go:64-94`）

1. `TrimSpace` 原始输出；依次剥离开头 ```` ```json ```` / ```` ```JSON ```` / ```` ``` ````，再剥结尾 ```` ``` ````，再 `TrimSpace`。
2. 找第一个 `{`；找不到 → 无效。
3. `json.Decoder` 解第一个 JSON 对象到 `BodyActionChoice`；未启用 `DisallowUnknownFields`，多余字段被忽略；重复键后者生效。
4. 紧接再解一个值，必须得到 `io.EOF`（即对象后不允许再有非空白内容；尾随文字/第二个对象都无效）。
5. 对 `shape`、`behavior` 做 `TrimSpace`。
6. `shape` 必须：非空、**不等于小写 `"none"`**、且在当前 `allowed` 集合中（`allowed` 由 `req.Shapes` 中 Trim 后非空的 ID 构建，`body_model.go:100-105`）。`"None"`/`"NONE"` 不在 `allowed` 中，也会被拒。
7. `behavior` 必须：非空且 **rune 数 ≤ 24**（`utf8.RuneCountInString`）；超过 24 个 Unicode 码点即整条无效。
8. 全部通过才返回 `(choice, true)`；任何一步失败返回零值 + `false`（调用方按“不动作”处理）。

> 注意：`behavior` 通过校验后没有进一步用途（见 §1.9）；`shape` 是唯一实际生效的输出。

### 1.8 触发与调用点

#### 调用链总览

```text
Kernel.Chat（kernel.go:520-522）
  └─ go k.bodyDirector.HandleUserText(text)        mode="active"  → 主动机

Kernel.recordRef（kernel.go:716-718）—— 每次 Hub 事件成功写入后（FuncBody 除外）
  └─ go k.bodyDirector.HandleHubEvent(e)           mode="auto"    → 自动机

Kernel.Chat（kernel.go:529-533）
  └─ k.bodyDirector.HandleEmotionCue(cue)         只下发 spirit 命令，无模型调用
```

`NewKernel` 在 `kernel.go:206` 执行 `k.bodyDirector = NewBodyDirector(k)`；默认 `chooseAction = k.chooseBodyAction`、`dominant = k.emotion.DominantEmotionKey`（`body_machine.go:26-38`）。`bodyDirector` 始终非 nil。

#### 路径 1：主动机 `HandleUserText(text)`（`body_machine.go:120-141`）

- 触发位置：`Kernel.Chat` 在记下用户消息/用户 Hub 事件并 `NoteMessage` 之后、构建主提示词之前，以 goroutine 调用（`kernel.go:519-522`）。不阻塞主聊天。
- 门控：`bodyGate(text)` 必须为 true（`body_machine.go:121`）。`bodyGate`（`body_bridge.go:262-273`）先 `ToLower(TrimSpace(text))`，再对 `bodyGateWords` 做**子串**匹配；空串 false。`bodyGateWords` 全文（`body_bridge.go:77-85`）：

  ```text
  动作 表情 姿态 姿势 神态 身体 样子 神形
  别过脸 移开视线 转身 转过 站直 挺直 低头 抬头
  脸红 害羞 皱眉 生气 吓 发抖 蹲 坐下 趴
  抱住 抱一下 挥手 点头 点个头 摇头 抬起 放下 伸手
  摊手 叉腰 鞠躬 跳 跑 伸懒腰 打哈欠 表演
  摆出 做出 换个 换回 进入 回到 你能 你会
  可以做什么 会做什么 pose action expression motion
  ```

  （数组元素按源码顺序；匹配时逐项 `strings.Contains`，因此 “点头”“点个头”“跳”“跑”“你能”“你会”等任意子串都会命中。）
- 命中后：先 `cancelHoldLocked()` 取消尚未触发的 delta 情绪回退定时器（`body_machine.go:124-126`）；即使后续无候选/无选择也会取消。
- 无 `chooseAction` → 返回；`requestBase("active", text)`；`len(req.Shapes)==0` → 返回（**不调模型**，`body_machine.go:127-133`）。
- 15 秒 `context.WithTimeout`；调用 `chooseAction`；`ok==false` → 返回（不动作）。
- 成功：`DispatchBodyCommand(BodyCommand{Kind:"action", ID:choice.ShapeID, Priority:0, Source:"active"})`（`body_machine.go:140`）；忽略 dispatch 返回值（`dispatch()` 里 `_, _ =`，`body_machine.go:48-53`）。

#### 路径 2：自动机 `HandleHubEvent(e)`（`body_machine.go:145-173`）

- 触发：`Kernel.recordRef` 中 `k.hub.EmitRef(&e)` 成功后，若 `k.bodyDirector != nil && e.Function != FuncBody`，`go k.bodyDirector.HandleHubEvent(e)`（`kernel.go:708-718`）。`EmitRef` 会给空字段补默认值，包括 `Visibility = VisibilityAgent`（`hub.go:320-363`）；因 cooldown 等被丢弃的事件不会触发（`hub.go:367-375`）。
- 入口过滤（`body_machine.go:149-158`）：
  1. `e.Visibility != VisibilityAgent` → 返回（即 `debug` 事件不触发）；
  2. `e.Function == FuncBody` / `FuncPresence` / `FuncDebug` → 返回；
  3. `e.Function == FuncChat && e.Actor == ActorUser && bodyGate(e.Text)` → 返回（该条由主动机处理，避免双调）。
- 其余全部通过：**包括未命中 `bodyGate` 的直接用户聊天**（`FuncChat + ActorUser`，此时走 auto，事件就是用户原文），还包括 Agent/系统可见的其它 Hub 事件（如 `FuncBrain`、`FuncRecall`、`FuncEmotion`、`FuncSystem`、模组事件等；只要 Visibility=agent 且不是上述排除项）。
  - 代码注释写 “ignores … direct user chat (that path belongs to HandleUserText)”（`body_machine.go:143-144`），但实际条件只跳过 **bodyGate 命中** 的用户聊天。对照设计文档 `docs/superpowers/specs/2026-12-20-提线接入设计.md:45`，设计写的也是只跳过 gated 用户聊天。因此“未 gated 用户消息会走 auto”是当前实现事实，审计时不能按注释理解为“所有用户聊天都不进 auto”。
- `chooseAction == nil` → 返回；`requestBase("auto", e.Text)`；`len(req.Shapes)==0` → 返回；15 秒 ctx；调用失败/`false` → 返回。
- 成功：`DispatchBodyCommand(BodyCommand{Kind:"action", ID:choice.ShapeID, Priority:2, Source:"body-auto"})`（`body_machine.go:172`）。

#### 路径 3：情绪 cue `HandleEmotionCue(cue)`（`body_machine.go:58-83`，**不调用动作模型**）

- `Kernel.Chat` 在 `mood := k.emotion.PromptBlock()` 之后取 `k.emotion.TakeBodyCues()` 逐条同步调用（`kernel.go:528-533`）。cue 由 `PromptBlock()` 生成（`emotion.go:1255` band、`emotion.go:1285` delta）。
- `band`：取消 hold 定时器，下发 `BodyCommand{Kind:"spirit", ID:dominant(), Priority:2, Source:"body-emotion"}`。
- `delta`：立即下发 `spirit=cue.Key`（Priority 2），并启动 `holdDelay`（默认 `bodyGodHold = 4s`）后回退到 `dominant()` 的定时器；后续 cue 或 `HandleUserText` 命中会取消旧定时器（`body_machine.go:68-81,124-126`）。
- 这里是纯规则的神切换，没有提示词、没有动作模型调用。它唯一与动作模型共享的是 `holdTimer` 取消：主动机 `HandleUserText` 会取消它；**自动机 `HandleHubEvent` 不取消它**（`body_machine.go:145-173` 无相关代码），因此 auto 动作后 4 秒内到期的 delta 回退神仍可能下发（同为 priority 2）。这是调度语义观察，不是提示词文本。

#### 关于“自动调度暂停”

设计文档实现记录提到“动作/说话/换神/无形/独显时暂停自动调度”（`docs/superpowers/specs/2026-12-20-提线接入设计.md:59`），但在 `body_machine.go` 中没有对应的暂停/忙闸门判断：`HandleHubEvent` 只做上述四类过滤后即调用模型。前端 `runtime.ts` 的 `pauseAutoSpirit` 管的是情绪神自动切换，不是这里的 Go 动作模型调用。审计按代码现状记录。

### 1.9 选形之后：`behavior` 的去向与行为行来源

- `HandleUserText`/`HandleHubEvent` 只使用 `choice.ShapeID` 下发 `BodyCommand{Kind:"action", ID:…}`（`body_machine.go:140,172`）。`BodyActionChoice.Behavior` 在 `body_model.go` 之外没有任何读取（全仓搜索 `.Behavior` 仅测试与解析处）；**它不进入 BodyCommand、不进入 Hub、不进入主提示词**。
- 渲染端 `applyBodyCommand` 执行 `action`（`frontend/src/emotion-visual/body/runtime/bridge.ts:278-292`）→ `body.enterLibraryAction` → 形真正开始后，从 `BodyRuntime` 的形起点队列取 `ShapeStart`；`shapeEvent()` 由前端措辞表生成 `{id:"action:<id>", label:"<行为短句>"}`（`frontend/src/emotion-visual/body/runtime/action-log.ts:427-439`）。例：`small_nod` 的默认句是 `轻轻点了点头。`，在 `joy` 下为 `高兴地点了点头。`（`action-log.ts:44-47`）；未登记模板用 `summary`/`label` 兜底（`action-log.ts:417-424`）。
- 桥把 `event` 随 `POST /body/report` 上报（`bridge.ts:438-451`）；Go `BodyReport` 仅接受 `ID` 以 `action:`/`form:` 开头等真实前景形事件（`body.go:31-54`、`body_bridge.go:196-233`），写入两条行为行并记一条 `Function=FuncBody` 的 Hub 事件（Memory=MemorySkip）。
- 主提示词只看到 `BodyContext.PromptBlock()` 生成的行为行，格式固定（`body.go:155-167`）：

  ```text
  [HH:MM][<scene>][身体][我]：<label>
  ```

  最多两行，旧→新，`\n` 连接；`label` 经 `bodyTrimLabel` 折叠空白、空则 `安静待着`、超过 24 rune 截成 23+`…`（`body.go:78-88`）；`scene` 空则 `房间`（`body.go:90-96`）。该块由 `BuildPromptWithObjectAndBody` 的 `body` 参数进入主提示词 `body` 层，预算 `bodyPromptBudgetRunes = 200`（`prompt.go:22,133-139,184`；`kernel.go:581,584`）。
- 因此：**动作模型返回的 `behavior` 文案不参与最终行为行；最终文案来自前端动作模板的措辞表/情绪语气覆盖。** 设计文档（`docs/superpowers/specs/2026-12-20-提线接入设计.md:26`）所说的“固定模板生成行为行”在代码里落到了前端 `shapeEvent/shapePhrase`，而不是 Go 使用模型 `behavior`。

### 1.10 无候选与异常路径汇总

| 场景 | 行为 | 代码 |
|---|---|---|
| 用户消息未命中 `bodyGate` | 主动机不调用；该消息仍可能作为未 gated 用户聊天进入 auto 路径（见 §1.8） | `body_machine.go:121`；`145-158` |
| 尚未收到 `BodyReport`（`bodyLoaded=false`） | `actions()` 返回 nil → `len(req.Shapes)==0` → 不调用模型 | `body_machine.go:85-97,131-133,163-165` |
| 当前没有 `allowed` 的库动作（`Actions` 空） | 同上，静默返回 | 同上 |
| `req.Shapes` 非空但所有 ID 为空白 | 两条路径的 `len(req.Shapes)` 不为 0，进入 `chooseBodyAction`；`len(allowed)==0` → false，不调模型 | `body_model.go:100-108` |
| `APIKey` 为空/全空白 | `chooseBodyAction` 返回 false（不调模型）；注意 `Kernel.Chat` 的本地无 Key 回复分支在 `kernel.go:604-610`，而主动机 goroutine 在 `kernel.go:520-522` 已先启动，仍由本检查兜底 | `body_model.go:112-114` |
| `BodyModel/SmallModel/Model` 全空 | `bodyModelFor` 返回 `""`，仍会进入 `callSmallModel`（模型名为空，通常服务端报错）；正常加载的 config 有默认 `Model`，不会为空 | `body_model.go:30-37`；`kernel.go:238-240` |
| HTTP 失败 / 超时（15s ctx）/ 非 2xx / 非 JSON 响应 / 空回复 | `callSmallModel` 返回 err → `chooseBodyAction` 返回 false → 静默不动作，不报错、不阻塞聊天 | `body_model.go:116-119`；`smallbrain.go:362-390`；`body_machine.go:134-138,166-170` |
| 输出不是 JSON、有尾随垃圾、第二个 JSON、`shape` 为 `none`/空/未知、`behavior` 空/超过 24 rune | `parseBodyActionChoice` false → 不动作 | `body_model.go:64-94` |
| 成功选择但 `DispatchBodyCommand` 失败（如词表已变化、含路径未知 ID、渲染器未连接） | 返回 false（并记录 `bodyLastReject` 或“渲染器未连接”）；调用方忽略返回值，不重试、不提示 | `body_bridge.go:537-589`；`body_machine.go:48-53,140,172` |
| 模型返回 `none` | 解析层直接判 false；`none` 不下发 | `body_model.go:87-89` |

补充事实：

- 直接调用 `buildBodyActionPrompt` 时才能看到“当前可用形：无（只能选 none）”；正常调用链总在候选判空处提前返回，因此该分支实际为**不可达的防御性文本**。
- 两个模型调用路径都使用 `context.WithTimeout(..., 15s)`；`callSmallModel` 自身客户端超时 180s 不会先于 ctx 生效。
- 没有重试、没有冷却、没有并发去重；多个 auto 事件、active 事件与情绪 cue 可并发触发多个模型请求。`HandleUserText` 在发起请求前只持有 `d.mu` 取消 hold，随后放锁调用模型；`HandleHubEvent` 全程未持 `d.mu`。因此“后发先至”的乱序是可能的。`DispatchBodyCommand` 最终由渲染端优先级/队列裁定。
- `HandleUserText` 命中 `bodyGate` 即取消 delta 回退定时器，即使候选为空或模型失败；自动机不取消该定时器（见 §1.8 路径 3）。

---

## 2. 角色 B：立绘接线视觉模型（“保姆 AI 接线”）

### 2.1 定位与文件流

这是 Live2D 标定/提线页里的 **AI 接线**：给每个自由度拍“量程低点 vs 高点”的左右对照图，让视觉模型判断 `negate`（要不要加负号）以及候选参数是否合理。它与角色 A 无关，也不在聊天回合里；`wiring_ai.go` 注释里的“保姆接线（AI 接线）”与 `nanny.go` 的保姆提示不是同一批提示词（按任务要求不审计 `nanny.go`）。

提示词唯一源在**前端**：

```text
frontend/src/emotion-visual/tether/wiring/prompt.ts:6-45  WIRING_PROMPT
        │  buildPrompt()（prompt.ts:47-49）
        ▼
frontend/src/panel/live2d-page/calib-ai.ts:36-44  SaveProbeBatch({prompt: buildPrompt(), ...})
        ▼
probe_wiring.go:150-154  写入 <probe-cache>/<modelHash>/<runAt>/prompt.md
        ▼
wiring_ai.go:109-112  RunNannyWiring 读取 prompt.md 原始字节
        ▼
wiring_ai.go:161  callChatCompletionVision(ctx, cfg, model, string(prompt), user, images)
```

Go 侧**没有硬编码这段提示词**；`prompt.md` 缺失时报错 `读不到 prompt.md`（`wiring_ai.go:109-112`）。`SaveProbeBatch` 仅在 `req.Prompt` 非空时写 `prompt.md`（`probe_wiring.go:150-154`）。

### 2.2 system prompt 全文（逐字，`WIRING_PROMPT`）

来源：`frontend/src/emotion-visual/tether/wiring/prompt.ts:6-45`（TEMPLATE LITERAL 内容，首行 `# 任务`，末行 `}`，无前后空行）：

```text
# 任务
你在给一张 Live2D 立绘做「提线参数接线」。机器已经为每个自由度拍了对照图：
一张图里左边是把候选参数写到量程低点、右边是写到量程高点（中间白线分开）。
你要判断：左→右的变化，是否符合这一行「内部值增大时画面应该怎么动」的期望，
以及候选参数是否正确。

# 输入
- manifest.json：模型参数清单 + 21 行自由度（cn/std/range/candidate/pair）。
- base.jpg：没有写任何探测值的参考帧。
- shots/<index>-pair.jpg：该行的左右对照图。

# 判断方法（按顺序）
1. 先看 pair 图：左右两半有没有稳定、可指认的差别（哪个部位移动/转动/张开）。
   差别只在头发丝、闪光、抖动上，算“看不出”。
2. 差别与「range 的正方向」比：
   - 画面变化方向与“参数值增大”一致 → negate=false（不加负号）。
   - 画面变化方向与“参数值增大”相反 → negate=true（加负号）。
   只判“要不要加负号”，不要写“正/反”“左/右”这类结论词。
3. 判断候选参数是否讲得通：例如「头线·x」写 ParamAngleX 后，头部应该转；
   若写的是手臂/身体参数，看图就能否掉 → param="", doubt="候选不匹配"。
4. 一行拿不准：confidence ≤ 0.3，并在 doubt 里写清缺什么证据。不要凑答案。

# 硬规则
- 只输出一个 JSON 对象，不要 Markdown 代码块以外的任何段落。
- 必须覆盖 manifest 里全部 dofs 的 index，一个不少。
- param 只能取 params 里的 id 或空串 ""，拼写必须一致。
- 不许修改 range / low / high，不许新增或删除行。
- evidence 只写“在图上看到了什么”（部位 + 方向 + 依据），不写推断过程。
- 输出语言：中文。

# 输出格式
{
  "schema": 1,
  "rows": [
    {"index": 0, "param": "translation.x", "negate": false, "confidence": 0.8,
     "evidence": "低→高：整个人物整体右移约 2cm，与屏幕右向一致", "doubt": ""},
    {"index": 4, "param": "ParamAngleZ", "negate": false, "confidence": 0.55,
     "evidence": "低→高：头部绕鼻尖顺时针倾斜（画面右肩下沉）", "doubt": "倾斜幅度小"}
  ]
}
```

### 2.3 user 消息（每批动态拼装，`nannyBatchPrompt`）

来源：`wiring_ai.go:214-235`。每批先写一行批次说明，再为批内每行写一行，最后按相同顺序附上对照图。固定字面量如下（`%d`/`%g` 按 Go `fmt` 语义，`%q` 为 Go 双引号转义字符串）：

```text
本批共 <len(batch)> 行（第 <batchNo+1>/<batchTotal> 批）。图的顺序与下面序号一致；每张图左边是量程低点、右边是量程高点。
1) index=<d.Index> <d.CN> candidate=<%q d.Candidate> range=<%g d.Range[0]>..<%g d.Range[1]> 左=<%g d.Low> 右=<%g d.High>
2) index=<d.Index> <d.CN> candidate=<%q d.Candidate> range=<%g d.Range[0]>..<%g d.Range[1]> 左=<%g d.Low> 右=<%g d.High>
…
```

- 源码的 `fmt.Fprintf` 格式串分别是：
  - `"本批共 %d 行（第 %d/%d 批）。图的顺序与下面序号一致；每张图左边是量程低点、右边是量程高点。\n"`
  - `"%d) index=%d %s candidate=%q range=%g..%g 左=%g 右=%g\n"`
  - 序号为批内 1-based；`index` 是 manifest 的 `d.Index`；`CN` 为自由度中文名；`candidate` 即 `d.Candidate`（可能为空串，则显示 `candidate=""`）；`range/low/high` 为数值。
- 图片：每行读 `d.Pair`（`probeRelPath` 校验，仅允许批内相对路径）；文件不存在/为空/超过 8MB → 报错中止。图片按行顺序追加到 user content 数组，位于文字之后（`wiring_ai.go:317-333`）。
- 模型看到的实际消息：
  - `messages[0]`：`role=system`，`content=<prompt.md 原文>`（仅当 TrimSpace 非空才加；`wiring_ai.go:328-331`）
  - `messages[1]`：`role=user`，`content=[{"type":"text","text":"<上面的批次文字>"}, {"type":"image_url","image_url":{"url":"data:image/jpeg;base64,…"}}, …]`（`wiring_ai.go:318-333`）
  - MIME：前 8 字节是 PNG 签名（`\x89PNG\r\n\x1a\n`）则 `image/png`，否则 `image/jpeg`（`wiring_ai.go:321-326`）。
  - `max_tokens: 2000`、`stream: false`、`thinking: {"type":"disabled"}`；`http.Client{Timeout: 120s}`（`wiring_ai.go:22-26,335,351`）。

> **提示词声称 vs 实际 payload 的差异**：system prompt 的“输入”一节列了 `manifest.json` 与 `base.jpg`，但 `RunNannyWiring` 实际只把 `prompt.md` 作为 system、把批次文字与 `pair` 图作为 user；`base.jpg` 从未读取/发送，`manifest.json` 的完整 params 清单/其它 dofs 也未发送给模型（只有 batch 行里的 `candidate` 名称和数值）。`WIRING_PROMPT` 里“21 行自由度”也是硬编码文案，实际 dofs 数随模型变化。审计按这个实际行为记录。

### 2.4 调用条件与触发

#### 前端入口（`frontend/src/panel/live2d-page/calib-ai.ts`）

- `mountAiWiring(ctx, deep)`（`calib-ai.ts:13-118`）绑定三个 AI 按钮：
  1. `[data-ai-pack]`：调用 `capturePairs(device, deep, {slug, modelFile, visionModel: ""}, progress)` 拍对照图；随后 `Call.ByName("main.AppService.SaveProbeBatch", {modelHash: packed.manifest.modelHash, modelFile, slug, manifest: JSON.stringify(packed.manifest, null, 2), prompt: buildPrompt(), runAt: "", files: [base.jpg, ...pairs]})`（`calib-ai.ts:20-56`）。成功后记下 `ctx.ai.dir` / `ctx.ai.manifest`。
  2. `[data-ai-run]`：要求 `ctx.ai.dir && ctx.ai.manifest` 已存在，否则 toast「先生成一次探测包，再让保姆看图」并返回；然后 `Call.ByName("main.AppService.RunNannyWiring", ctx.ai.dir)`（`calib-ai.ts:58-75`）。
  3. `[data-ai-clear]`：调用 `ClearProbeCache` 清缓存（`calib-ai.ts:103-112`）。
- 由此：视觉模型调用只在用户先点“生成探测包”、再点“保姆看图”时发生；`visionModel` 在 capture 调用中固定传 `""`，只写进 manifest 的 `vision.model`（信息字段），不参与 Go 侧模型选择。

#### `SaveProbeBatch` 写盘条件（`probe_wiring.go:109-175`）

- `modelHash` 必须匹配 `^[a-z0-9][a-z0-9-]{0,31}$`（转小写后）；`manifest` 非空；`files` 至少一个；`runAt` 若给必须匹配 `^[0-9]{8}-[0-9]{6}$`，空则由当前时间生成。
- 写 `<probeRoot>/<hash>/<runAt>/manifest.json`、`prompt.md`（仅非空时）、各图片；单张解码后 ≤ 8 MB、单批总量 ≤ 48 MB；路径只允许批内相对路径，禁止绝对路径与 `..`。
- `probeRoot` = `<dataRoot>/probe-cache`（`probe_wiring.go:22-28,66-72`）；写后修剪（每模型保留最近 5 次、总量 200 MB）。

#### `RunNannyWiring` 运行条件（`wiring_ai.go:82-202`）

1. `dir` 先 `filepath.Abs`，经 `EvalSymlinks` 后必须位于 `probeRoot` 解析后的目录之内（前缀 + 分隔符）；否则 `目录不对` / `探测包目录不存在` / `目录不在探测缓存里`。
2. 读 `manifest.json`（去 BOM、`json.Unmarshal` 到 `nannyManifest`；失败 `read不到 manifest.json` / `解析失败`）。
3. 读 `prompt.md`；读不到 → `读不到 prompt.md`。
4. 确定 agent slug：`s.slug` 优先，其次 `manifest.Slug`；读 `agents/<slug>/entity/config/llm.json` 的 `KernelConfig`。
5. 模型：`strings.TrimSpace(cfg.VisionModel)`，为空则 `strings.TrimSpace(cfg.Model)`（`wiring_ai.go:119-122`）。**没有 `BAB_VISION_MODEL` 环境变量覆盖**；配置键为 `vision_model`（`kernel.go:37`）。
6. 必须 `APIKey`、`BaseURL`、`model` 三者 Trim 后均非空，否则返回 `还没有可用的模型配置 —— 先在设置里填 API Key 和模型`；未配置 `VisionModel` 时会用主模型试一次（注释 `wiring_ai.go:126-128`）。
7. 构造 `known` 参数集合：`""` + `manifest.Params[].ID`（Trim）。
8. 只取 `manifest.Dofs` 中 `Pair` Trim 后非空的自由度，按 `nannyBatchRows = 6` 分批（`wiring_ai.go:134-148`）；一个都没有 → `这个探测包里没有可看图的自由度`。
9. 逐批依次调用视觉模型（`wiring_ai.go:156-188`，`context.Background()`，串行）；单批失败立即返回。

### 2.5 响应结构、解析与异常

期望模型输出（来自 system prompt 的“输出格式”）：`{"schema":1,"rows":[{"index":0,"param":"translation.x","negate":false,"confidence":0.8,"evidence":"…","doubt":""}, …]}`。

Go 结构（`wiring_ai.go:28-36`）：

```go
type WiringRow struct {
	Index      int     `json:"index"`
	Param      string  `json:"param"`
	Negate     bool    `json:"negate"`
	Confidence float64 `json:"confidence"`
	Evidence   string  `json:"evidence"`
	Doubt      string  `json:"doubt"`
}
```

解析（`wiring_ai.go:238-278`）：

- 先对整段输出 `TrimSpace` 后 `unmarshalWiringRows`：找第一个 `{` 到最后一个 `}`，`json.Unmarshal` 到 `struct{ Rows []WiringRow }`；`schema` 被忽略；`rows` 为空 → 错误 `rows 是空的`。
- 若整段失败：找第一个 ```` ``` ````，取其后正文，剥掉开头的 `json`（若有），截到下一个 ```` ``` ````（若有），再尝试解析；失败 → `找不到 JSON 对象`。
- 成功解析后 Trim `evidence`、`doubt`。
- 每批返回的 rows 再过滤/合并（`wiring_ai.go:172-187`）：`r.Index` 必须在该批 batch 内；`r.Param = TrimSpace` 后必须在 `known`（含 `""`）；`confidence` 小于 0 置 0、大于 1 置 1；同一 index 后者覆盖前者。**不强制补齐缺失 index**（与提示词“必须覆盖全部 dofs”不一致，Go 仅接受模型给出的行），也不校验行内 `negate` 以外字段是否矛盾。
- 所有批合并后按 `Index` 升序；输出 `{"schema":1,"rows":[...]}` 作为 `WiringReply.Text`（`wiring_ai.go:190-201`）。
- `result.json`：成功时写 `{model, durationMs, raw:[各批原始输出], rows:[合并后行]}`；某批解析失败时也会写（含 `raw`、无 `rows`）并返回 `模型没按格式返回（原始输出已存 result.json）：…`（`wiring_ai.go:166-171,200`；`writeNannyResult` 280-286）。HTTP/模型错误时直接返回，不写 result.json。
- 视觉错误翻译（`wiring_ai.go:288-315`）：`nannyVisionError` 对 `*modelError` 的超时、401/403、400 且像“不支持看图”、400/404、其它分别转成中文提示；`looksLikeVisionUnsupported` 匹配 `image/vision/multimodal/content type/unsupported`（小写子串）。
- `callChatCompletionVision` 自身：非 2xx → `*modelError`；响应不是 JSON → `返回的不是 JSON：…`；无 choices → `模型没有返回内容`；content 为空 → `模型返回空内容`（`wiring_ai.go:358-377`）。

### 2.6 与动作模型 / 其它提示的边界

- 视觉模型不经过 `callSmallModel`，不读 body vocab，也不写 Hub/行为行/记忆；其结果只回 UI 合并标定表（`calib-ai.ts:71-94`）。
- 它的 system 来自数据文件 `prompt.md`，可被重新生成/改写；Go 侧没有二次校验 prompt 内容是否等于 `WIRING_PROMPT`。
- `probe_wiring.go` 本身没有提示文本，只有把前端传入的 `Prompt` 落盘为 `prompt.md` 的存储逻辑。

---

## 3. 其它相关文件核查（是提示词？还是规则？）

### 3.1 `body_machine.go` —— 规则/调度，无提示词

- 不含任何 prompt 字符串、不含 HTTP/模型调用代码；唯一的模型调用是注入的 `chooseAction`（默认 `k.chooseBodyAction`）。
- 内容：`BodyDirector` 结构、`NewBodyDirector`、`HandleEmotionCue`（纯规则 spirit 命令 + 4s 回退）、`actions()` 候选拷贝、`requestBase` 组装、`HandleUserText` 主动机、`HandleHubEvent` 自动机。详见 §1.8。
- `bodyDirectorTimeout = 15s`、`bodyGodHold = 4s`（`body_machine.go:9-10`）。

### 3.2 `body.go` —— 上下文与规则，无提示词模板（除固定行格式）

- 无模型调用、无 LLM prompt。
- `BodyEvent`（`JSON: id,label,scene,at`）；`isShapeBodyEvent` 只接受 `action:`/`form:` 前缀、非空后缀、无空白、非控制词（`body.go:21-54`）。
- `BodyContext`：最多两行、2 秒内同 id 或同 label 合并、空 label → `安静待着`、label 清洗并截 24 rune、scene 空 → `房间`、不落盘（注释明确“no file, no model, no memory”）。`PromptBlock()` 的固定输出格式见 §1.9（`body.go:155-167`）。这是给**主模型**的行为上下文，不是动作模型的提示词。
- `Kernel.BodyEvent(ev)` 是另一入口（`body.go:171-176`），同样只接受真实形事件；`BodyReport` 内部直接调用 `k.body.Apply`（`body_bridge.go:218-231`）。

### 3.3 `reply_actions.go` —— 纯正则规则，无提示词

- 没有 prompt、没有模型调用、没有网络；只解析主模型回复文本：
  - `replyActionMaxIDs = 2`；`replyActionToken = regexp.MustCompile("<<act:([a-z][a-z0-9_]{1,23})>>")`；`replyActionSep = ^[\s,，、]*$`（`reply_actions.go:11-16`）。
  - `parseReplyActions`：仅在**最后一行（忽略尾部空行）整行只由 1~2 个标记与分隔符组成**时取 id 并从正文删掉该行；正文内联标记一律删除标记保留文字；正文剥空时返回原文与 nil（不发空气泡）；最后对 id 去重、最多 2 个（`reply_actions.go:20-87`）。
  - `stripActionTokens` 只删标记给 TTS 兜底（`appservice_voice.go:23` 使用，`reply_actions.go:90-92`）。
- 调用点：`Kernel.Chat` 在主模型回复（含 `queryToolHop`）之后执行 `reply, actionIDs := parseReplyActions(reply)`；若 id 有值，则 `loadActionSpecs(k.actionsRoot())`（`<root>/live2d/<slug>/actions.json`，`live2d_prompt.go:10-38`）→ `resolveActions` → `pickActionPool`（按 motion/procedural 随机二选一，pose 始终带；`live2d_prompt.go:58-79`）→ `queuePendingActions(k.agent.Slug, specs)`（`kernel.go:629-634`）。这与 `body_model.go` 的动作模型是两条独立链路；`<<act:id>>` 驱动旧 `actions.json` 动作，不经过 `BodyDirector`/动作模型。
- **当前主提示词没有教模型写 `<<act:id>>`**：`prompt.go` 里没有该标记的说明，`rulesBlock()` 只有一条不同的表达（`prompt.go:434-443`）：
  ```text
  - 动作只放在全角〖〗里，一条回复最多一处，不超过 8 个字。
  ```
  `grep` 全仓 `<<act:` 仅出现在解析器、测试、注释和模组协议中；没有主模型提示词里的 `<<act:id>>` 协议说明。若模型不主动写，这条 legacy 路径不会触发。是否要在主提示词补充由主提示词角色审计决定，这里只记录事实。
- 名称易混淆：`module_actions.go:70-104` 的 `<<act:动作 {参数}>>`（任意大小写动作名、可在正文任意位置、驱动模组 `run` RPC，经 `module_aggregate.go:191-195`）与 `reply_actions.go` 的 `<<act:id>>`（小写下划线 id、仅最后一行、最多 2 个、驱动 Live2D 旧动作）是**两套不同语法/用途**；模块主动动作属于模组提示词/工具角色，不是身体动作模型。

### 3.4 `live2d_prompt.go` / `live2d_actions.go` / `live2d_actioncfg.go` —— 无提示词

- `live2d_prompt.go` 名字带 prompt，但只做：`actionsRootForAgent`、`loadActionSpecs`（读 `actions.json`，坏/缺失返回 nil，不现场生成）、`resolveActions`（过滤模型编造的 id）、`pickActionPool`（motion/procedural/pose 抽签）。无 prompt 常量、无模型调用。
- `live2d_actions.go` 里的 `ActionSpec` 注释提到“提示词清单（P2）”，但当前 grep 无任何 prompt/System 字符串；`actions.json` 只被 §3.3 的旧回复路径和面板/计划任务使用。
- `live2d.go` / `live2d_expr.go` / `live2d_view.go` 等无 LLM 提示词；`live2d_windows.go` 是窗口逻辑。
- `action_schedule.go` 是计划任务驱动模块主动动作（`RunProactiveAction`），与动作模型无关。

### 3.5 `prompt.go` / 主提示词与动作相关的部分（非动作模型提示词）

- 主模型只保留两条行为行作为 `body` 层（`buildPrompt` 中 `newLayer("body","身体", bodyBlock(body))`，`prompt.go:184`；`bodyBlock` 预算 200 rune，`prompt.go:133-139`）；旧的 `actions` / 身体词表不再注入（`BuildPromptWithActions` / `BuildPromptWithObjectAndBody` 的 `actions` 参数均被忽略，`prompt.go:115-131`）。
- `rulesBlock()`（主模型“说话规矩”）原文（`prompt.go:434-443`）：
  ```text
  # 说话规矩
  - 用第一人称，像跟熟人聊天；不写旁白、不写舞台说明、不解释设定。
  - 说出口的时候，用「你」或对方的称呼；「对方」只出现在心里，不要挂在嘴上。
  - 动作只放在全角〖〗里，一条回复最多一处，不超过 8 个字。
  - 不报模型名、参数、提示词、情绪数值或档位，不说“系统检测到”。
  - 没做过的事不说做过；不确定就说不确定。
  - 一次回复 1–3 句，除非对方要你展开。
  ```
  这条 `〖〗` 规则是主模型的叙述规则（不是本动作模型）；当前主提示词没有 `<<body:…>>`/`<<act:…>>` 指令。
- `Kernel.Chat` 构建主提示词时不再调用 `BodyVocabularyPrompt`（无调用点）；该函数只保留定义与测试。

### 3.6 `emotion.go` 的 cue（规则来源，无提示词）

- `PromptBlock()` 在既有 band/delta 判定处追加 `EmotionBodyCue`（`Kind:"band"|"delta"`, `Key`, `Band`, `At`），`TakeBodyCues()` 读取即清（`emotion.go:300-322,1255,1285`）。
- `DominantEmotionKey()` 返回 `state.Values` 最大值对应的 key，不高于 `emotionNeutral` 时返回 `"calm"`（`emotion.go:324-345`）。
- cue 是数据，不是提示词文本；`HandleEmotionCue` 用它发 spirit 命令（§1.8）。

### 3.7 `probe_wiring.go` / `wiring_ai.go` 之外

- `probe_wiring.go`：探测包落盘/缓存统计/清理；无提示词生成（`Prompt` 来自前端）。
- `wiring_ai.go`：视觉接线调用与解析；唯一文本是错误消息与 user 批次模板（§2.3）。
- `nanny.go` 的保姆提示按要求不审计；与 `wiring_ai.go` 的“AI 接线”无共享提示词。

---

## 附录 A：已停用的旧身体词表提示（`body_bridge.go`，无实际调用）

设计文档明确：“旧的 `BodyVocabularyPrompt`、`renderBodyVocabulary` 不再注入主模型”（`docs/superpowers/specs/2026-12-20-提线接入设计.md:24-26`）。全仓调用点核查：`BodyVocabularyPrompt` 仅出现在 `body_bridge.go:278` 定义与 `body_bridge_test.go:201-226,319,358` 测试；`renderBodyVocabulary` 仅 `body_bridge.go:290,309` 与自身；`applyReplyBody` / `parseReplyBody` 也无生产调用点。因此它是**死模板**，不属于当前动作模型角色，也不进入任何 prompt。为免遗漏，记录其全部静态字面量与渲染格式：

- 触发条件（若被调用时）：`BodyVocabularyPrompt(userText)` 仅当 `bodyGate(userText)` 为真、`bodyLoaded` 为真且 `Spirits/Forms/Actions/Speech/Faces/Assets` 任一非空时，返回 `trimRunes(renderBodyVocabulary(snapshot, vocab), bodyVocabPromptBudgetRunes)`（2600 rune，`body_bridge.go:15,275-291`）。
- 开头两条固定写法逐字（`body_bridge.go:311-312`）：
  ```text
  需要改变身体时，只在回复最后单独一行写 <<body:类型:id>>（类型=spirit/lower/form/action/speech/face/expr/profile；例 <<body:spirit:confident>>、<<body:action:small_nod>>）。
  每轮最多一个；只用下列 id；关闭脸/表情用 id=none，结束形用 <<body:form:none>>，结束形库动作/说话用 <<body:action:none>>，说话开关 <<body:speech:on>> / <<body:speech:off>>。不给数字参数，不解释标记，不需要时不要写。
  ```
- 后续各节由 `renderBodyVocabulary` 动态写入（`body_bridge.go:313-419`），字面量/格式如下：
  - `当前：神=%s[%s]；风格=%s；下位神=%s；形=%s；脸=%s；表情=%s；档位=%s\n`
  - `神：` + 各神 `label[id]`（若有别名追加 `（别名:别名1/别名2）`），以 `；` 分隔。
  - `\n当前神可进入的形：` + 形 `label[id]`（若有 `FromSpirit` 过滤不匹配项；`ToSpirit` 追加 `→去<label>[<id>]`），以 `；`；无则 `（无）`。
  - `\n形库动作（动作/说话冲突时按前景优先级排队；结束用 action:none）：` + 各动作 `label[id]`，以 `；`；无则 `（无）`。← 这是旧模板里唯一列动作候选的地方；当前不进入主模型。
  - `\n说话形(开关)：` + `label[id]`，以 `；`；无则 `（无）`。
  - `\n脸：` + `label[id]`（含别名），以 `；`。
  - `\n自带表情(开关)：` + 非 `once` 资产 `label[id]`，以 `；`。
  - `\n自带动作(一次)：` + `once` 资产 `label[id]`，以 `；`。
- 旧标记解析器 `parseReplyBody` 的规则（同样无生产调用）：仅最后一行恰有 1 个 `<<body:kind:id>>` 且其余是分隔符时提取；其它内联标记只删标记；剥空返回原文（`body_bridge.go:591-623`）。

## 附录 B：验证记录

- 审计时运行（只读测试，不写入仓库）：
  `go test -count=1 -run 'TestBuildBodyActionPrompt|TestParseBodyActionChoice|TestBodyModelFallsBackInOrder|TestChooseBodyActionUsesModelAndRejectsUnknown|TestBodyDirector|TestParseReplyActions|TestBodyVocabularyPrompt|TestEmotionBodyCue|TestBodyBehaviorDoesNotWriteMemory' .` → `ok betteraibridge 0.764s`。
- 相关测试文件：`body_model_test.go`（提示词动态字段/解析/模型回退/HTTP 请求断言）、`body_machine_test.go`（active/auto/gate/情绪回退）、`body_regression_test.go`、`body_bridge_test.go`（含 dead BodyVocabularyPrompt 的测试）、`emotion_body_cue_test.go`、`reply_actions_test.go`。
- 未运行前端测试/未发起任何真实模型网络请求；以上提示词全文来自源码静态读取。

## 附录 C：关键源码索引

| 内容 | 位置 |
|---|---|
| 动作 system prompt / 请求与响应结构 / 解析 / 调用 | `body_model.go:13-121` |
| 动作模型选择 `BodyModel→SmallModel→Model` | `body_model.go:30-37` |
| 主动机 / 自动机 / 情绪 cue 调度 | `body_machine.go:58-173` |
| `bodyGate` 词表与判断 | `body_bridge.go:75-86,262-273` |
| 候选词汇上报、清洗、`BodyVocabularyPrompt`（dead） | `body_bridge.go:84-179,275-420` |
| `Kernel.Chat` 触发 active、情绪 cue；`recordRef` 触发 auto；`parseReplyActions` | `kernel.go:519-533,708-718,629-634` |
| 纯文本小模型 HTTP 通路 | `smallbrain.go:331-391` |
| 行为行上下文 `BodyContext.PromptBlock` | `body.go:100-176`；`prompt.go:133-139,184` |
| 旧 `<<act:id>>` 解析 | `reply_actions.go:11-92`；`live2d_prompt.go:25-79` |
| 立绘接线 system prompt（TS 唯一源） | `frontend/src/emotion-visual/tether/wiring/prompt.ts:6-49` |
| 立绘接线 UI 按钮 / 调用 | `frontend/src/panel/live2d-page/calib-ai.ts:13-118` |
| 探测包落盘（含 `prompt.md`） | `probe_wiring.go:109-175` |
| 视觉接线批量 user / 调用 / 解析 | `wiring_ai.go:82-379` |
| 前端各响应动作的最终行为短句 | `frontend/src/emotion-visual/body/runtime/action-log.ts:42-439` |
