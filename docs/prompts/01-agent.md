# 01 · 智能体主回复提示词（普通聊天 system + 同角色其它直接调用）

> 审计对象：`E:\MyProgram\BetterAIbridge-GO版\BetterAIBridge`
> 工作树：HEAD `2924c23d80614c651843bda64ba4ab37ea7965e4`（2026-12-21 16:45:44 +08:00）；源码文件无未提交改动（`git status` 仅见无关文档修改与未跟踪的 `node_modules/`）。
> 审计时间：2026-12-21。
> 口径：本文件只抽**主聊天角色**在普通聊天回复路径上真正发给主模型的文字，以及同一主模型的相邻直接调用（查询回灌、主动发言、`/prompt` 预览差异、module reply 索引）。**逐字**保留，占位符用 `{{...}}`；源码中本来就是 `{{key}}` 的模板照抄源码。小脑、记忆整理、反思、回忆门、关系观察、主动冲动决策、动作模型、保姆、立绘标定等非主角色内部提示不在本文范围。
> 行号全部对应当前工作树（HEAD 同上）。

> **2026-12-23 补记（记忆 / `[回忆]`）：** 本卷是 2026-12-21 `2924c23` 基线。其后主聊天 system 已重写为 `systemPromptBlock`（`# 系统与你同在`），旧 `summary` / `mine` / `recall`（`# 我想起来了`）/ `ability` / `rules` 等层不再原样发送；`[回想]` 已改名 `[回忆]`（旧行/旧规则读层映射，原始数据不改），旧事改为 `[回忆]` 窗口按总目/日期/功能/关键词查询，结果写成第一人称 `[回忆][我]`（「什么时候，我做了什么」），不再写 `[回忆][结果]`。下文旧分层清单与「回忆→回想」等映射是基线记录；现行口径见 [docs/memory-catalog.md](../memory-catalog.md) 与全量总集的 2026-12-23 补记。

---

## 一、调用入口与触发

### 1.1 普通聊天：唯一使用完整分层 system 的路径

`Kernel.Chat(ctx, text)`（`kernel.go:457-645`）是主回复的入口。能到达它的入口有：

| 入口 | 位置 | 说明 |
| --- | --- | --- |
| Wails/前端发送 | `AppService.SendChat` → `s.kernel.Chat`（`appservice.go:578-586`） | 聊天页正常发送；`FinishReply` 负责分段回执与中断收尾（`appservice.go:597-603`） |
| 模组会话窗口 | `AppService.ConversationReply` → `s.kernel.Chat`（`module_conversation.go:305-335`） | 仍是普通 `Chat`，仍走同一套分层 system；只是外面多记了模组会话视图 |
| HTTP | `POST /chat` → `handleChat` → `Kernel.Chat`（`kernel.go:316-327, 1269-1287`） | 本地内核的聊天接口，body 为 `{"text": "..."}` |

**触发条件**（`kernel.go:459-480, 482-645`）：

1. 输入 `TrimSpace` 后不能为空，且不能超过 8000 rune；`chatMu` 串行化同一内核的回合。
2. `now := time.Now()`；当前用户消息立即压入 `k.history`，并把快照 `history` 交给模型（原文、带 `role`/`content`，不发送 `at`）。
3. `ensureMeeting(now)` 首次聊天时写入 `entity/state/lifecycle.json` 的 `metAt`，并写一条认识的记忆（`kernel.go:1010-1052`）。
4. `presence := presenceBlock(loadPresence(...))`；`timeExtra` 声明为空切片且本路径不追加（`kernel.go:497`）。
5. `PlanRecall(text)`；若为 `maybe` 再走小脑 `classifyRecall`（此小脑调用不在本文范围，`kernel.go:504-507, 649-696`）。**若为 `clarify`：直接本地回复**（`PickRecallClarifyLine` 的十二句之一，`kernel.go:567-580`；`recallgate.go:146-192`），**不调用主模型、没有 system**。
6. 记录用户事件到信息统筹；情绪引擎 `NoteMessage`；`mood := k.emotion.PromptBlock()`；`hints := k.takeHints()`；`metAt := k.metAtTime()`；`live := k.memLayers.LiveWindow(k.hub.Recent(400), agent, now)`；`summary := k.memLayers.SummaryBlock(now)`（`kernel.go:528-538`）。
7. 仅当 `plan.Kind == "direct"` 时：
   - `plan.When != ""` 且 `DetectRecall(text, now)` 命中 → `recall = localizeEventText(k.agent, k.mem.RangeText(win.From, win.To, 40, recallBudgetRunes))`，`label = win.Label`（`kernel.go:540-547`）。
   - `recallQuery(plan) != ""` → `mine, hits = k.memLayers.MineSearch(q, now)`（`kernel.go:548-565`）。
8. `bodyContext := k.body.PromptBlock()`；`objectLayer := (&Store{Root:k.dataRoot}).RelationLayer(k.slug, "user:owner", agent.UserNickname)`；然后一次性 `BuildPromptWithObjectAndBody(...)`（`kernel.go:581-584`）。
9. 取驱动提示：`TakeHint` 命中时**用同一批输入重建一次 prompt**（仅 `drive` 变为非空），`kernel.go:587-595`。
10. **没有 API Key**：走本地兜底文本 `我是%s。Go 内核已经接上了，但还没配 API Key；刚才这句我先记在本机：%s`，**不调用主模型**（`kernel.go:604-610`）。
11. 调用 `callChatCompletion(ctx, cfg, prompt.System, history)`（`kernel.go:612`）。`callChatCompletion` 在 system 非空时把 `{role:"system", content:prompt.System}` 放在历史之前，再按顺序发 `history`；不添加任何别的 system 文本（`kernel.go:1054-1118`）。
12. 若首个回复里出现查询标记，`queryToolHop` 会**沿用同一个 `prompt.System`** 再调用一次主模型（见 1.2）。
13. 生成失败且 ctx 被取消（用户先说话）：`k.noteInterrupted(true)` 写一条“还没开口”的提示，返回“已打断”（`kernel.go:613-620`）；不是模型提示文本。

**模型实际收到的消息形状**：`[system: prompt.System（若非空）] + history`。`history` 在启动时最多加载 80 条（`kernel.go:257-275`），回合结束后保持在 40 条以内（`kernel.go:937-940`）；普通 `Chat` 调用本身**不再截取最近 N 条**，全部 `history` 都发。`at` 字段不发送（`kernel.go:1060-1064`）。

### 1.2 同一回合内的第二次主模型调用：查询回灌

`kernel.go:622-624` → `queryToolHop`（`relation_tool.go:215-257`）。仅当第一个回复里出现 `〔查询：对象 X〕`、`[查询：对象 X]`、`〔查询：功能 BAB|模组:Y〕` 或兼容旧标记 `〔关系网：X〕`（`relation_tool.go:26-76`）才触发；**system 仍是同一个 `prompt.System`**，历史变成原 `history` + 清理标记后的 assistant 文本 + 一条 **user 角色**的查询结果消息：

```text
（查询结果）{{result}}
（这是我自己的记忆与功能目录，不是外部资料；据此自然回答，不要提工具、查询或“根据记录”。）
```

其中 `{{result}}` 是：关系网命中时最多 5 条 `「{{名字}}」：关系：{{r}}；感觉：{{f}}；知道：{{k：v、...}}`（可选项缺省，单条≤120 rune，`relation_tool.go:80-110, 171-213`）；功能查询时 `BAB：{{内置功能显示名以“、”连接}}` 或 `「{{模组名}}」：{{功能名以“、”连接}}`（`relation_tool.go:115-157`）。未命中分别追加固定句：

```text
似乎没有这个对象的印象。
没有查到这样的功能。
```

查询用的 assistant 文本为空时用 `……` 占位；第二次调用失败或返回空则回退到清理后的首回复（`relation_tool.go:244-256`）。

### 1.3 主动发言（proactive.go）：**不是**普通聊天的同一 system

`Kernel.tryProactive`（`proactive.go:260-335`）调用 `generateProactive`（`proactive.go:337-352`），用的是主模型（`cfg.Model`）及 `callChatCompletion`，但：

