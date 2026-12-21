# 04 · 保姆模型提示词（当前实现）

> **后续归类说明（2026-12-21）：** 按用户正式四类模型规范，保姆模型包含创建向导与立绘 AI 接线等分支。本卷是创建向导分支的原文；接线分支的 `WIRING_PROMPT` 与批次模板在 [03-action.md](03-action.md) §2 的按来源归档里，不属动作模型。`/wake up bab_nanny` 只开事实窗，当前没有模型提示词。权威归类见 [00-按四类模型重审.md](00-按四类模型重审.md)。

- 审计基线：`2924c23`（2026-12-21 16:45:44 +0800），`VERSION` = `0.7.0`。
- 审计对象：`E:\MyProgram\BetterAIbridge-GO版\BetterAIBridge` 当前源码。
- 范围：创建向导里被称为「保姆」的模型调用（含设置页触发的「重新生成情绪底色」），以及仓库内名称含 `nanny` /「保姆」的相关调用面。
- 说明：本文是只读源码审计产物；未改源码。行号均以本基线为准。历史方案 `docs/change-plan.md` 里的旧提示词名（如 `nannyVoiceSystem`、`nannySectionsSystem`、`{{VOICE}}`、旧五节 300–900 字）**不是当前实现**，不应收入当前清单。

## 0. 结论先行

1. **当前创建向导的「保姆」不是一条总 system prompt**，而是 **5 个 `callChatCompletion` 调用点、5 类请求、8 条完整消息模板**：3 条 `system`（`TestNanny`、`SuggestTitles`、`AnalyzeCustomStyle`）和 5 条 `user`（`TestNanny`、`compileVoice`、`compileSections`、`SuggestTitles`、`AnalyzeCustomStyle`）。其中 `compileVoice`、`compileSections` 的 `system` 传空串，实际不发 system 消息。
   - 「人格编译」的真实入口是 `CompilePersona`，它本身不直接调模型；它依次调用 `compileVoice` 和 `compileSections`，后者可能因人称问题再调用一次。
   - 「自定义风格编译」的真实函数是 `AnalyzeCustomStyle`；`RegenerateCustomStyle` 是复用同一提示词的再生成包装器。
2. **全部 P1–P5 都没有传 `temperature`（也没有 `max_tokens`、`response_format`、JSON mode、tools、thinking）**。请求体只有 `model`、`messages`、`stream:false`。温度由上游接口默认值决定，源码中没有任何温度数字。
3. **当前「保姆本体」独立窗口本身没有模型回合，因此不存在它的对话 system/user 提示词。** 它只展示由代码生成的提醒事实；`/wake up bab_nanny` 只负责开窗，不把文本送给模型。未来要接的「模型回合」只写在文档的待办里，当前源码没有实现，不能补写。
4. **`wiring_ai.go` 不是创建向导保姆。** 它是 Live2D 立绘标定里的「AI 补全（保姆）/ 提线参数接线」：走独立的 `callChatCompletionVision`，读取探测包里的 `prompt.md` 作为 system，发送对照图并写 `result.json`。这是另一条 AI 功能，本清单只记录边界，不把它的提示词混入保姆提示词全文。

## 1. 调用面总表

| ID | 真实函数（调用点） | 由谁触发 | 消息形态 | 输出/去向 |
|---|---|---|---|---|
| P1 | `AppService.TestNanny` → `callChatCompletion`（`nanny.go:68-70`） | 创建向导第 1 步「先验证一下」或「下一步」 | system + user | 只返回 `error`；通过后 toast，不落盘 |
| P2 | `AppService.compileVoice` → `callChatCompletion`（`nanny.go:276-277`） | `CompilePersona` 第 1 段（向导第 5 步「让保姆整理 / 让其重新整理」） | 仅 user | 作为中间 `voice` 传给 P3，不直接保存、不进 persona |
| P3 | `AppService.compileSections` → `callChatCompletion`（`nanny.go:305-306`） | `CompilePersona` 第 2 段；人称不合格时同函数再调一次 | 仅 user | 拼装后返回人格文本；向导预览，确认创建时写入 `persona.md` |
| P4 | `AppService.SuggestTitles` → `callChatCompletion`（`nanny.go:445-446`） | 创建向导第 4 步「让保姆想」 | system + user | 返回最多 4 个称呼；显示为候选，点击填入输入框，不单独落盘 |
| P5 | `AppService.AnalyzeCustomStyle` → `callChatCompletion`（`nanny.go:573`） | 向导「自定义」风格生成时、向导「重新生成」、设置页情绪底色「生成 / 重新生成」→ `RegenerateCustomStyle` | system + user | 校验后的 `CustomStyleProfile`；由提交创建或 `RegenerateCustomStyle` 写入 `profile.json` |

编排器与包装器：

- `CompilePersona`（`nanny.go:141-190`）：先 `validateDraft` → `compileVoice` → `compileSections` → `assemblePersona`；人称检查不通过时重试一次 `compileSections` 并追加提示。
- `RegenerateCustomStyle`（`nanny.go:649-669`）：读取已保存的模型配置和 Agent，组装 `CreateDraft` 后调用 `AnalyzeCustomStyle`，成功后立刻写回 `profile.json`。它没有独立提示词。

## 2. 公共请求形态（P1–P5）

### 2.1 使用哪套模型配置