- base **不是** `BuildPrompt*` 的分层 system，而是 `snapshotForProactive()` 返回的 `k.system`（`proactive.go:356-364`）——当前即 `readPersona(agentDir)` 的结果：`persona.md` 的 `TrimSpace` 文本，仅受 **4000 rune** 上限（`kernel.go:244-255`），不含 relation/scene/time/body/presence/drive/hints/mood/hub/summary/mine/recall/ability/rules。
- 历史只取 `k.history` 的**最后 12 条**（`proactive.go:359-362`）。
- 触发：`proactiveLoop` 每 30 秒以 `"idle"` 调 `tryProactive`（`proactive.go:250-258`）；一轮回复成功收尾后以 `"turn"` 触发（`replysession.go:132-137`）。`decideProactive` 里还有 `"presence"` 分支，但当前源码未找到生产调用点（`proactive.go:190-193`），见第七节。
- 开关/闸门详见 `proactive.go:148-215`；默认 `enabled=false, dry_run=true`（`proactive.go:49-58`）。

实际追加到 system 的完整原文（`proactive.go:338-342`，`{{source}}` 为 `proactiveUrge` 给出的来源串）：

```text


# 现在没人在说话
没有人刚跟你说话。我心里动了动（来自 {{source}}）。
如果此刻有想说的话，就主动说一句，一到两句、二十五字以内；不想说就只回一个句号。
不要解释你为什么开口，不要说『我想说』。
```

（第一行是两个换行：`system = system + "\n\n# 现在没人在说话\n没有人刚跟你说话。" + line + ...`。）

`{{source}}` 的取值（`proactive.go:218-248, 267-278`）：`emotion:<情绪 key>`（来自本回合向上跨档的最后一个情绪 key）、`unresolved:<confusion|shame|guilt>`（档位 >0 的未解决情绪）、或驱动 id（`reach` / `share` / `recognize` / `explore`，来自 `drives.go:36-41`）。模型回复为空或仅 `。` 则不发言；过长按 60 rune 截断，并去掉首尾 `「」"'`（`proactive.go:308-313, 349-350`）。

### 1.4 `/prompt` 与 `--print-prompt`：不是一次模型调用

`Kernel.PromptPreview`（`kernel.go:1244-1259`）用 `BuildPromptWithMemoryLayers` 组装并返回；`GET /prompt` 与 CLI `--print-prompt` 都调用它（`kernel.go:1261-1267`；`main.go:37, 90-96`）。它与真实聊天的差异：

- `mood` 用 `k.emotion.PromptPreview()`（`emotion.go:1303-1322`），只取**最高的、≥7000 的一个情绪**的当前档位句，不产生 delta 句、不改状态；真实聊天用 `PromptBlock()`（多句、含 delta、会推进状态/写盘，见 4.11）。
- 没有 `object`、`body`、`drive`、`hints`、`mine`、`recall` 层；`memory` 传 `""`；`timeExtra` 传 `nil`。
- 因此 `/prompt` **不等于**所有情况下真实聊天 system；docs 里“完全一致”的说法只对基础常驻层成立。

### 1.5 moduleReply（另一主模型调用，仅索引给 brain agent）

`POST /v1/modules/reply`（注册 `kernel.go:327`）→ `handleModuleReply`（`kernel.go:1456-1532`）→ `moduleReplySystem`（`kernel.go:1432-1453`）+ `callChatCompletion`（`kernel.go:1504`）。它也是直调主模型，但：

- base 同样是 `k.system`（仅 persona），不是分层 system（`kernel.go:1480-1488`）；
- 在其后追加 `# 你在一个外部功能里回话` 功能说明、模块自带 `prompt`、`instance`、本批事件列表和“只回一句”等要求；事件/说明是动态的；
- 历史为 `k.history` 最近 12 条，再加一条合成的 user 消息（`kernel.go:1485-1500`）；
- 请求体是 `moduleReplyBody`（`kernel.go:1411-1428`）。

**处理建议**：属于“外部功能里的主模型回复”，不属于普通聊天的 `BuildPrompt` system。全文交给 brain agent 收录，本文只留此索引，不重复。

### 1.6 其它已排除的直调（核对用）

`callChatCompletion` 还有这些调用点，均按用户口径排除：`nanny.go`（保姆/建角色/立绘标定）、`reflect.go`（反思）、`relation_observer.go`（关系观察）、`braineval.go`/`mind.go`/`smallbrain.go`/`memory_pipeline.go`/`body_model.go`/`recallgate.go`（小脑/记忆/回忆门/动作模型等，多数实际走 `callSmallModel`）。注意：`small_model` 为空时会回落到 `cfg.Model`（`kernel.go:661-664`），但角色分类仍按调用者，不按模型名。

---

## 二、system 的拼装、顺序、空行与预算

`buildPrompt`（`prompt.go:166-231`）把所有层先放入固定顺序的 slice，再逐层跳过空 `Body` 拼接。**只有 Body 会进 system；`Layer.Title` 只给 `/prompt`/Markdown 预览用，不发送给模型。**

### 2.1 完整顺序（共 18 个可能层）

| 顺序 | 层 ID | 预览标题 | 原文来源/生成器 | 何时出现 | 预算/截断 |
| --- | --- | --- | --- | --- | --- |
| 1 | `persona` | 人格 | `persona.md` → `readPersona` → `trimRunes` | 文本非空且算得预算 >0 | 先 4000 上限读入；再 ≤3000 且 ≤`6800-used`（头截断） |
| 2 | `relation` | 我和对方 | `relationBlock(a)`（`prompt.go:241-273`） | 任一称呼/关系行非空 | 不单独限 |
| 3 | `object` | 我和这个对象 | `Store.RelationLayer`（`relation_view.go:13-68`）+ `objectBlock` | `user:owner` 关系卡存在（仅普通聊天） | 正文头截断 300 rune（+ 标题） |
| 4 | `scene` | 所在场景 | `sceneBlock(a.Scene)`（`prompt.go:150-156`；`scene.go:102-108`） | 场景名非空且 ≠ `BAB` | 不单独限 |
| 5 | `firstmeet` | 初见 | `firstMeetBlock`（`prompt.go:281-299`） | `metAt` 非零且 `0 ≤ now-metAt < 3h` | 不单独限 |
| 6 | `time` | 现在 | `timeBlockWithExtra`（`prompt.go:308-329`） | **总是**（每轮） | 不单独限；`timeExtra` 当前恒空 |
| 7 | `body` | 身体 | `k.body.PromptBlock()`（`body.go:156-167`）→ `bodyBlock` | 已有 1–2 条身体事件（仅普通聊天） | 头截断 200 rune（无标题） |
| 8 | `presence` | 对方现在的状态 | `presenceBlock(loadPresence())`（`presence.go:72-82`） | 当前 `Chat`/预览**总是**（缺省 online） | 头截断 200 rune |
| 9 | `drive` | 现在想干什么 | `k.drives.TakeHint()` 的文本 → `driveBlock` | `TakeHint` 本次命中（仅普通聊天） | 头截断 80 rune |
| 10 | `hints` | 刚刚 | `takeHints()` → `hintsBlock` | 有未过期的打断提示（仅普通聊天） | `- ` 行合计头截断 120 rune |
| 11 | `mood` | 此刻 | `k.emotion.PromptBlock()` → `moodBlock` | 至少一句情绪自述 | 头截断 400 rune |
| 12 | `hub` | 信息统筹 | `k.memLayers.LiveWindow(...)` 传入 `buildPrompt` 的 `hub` 参数 | `live` 非空 | 整行尾部保留至 2000 rune（可能单行超限） |
| 13 | `summary` | 信息统筹日志摘要 | `k.memLayers.SummaryBlock(now)` | 前天/昨天/今天任一 daily 文件非空 | 尾部保留 900 rune |
| 14 | `mine` | 我的记忆 | `k.memLayers.MineSearch(q, now)` | `plan.Kind=="direct"` 且检索命中（仅普通聊天） | 尾部保留 600 rune |
| 15 | `memory` | 我记得的最近 | 调用方传 `memory`；`memoryBlock` | **当前普通聊天/预览永远为空** | 尾部保留 1500 rune |
| 16 | `recall` | 我想起来了 | `RangeText` + `localizeEventText` → `recallBlock` | 本轮命中回忆窗口且 `recall` 非空（仅普通聊天） | 尾部保留 1200 rune |
| 17 | `ability` | 能做与不能做 | `abilityBlock()`（`prompt.go:427-431`） | **总是** | 不单独限 |
| 18 | `rules` | 说话规矩 | `rulesBlock()`（`prompt.go:434-443`） | **总是** | 不单独限 |