- 创建向导的 P1–P5 使用 `CreateDraft` 里的模型设置，经 `nannyConfig`（`nanny.go:43-57`）整理：`APIKey` 去首尾空白；空 Base URL 默认 `https://api.deepseek.com/v1`；空模型默认 `deepseek-chat`。`TestNanny` 用传入的 `apiKey/baseURL/model` 构造临时草稿；其余用请求里的 `CreateDraft`。**没有单独的保姆模型配置。**
- `APIKey` 为空时 `nannyConfig` 报 `先填 API Key`；`AnalyzeCustomStyle` 在更早处单独报 `未加载模型，无法生成！`（`nanny.go:528-530`）。
- 例外：`RegenerateCustomStyle` 从智能体目录读 `entity/config/llm.json`，经 `readKernelConfig`（`kernel.go:211-242`）读入并允许环境变量 `BAB_API_KEY`、`BAB_BASE_URL`、`BAB_MODEL` 覆盖；若 Base URL / Model 仍为空，则分别补 `https://api.openai.com/v1` / `gpt-4o-mini`（这是通用读配置默认值，不是保姆专用默认值）。
- 创建成功后，同一个草稿 Key/Base/Model 也会写入新智能体的 `llm.json`；`TestNanny` 阶段不落盘 Key。

### 2.2 实际 HTTP 请求（`kernel.go:1054-1118`）

```json
{
  "model": "<cfg.Model>",
  "messages": [ /* system（如有） + user */ ],
  "stream": false
}
```

- 只有上述三个顶层字段。**`temperature` 未发送**；同样没有 `top_p`、`max_tokens`、`response_format`、`json_schema`、`tools`、`thinking`、`n`、`stop` 等字段。所有提示词的 JSON 约束都是文本指令，**不是机器强制的 JSON Schema / JSON mode**。
- 系统消息只在 `strings.TrimSpace(system) != ""` 时加入；`ChatMessage.At` 等本地字段不会发送，只发送 `role` 和 `content`。每次请求都是单轮、无历史、无 assistant 消息、无工具结果。
- 地址：`strings.TrimRight(cfg.BaseURL, "/")` 后追加 `/chat/completions`；若原本已以 `/chat/completions` 结尾则不重复追加。鉴权 `Authorization: Bearer <cfg.APIKey>`，`Content-Type: application/json`。
- 结果处理：只取 `choices[0].message.content`；HTTP 非 2xx 或空回复会报错。返回前 `strings.TrimSpace`。
- 传输超时：`http.Client.Timeout = 60s`（`kernel.go:1085`）；各调用另有 context 截止时间。**实际单次调用还受 HTTP 客户端 60s 上限约束**；无传输层自动重试。只有人格 P3 有一条业务重试（见 P3）。

| 调用 | 外层 context 截止时间 | 备注 |
|---|---:|---|
| P1 `TestNanny` | 20s | 先于 60s 客户端上限 |
| P2 `compileVoice` | 120s | 客户端 60s 仍会先结束 |
| P3 `compileSections` | 120s | 重试也各自新建 120s context |
| P4 `SuggestTitles` | 45s | |
| P5 `AnalyzeCustomStyle` | 60s | 与客户端上限相同 |

## 3. 提示词全文与渲染

### P1 · `TestNanny`（连通性测试）

- **调用点**：`nanny.go:59-78`（`callChatCompletion` 在 68–70 行）。
- **触发**：创建向导弹窗第 1 步（`frontend/src/selector/create.ts`，step `0`）点「先验证一下」（`w-test`）或「下一步」（`w-next`）。前端 `testKey` 先要求昵称和 API Key；后端 `TestNanny` 自身只检查 API Key。见 `create.ts:299-318, 437-438`。
- **消息顺序**：1 条 system + 1 条 user。

**system（原文）**

```text
你是连通性测试。只回复两个字：可以。
```

**user（原文）**

```text
ping
```

- **动态输入**：无。
- **约束与后验**：提示词要求只回复「可以」；代码只检查 `strings.TrimSpace(reply) != ""`，不校验是否等于「可以」，也没有 JSON 约束。
- **输出/去向**：成功返回 `nil`，前端 toast「Key 验证通过，可以继续。」；`advance=true` 时进入下一步，否则留在本步。失败返回错误并显示。不写任何文件，也不保存 Key。空/纯空白 content 会先在 `callChatCompletion` 报 `模型返回了空回复`；`TestNanny` 自己还留有一个 `模型没有返回内容` 分支（通常被上游空回复检查挡住）；缺 Key 报 `先填 API Key`。

### P2 · `compileVoice`（人格第 1 段：说话方式）

- **调用点**：`nanny.go:272-290`，由 `CompilePersona` 在 `nanny.go:152` 调用；模板 `nannyVoiceUser` 在 `nanny.go:105-107`。
- **触发**：创建向导第 5 步（step `4`，「您想让 TA 是什么脾气？」）点「让保姆整理」/「让其重新整理」，前端 `generate()` 调用 `CompilePersona`（`create.ts:361-386`）。`CompilePersona` 先 `nannyConfig`，再 `validateDraft`（要求名字、用户昵称、风格非空；自定义风格正文至少 30 个 rune），通过后才发这一段。
- **消息顺序**：system 传 `""`，**不发送 system 消息**；只有 1 条 user。
- **user 模板（源常量原文，含一个 `%s`）**

```text
生成一份特征为「%s」的「说话方式」，以第一人称「我」的视角，不是让你说，是让你解释「我」怎么说话，40~60 字。

只输出一节，标题固定为「# 说话方式」，下面是正文。不要示例台词，不要写故事，不要写性格，不要写别的节。
```

- **动态渲染**：`fmt.Sprintf(nannyVoiceUser, personaFeature(req))`。唯一的 `%s` 由 `personaFeature`（`nanny.go:222-236`）生成：

| 条件（均先 `strings.TrimSpace`） | `%s` 的值 |
|---|---|
| `Race` 与 `Identity` 都非空 | `Race + "·" + Identity` |
| 仅 `Identity` 非空 | `Identity` |
| 仅 `Race` 非空 | `Race` |
| 两者都空 | `普通智能体` |

  这一段**只看到种族和身份**；不包含名字、性格、性别、关系、年龄、用户昵称、风格选择或自定义性格。
- **约束与后验**：纯文本，无 JSON。回复经 `cleanMarkdownReply` 去首尾空白、去开头 ```` ```markdown ````/```` ``` ```` 和结尾 ```` ``` ````；清洗后为空报 `personaError{Stage:"voice", Code:genCodeEmpty}`。`CompilePersona` 若发现清洗后的 `voice` 少于 20 个 rune，会丢弃它，改为在 P3 使用固定兜底句（见 P3），不单独报错。
- **输出去向**：返回的 `voice` 只作为局部变量传给 P3；**不会写入 `persona.md`，不会存盘，也不会原样展示**。它只通过 P3 的 `说话方式：` 输入影响最终措辞。`CompilePersona` 注释也明确说第 1 段「discarded on purpose」。

### P3 · `compileSections`（人格第 2 段：四节正文）

- **调用点**：`nanny.go:292-319`，由 `CompilePersona` 在 `nanny.go:161` 首次调用；人称重试在 `nanny.go:182` 再调用一次。模板 `nannySectionsUser` 在 `nanny.go:109-135`。
- **触发**：同 P2，均由 `CompilePersona` 触发。P2 正常返回（≥20 rune）或变薄回退后都会进入；P2 失败则在 P2 中止，不进入这里。
- **消息顺序**：system 传 `""`，**不发送 system 消息**；只有 1 条 user。
- **user 模板（源常量原文；含两个 `%s`，第一个是说话方式，第二个是材料）**

```text
说话方式：
%s

请根据已给信息和自己的「说话方式」，不照抄，以「我」的个人视角，不是对谁说话，生成以下内容：

#我是谁"60-80字"
#我的性格"90-120字"
#我和对方的关系"30-50字"
#我的资料"0-40字""没有不写"

字数硬上线 350 字；写不满就短，不许为凑字编造。

写法：
- 全篇第一人称「我」；叙述一律用我，自称只在口语里自然出现。
- 材料没给的年龄、年限、身世、家人、地名、工作经历，一律不写。
- 假设性的场景（有人还价、车坏在半路）不算编造。
- 标题固定写「我和对方的关系」，不要写成「我和您的关系」「我和你的关系」。
- 叙述里指人只用「我」和「对方」；不要出现「你」「您」「用户」，也不要用「她」「他」指自己或对方；材料里的称呼只能放在引号里，比如「您」。
- 「对方」就是正在和我说话的人，没有第二个人。
- 关系与称呼冲突时，以关系为准，一句话带过，不解释来历。
- 正文不得出现第 1 段连续 8 个字。
- 性格写遇到事怎么做，不写「我是…的人」这种结论。
- 种族与身份全文最多一处外貌或习性。
- 关系为空时整节省略；资料为「无」时整节省略，不留标题。
- 直接输出四节正文；不要前言、不要字数标注、不要解释。

%s
```

#### 第一个 `%s`：`voice` 的替换规则

`compileSections` 先把 `strings.TrimSpace(voice) == ""` 视为没有声音，此时用下面的固定句替换；否则用 P2 清洗后的原文：

```text
（没有单独的说话方式；按材料里的性格自然说话。）
```

注意：模板首行是「说话方式：」；若 voice 为空，模型实际看到的是「说话方式：\n（没有单独的说话方式；按材料里的性格自然说话。）」。

#### 第二个 `%s`：`materials` 的渲染（`personaMaterials`, `nanny.go:238-270`）

`personaMaterials(req)` 先固定写入 `材料：\n`，然后按序生成下列行。所有取值先 `strings.TrimSpace`；除注明「固定」外，值非空才整行写入；每行末尾都带一个 `\n`：

| 顺序 | 实际输出的行 | 条件 |
|---|---|---|
| 1 | `材料：` | 固定 |
| 2 | `名字：<trim(req.Name)>` | 必出（`CompilePersona` 已通过 `validateDraft`，要求 Name 非空） |
| 3 | `自称：<trim(req.SelfName)>` | SelfName 非空 |
| 4 | `种族：<trim(req.Race)>` | Race 非空 |
| 5 | `身份：<trim(req.Identity)>` | Identity 非空 |
| 6 | `性别：<trim(req.Gender)>` | Gender 非空 |
| 7 | `我的性格：<trim(req.Personality)>` | `req.Personality` 非空 |
| 8 | `我的资料：<资料串>` | **总是输出这一行**，见下 |
| 9 | `对方叫：<trim(req.UserNickname)>` | 必出（`validateDraft` 要求非空） |
| 10 | `对方是我的：<trim(req.Relation)>` | Relation 非空 |
| 11 | `我叫对方：<trim(req.UserTitle)>` | UserTitle 非空 |
| 12 | `我对待除对方外的人：礼貌、保持距离。` | 固定（末尾 `\n`） |

第 8 行「我的资料」由年龄、身高、体重、喜好四项组成：按 `年龄`、`身高`、`体重`、`喜好` 的顺序，只取**非空**项，每项写成「标签 + 值」（标签与值之间没有冒号或空格），多项用中文逗号 `，` 连接。例如三项非空时是 `我的资料：年龄18，身高170cm，喜好猫\n`。四项全空时固定写 `我的资料：无\n`。

因此典型的完整材料（全字段有值时）是：

```text
材料：
名字：Nova
自称：我
种族：正常人类
身份：咖啡店店员
性别：女
我的性格：温柔共情
我的资料：年龄18，身高170cm，体重55kg，喜好猫
对方叫：阿辰
对方是我的：搭档
我叫对方：阿辰
我对待除对方外的人：礼貌、保持距离。
```

**当前接线实况（重要）**：`CreateDraft.Supplement` 在上述渲染器和任何保姆提示词里都没有被使用；`Style` / `CustomStyle` 也不参与 `CompilePersona` 的这两段。并且当前创建向导的 `draft.personality` 从初始化到 `generate()` 始终没有赋值（`create.ts:23-32`、`361-386`），`collectStyle()` 只写 `style/customStyle/voice`（`create.ts:268-273`）。所以走正常向导时：第 7 行「我的性格」不会出现；第 3 步填的「补充资料」不会进入保姆；第 5 步选择的「底子 / 自定义性格」也不会进入人格编译提示词。它们只是在提交时由 `CreateAgentFromDraft` 写入 Agent 字段；自定义性格另走 P5 生成情绪底色。调用方若显式给 `CreateDraft.Personality`，第 7 行才会出现（测试有覆盖）。

#### P3 的一次人称重试与追加提示

1. 首次 P3 返回后 `assemblePersona(sections)` 拼装。若拼装失败，`CompilePersona` 报 `assemble` 阶段错误并结束，不重试。
2. 拼装成功后，`personaIssues(out)`（`personapronoun.go:12-21`）先去掉成对引号包裹的片段（`「」`、`“”`、`‘’`、ASCII `"`），再按固定顺序 `你`、`您`、`用户`、`她`、`他` 用 `strings.Contains` 检查裸出现；`对方` 不算问题。只要非空，就调用一次 `compileSections(cfg, materials, voice, personaRetryHint(issues))`。
3. 提示词不是换模板：仍用上面的 `nannySectionsUser`，只是第二个 `%s` 传入 `materials + hint`（`nanny.go:301-304`），即提示追加在材料之后，位于整条 user 的末尾。`personaRetryHint`（`personapronoun.go:56-59`）原文如下（**围栏内开头是两个真实换行，末尾没有换行**；`<issues>` 表示 `issues` 以 `」「` 连接）：