### 2.2 拼接方式（空行的唯一来源）

`prompt.go:208-224`：

1. `layers = [persona] + [relation, object, scene, firstmeet, time, body, presence, drive, hints, mood, hub, summary, mine, memory, recall, ability, rules]`。
2. 依次遍历 `layers`；`Body == ""` 的层**完全跳过**（也不进 `Prompt.Layers`）。
3. 非空层之间写 `"\n\n"`（**恰好一个空行**）；第一层前、最后一层后**不写**任何换行。
4. 每层内部的换行保持各自生成器的原样（例如 time 层内是 `# 现在\n`，不是空行）；空行只由层与层之间的 `\n\n` 产生。
5. `system` 即上面拼出的字符串；`Prompt.Chars = runeLen(system)`，`Prompt.At = now.Format("2006-01-02 15:04:05")`，`Layers` 只保留被拼入的非空层（每层 `Chars = runeLen(Body)`）。
6. **注意**：层与层之间没有额外的 `#` 标题；`body` 层自身就没有 `# 身体` 标题（标题只在预览的 `Layer.Title` 中）。

### 2.3 预算公式与软上限

- `promptBudgetRunes=6800`、`personaBudgetRunes=3000`、`memoryBudgetRunes=1500`、`hubBudgetRunes=2000`、`moodBudgetRunes=400`、`presenceBudgetRunes=200`、`driveBudgetRunes=80`、`hintsBudgetRunes=120`、`bodyPromptBudgetRunes=200`、`summaryBudgetRunes=900`、`mineBudgetRunes=600`（`prompt.go:13-25`）；`recallBudgetRunes=1200`（`recall.go:10-12`）；`relationLayerBudgetRunes=300`（`relation_view.go:7-9`）。
- `used = Σ_{17 个非 persona 层} (l.Chars + 2)`；`personaBudget = min(3000, 6800 - used)`，下限 0；persona 按**头部**截断（`prompt.go:197-210`）。空层也按 `Chars=0 + 2` 计入预留。
- 其余层各自先按各自上限处理；**没有对拼好的 system 再做一次总长硬截断**。当 other layers 合计使 `used > 6800` 时 persona 归零，但其余层仍可让最终 `Chars > 6800`（例如超长 relation/name、或 hub 的单行超过 2000 时 `tailLines` 不会劈开单行）。`prompt_test.go:193-211` 只覆盖了部分层的“常见上限”组合，不构成硬保证。
- 各层截断方向：persona/object/presence/drive/body/mood 保留**头部**；memory/summary/mine/recall 保留**尾部**；hub 按整行从尾部保留；hints 对拼接后的 `- ` 行整体保留头部；`firstmeet`/`relation`/`scene`/`ability`/`rules` 无额外截断。

---

## 三、逐段完整原文

> 以下按 system 的层顺序给出。源码里是 `{{key}}` 的最外层模板为**逐字原文**；为展示由拼接/映射生成的行而写的 `{{...}}` 已在上下文中说明。每段后的“出现”只作索引，动态输入细节见第四节。

### 3.1 `persona` · 人格

**原文不是固定提示词**，而是 `entity/persona/persona.md` 的 `TrimSpace` 文本（`readPersona` 先截到 4000 rune，`buildPrompt` 再截到 ≤3000 且不超过剩余总预算）。无文件/空文件/预算 0 → 整层不出现。默认由程序生成的文件（仅当文件含 `<!-- bab:generated-persona -->` 标记时同步，`store.go:488-531`）具有以下格式（`{{...}}` 为插入点；实际源码为字符串拼接，空值有默认/省略规则）：

```text
<!-- bab:generated-persona -->

# 我是谁

我叫{{name}}。

# 我的性格

{{personality}}

# 我和你的关系

{{relation}}

# 资料

- 年龄：{{age}}
- 身高：{{height}}
- 体重：{{weight}}
```

规则：`{{name}}` 为空→`智能体`；`{{personality}}` 为空→`还没写。`；`relation` 为空时 `# 我和你的关系` 整段不写；`age/height/weight` 只写非空的 `- 名称：值` 行，三者全空则写 `- 还没写。`。手写/保姆生成的 persona 只要没有 marker 就原样进入 `persona` 层。

### 3.2 `relation` · 我和对方

逐字模板常量（`prompt.go:30-34`）：

```text
我叫{{agent}}。
对方是{{user}}。
对方是{{user}}，我把对方当作{{relation}}。
说出口的时候，我叫对方「{{address}}」。
```

实际层是下面的结构；`# 我和对方\n` 后按顺序**无分隔符**直接连接命中的句子（每句自带 `。`）：

```text
# 我和对方
```

规则：`{{agent}}` = `TrimSpace(a.Name)`；为空才用 `TrimSpace(a.SelfName)`；为空则不写“我叫…”。`{{user}}` = `TrimSpace(a.UserNickname)`；为空则两条“对方是…”都不写。`{{relation}}` = `TrimSpace(a.Relation)`；非空用 `tplKnown`，空用 `tplUser`。`{{address}}` = `firstUserTitle(a.UserTitle)`（按 `/`、`、`、`，`、`,`、空格切出第一个非空段）；为空不写称呼句。所有行都空 → 整层不出现。

### 3.3 `object` · 我和这个对象

仅在普通聊天中，`Store.RelationLayer(k.slug, "user:owner", agent.UserNickname)` 返回非空时出现（`kernel.go:582-584`；`relation_view.go:13-68`）。层骨架（`{{...}}` 为占位；带 `?` 的行按条件出现）：

```text
# 我和这个对象
我对「{{name}}」的印象
- 关系：{{relation}}
- 感觉：{{feel}}
- 知道的：{{fact_1}}；{{fact_2}}；……
- 最近一次：{{YYYY-MM-DD}}
```

`{{name}}`：`agent.UserNickname` 非空用昵称；否则 `card.Display`；再空则 `对方`。各 `-` 行仅当对应字段非空；`facts` 最多取 6 个，每个按 `key：value`、仅 key、仅 value 之一渲染，以 `；` 连接后作为“知道的：”后的整体；`最近一次` 取 `card.LastSeenAt` 前 10 个字符（不校验为日期）。整个正文（含“我对…”及各 `-` 行、**不含** `# 我和这个对象` 标题）在 `RelationLayer` 内按 **300 rune 头部截断**（`relation_view.go:67`），然后 `objectBlock` 才加标题（`relation_view.go:70-77`）。无关系卡或卡为空 → 整层不出现。

### 3.4 `scene` · 所在场景

仅当 `a.Scene` 去空格后非空且不等于 `BAB`：

```text
# 所在场景
你所在的场景叫「{{scene}}」。
```

（`scene.go:102-108`；`sceneBlock` 加标题。）`a.Scene` 启动时来自 `entity/state/scene.json` 的 `current`（`kernel.go:178`），`NoteSceneChange` 时同步更新（`kernel.go:773-784`）。

### 3.5 `firstmeet` · 初见

`metAt` 来自 `entity/state/lifecycle.json`（`kernel.go:994-1008`），且 `0 ≤ now-metAt < 3h`（`firstMeetWindow=3h`，`prompt.go:46, 281-299`）。`a.Relation` 去空格后为空时：

```text
# 初见
你和对方认识还不到三个小时，身份还没定下来，只知道该怎么称呼对方。
你会观察、会试探，不会自来熟，也不会把没发生的事当成回忆。
```