```text


上一版把对方写成了「<issues>」。请重写：叙述里只用「我」和「对方」指人；不要出现「你」「您」「用户」，也不要用「她」「他」指自己或对方；材料里的称呼只能放在引号里。
```

   例如 issues 为 `["你","她"]` 时，`<issues>` 是 `你」「她`，即原文片段为 `上一版把对方写成了「你」「她」。`。`materials` 本身已以 `\n` 结尾，所以实际拼接处共有 3 个连续换行。
4. 重试只接受同时满足「请求成功」「`assemblePersona(retry)` 成功」「`personaIssues(fixed)` 为空」的结果，替换首次 `out`。若重试报错、仍缺节、或仍有人称问题，**保留首次 `out` 并照常返回成功**；不会抛错，也不会再试第三次。重试失败不覆盖、不另记提示词日志。

#### 人格后验与拼装规则（`assemblePersona`, `nanny.go:326-398`）

这不是 JSON，没有 schema；是 Markdown 文本的容错解析。提示词里的字数/标题要求不是全部被机器强制：

- 先 `cleanMarkdownReply`；全局去掉 `**`；把 `我和您的关系`、`我和你的关系`、`我和TA的关系`、`我和ta的关系` 一律替换成 `我和对方的关系`。
- 前缀标题识别：`(?m)^[ \t]*#{1,4}[ \t]*(我是谁|我的性格|我和对方的关系|我的资料)`。所以 1–4 个 `#`、有无空格、带不带 `**` 都可能被接受。若一条带 `#` 的标题都没找到，再退回识别行首的 `我是谁/我的性格/我和对方的关系/我的资料` 加可选全/半角冒号。仍找不到则失败。
- 按出现顺序取各节；每个标题只保留第一次出现的非空正文；正文两端去掉 `*_`、空白。若正文以最多 12 字符的圆/方括号配额开头（如 `（60-80字）`），去掉该前缀。空正文不采用。
- **硬性必需**：`我是谁` 与 `我的性格` 必须存在且非空；否则返回失败，`CompilePersona` 报 `assemble` 阶段 `genCodeStructure`（`四节没拼起来：缺「我是谁」或「我的性格」。可以再试一次。`）。`我和对方的关系`、`我的资料` 不是必需。
- 输出时按首次发现顺序重写为规范标题：`# <标题>\n<正文>\n\n`，再 `TrimSpace`、统一 `\r\n` → `\n`。`我的资料` 的正文若为空、`无` 或 `没有`，整节省略（其他可选节的空正文已在收集时跳过）。
- 总长度：超过 350 个 rune 时，先截前 350 个 rune；在截断结果中从后往前找最后一个 `。` 或 `\n`，若位置 `> 80` 则截到该标点/换行之后；否则保留前 350。最终不足 40 个 rune 则失败（`personaError`，assemble 阶段 `genCodeStructure`；注意代码此处计的是含标题的总长度）。成功时返回 `out + "\n"`。
- 结果不强制达到提示词里 60–80 / 90–120 / 30–50 / 0–40 的单节配额，也不强制四节齐全、不强制 `我的资料` 出现；只执行上面的必需节、非空、40–350 rune、截断等规则。关系为空是否省略关系节，完全依赖模型遵守提示词；代码只把它作为提示词要求。
- 拼装失败的错误里带 `Snippet`（首次回传截前 800 rune）；`CompilePersona` 在 draft/voice/sections/assemble 失败时经 `logPersonaErr` 尝试在 `<数据根>/logs/persona_gen/` 写失败记录（保留最近 10 条；不含 API Key，只保留 Base URL 的 host，`personaerr.go:159-193`）。成功不写该日志。