非空时（`{{relation}}` 即 `TrimSpace(a.Relation)`）：

```text
# 初见
你和对方认识还不到三个小时。身份是你一开始就认下的（{{relation}}），但你还不知道对方的习惯、边界、说话方式。
你会观察、会试探，不会自来熟，也不会把没发生的事当成回忆。
```

`metAt` 为零、解析失败、未来时间或已满 3 小时 → 不出现。`metAt` 由第一次聊天或首次 `NotePanelOpen` 调 `ensureMeeting` 写入，不是创建角色时间（`kernel.go:1010-1052`）。

### 3.6 `time` · 现在

逐字模板（`prompt.go:35`）：

```text
# 现在
%d 年 %d 月 %d 日，星期%s，%s %d 点 %02d 分。
```

参数顺序：`now.Year()`、`int(now.Month())`、`now.Day()`、`promptWeekdays[now.Weekday()]`、时段、`h12`、`now.Minute()`。`promptWeekdays = {"日","一","二","三","四","五","六"}`（`prompt.go:275`）。时段（`prompt.go:309-322`）：`h<6` 凌晨，`h<11` 上午，`h<13` 中午，`h<18` 下午，`h<21` 傍晚，其余 夜晚；`h12 = h%12`，0 改为 12。示例：`2026 年 11 月 19 日，星期四，夜晚 11 点 05 分。`

`timeExtra` 非空时，在整句的 `。` 后逐条追加 `"\n"+TrimSpace(line)`；空行跳过（`joinExtraLines`，`prompt.go:331-346`）。**当前 `Chat` 的 `timeExtra` 恒为 nil**（`kernel.go:497`；间隔改为由 `NotePanelOpen` 写信息统筹事件，`kernel.go:1204-1220`）。

### 3.7 `body` · 身体（无标题）

`BodyContext.PromptBlock()` 原样返回最近 1–2 条，`\n` 连接，旧→新（`body.go:156-167`）：

```text
[{{HH:MM}}][{{scene}}][身体][我]：{{label}}
```

没有 `# 身体` 标题。`{{scene}}` 取事件场景；`BodyReport` 对空场景先填当前 `k.scene`（`body_bridge.go:208-210`），`BodyContext.Apply` 再兜底 `房间`（`body.go:90-96`）；`{{label}}` 是执行事件的中文行为句（空白折叠到一个空格，原样保留句末标点；超过 24 rune 则前 23 + `…`，`body.go:78-88`）；`{{HH:MM}}` 为事件时间的 `15:04`。`bodyBlock` 在 `prompt.go:133-139` 做 `TrimSpace` 后按 **200 rune 头部截断**。空 `BodyContext` → 整层不出现。来源仅限 `BodyReport` 的 `action:`/`form:` 前台形事件（`body.go:28-54, 100-130, 171-176`；`body_bridge.go:196-234`），同一 id 或同一 label 2 秒内合并，只保留最后两条。

### 3.8 `presence` · 对方现在的状态

`presenceBlock`（`presence.go:72-82`）的三种完整原文：

在线（`online`）：

```text
# 对方现在的状态
现在是在线。可以正常聊，也可以主动开口。
```

忙碌（`busy`）：

```text
# 对方现在的状态
对方正忙。少说两句，别主动开口。
```

离开（`away`）：

```text
# 对方现在的状态
对方不在。只在被叫到时回一句。
```

`loadPresence` 缺文件/坏文件/非法值一律回落到 online（`presence.go:39-51`），所以**当前普通聊天与预览总是有这一层**。`buildPrompt` 对传入 presence 做 `TrimSpace` + 200 rune 头截断（`prompt.go:174`）。

### 3.9 `drive` · 现在想干什么

模板（`prompt.go:37`）：

```text
# 现在想干什么
{{drive}}
```

`{{drive}}` 只能是以下四句之一（`drives.go:36-41`）：

```text
有点想找你说说话。
有件事想跟你讲。
想听你说一句我做得不错。
想看看外面有什么新东西。
```

`driveBlock` 仅在传入非空时渲染；`buildPrompt` 先 `TrimSpace` 再按 80 rune 头截断。当前仅 `Kernel.Chat` 经 `TakeHint` 命中时注入（`kernel.go:587-595`；`drives.go:197-213`）；`/prompt` 不注入。

### 3.10 `hints` · 刚刚

模板（`hintsBlock`，`prompt.go:364-380`）：

```text
# 刚刚
- {{hint_1}}
- {{hint_2}}
```

每条前加 `- `、以 `\n` 连接，最多两条（`replysession.go:28` 的 `hintMax=2`；`addHint` 去重、10 分钟 TTL），拼好后按 **120 rune 头部截断**。当前唯一的生产者是打断提示 `noteInterrupted`（`replysession.go:150-172`），两条完整原文：

```text
我上一句话还没说完，被打断了。
我还没开口，对方就先说了。
```

（前者用于已发出过至少一段后被打断；后者用于生成阶段就被打断、尚未开口。`takeHints` 每轮取走即清空，`replysession.go:196-209`。）

### 3.11 `mood` · 此刻

模板（`prompt.go:36`）：

```text
# 此刻
{{mood}}
```

`{{mood}}` 是 `EmotionEngine.PromptBlock()` 返回的若干行以 `\n` 连接（`emotion.go:1218-1298`），`buildPrompt` 先 `TrimSpace` 再按 **400 rune 头部截断**。全部可能的行如下（顺序与 `emotionKeys` 一致：`joy, love, pride, anger, anxiety, fear, sadness, shame, disgust, envy, surprise, confusion`；`emotion.go:63-108`）。三档为 `有点 / 非常 / 极度`，阈值 7000 / 7500 / 8500（`emotion.go:80-100, 1114-1127`）：

| key | 档 1（≥7000） | 档 2（≥7500） | 档 3（≥8500） | 变化句（`deltaLine(...,true)`） |
| --- | --- | --- | --- | --- |
| joy | 我有点开心。 | 我非常开心。 | 我极度开心，得克制一点。 | 我现在很开心。 |
| love | 我心里有点软。 | 我非常想靠近对方。 | 我极度想靠近，得克制一点。 | 我现在心里很软。 |
| pride | 我有点为自己骄傲。 | 我非常自豪。 | 我极度自豪，得克制一点。 | 我现在很骄傲。 |
| anger | 我有点生气。 | 我非常生气。 | 我极度生气，得克制一点。 | 我现在很生气。 |
| anxiety | 我有点担心。 | 我非常焦虑。 | 我极度焦虑，得克制一点。 | 我现在很焦虑。 |
| fear | 我有点害怕。 | 我非常害怕。 | 我极度害怕，得克制一点。 | 我现在很害怕。 |
| sadness | 我有点难过。 | 我非常难过。 | 我极度难过，得克制一点。 | 我现在很难过。 |
| shame | 我有点内疚。 | 我非常内疚。 | 我极度内疚，得克制一点。 | 我现在很内疚。 |
| disgust | 我有点反感。 | 我非常反感。 | 我极度反感，得克制一点。 | 我现在很反感。 |
| envy | 我有点嫉妒。 | 我非常嫉妒。 | 我极度嫉妒，得克制一点。 | 我现在很嫉妒。 |
| surprise | 我有点惊讶。 | 我非常惊讶。 | 我极度惊讶，得克制一点。 | 我现在很惊讶。 |
| confusion | 我有点困惑。 | 我非常困惑。 | 我极度困惑，得克制一点。 | 我现在很困惑。 |

生成规则（重要，不能简化成“只取最高一句”）：

- 锁定 `EmotionEngine` 后先 `decayLocked(now)`、`pruneDeltasLocked(now)`、必要时保存状态；然后按 `emotionKeys` 顺序遍历 12 个情绪（`emotion.go:1218-1260`）。
- 每个情绪 `band := bandFor(value)`（0/1/2/3）；`band==0` 跳过。若上一轮 band 为 0 且本次直接到 2 或 3，**先**追加一条正向变化句（`deltaLine(k,true)`）并写 notice，**再**追加档位句。然后每个在档情绪都追加其档位句；记录本次向上跨档供主动发言用。
- 循环后还有“变化通道”：对当前 value <7000 且当前 band==0 的情绪，若近 10 分钟累计向上变化 ≥600、且距上次该通道触发 ≥10 分钟，取累计值最大者追加一条变化句（仍只正向）。每轮最多一条（`emotion.go:1262-1294`）。
- 因此 `mood` 可能同时有多条：多个在档情绪的档位句（按 key 顺序）+ 可能的跳档变化句（位于对应档位句前）+ 末尾至多一条变化通道句。`bandFallLine` 与 `deltaLine(k,false)` 在源码中定义但**从未被调用**，不会进入提示词。
- 预览 `/prompt` 用的是另一套 `PromptPreview()`：不调 `PromptBlock`，只选当前 value 最高且 ≥7000 的一个情绪（并列取 key 顺序靠前），返回其当前档位句，不产生 delta 句、不推进状态（`emotion.go:1303-1322`）。

### 3.12 `hub` · 信息统筹（普通聊天的实际值是 `LiveWindow`）

`hubBlock`（`prompt.go:405-410`）模板：

```text
# 信息统筹
最近发生的事，按时间顺序：
{{live}}
```

`{{live}}` 是 `MemLayers.LiveWindow` 返回的事件行，`\n` 连接（`memlayers.go:56-116`）。每行逐字格式（`hub.go:173-212`；`tplEventLine` 同形，`prompt.go:39`）：

```text
[{{YYYY-MM-DD}}][{{HH:MM}}][{{project}}][{{function}}][{{actor}}]：{{text}}
```

`{{project}}` 空则 `BAB`；`{{function}}` 经 `displayFunction`（旧名映射：聊天→对话、回忆→回想、大脑→思考、小脑→直觉、系统→现场、调试→仪表、工具→查询，`hub.go:230-249`）；`{{actor}}` 经 `slotLabel`（智能体→`我`；用户→昵称，但昵称为空/`我`/`对方`/`你`/`您`/`他`/`她`/`TA` 或等于智能体名时用 `用户`；第三方→`第三方`，`actor.go:20-39`）。若事件带 `AskKind`，`{{text}}` 改用查询行：对象 → `对象·{{target}}`；功能 → `功能·{{scope}}`（有 target 再 `·{{target}}`）（`hub.go:214-228`）。

`LiveWindow` 过滤与窗口（`memlayers.go:32-38, 56-116`）：

- 只保留 `Visibility != debug` 且 `Function ∈ {对话, 回想, 思考, 直觉, 现场}` 的事件（对应 `memRoundFunctions`；不含 `心情/身体/状态/查询/仪表` 等）；事件文本为空则跳过。
- 从 `k.hub.Recent(400)`（最近 400 条原始 hub 事件，旧→新）中，从后往前找第 16 条 `Function==对话 && Actor==用户` 作为起点；不足 16 条用户发言则从第一条筛选后事件开始。
- 窗口从起点累计 rune（每行 `len+1`），**超过 4500** 时按“轮”丢弃最旧的整行（移动到下一个用户发言）；结束仍超限/越界则返回空。因此最多保留 16 个用户轮次、约 4500 字符，且尾巴上的非用户事件也可留在窗口内。
- 输出行时保留事件原文；`buildPrompt` 再 `TrimSpace` + `tailLines(..., 2000)`（只按整行从尾部保留，至少留一行；**单行超过 2000 不劈开**），然后加 `# 信息统筹` 标题（`prompt.go:169, 391-410`）。`live` 为空 → 整层不出现。
- `hubPromptText`（`kernel.go:1221-1242`）与 `hubPromptEvents/hubPromptWindow`（`kernel.go:23-26`）是旧路径，当前只有测试引用，**不在普通聊天中**。

### 3.13 `summary` · 信息统筹日志摘要

`summaryBlock`（`prompt.go:141-147`）模板：

```text
# 信息统筹日志摘要
{{summary}}
```

`{{summary}}` 由 `SummaryBlock(now)` 从 `entity/memory/daily/YYYY.MM.DD.md` 读取（`memlayers.go:118-146`）：按 **前天、昨天、今天** 顺序，存在且非空的日文件各取 `TrimSpace` 全文，组成 `## 前天\n...` / `## 昨天\n...` / `## 今天\n...`；多块之间 `\n\n` 连接；整串按 **900 rune 尾部**保留。等价模板：

```text
## 前天
{{daily(now-2)}}

## 昨天
{{daily(now-1)}}

## 今天
{{daily(now)}}
```

缺失的日期整块不写（后面日期的标签仍是原本的 前天/昨天/今天）。`buildPrompt` 再次 `TrimSpace` + 900 rune 尾截断。无任何 daily 文件 → 整层不出现。daily 文件由记忆整理管线写入（**其提示词不在本文范围**；普通写法每行 `- ` 开头，`memory_pipeline.go:363-381`；另有迁移用的 `WriteDaily` 可在文首加 `当天场景：...`，`memlayers.go:150-163`）。

### 3.14 `mine` · 我的记忆

`mineBlock`（`prompt.go:158-164`）模板：

```text
# 我的记忆
（我翻到的旧事，按日期或重要度放着。）
{{mine}}
```

`{{mine}}` 是 `MineSearch` 返回的 1–3 行（`memlayers.go:279-386`），每行：

```text
- {{when}}（{{label}}）：{{text}}
```

`{{when}}` 优先 `Date`，否则 `Fuzzy`，再否则 `以前`；`{{label}}` 由 `Importance` 映射：`5→非常重要`、`4→十分重要`、`3→很重要`、`2→重要`、`1→不重要但得记得`，未知→`重要`（`memlayers.go:185-214`）。命中不超过 3 条、同一天最多 2 条；按评分降序、同分按 `At` 降序（`memlayers.go:341-367`）；整体按 **600 rune 尾部**保留。`buildPrompt` 再 `TrimSpace` + 600 rune 尾截断。

仅在普通聊天且 `PlanRecall` 结果为 `direct`、`recallQuery(plan)`（`When` 与 `Arg` 以空格连接）非空、并在 `mine.jsonl` 中检索命中时出现（`kernel.go:540-566`；`recallgate.go:292-302`）。`MineSearch` 本地关键词检索、不调模型（`memlayers.go:278-339`）；未命中 → 整层不出现。

### 3.15 `memory` · 我记得的最近

`memoryBlock` 模板（`prompt.go:38, 382-387`）：

```text
# 我记得的最近
{{memory}}
```

`{{memory}}` 由 `buildPrompt` 的 `memory` 入参经 `TrimSpace` 后按 **1500 rune 尾部**保留（`prompt.go:168`）。**当前普通 `Chat` 与 `PromptPreview` 都传 `""`**（`kernel.go:584, 1258`），所以当前线上该层不会出现；`readMemoryDigest`（`prompt.go:445-451`）也无生产调用者。该段仅保留为代码内模板，供完整清单与旧接口参考。

### 3.16 `recall` · 我想起来了

`recallBlock`（`prompt.go:415-423`）完整原文（`{{recall}}` 为窗口文本）：

```text
# 我想起来了
这些是我自己当时记下的，不是查到的资料：
{{recall}}
开口第一句先说「我想起来了……」，不要说「我查一下」「我查记录」或「资料显示」。
```

`{{recall}}` 由 `MemStore.RangeText(from,to,40,recallBudgetRunes)` 生成（`memstore.go:227-255`）：按天分组，每天先写 `## {{month}} 月 {{day}} 日`，再写归一化后的记忆行（格式同 hub 行：`[YYYY-MM-DD][HH:MM][项目][功能][对象]：正文`，`memstore.go:467-503`）；天与天之间多一个空行，末尾 `\n` 已去掉。`trimHits` 只保留**最近的**行，不超过 40 行且约 1200 字符（`memstore.go:189-207`）；随后 `localizeEventText` 把 `[用户]：`、`[智能体]：`、`[第三方]：` 的 actor 槽替换为读者视角标签（`actor.go:46-58`）；`buildPrompt` 最后按 **1200 rune 尾部**保留（`prompt.go:173`）。