#### P3 的输出去向

- `CompilePersona` 返回最终人格字符串（以 `\n` 结尾）；它本身不写盘。
- 前端把返回值放进第 5 步的可编辑 `<textarea id="w-persona">`（`create.ts:198-203`），用户可继续改；`generate()` 的返回值也会触发自定义风格 P5。
- 只有点「完成」并确认后，`CreateAgentFromDraft` 才校验并提交。提交时取 textarea 的 `trim()` 后内容，到 `Store.CreateWithProfile`（`store.go:344-429`）写 `<数据根>/agents/<slug>/entity/persona/persona.md`（`strings.TrimSpace(persona)+"\n"`）。同时写该智能体的 `llm.json` 等；不单独保存 voice。
- 自定义风格下，若 P5 失败，人物文本仍保留，只是阻止「完成」并提示情绪底色没生成。

### P4 · `SuggestTitles`（称呼建议）

- **调用点**：`nanny.go:423-468`（`callChatCompletion` 在 445–446 行）。
- **触发**：创建向导第 4 步（step `3`，「TA 该怎么称呼您？」）点「让保姆想」（`w-think`）→ `think()`（`create.ts:349-359, 440`）。不是自动触发；必须先回第 1 步填过 Key，后端还要求名字非空（否则 `先填名字`）。
- **消息顺序**：1 条 system + 1 条 user。

**system（原文）**

```text
你是 BAB 的保姆程序。根据智能体和用户的关系、性格，给出 4 个简短、自然、适合日常称呼用户的称呼。只输出每行一个称呼，不要编号，不要解释，不要引号。
```

**user（不是单一常量，按以下顺序条件拼接；每个实际写入的行末尾都带 `\n`）**

为便于看全貌，按条件拼出的完整 user 形如下面模板；方括号行只表示「该字段非空时才整行发送」，**实际请求不会带方括号**，空值行整行省略：

```text
智能体名字：<trim(req.Name)>
[用户和智能体的关系：<trim(req.Relation)>]
[性格：<trim(req.Personality)>]
[用户昵称：<trim(req.UserNickname)>]
```

| 顺序 | 条件 | 实际拼接的完整行 |
|---|---|---|
| 1 | 必出 | `智能体名字：` + `strings.TrimSpace(req.Name)` + `\n` |
| 2 | `strings.TrimSpace(req.Relation) != ""` | `用户和智能体的关系：` + 该 trim 值 + `\n` |
| 3 | `strings.TrimSpace(req.Personality) != ""` | `性格：` + 该 trim 值 + `\n` |
| 4 | `strings.TrimSpace(req.UserNickname) != ""` | `用户昵称：` + 该 trim 值 + `\n` |

- 没有其他前后缀，全部拼完后没有额外空行。例：仅名字和昵称非空时，user 是 `智能体名字：Nova\n用户昵称：阿辰\n`（末尾一个换行）。
- **当前向导实况**：`draft.personality` 没有被前端赋值（见 P3），所以正常向导里第 3 行「性格」不会出现；并且此步在选风格之前。实际通常会发出的行是名字 + 关系（若有）+ 昵称（若有）。
- **约束与后验**：纯文本，无 JSON。`SuggestTitles` 对 reply 逐行处理：`TrimSpace` → `TrimLeft` 去掉行首任意 `-*0123456789.、) ` 字符 → 再 `Trim` 去掉首尾的 ASCII 单/双引号与 `“”`；然后跳过空行、超过 12 个 rune 的行、重复行（按处理后的整行去重），最多取 4 个。没有强制必须 4 个或语气/称呼质量；一个合格行都没有时报 `保姆没有想出可用的称呼`。
- **输出/去向**：后端返回 `[]string`（最多 4 条）。前端 `create.ts:354` 实际执行 `String(await AppService.SuggestTitles(draft)).split("\n").map((s) => s.trim()).filter(Boolean).slice(0,4)`；当前 TS 绑定声明返回 `string[]`（`frontend/bindings/betteraibridge/appservice.ts:1361-1365`），按 JS 语义 `String(array)` 会以逗号连接元素，再按换行拆，因此当返回多个候选时，前端会得到一个逗号串的 chip，而不是 4 个片（单候选时不受影响）。这是前端输出接线现象，不属于提示词文本。候选随后渲染成 `#w-chips` 里的 chip 按钮（`create.ts:158-160`）；点击某个 chip 只把该称呼写入 `#w-title` 输入框，不自动保存、不写文件。用户保留时随 `UserTitle` 在最终创建时写入 `agent.json`，不会单独存「候选称呼」。

### P5 · `AnalyzeCustomStyle`（自定义性格 → 情绪底子 JSON）

- **调用点**：`nanny.go:527-593`（`callChatCompletion` 在 573 行）。`RegenerateCustomStyle`（`nanny.go:649-669`）复用同一套提示词，没有第二份。
- **触发**：
  1. 向导第 5 步 `generate()`：先 `CompilePersona` 成功，若 `draft.style === "自定义"`，再调用 `AnalyzeCustomStyle(draft)`，把返回对象 `JSON.stringify` 存入 `draft.customProfile`（`create.ts:368-377`）。失败只设置 `styleProfile=null` 和「人物写好了，但情绪底子没生成：…」，人物仍保留，可再点「重新生成」。
  2. 向导第 5 步已有 `styleProfile` 时点「重新生成」（`w-style-regen`）直接再调 `AnalyzeCustomStyle(draft)`（`create.ts:182-198, 388-398, 447`）。
  3. 设置页「情绪底色」卡片对 `style === "自定义"` 的智能体显示；点「生成 / 重新生成」调用 `RegenerateCustomStyle(slug)`（`frontend/src/panel/settings/emotion.ts:19-49`），后者再调 `AnalyzeCustomStyle`。
  4. 后端 `AnalyzeCustomStyle` 本身没有 `req.Style == "自定义"` 的分支；但 `validateDraft` 及下方 30 字检查会约束输入。UI 只在自定义风格下走它。