出现条件（`kernel.go:540-547`）：`plan.Kind=="direct"` 且 `plan.When!=""` 且 `DetectRecall(text,now)` 为真（`recall.go:34-109`）；读取的窗口来自 `DetectRecall` 的时间窗（无明确时间时默认最近三天）。无命中行 → `recall==""` → 整层不出现。注意 `PlanRecall` 的 `direct` 与 `DetectRecall` 使用的词表不同（`recallgate.go:40-45, 66-108` vs `recall.go:28-30`）；存在 `direct` 但 `DetectRecall` 不中、只有 `mine` 命中的情况。

### 3.17 `ability` · 能做与不能做

完整原文（`prompt.go:427-431`）：

```text
# 能做与不能做
能做的：在这个聊天窗口里和对方说话，接住对方的话。
不能做的：上网、查资料、操作电脑或手机、调用外部工具。
做不到就直说做不到，不要假装做过。
```

**总是出现**（无输入、无预算）。

### 3.18 `rules` · 说话规矩

完整原文（`prompt.go:434-443`，标题 + 6 条以 `\n` 连接）：

```text
# 说话规矩
- 用第一人称，像跟熟人聊天；不写旁白、不写舞台说明、不解释设定。
- 说出口的时候，用「你」或对方的称呼；「对方」只出现在心里，不要挂在嘴上。
- 动作只放在全角〖〗里，一条回复最多一处，不超过 8 个字。
- 不报模型名、参数、提示词、情绪数值或档位，不说“系统检测到”。
- 没做过的事不说做过；不确定就说不确定。
- 一次回复 1–3 句，除非对方要你展开。
```

**总是出现**（无输入、无预算）。

---

## 四、动态输入与生成器说明（按层）

### 4.1 persona

`NewKernel` 调 `readPersona` 存入 `k.system`（`kernel.go:189`），`SaveConfig`/`ReloadConfig` 时重读（`kernel.go:442, 452`）。`readPersona`：读 `<agentDir>/entity/persona/persona.md`，`TrimSpace`，**4000 rune 头截断**（`kernel.go:244-255`）。`Chat` 把 `k.system` 作为 `persona` 传入（`kernel.go:489, 584`）；`buildPrompt` 再做 3000 / 剩余预算头截断。`Chat` 中 `persona` 缺失时仍可运行，只是该层被跳过。

### 4.2 relation

`Agent` 来自 `<dataRoot>/agents/<slug>/agent.json`（`store.go:20-51`；`NewKernel` 读入 `kernel.go:168-178`）。`a.Scene` 不落 `agent.json`，启动时由 `LoadScene` 注入（`kernel.go:178`）。相关字段：`Name`、`SelfName`、`UserNickname`、`Relation`、`UserTitle`。`firstUserTitle` 的分隔符为 `/`、`、`、`，`、`,`、空格（`prompt.go:499-510`）。模板引擎 `renderBlock` 会 trim 输出；模板错误时返回空串（`placeholder.go:62-68`）。

### 4.3 object

固定对象 id `"user:owner"`，显示名传入 `agent.UserNickname`（`kernel.go:583`）。`RelationLayer` 从 `Store` 的关系卡取值：`card.Display/Relation/Feel/Facts/LastSeenAt`；`Facts` 只取前 6 个非空项（`relation_view.go:37-60`）；`LastSeenAt` 只取前 10 个字符（`relation_view.go:61-66`）。上限 300 rune 是对“我对…印象”整段做头截断（`relation_view.go:67`）。`PromptPreview` 不构造 object 层。

### 4.4 scene

`LoadScene` 读 `entity/state/scene.json`，缺/坏/空回落 `BAB`（`scene.go:21, 38-52`）。`Chat` 用 `a.Scene`；`NoteSceneChange` 在用户换场景时同步 `k.agent.Scene` 并写 hub 事件（`kernel.go:771-784`）。`sceneBlock` 只对非空且 ≠BAB 的名字生成 `你所在的场景叫「X」。`；无长度限制。

### 4.5 firstmeet

`metAtTime` 读 `lifecycle.json` 的 `metAt`（RFC3339）；缺失/解析失败→零值→无层（`kernel.go:994-1008`）。`metAt` 由 `ensureMeeting` 在首次 `Chat` 或 `NotePanelOpen` 时写入（`kernel.go:494, 1010-1052, 1207`）。窗口为 `[0, 3h)`；`Relation` 原样插值，不设长度上限。

### 4.6 time

本地时钟 `time.Now()`；每轮重建。`timeExtra` 在 `Chat` 中声明后没有追加，故目前**没有间隔句**；`NotePanelOpen` 的 `已经 %s没和对方说上话了。` 是写进 hub 的事件（`kernel.go:1204-1220`），会经 `LiveWindow` 的 `现场`/`思考` 事件进入 `hub` 层，而不是 `time` 层。`joinExtraLines` 仅在传入非空时生效（测试与旧调用可能用）。

### 4.7 body

`k.body = NewBodyContext()`（`kernel.go:195`），只在内存；初始无任何行（`body.go:73-76`；`PromptBlock` 空时返回 `""`）。`BodyReport` 只接受 `ID` 以 `action:` 或 `form:` 开头、后缀非空且不是 `none/off/on/cancel/stop/clear` 的“真实前台形”事件，且 `Label` 非空（`body.go:28-54, 171-176`；`body_bridge.go:196-234`）。`Apply`：折叠空白，空 label→`安静待着`（但入口已拒绝空 label），label >24 rune 时 23+`…`；`BodyReport` 先把空场景填成当前 `k.scene`，`Apply` 再兜底 `房间`；2 秒内同 id 或同 label 合并；只保留最后 2 条旧→新（`body.go:78-130`）。`At` 空则 `time.Now()`；若早于上一条则用上一条时间。`bodyBlock` 做 200 rune 头截断。`body` 层没有默认“安静待着”两行，也未在 `Chat` 中出现“# 身体”标题。

### 4.8 presence

`loadPresence` 读 `entity/state/presence.json`；由面板 `SetPresence` 写入并触发 `NotePresence`（`presence.go:27-50, 104-125`）。缺省 online。普通 `Chat` 在读取后立刻 `touchSeen`（`kernel.go:498-500`）；`lastSeen` 供驱动计算。presence 层每轮构建时读取的是**本回合开始时的状态**（`loadPresence` 于 498 行；`drive` 调用 `TakeHint` 时又用一次 `loadPresence`，`kernel.go:588`）。`buildPrompt` 按 200 rune 头截断传入串。

### 4.9 drive

`Drives.Snapshot`（`drives.go:152-195`）每轮从情绪/基质/在场即时推导四条：

- `reach = 0.6*emo["love"] + 0.4*reachTimeFactor(lastSeen,now)`（`lastSeen` 零→1；否则按 `hours/6` 夹到 0..1，`drives.go:227-234`）
- `share = emo["joy"]`
- `recognize = 0.6*emo["shame"] + 0.4*(1-emo["pride"])`
- `explore = 0.5*emo["surprise"] + 0.5*sub["da"] + 0.2*(1-emo["joy"])`

`u = clamp((x - Threshold)/(1 - Threshold),0,1)`；`share` 再乘 `0.8+0.4*sub["da"]`；若该驱动在自身 Cooldown 内（satisfiedAt）则 `u=0`；最后乘 `gateFactor`（fear≥0.85 或 presence∈{busy,away} → 0，否则 1）。`Snapshot.Hint = best.Text` 仅当最高 `Urgency ≥ 0.6`（`driveHintUrgency`）。`TakeHint` 另外要求同一驱动距上次提示 ≥10 分钟（`driveHintRepeat`），命中才写提示时钟并返回 text+id（`drives.go:197-213`）。Chat 只在 `TakeHint` 非空时注入并重建 prompt；注入的句子还会写一条 hub 事件（`Function: 心情`，`Memory: skip`，`Source: drives`，`kernel.go:590-594`），但注意 `TakeHint` 已消耗该提示时钟。