- **前置检查（按执行顺序）**：`APIKey` trim 后为空 → `未加载模型，无法生成！`；`validateDraft`（Name/UserNickname/Style 非空；若 Style 为 `自定义`，CustomStyle 去首尾空白后至少 30 个 rune）；`source` = `TrimSpace(CustomStyle)`，若空则回退 `TrimSpace(Personality)`；`source` 的 rune 数 < 30 → `自定义性格至少写 30 字，保姆才看得出脾气`；然后才 `nannyConfig` 和请求。
- **消息顺序**：1 条 system + 1 条 user。

**system（源常量原文，含两行折行和骨架里的字面省略号）**

```text
你是 BAB 的保姆程序。把用户写下的性格，转成一套情绪底子，只输出 JSON。
12 个情绪：joy 开心、love 喜欢、pride 自豪、anger 生气、anxiety 焦虑、fear 害怕、
sadness 难过、shame 羞耻、disgust 厌恶、envy 嫉妒、surprise 惊讶、confusion 困惑。
规则：
- seeds 是情绪的稳定起点（3500…6500，中性 5000，对应显示 -15…+15）：普通人偏离 5000 约 0–1500（每 100 点 = 1 个显示点）；至少要 3 项 |值−5000| ≥ 400，尽量分开，不要都高或都低；总和（高于 5000 的偏离之和）不超过 6000。
- delta 是敏感度（0.6…1.4）：1.0 普通，越高越容易被这类事带动。
- half_life 是回落倍率（0.8…1.25）：越容易被带动、退得越快，填小一点；越慢热填大一点。
- reasonHome 是理智基线（−100…100）：越高越克制；deltaReason 是理智变化强度（0.6…1.4），1.0 普通。
- summary 一句话概括；logic 一句话说清“什么情况下会怎么反应”；rationale 一句话说明数值为什么这么配。
- 只输出一个 JSON 对象，不要代码块、不要解释。格式：
{"summary":"","logic":"","rationale":"","seeds":{"joy":5000,"love":5000,"pride":5000,"anger":5000,"anxiety":5000,"fear":5000,"sadness":5000,"shame":5000,"disgust":5000,"envy":5000,"surprise":5000,"confusion":5000},"reasonHome":0,"deltaReason":1.0,"delta":{"joy":1.0,...12 个},"half_life":{"joy":1.0,...12 个}}
```

**user（按以下顺序条件拼接；每个可选行末尾带 `\n`，最后 `source` 后没有额外换行）**

完整 user 形如下面模板；方括号行只表示「该字段非空时才整行发送」，**实际请求不会带方括号**，空值行整行省略：

```text
名字：<trim(req.Name)>
[性别：<trim(req.Gender)>]
[种族：<trim(req.Race)>]
[身份：<trim(req.Identity)>]
[TA 把您当作：<trim(req.Relation)>]
用户写的性格：
<source>
```

| 顺序 | 条件 | 实际拼接的完整行 |
|---|---|---|
| 1 | 必出 | `名字：` + `strings.TrimSpace(req.Name)` + `\n` |
| 2 | `strings.TrimSpace(req.Gender) != ""` | `性别：` + 该 trim 值 + `\n` |
| 3 | `strings.TrimSpace(req.Race) != ""` | `种族：` + 该 trim 值 + `\n` |
| 4 | `strings.TrimSpace(req.Identity) != ""` | `身份：` + 该 trim 值 + `\n` |
| 5 | `strings.TrimSpace(req.Relation) != ""` | `TA 把您当作：` + 该 trim 值 + `\n` |
| 6 | 必出 | `用户写的性格：\n` + `source`（`source` 已 trim；末尾无 `\n`） |

注意顺序是**性别 → 种族 → 身份**（与 P3 材料的种族 → 身份 → 性别不同）；关系标签是 `TA 把您当作：`。此提示词**不包含**用户昵称、称呼、年龄、身高、体重、喜好、声音、补充资料等。

**JSON 约束：提示词要求 vs 代码实际校验**

没有 `response_format`、JSON Schema 或 JSON mode。系统提示里的骨架是带 `...12 个` 字面占位的示意文本，不是合法 schema；真正约束是模型输出后由 `extractJSONObject` + `json.Unmarshal` + `validateGenerated` 检查。

| 字段 | 提示词要求 | 代码实际要求（`styleprofile.go:148-195`，键集合按 `emotionKeys`） |
|---|---|---|
| `seeds` | 12 个情绪键；稳定起点 `3500…6500`，中性 `5000`；至少 3 项满足 `abs(值−5000) ≥ 400`，尽量分开；高于 5000 的偏离之和 `≤ 6000` | 12 键全部存在、有限、每项 `0…7000`（**提示词写的 3500–6500 未按 3500 下限执行**）；`abs(v-5000) >= 400` 的项至少 3 个；只累加 `v > 5000` 的 `v-5000`，总和 `<= 6000`；缺少或越界即报错。「尽量分开」「普通人偏离 0–1500」不按数值单独检查 |
| `delta` | 敏感度 `0.6…1.4`，1.0 普通 | 12 键全部存在；每项 `0.6 <= v <= 1.4` |
| `half_life` | 回落倍率 `0.8…1.25` | 12 键全部存在；每项 `0.8 <= v <= 1.25` |
| `reasonHome` | 理智基线 `−100…100` | 数值须在 `[-100,100]`；字段缺省按 0 处理，仍可通过 |
| `deltaReason` | 理智变化强度 `0.6…1.4`，1.0 普通 | 数值须在 `[0.6,1.4]`；缺省会得到 0 并因此失败 |
| `summary` | 一句话概括 | `strings.TrimSpace(summary)` 必须非空 |
| `logic` | 一句话说清什么情况下怎么反应 | **不校验**；缺失或空可接受 |
| `rationale` | 一句话说明数值为什么这么配 | **不校验**；缺失或空可接受 |
| 其他字段 | 未要求 | `json.Unmarshal` 忽略未知字段；`version`、`source`、`generatedAt`、`model` 由代码覆盖，不依赖模型 |