### 4.10 hints

唯一写入口 `addHint`，当前仅 `noteInterrupted` 调用（`replysession.go:152-194`）。`finishReply` 在 `sent>0 && interrupted` 时调 `noteInterrupted(false)`；`Chat` 生成阶段被 Abort 且 ctx 取消时调 `noteInterrupted(true)`（`kernel.go:613-620`）；若回复未发出即被打断，`finishReply` 也会走同一文本。`hintTTL=10min`、`hintMax=2`，同文本去重；`takeHints` 返回未过期项并清空。每项在层内加 `- ` 前缀；`buildPrompt` 按 120 rune 头截断整个 `- ` 行串。

### 4.11 mood

见 3.11 的完整规则。补充：`PromptBlock` 会先衰减并写回状态（`e.saveLocked()`），并可能向 `bodyCues`/`bandRises`/notices 推送记录供后续主动发言/日志使用；它不输出数值、不输出原因。`mood` 层只承载该函数返回的文本，不含任何分数或档位标签。如果所有情绪均未到 7000 且无满足条件的变化句，返回空串 → 整层不出现。`/prompt` 用 `PromptPreview()` 不是同一函数（见 1.4）。

### 4.12 hub（LiveWindow）

完整过滤/窗口规则见 3.12。要点：输入 `k.hub.Recent(400)`，不是 `k.hub.RecentSince(hubPromptEvents, now-24h)` 的旧 `hubPromptText`。`LiveWindow` 只看 `Visibility` 与 `Function`，不按时间窗（除输入 400 条外）过滤；`debug` 永远排除；`记忆`/`状态`/`身体`/`心情`/`查询` 等非 memRoundFunctions 不入此层（但部分会以别的层/事件间接出现）。`LineWith` 使用事件原 `Text`；`At` 解析失败时回退当前日期/原串（`hub.go:189-207`）。`hub` 层由 `buildPrompt` 再做 2000 rune 的整行尾截断。

### 4.13 summary

`MemLayers.SummaryBlock` 读 `entity/memory/daily/` 下 `now` 的前天/昨天/今天三个文件；只读存在且 `TrimSpace` 非空的；每块前加 `## 前天|昨天|今天`；`\n\n` 连接；`tailRunes(..., memSummaryRunes=900)`。`buildPrompt` 再用 `summaryBudgetRunes=900` 尾截断。`PromptPreview` 同。daily 内容来自记忆整理管线或迁移（不是本文的提示词）。

### 4.14 mine

触发：`kernel.go:540-566` 仅在 `plan.Kind=="direct"` 时进入；先按 `plan.When` 用 `DetectRecall` 决定 recall 窗口，再在 `recallQuery(plan) != ""` 时 `MineSearch(q, now)`。`recallQuery` = `When + " " + Arg`（非空项），`PlanRecall` 的 `Arg` 来自引号内容或去停用词后的二字词（`recallgate.go:119-142, 292-302`）。`MineSearch`：读取 `entity/memory/mine.jsonl` 的可见条目，`mineTerms` 切成二字词（最多 24 个），按 text/tags/date 命中打分 + importance*2 + 近 30 天 +2 / 近 180 天 +1 − 使用惩罚，降序取最多 3 条、同日最多 2 条；输出行格式见 3.14；`tailRunes(..., 600)`。命中后 `MarkMineUsed` 并写一条 `回忆` hub 事件（`kernel.go:552-564`）。无命中 → 层不出现。

### 4.15 memory

`buildPrompt` 的 `memory` 入参在 `Chat` 与 `PromptPreview` 均为 `""`；`readMemoryDigest`（读 `_summary/` 最新摘要并 `tailRunes(...,1500)`）没有生产调用者。因此当前没有 `# 我记得的最近` 层；真实“最近”由 history 与 `hub` 层承担，“更早”由 `summary` 与按需 `mine`/`recall` 承担。模板与 1500 预算仅作为代码内能力列出。

### 4.16 recall

条件、窗口与生成见 3.16。补充：`RangeText` 的输入是 `MemStore.Range` 返回的按天记忆行（原始 `entity/memory/YYYY.MM.DD.txt`，旧格式按文件名补日期，`memstore.go:139-187, 467-503`）；`trimHits` 限制 40 行/1200 字符（只保留最近），`buildPrompt` 再 `tailRunes(..., recallBudgetRunes=1200)`。`localizeEventText` 只替换紧邻 `：` 前的 actor 槽，不重写正文（`actor.go:46-58`）。`recall` 与 `mine` 可同轮并存；`replyFunc` 在 `direct && (recall!="" || mine!="")` 时记为 `FuncRecall`（`kernel.go:598-601`）。`PlanRecall=="clarify"` 不调用模型，见 1.1。

### 4.17 ability / rules

纯常量，无输入、无状态、无预算；每次都在（除非整段被跳过逻辑误用——当前恒非空）。`ability` 位于 `recall` 之后、`rules` 之前。`Markdown()` 预览会按 `Layers` 输出标题与字数，但模型只收 `System`（`prompt.go:453-471`）。

---

## 五、与普通 system 不同的其它主模型调用

### 5.1 查询回灌（同 system）

见 1.2。**system 不变**，只是在第二次请求里多出 assistant 清理回复和一条 `role:"user"` 的查询结果消息。固定括号说明逐字：

```text
（查询结果）{{result}}
（这是我自己的记忆与功能目录，不是外部资料；据此自然回答，不要提工具、查询或“根据记录”。）
```

未命中固定句：`似乎没有这个对象的印象。` / `没有查到这样的功能。`。该第二次调用只在模型首答写出查询标记时发生，失败/空则回退首答去标记后的正文（`relation_tool.go:244-256`）。

### 5.2 主动发言（仅 persona + 追加约束，**不**走 BuildPrompt）

完整后缀、来源串与历史限制见 1.3。结论：**不是同一 system**；普通聊天的 18 层在这里除了 `k.system`（persona.md）之外全部缺席，主动发言只多了 `# 现在没人在说话` 的后缀、最多 12 条历史、同一个 `cfg.Model`。此外 `k.system` 在 proactive 路径下不经过 `buildPrompt` 的 3000/总预算截断，只经过 `readPersona` 的 4000 截断，且 `persona.md` 的空内容会直接使 system 只剩追加后缀。

### 5.3 `/prompt` / `--print-prompt`

不是模型调用；输出 `Prompt` 结构或 `Markdown`。与真实聊天的层差异见 1.4：无 object/body/drive/hints/mine/recall；mood 用 `PromptPreview()` 的单句而非 `PromptBlock()` 的多句；memory 仍空。`GET /prompt` 返回 `{ok, prompt:{system,layers,chars,at}}`（`kernel.go:1261-1267`）。

### 5.4 moduleReply（只索引）

`kernel.go:1432-1453`（`moduleReplySystem`）与 `kernel.go:1456-1532`（`handleModuleReply`），路由 `/v1/modules/reply`（`kernel.go:327`），历史取最近 12 条、base 为 `k.system`（仅 persona），加功能说明/模块 prompt/事件批/一句要求；合成 user 消息见 `kernel.go:1496-1500`。这是另一条“主模型”调用，但不属于普通聊天 `BuildPrompt`；全文归 brain agent，不在此重复。

### 5.5 排除项（仅列名）

`nanny.go`（保姆/创建/立绘标定）、`reflect.go`（反思）、`relation_observer.go`（关系观察）、`braineval.go`、`mind.go`、`smallbrain.go`、`memory_pipeline.go`、`body_model.go`、`recallgate.go`、`relation_tool.go` 的查询生成之外的辅助调用等。它们有的用 `callSmallModel`，有的（保姆/反思/观察）用 `callChatCompletion`，但都不是普通聊天主回复；按用户口径不收录原文。

---

## 六、源文件与行号（当前工作树）