`emotionKeys`（`emotion.go:63-66`）的顺序为 `joy, love, pride, anger, anxiety, fear, sadness, shame, disgust, envy, surprise, confusion`。提示词中的中文情绪名与 `emotionNames` 的错误提示用词略有差异（如 prompt 写 `joy 开心 / love 喜欢 / sadness 难过 / fear 害怕 / shame 羞耻`，代码 `emotionNames` 为 `快乐 / 爱意 / 悲伤 / 恐惧 / 内疚`），但 JSON 键相同。

**解析、错误与输出/去向**

- 回复先经 `extractJSONObject`（`nanny.go:595-633`）：从第一个 `{` 起按字符串/转义状态配平花括号，取第一个完整对象；**容忍 JSON 前后的说明文字、Markdown 代码围栏**，提示词说「不要代码块、不要解释」但解析器不强制。找不到对象 → `保姆这次没有给出可用的数值，再试一次`；`json.Unmarshal` 失败 → 同一句；`validateGenerated` 失败 → 直接返回其具体错误。**没有业务重试**，失败不写文件。
- 成功后由代码填：`Version = 3`、`Source = "generated"`、`GeneratedAt = nowStamp()`、`Model = cfg.Model`，返回 `*CustomStyleProfile`；`AnalyzeCustomStyle` 本身不落盘。
- 向导初生成：前端把返回对象存入 `draft.customProfile`，并展示 `summary`、`logic`、12 项数值、`reasonHome`、`rationale`；`logic` / `rationale` 空时界面不显示对应行。点「完成」时，若 `style === "自定义"` 且没有 `styleProfile`，前端以「自定义性格还没有情绪底色：让保姆重新整理一次（需要模型）。」阻止；提交时 `CreateAgentFromDraft` 仅在 `a.Style == "自定义"` 时解析 `req.CustomProfile`，`json.Unmarshal` 成功且 `len(Seeds) > 0` 才 `fillMissing` 后写入 `<数据根>/agents/<slug>/entity/emotion/profile.json`；解析失败静默跳过（不会自动补生成），写入错误也被忽略（`_ = writeCustomStyle`）。写盘函数见 `styleprofile.go:132-146`。
- `RegenerateCustomStyle`：读取已保存的 Agent/模型配置，组装 `CreateDraft{APIKey,BaseURL,Model,Name,UserNickname,Gender,Relation,Style,CustomStyle,Personality}` 后调用 `AnalyzeCustomStyle`；成功后**立即** `writeCustomStyle` 写回同一 `profile.json`，失败返回错误且不写。注意它**没有带 `Race`、`Identity`**，所以再生成时 user 里第 3、4 行（种族、身份）会缺失，即使已保存的 Agent 有这些字段；初生成（向导拿完整 draft）则会带。这是当前的动态输入缺口，不是提示词本身的条件分支。
- 设置页 `RegenerateCustomStyle` 成功后刷新只读面板并 toast「情绪底色已重新生成」；向导的初生成/点「重新生成」只更新本地草稿，最终仍经「完成」提交。

## 4. 动态输入与审计观察汇总

以下均为当前源码行为，不是建议或修订：

1. **人格提示词没有吃到风格选择**：`CompilePersona` 只把 `req.Personality` 写入材料；`Style`/`CustomStyle` 未传。当前向导又不设置 `draft.personality`，因此第 5 步选「温柔共情」或手写自定义性格，都不会出现在 P2/P3 的实际文本里；自定义性格只影响之后的 P5 情绪数值。P2 的唯一变量是 `Race·Identity` 特征。
2. **补充资料断线**：`req.Supplement` 被收集/落盘到 Agent，但不进入 `personaMaterials`、`SuggestTitles`、P5 或任何保姆提示词。除 P3 材料里的 `我的资料` 拼接外（`Age/Height/Weight/Likes` 确实进入 P3），当前没有别的保姆提示词消费这四项。
3. **称呼建议的「性格」行通常不出现**：P4 虽支持 `req.Personality`，当前向导不填该字段；而且 P4 在风格选择前触发，风格不会进入称呼建议。
4. **再生成情绪底子丢种族/身份**：`RegenerateCustomStyle` 没有透传 `Race`/`Identity`，与初生成的 user 模板条件行不一致。
5. **提示词约束与后验不完全一致**：`TestNanny` 不校验回复等于「可以」；P3 字数配额不是机器硬上限（最终只卡 40–350 rune，且只强制两节）；P4 的 ≤12 rune/最多 4 条是解析器追加的；P5 的 seed 下限在提示词是 3500、在校验是 0，`logic`/`rationale` 不校验。
6. **无模型温度配置**：所有 P1–P5 都靠供应商默认温度，不能从本项目报出 `temperature=0.7` 之类的数字。只有 `wiring_ai.go` 的视觉调用有不同参数，见下节。