| 文件 | 行号 | 本文对应内容 |
| --- | --- | --- |
| `prompt.go` | 13-25 | 全部预算常量 |
| `prompt.go` | 30-40 | 文本模板常量（身份/关系/时间/此刻/驱动/记忆/事件行） |
| `prompt.go` | 46 | `firstMeetWindow=3h` |
| `prompt.go` | 64-131 | `BuildPrompt*` 包装链；`BuildPromptWithObjectAndBody` 是 Chat 入口 |
| `prompt.go` | 133-164 | `bodyBlock`、`summaryBlock`、`sceneBlock`、`mineBlock` |
| `prompt.go` | 166-231 | `buildPrompt`：层顺序、预算、空层跳过、`\n\n` 拼接 |
| `prompt.go` | 233-299 | `newLayer`、`relationBlock`、`firstMeetBlock` |
| `prompt.go` | 304-346 | `timeBlock*`、`joinExtraLines` |
| `prompt.go` | 348-443 | `moodBlock`、`driveBlock`、`hintsBlock`、`memoryBlock`、`hubBlock`、`recallBlock`、`abilityBlock`、`rulesBlock` |
| `prompt.go` | 445-510 | `readMemoryDigest`、`Markdown`、`LayerIDs`、rune 截断/首称呼 |
| `placeholder.go` | 62-68 | `renderBlock`：渲染并 TrimSpace，坏模板→空串 |
| `relation_view.go` | 7-77 | `relationLayerBudgetRunes=300`、`RelationLayer`、`objectBlock` |
| `scene.go` | 21, 38-52, 102-108 | 默认场景、`LoadScene`、`sceneLayerText` |
| `presence.go` | 15-19, 39-51, 72-82 | 状态常量、`loadPresence`、`presenceBlock` |
| `body.go` | 9-14, 28-54, 78-96, 100-130, 156-167, 171-176 | body 常量/过滤/格式化/`PromptBlock`/入口 |
| `body_bridge.go` | 196-234 | `BodyReport` 写 body 上下文；另：`BodyVocabularyPrompt` 278-290 无生产调用者 |
| `drives.go` | 18-24, 36-41, 152-234 | 驱动文本/阈值/公式/`TakeHint`/闸门 |
| `replysession.go` | 22-28, 102-148, 150-209 | 中断判定、`noteInterrupted`、`addHint`、`takeHints` |
| `emotion.go` | 63-108, 1114-1127, 1153-1176, 1218-1322 | 情绪 key/句式表/阈值/`PromptBlock`/`PromptPreview` |
| `memlayers.go` | 17-38, 56-116, 120-146, 185-214, 279-386 | `LiveWindow`、`SummaryBlock`、importance 映射、`MineSearch` |
| `memstore.go` | 45-53, 189-207, 227-255, 467-503 | 记忆行格式/截断/`RangeText`/规范化 |
| `hub.go` | 20-27, 134-228, 235-249, 489-554 | Hub 事件、`LineWith`/`formatEventLine`/`askLine`、显示名、`Recent` |
| `actor.go` | 20-39, 46-58 | 角色槽 `slotLabel`、`localizeEventText` |
| `recall.go` | 10-12, 28-30, 34-109 | 回忆预算/词表/`DetectRecall` |
| `recallgate.go` | 40-45, 66-108, 292-302 | `PlanRecall`、`recallQuery` |
| `kernel.go` | 23-26, 244-255, 457-645 | hub 旧常量、`readPersona`、`Chat` 全流程 |
| `kernel.go` | 581-612, 622-624 | body/object/prompt 构建、drive 重建、主调用、查询回灌 |
| `kernel.go` | 994-1008, 1010-1052, 1204-1242 | `metAtTime`、`ensureMeeting`、`NotePanelOpen`、旧 `hubPromptText` |
| `kernel.go` | 1054-1118, 1244-1287 | `callChatCompletion`、`PromptPreview`、`handlePrompt`/`handleChat` |
| `kernel.go` | 1411-1532 | `moduleReplyBody`、`moduleReplySystem`、`handleModuleReply`（仅索引） |
| `store.go` | 20-51, 488-531 | `Agent` 字段、默认 persona 生成模板 |
| `proactive.go` | 49-58, 148-215, 218-335, 337-364 | 主动开关/决定/来源/`generateProactive`/快照 |
| `relation_tool.go` | 15-16, 43-76, 80-110, 115-157, 171-213, 215-257 | 查询标记/关系与功能结果/回灌消息 |
| `main.go` | 37, 90-96 | `--print-prompt` 入口 |
| `appservice.go` | 578-586, 597-603 | `SendChat`、`FinishReply` |
| `module_conversation.go` | 305-335 | `ConversationReply` 走普通 `Chat` |

---

## 七、缺口 / 不确定 / 需要复核

1. **文档过期（以源码为准）**：`docs/prompt-layers.md` 仍描述旧 10 层、presence 无文件即省略、mood 取最高 7500、body 默认两行/有 `# 身体` 标题、body_vocab 层、“陌生关系”额外句、memory 来自 `_summary/` 等；这些都与当前 `prompt.go` 不一致。本文全部以 HEAD 源码为准，未引用过期文档文案。
2. **`memory` 层当前为死层**：模板与 `readMemoryDigest` 保留，但 `Chat`/`PromptPreview` 均传空，生产无调用者。若其它 wrapper/未来版本接线，需复核 1500 预算。
3. **`body_vocab` / `BodyVocabularyPrompt` 未接线**：`body_bridge.go:275-310` 有完整词表生成器与测试，但全仓 grep 只有定义与测试调用，`buildPrompt` 无该层、`Chat` 不调用；`docs/prompt-layers.md` 的 2026-12-15 追加说明已与源码不符。是否需要列入“主聊天提示词”请 lead 决策（本文未收录其全文，按“非当前生效提示”处理）。
4. **`hubPromptText` 旧路径**：`kernel.go:1221-1242` 仅有测试使用；真实 Chat 用 `LiveWindow` 传给 `hub` 层。旧 `hubPromptWindow`/`hubPromptEvents` 常量亦仅存于旧函数。清单以 LiveWindow 为准。
5. **总预算并非硬上限**：`promptBudgetRunes=6800` 只通过扣 persona 实现；`tailLines` 不切单行、relation/name 无上限，故极端输入（如 8000 rune 单条用户消息成为 hub 单行）可能使最终 system >6800。是否算缺陷需产品确认。
6. **`timeExtra` 当前永远为空**：注释仍说“launcher gap facts”；实际 `Chat` 未追加，`NotePanelOpen` 的间隔句只进 hub。`timeBlockWithExtra` 的额外行模板仅在测试/潜在旧调用中出现。
7. **`proactive` 的 `"presence"` 触发分支未见生产调用点**：`decideProactive` 支持 `trigger=="presence"`，但 `tryProactive("presence")` 全仓 grep 只见测试/无生产调用（生产只有 `idle` ticker 与 `finishReply` 的 `turn`）。`unresolved:guilt` 中的 `guilt` 也不在 12 个 `emotionKeys` 中，实际是否可能产出需以运行数据复核。
8. **`PromptPreview` 不等于 Chat system**：差异见 1.4；若用户以 `/prompt` 作为“完整提示词”证据，会漏掉 object/body/drive/hints/mine/recall 以及 mood 的 delta 句。
9. **同一个模型配置的多角色混用**：`SmallModel` 为空会回落到 `Model`；本清单按调用者/提示词角色归类，未按模型 id 归类。小脑/记忆/反思/观察等即使实际发往同一模型接口也不属于主回复 system。
10. **待补充的完整覆盖**：`relation` 关系卡生成/更新提示（关系观察器）按用户口径排除；`mine` 的评分与检索细节、`LiveWindow` 的轮边界算法已在第 3/4 节保留源码规格，但未做运行时快照采样；若需要“当前真实 `dataRoot` 下每条 prompt 实际渲染结果”，需另起只读实例运行 `/prompt` 或读取已保存 `message_hub.jsonl`/`daily`/`mine.jsonl`（不在本次范围）。

---

*本清单为只读源码审计产物，未修改源码；当前路径 `docs/prompts/01-agent.md`。*