## 5. 边界与排除项（不存在的提示词 / 同名但非保姆）

### 5.1 保姆本体独立窗口：没有模型回合，没有提示词

- 入口：聊天输入框整行恰好等于 `/wake up bab_nanny`。`frontend/src/panel/chat/conversation.ts:184-196` 在发送前拦截：清空输入、只调用 `AppService.OpenNannyWindow()`，然后 `return`；这一行不进聊天记录、不写记忆、不发给模型。多一个字符就不匹配，会按普通聊天发送。
- `AppService.OpenNannyWindow` → `main.go:552-577` 的 `svc.openNanny`：只新建/聚焦一个 `URL: /?mode=nanny`、标题「保姆」的 560×620 只读小窗。注释明确「这一步只开窗、摆事实，不接模型回合，所以它不需要聊天上下文」；`appservice.go:114-121` 同样写「它不需要模型，也不改任何东西」。
- 窗口代码：`frontend/src/main.ts:31-63` 的 `renderNanny()`。页面只有提示文案与 `#nanny-facts` 列表；每 5 秒调用一次 `AppService.NannyFacts()` 并把返回的 `title/note` 画出来。**没有输入框、发送按钮、会话 ID、请求模型或历史消息的代码**。页面自述「现在只能看启动器的事实；接上模型后，这里才聊得起来。」
- `AppService.NannyFacts()`（`nanny_feed.go:66-72`）明确「不调用模型」：它汇总代码生成的 warn/bad 事实（内核、模型配置、语音、模组、桥、离线包、更新、离开期间的主动提醒等），推送给面板/窗口；`nanny_feed.jsonl` 只是提醒日志。全仓没有「保姆本体」的 system/user 文本、模型请求或会话提示词。`docs/nanny-window.md:48-52` 也把「模型回合」「会话边界」「读代码」列为「还缺什么」；`docs/change-plan.md` 里若有旧版保姆对话提示词，也都是历史/未接入，不应编写进当前清单。**因此本文件不提供独立的「保姆窗口对话提示词」；它不存在。**
- 聊天页右侧的「保姆栏」（`frontend/src/panel/chat/nanny.ts`、`nanny_feed.go`）同样只展示纯代码事实，不调模型、不生成句子。与创建向导保姆不是同一个交互面。

### 5.2 `wiring_ai.go`：立绘接线 / 标定，不是创建向导保姆

`wiring_ai.go` 顶部确实写「保姆接线（AI 接线）」，UI 也写「AI 补全（保姆）」，但这属于 **Live2D 立绘标定**，不是创建向导里的保姆，也没有使用 P1–P5 的请求管道：

- 入口/界面：Live2D 标定结果页的「AI 补全（保姆）」区块（`frontend/src/panel/live2d-page/calib-result.ts:25-31`、`calib-ai.ts:13-101`），先「生成探测包」再 AI 看图；不是 `/wake up bab_nanny` 小窗，也不是创建智能体向导。
- 调用链：`RunNannyWiring`（`wiring_ai.go:82-202`）读取探测包里的 `manifest.json`、`prompt.md`，按每个自由度（dof）的低/高对照图分组，最多 6 行一批；每批调用 `callChatCompletionVision`（`wiring_ai.go:161, 318-379`），**不是** `callChatCompletion`。
- system 文本不是 `nanny.go` 的提示词，而是前端写入探测包的 `WIRING_PROMPT`（`frontend/src/emotion-visual/tether/wiring/prompt.ts:1-49`，经 `SaveProbeBatch` 写为 `prompt.md`；`probe_wiring.go:109-155`）。内容是判断 Live2D 自由度左右对照图的参数接线，输出 `{schema, rows:[{index,param,negate,confidence,evidence,doubt}]}`，与人格/称呼/情绪底子无关。
- user 由 `nannyBatchPrompt`（`wiring_ai.go:214-235`）生成：批次计数 + 每行 `index/CN/candidate/range/低/高` 文本，并附对应图片（data URL 的 image_url content 数组）。模型取已保存 Agent 的 `VisionModel`（为空回退 `Model`）。请求体为 `stream:false`、`max_tokens:2000`、`thinking:{"type":"disabled"}`，未传 temperature；HTTP client 120s。成功后返回 `WiringReply{Text,Model,DurationMs}`，同时写探测包的 `result.json`；前端把 rows 合并回标定表并写入浏览器 localStorage。它不属于「所有保姆提示词」的全文范围；其完整提示词应在 Live2D/标定章节单列。

### 5.3 其他 `callChatCompletion` 调用

全仓搜索 `callChatCompletion(` 共 12 处：`nanny.go` 5 处（本清单全部覆盖），其余 7 处位于 `kernel.go`（2）、`proactive.go`（1）、`reflect.go`（2）、`relation_observer.go`（1）、`relation_tool.go`（1），属于智能体本体/主动发言/反思/关系观察等，不是创建向导保姆，不纳入本清单。`wiring_ai.go` 走 `callChatCompletionVision`，已在 5.2 单独说明。

### 5.4 文档漂移提示

- `docs/nanny-window.md` 与 `docs/nanny-bar.md` 仍描述旧版/计划中的「8 条事实」「每 5 秒」等；当前 `nannyOpenFacts` 已含 `proactive-away` 等 9 项（`nanny_feed.go:96-107`），而这与提示词清单无关。以源码为准。
- `docs/change-plan.md:435-437, 559-563, 826-841` 的 `nannyVoiceSystem`、`nannySectionsSystem`、`{{VOICE}}`、300–900 字等是历史方案；当前源码的常量名、消息角色、字数规则以上文 P2/P3 为准。
