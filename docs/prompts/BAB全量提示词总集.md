# BAB 全量提示词总集（当前源码实况）

日期：2026-12-21。源码基线：`feat/head-amplitude-budget`，`689fce7`（后续提交只改文档）。

这是给用户单册阅读的**当前提示词全文合订本**：把原分散的智能体、脑模型、动作模型、保姆提示词原文收进一个 Markdown。**不是目标重写稿**：没有改任何现役提示词，没有凭空补写空白文案；旧版中与目标要求相冲突的措辞按源码实况保留，并在各卷原注里标明。

## 范围与阅读方法

- 全文按四类模型归属编排；同一段提示只放一处。原先按“调用来源”归档时混在脑模型卷里的主动发言、查询第二跳已合回智能体；保姆接线视觉模型从旧动作卷移入保姆卷。
- 提示原文放在 `text` 围栏内逐字照录。`{{...}}`、`<...>`、`%d`、`…` 等是模板插值或本册标注的变量，不是固定文字；实际运行还会填入人格、事件、对话等数据。
- 调用条件、参数、解析、动态输入、已知缺口等说明保留在各段之前或之后；代码/函数/行号用于回查源码，不是要发给模型的内容。
- 旧分卷中的审计过程文字也在本册中；如果只要复制提示正文，取各段 `text` 围栏即可。

## 分卷

1. **智能体（唯一）**：普通聊天的完整分层 system（人格＋17个可能层）、各层原文和动态生成；同角色主动发言、查询回灌；`/prompt`预览说明；模组事件回复全文。
2. **脑模型（多分支）**：SmallBrain 小脑摘要、每日记忆压缩、回忆判断、BrainEval 情绪裁判、反思、关系网观察器、自激。
3. **动作模型（唯一）**：身体动作选择器的完整 system/user/输出说明；原动作卷附录的已停用旧身体词表作为历史文本附后，不属现役调用。
4. **保姆（多分支）**：创建向导的连通性测试、人格生成（说话方式＋人格正文＋重试）、称呼建议、自定义性格情绪底子；以及立绘 AI 接线的 system/user全文。
5. **末附录**：尚无任何文字可填的空白槽（只有位置，不是现成提示词）。

> 本文总集是“有哪些当前提示、原文是什么”的唯一合订本；逻辑修复后每条现有提示的目标位属、将移除/合并项、空白的依赖与待定理由见 [05-提示词归属与空白总表.md](05-提示词归属与空白总表.md) 和 [migration-map](migration-map/)。总集的职责与排布不等于重写目标；各段旧措辞不能直接视为确认规格。

---

# 01 · 智能体主回复提示词（普通聊天 system + 同角色其它直接调用）

> 审计对象：`E:\MyProgram\BetterAIbridge-GO版\BetterAIBridge`
> 工作树：HEAD `2924c23d80614c651843bda64ba4ab37ea7965e4`（2026-12-21 16:45:44 +08:00）；源码文件无未提交改动（`git status` 仅见无关文档修改与未跟踪的 `node_modules/`）。
> 审计时间：2026-12-21。
> 口径：本文件只抽**主聊天角色**在普通聊天回复路径上真正发给主模型的文字，以及同一主模型的相邻直接调用（查询回灌、主动发言、`/prompt` 预览差异、module reply 索引）。**逐字**保留，占位符用 `{{...}}`；源码中本来就是 `{{key}}` 的模板照抄源码。小脑、记忆整理、反思、回忆门、关系观察、主动冲动决策、动作模型、保姆、立绘标定等非主角色内部提示不在本文范围。
> 行号全部对应当前工作树（HEAD 同上）。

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

`kernel.go:622-624` → `queryToolHop`（`relation_tool.go:215-257`）。仅当第一个回复里出现 `〔查询：对象 X〕`、`[查询：对象 X]`、`〔查询：功能 启动器|模组:Y〕` 或兼容旧标记 `〔关系网：X〕`（`relation_tool.go:26-76`）才触发；**system 仍是同一个 `prompt.System`**，历史变成原 `history` + 清理标记后的 assistant 文本 + 一条 **user 角色**的查询结果消息：

```text
（查询结果）{{result}}
（这是我自己的记忆与功能目录，不是外部资料；据此自然回答，不要提工具、查询或“根据记录”。）
```

其中 `{{result}}` 是：关系网命中时最多 5 条 `「{{名字}}」：关系：{{r}}；感觉：{{f}}；知道：{{k：v、...}}`（可选项缺省，单条≤120 rune，`relation_tool.go:80-110, 171-213`）；功能查询时 `启动器：{{内置功能显示名以“、”连接}}` 或 `「{{模组名}}」：{{功能名以“、”连接}}`（`relation_tool.go:115-157`）。未命中分别追加固定句：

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

---

## 同属智能体：模组事件回复（原 02 卷 §9，全文）

## 9. 模组事件回复（moduleReplySystem / handleModuleReply）

### 9.1 身份、触发、输入、模型、输出

- **调用点**：`kernel.go:1504`（`handleModuleReply`）；system 由 `kernel.go:1432-1453 moduleReplySystem` 拼；user 由 `:1490-1500` 生成。上游 `module_aggregate.go:228-281 callModuleReply` 只是向本机 `POST /v1/modules/reply`，**不是**第二个模型调用。
- **状态**：**生产调用**。`kernel.go:327` 注册本地路由；模组聚合器在收到用户／第三方事件（非 agent、非 `intent:hint`）后，按窗口聚合（默认 5 秒，条数达上限默认 20，重要度 ≥3 立即 flush）调用。
- **触发来源**：`module_aggregate.replyToBatch` → `callModuleReply` → 本路由。请求体 `moduleReplyBody`：`project`（模块显示名，默认 PBAB）、`function`（实例 kind，默认 event）、`instance`、`member`、`description`、`prompt`、`source`、`events[{id,actor,text}]`。`description`/`prompt` 取自模块 manifest 中 `Function.Key == function` 的 `Description`／`AgentPrompt`。
- **输入来源**：
  - `base`＝当时的 `k.system`（`persona.md` 正文，非完整聊天提示词）；
  - `project/function/instance/description/prompt` 来自模块声明；
  - `events` 是本批事件，system 与 user 各列一次；
  - `history` 为 `k.history` 的副本取最后 **12** 条，再追加一条本轮 user。
  - 注意：`body.Member` 被接收但 `moduleReplySystem` 与 user 都不使用，不进入本提示词。
- **模型**：主 `cfg.Model`，`callChatCompletion`（无 `temperature`/`max_tokens`），ctx 60 秒，需 Key。
- **输出给谁**：`strings.TrimSpace(strings.Trim(reply, "「」\"'"))`；空则 502。写一条 hub：`Project=project`、`Function=function`、`Actor=ActorAgent`、`Text=reply`、`Intent:"reply"`、`References=本批 event.ID`、`KnowledgeObserved`、`Importance:1`、`VisibilityAgent`、`Source:"pbab:"+source`；返回 JSON `{ok, reply, id, refs}`。`module_aggregate` 收下后按 `replyTo`：`host` 只留 hub，否则 `forwardReply` 交模组 `run`。`module_conversation.go` 的对话回复不走本路由，它走主聊天 `Kernel.Chat`，不产生额外提示词。

### 9.2 提示词全文

**System（`moduleReplySystem`，`kernel.go:1432-1453`）**

`base` 后紧接（第一段由 `b.WriteString("\n\n# 你在一个外部功能里回话\n")` 开始）：

```text
{{base：k.system（persona.md 正文）}}

# 你在一个外部功能里回话
你正在「{{project}}」的「{{function}}」里说话。
{{仅 description != ""}}这个功能是：{{description}}
{{仅 prompt != ""}}功能给你定的说法：{{prompt}}
{{仅 instance != ""}}当前会话：{{instance}}

这一批新事件（按时间顺序）：
1. [{{event[0].Actor}}] {{event[0].Text}}
2. [{{event[1].Actor}}] {{event[1].Text}}
...

要求：只回一句，把这一批当成一件事来答；不要复述事件编号或时间戳；不要解释你在做什么；不要输出角色名或方括号标签。
```

条件行为：`description`、`prompt`、`instance` 分别只在非空串时插入对应一整行；`project` 为空已由 handler 回落 `PBAB`，`function` 为空回落 `event`；每条事件固定 `%d. [%s] %s\n`（`i+1` 起）。三处可选行没有额外空行。

**追加到历史末尾的 User（`kernel.go:1490-1500`）**

```text
「{{function}}」来了 {{len(events)}} 条新事件：
1. [{{event[0].Actor}}] {{event[0].Text}}
2. [{{event[1].Actor}}] {{event[1].Text}}
...
请回应。
```

发送时 `messages` 顺序：`system`（上述整段）→ `history` 原最后 12 条聊天 → 上述 user。

### 9.3 解析与约束

- 无 JSON 输出；只要求一句，不要事件编号/时间戳/解释/角色名/方括号标签。
- 代码只去除首尾空白与首尾 `「」"'`；不拒绝多句；空回复返回「模型没给回复」。
- 回复写入 hub 并带 `References`；不会进入 `k.history`，不会触发 §4 的 `finishBrainRound` 或 §10 的 `tryProactive("turn")`。

---


---

# 第二卷　脑模型与辅助分支（现役调用）

> 本卷保留原 02 卷中属脑模型的现行提示全文。原 02 卷的 §7 查询工具第二跳、§9 模组事件回复、§10 主动开口按新归类属智能体，已并入第一卷，不在此重复；原小节号保留，所以本卷从 §6 跳到 §8。

## 1. 小脑：记忆压成摘要（SmallBrain）

### 1.1 身份、触发、输入、模型、输出去向

- **调用点**：`smallbrain.go:164`（单块／合并）、`:172`（分块）、`:180`（多块合并）；`:331` `callSmallModel`。
- **状态**：**生产调用**。两条可达路径：
  1. **自动**：`kernel.go:876-898` `maybeDigest`。聊天回复收尾路径（普通回复 `:637`、澄清句 `:578`、无 Key 本地回复 `:608`）都会调用；`SmallBrain.ShouldRun` 要求 `entity/memory` 总量 ≥ `NextBytes`。初始阈值 **450,000 字节**，每整理一次把下一次阈值设为 `total + 200,000`。后台 ctx 10 分钟。
  2. **CLI**：`--digest-memory <slug>`（`main.go:42,133-146`）直接 `Kernel.DigestMemory` → `SmallBrain.Run`，ctx 10 分钟。这是操作者命令，不是测试专用。
- **不是 SmallBrain 的入口**：设置页「立即整理一次」`AppService.DigestMemoryNow`（`appservice.go:445-457`）实际调 `Kernel.FoldMemoryNow` → **记忆压缩管线**（§2），不调用 SmallBrain；函数注释/文档里的「小脑跑一轮」与实现不符。见 §13。
- **并发**：`SmallBrain.Run` 自带互斥，已有任务则返回 `skipped: 已经有一个整理任务在跑`；记忆不足阈值返回 skipped；原文为空返回 skipped；失败不推进 state，下一次重试。
- **输入来源**：只读 `<agent>/entity/memory/`，按文件名 `YYYY.MM.DD.txt` 取日文件，新→旧整份累加，直到覆盖 `total - LastBytes`；只读记忆原文，不带人格、聊天历史、情绪。将文本按行切成 ≤60,000 runes 的块（尽量不切断一行）。`state` 在 `entity/state/smallbrain.json`。
- **模型**：调用时重新读 `llm.json`；`small_model` 非空用它，否则 `model`。必须有 `APIKey`。走 `callSmallModel`：`temperature:0.2`、`max_tokens:900`、HTTP 超时 180 秒。
- **输出给谁**：清理并截到 **1500 runes**，新建 `<agent>/entity/memory/_summary/YYYY.MM.DD.HHMM.md`（不覆盖已有文件，同名加 `-2`…；文件头 `# YYYY-MM-DD HH:MM 小脑整理`）。更新 `smallbrain.json`（模型、用量、日调用数）。自动路径成功后额外写一条 hub：`[大脑][我]：（我把最近这段记忆理了理）`，`MemorySkip`，`Source:"smallbrain"`。
- **当前消费端**：`AppService.MemoryStats` 的 `digest`、`AppService.MemoryDigest`（`appservice.go:405,439-440`）从 `_summary` 取最新摘要给设置／详情；归档会复制 `_summary`。**主聊天当前没有用它**：`kernel.go:584,589` 调 `BuildPromptWithObjectAndBody` 时 `memory` 参数传 `""`，`prompt.go:449 readMemoryDigest` 没有调用方，`prompt.go` 的 `memory` 层因此为空。也就是说角色仍在生产调用，但当前输出不进入主提示词。

### 1.2 角色 A：单块摘要／多块最终合并

**System（`smallBrainSystem`，`smallbrain.go:29-37`；单块与多块合并共用）**

```text
你是一个只做记忆整理的助手。
你不扮演任何角色，不写对话，不猜测气氛，不评价用户。
你收到的是一段时间里记下来的流水账，每行格式是 [日期][时间][项目][功能][人物]：正文。
请把它压成一段给同一个人以后翻看的摘要：
- 用第一人称「我」写，只写她当时确实知道的事；
- 保留人物、承诺、偏好、正在做的事、还没结束的事；琐碎寒暄可以丢；
- 不写数字评分、不写系统或提示词、不写「记忆库」「摘要」这类词；
- 按时间顺序，3–12 行，每行一句话，总数不超过 1500 字；
- 只输出摘要正文，不要标题、不要代码块、不要解释。
```

**User——单块（`chunks == 1`，`smallbrain.go:164`）**

代码：`"以下是这段时间记下来的事：\n\n" + chunks[0]`

```text
以下是这段时间记下来的事：

{{chunks[0]：整段流水账原文}}
```

**User——多块合并（`chunks > 1`，`smallbrain.go:180-181`）**

代码：`"以下是同一个人这段时间的要点片段，请合并成一段完整的摘要：\n\n" + strings.Join(parts, "\n\n")`。每一块先由 §1.3 生成要点，`parts` 按块序，以两个换行连接。

```text
以下是同一个人这段时间的要点片段，请合并成一段完整的摘要：

{{parts[0]}}

{{parts[1]}}
...
```

### 1.3 角色 B：分块压要点（仅 `chunks > 1` 时逐块调用）

**System（`smallBrainChunkSystem`，`smallbrain.go:39-41`）**

```text
你是一个只做记忆整理的助手。你不扮演任何角色，也不和用户对话。
下面是一段流水账的一个片段，请压成 3–6 行第一人称要点，只保留人物、承诺、偏好、正在做的事和没结束的事。
不要标题、不要解释，只输出要点正文。
```

**User（`smallbrain.go:172-173`）**

代码：`fmt.Sprintf("第 %d/%d 段：\n\n%s", i+1, len(chunks), c)`

```text
第 {{i+1}}/{{len(chunks)}} 段：

{{c：第 i 块原文，≤60,000 runes}}
```

### 1.4 解析与约束

- 三处都只取 `choices[0].message.content`，无 JSON 或分隔符要求。
- `Run` 对最终摘要做 `strings.TrimSpace` 后按 rune 截到 1500；空摘要报错「小脑返回了空摘要」。
- 分块调用任意一块失败则整次失败，不写摘要；合并结果为空同样失败。
- 摘要由代码加文件头、写 `_summary`；不是模型输出的一部分。

---

## 2. 记忆压缩管线：当日流水摘要（memory_pipeline）

### 2.1 身份、触发、输入、模型、输出

- **调用点**：`memory_pipeline.go:276`（`callSmallModel`）；提示词常量在 `:252-257`。
- **状态**：**生产调用**，可选并带规则兜底。
- **触发**：
  - `Kernel.StartMemory`（`kernel.go:817-822`）在 `runAgent` 启动时调用；立即 `Tick` 一次，之后每 **10 分钟**一次（`memory_tick`）。
  - 每次助手消息落盘后 `appendAssistantWith` 在 `kernel.go:929-931` 异步 `Tick` 一次。
  - 跨天滚动、补跑；设置页「立即整理一次」`DigestMemoryNow` → `FoldMemoryNow`（`memory_pipeline.go:487-494`）强制 `flushLocked(..., force=true)` 再折旧摘要。
  - 默认 `MemoryConfig{Enabled:true, UseModel:true, BufferEvents:40, BufferRunes:3000, DailyRunes:1600}`；配置在 `<agent>/entity/config/memory.json`。`Enabled=false` 完全不跑；`UseModel=false` 只走规则压缩。
  - 非跨天的普通 `Tick` 只有在待压事件数 ≥`BufferEvents`（默认 40）**或**估算 runes ≥`BufferRunes`（默认 3000）时压；跨天／`FoldNow` 强制压。
- **输入来源**：`hub.Recent(2000)` 中序号 > `LastSummarizedSeq` 的事件；剔除 `VisibilityDebug`、功能不在 `memRoundFunctions` 的事件、空文本。每条先经 `localizeEventText` → `simpleEventLine(agent, e.LineWith(agent))`，把
  `[YYYY-MM-DD][HH:MM][项目][功能][对象]：正文` 收成 `YYYY-MM-DD HH:MM 对象：正文`；最后整段按 rune 截 **6000**。不读人格或聊天历史快照；输入就是待压 hub 行。
- **模型**：调用时重读 `llm.json`；`small_model` 非空否则 `model`；需 Key。走 `callSmallModel`（`temperature:0.2`、`max_tokens:900`），外层 ctx 12 秒。
- **输出给谁**：`cleanSummaryLines(out, 8, DailyRunes)` 清洗后追加到 `<agent>/entity/memory/daily/YYYY.MM.DD.md`，每行前加 `- `；更新 `entity/state/memory.json`。每日摘要由 `MemLayers.SummaryBlock` 读入主聊天提示词的「信息统筹日志摘要」层（`kernel.go:538,584`）；旧日摘要还会折叠到 `mine.jsonl`（[我的记忆]）。失败、无 Key、超时、空返回 → `ruleCompressEvents` 规则压缩，不阻塞聊天。

### 2.2 提示词全文

**System（`memoryCompressSystem`，`memory_pipeline.go:252-257`）**

```text
你是记忆整理器。把下面的流水压成给当事人以后翻看的摘要：
- 第一人称「我」，其他人用流水里对他们的称呼；
- 每行一句，最多八行，同一件事合并成一行；
- 只留人物、承诺、偏好、正在做的事、还没结束的事；
- 状态、网络、报错、调试、数字都不要；
- 不要标题，不要编号，不要解释，只输出正文行。
```

**User（`memory_pipeline.go:268-276`）**

无固定前缀、无 JSON 包装；每条事件一行，整段 trim 到 6000 runes：

```text
{{事件 1：YYYY-MM-DD HH:MM 对象：正文}}
{{事件 2：YYYY-MM-DD HH:MM 对象：正文}}
...
```

### 2.3 解析与约束

- `cleanSummaryLines`（283-307）：`TrimSpace`；去首尾三反引号围栏；逐行去空白、去行首 `-*0123456789.、) `；每行超 120 runes 截断；最多 8 行；若拼接后超过 `DailyRunes`，保留前 `len(lines)/2+1` 行。没有模型 JSON 约束。
- 失败时 `p.state.Failures++`，走规则压缩；若规则压缩结果也为空，仍会把 `LastSummarizedSeq` 推进到本批最后事件，避免重复压同一批。

---

## 3. 回忆判断闸门（recall classifier）

### 3.1 身份、触发、输入、模型、输出

- **调用点**：`kernel.go:672`（`classifyRecall`）；`callSmallModel`；system 在 `recallgate.go:196-207`。
- **状态**：**生产调用**，条件触发。
- **触发**：每条主聊天用户输入先 `PlanRecall(text)`（纯规则）。只有结果 `Kind == "maybe"` 才调模型——即：没有否定词、不是祈使提醒、没有明确回忆线索词，但有时间或对象线索且是问句。有明确线索（`direct`）或只有线索无实质（`clarify`）都不调模型。`classifyRecall` 按原句文本缓存；成功和失败都写缓存（失败写规则结果），所以同句不重复调用。
- **输入来源**：当前用户原句 `text`；`recent`＝`k.memLayers.LiveWindow(k.hub.Recent(12), k.agent, time.Now())`。此调用发生在当前用户事件写入 hub **之前**（`kernel.go:504-515`），因此 `recent` 只含先前事件；当前句另放在「这一句」。模型调用外层 ctx 2.5 秒。
- **模型**：`small_model` 非空否则 `model`；需 Key；`callSmallModel`（`temperature:0.2`、`max_tokens:900`）。无 Key 直接返回规则计划。
- **输出给谁**：`parseRecallGate` 得到 `RecallPlan` 返回给聊天回合，决定是否读旧事、读哪段、如何组装主聊天提示词；只有模型改变规则判定的 `Kind` 时额外写一条 hub「直觉」：`[直觉][我]：我觉出她在问过去的事。` 或 `我觉出她不是真的在问过去。`（`FuncSmallBrain`，`Source:"intuition"`，不直接发给用户）。

### 3.2 提示词全文

**System（`recallGateSystem`，`recallgate.go:196-207`）**

```text
你是一个回忆判断器。看清这一句是不是在让智能体回想过去的事，以及到底指哪件事。

只输出一个 JSON 对象，不要解释、不要代码块：
{"recall": true 或 false, "when": "原句里的时间词，没有就空", "about": "要回忆的那件事，两三个词", "why": "一句话理由"}

规则：
- 只是随口说「记得带伞」「别忘了吃饭」这类提醒，recall 为 false。
- 句子在说「我不记得了」「想不起来了」，recall 为 false。
- 只有真的在问过去的事，才 recall 为 true。
- about 必须是句子或材料里能对上的东西，不能自己编；对不上就留空。
- when 只能抄原句里出现的时间词，不能推算、不能补。
- 不要重复用户原句，不要把整句抄进 about。
```

**User（`kernel.go:669`）**

代码：`"最近的对话：\n" + recent + "\n\n这一句：" + text`

```text
最近的对话：
{{recent：与此前 hub 的 LiveWindow，可能为空}}

这一句：{{text}}
```

### 3.3 解析与约束

- `parseRecallGate`（`recallgate.go:217-252`）取输出第一个 `{` 到最后一个 `}` 做 JSON；无对象／坏 JSON → 返回原规则计划（实现先把 `out.From="model"`，坏输出仍直接返回；调用方继续按原 `Kind`；失败不会写直觉事件）。
- 字段：`recall bool`、`when string`、`about string`、`why string`。
- `recall=false` → `Kind:"skip"`、`Why:"model:no"`。
- `about` trim 后不足 2 runes，或命中 `recallStopTerms` 停用词 → `Kind:"clarify"`、`Why:"model:thin"`。
- 否则 `Kind:"direct"`；`about`→`Arg`；`when` trim 后超过 20 runes 视为无，回落规则抽到的 `base.When`；`Why:"model:"+why`。
- 无 JSON 代码块要求，但解析器能容忍前后杂字（取首尾花括号）。

---

## 4. 小脑情绪裁判（BrainEval）

### 4.1 身份、触发、输入、模型、输出

- **调用点**：`braineval.go:325`（`BraEval.Evaluate`）→ `callSmallModel`；system 在 `:41-58`；user 由 `:287-317 buildInput` 拼。
- **状态**：**生产调用，并非仅测试／开发评估**。`main.go:444` 在实际智能体进程 `NewKernel` 后调用 `kernel.EnableBrainEval(true)`；`BraEval.Enabled()` 返回「进程开关 `b.enabled` **或** `mind.json.enabled`」。因此生产进程启动后，即使 `mind.json` 默认 `{"enabled":false,"shadow":true}`，评估仍会调用模型；`mind.json` 的 `enabled` 与 `shadow` 只决定 `Writing()`（`enabled && !shadow`）是否真正 `ApplyBands` 写情绪，否则走 `PreviewBands` 只预览。**默认配置的实际行为是「调模型＋只预览＋记账」**。测试默认不调 `EnableBrainEval`，故不污染计数。
- **触发**：
  - `Kernel.Chat` 收到用户输入时 `noteBrainRound(text)`（`kernel.go:525`；`braineval.go:618-627`）追加一行 `[用户称呼]：正文`。
  - 助手回复经由前端回执后 `finishReply` → `appendAssistantWith`（`kernel.go:933`）调 `finishBrainRound` 追加 `[我]：正文`。
  - 一轮＝**两次「收到→回复」**（`roundExchanges >= 2`）才 `flushBrainRound("round")`；不足两次的半轮由 30 分钟定时器 `dropHalfRound` 丢弃；收到新消息会重置该定时器。`Enabled()` 为假或正文空白则不记。只覆盖正常聊天／回忆回复；主动开口直接写历史，不走 `finishBrainRound`。
  - `evaluateRound`（`braineval.go:682-758`）：需 Key 且 `hub.LastSeq()>0`；后台 goroutine，15 秒超时；同一 `seq` 有新旧去重 `beLatest`。
- **输入来源**：
  - `persona`＝`k.system`（`readPersona`，`persona.md`，最多 4000 runes；`buildInput` 再截前 **600**）。
  - `emo, reason`＝`k.emotion.DisplaySnapshot()`：12 情绪显示点（内部单位换算后保留 1 位小数）与理智值（保留 1 位小数）。
  - `hub`＝`hubLinesForEval(12)`：最近 6 小时内最多 24 条（`n*2`）hub 事件，去 `VisibilityDebug`，用 `e.LineWith(agent)` 原文，取最后 **12** 行。
  - `lastLine`＝上一次 `braineval.json` 记录的 `last.line`（若有），`buildInput` 截 60。
  - `round`＝上述本轮用户行与助手行，按追加顺序。
- **模型**：`small_model → model`；`callSmallModel`（`temperature:0.2`、`max_tokens:900`），ctx 15 秒。
- **输出给谁**：
  - 写 `entity/state/braineval.json`（calls/failures/last/recent 等）并追加 `entity/state/braineval.jsonl`。
  - 若 `Writing()`：按结果改情绪（`ApplyBands`）；否则只算预览（`PreviewBands`）。随后按最近 6 轮更新 `mind.json` 的暂停／恢复状态。
  - `thought := braEvalThought(res.Line)`；`Line` 空则用 `Why` 转成括号内的念头。
  - 若有 `thought`：写 hub `FuncSmallBrain`（直觉）Text≤80，`IntentHint`，`MemorySkip`，`Source:"intuition"`。
  - 若 `thought` 或 `summary` 非空：写 hub `FuncBrain`，Text 只放 `thought`（不带上限括号），数值摘要放 `Summary`（仅人看，不进提示词），`VisibilityAgent`，`MemorySkip`，`Source:"braineval"`。
  - `res.Reflect=true` → 触发 §5 的 `reflectOnEval`；`maybeSelfExcite` 只在 `Reflect=false` 时可能触发 §8。

### 4.2 提示词全文

**System（`braEvalSystem`，`braineval.go:41-58`）**

```text
你是一个情绪判断器，只为同一个角色服务。你不扮演角色，不写对话。
你收到的是：这个角色的人格节选、她现在的情绪读数、最近发生的事、以及这一轮对话（可能有一句，也可能有几轮）。
请判断：这一轮对话让她哪些情绪往哪走、走多少，以及理智往哪走；按整轮合起来算，不要逐句叠加。

规则：
- 只判断「被影响」的方向和强度，不重设绝对值；没波动就输出空的 changes。
- 情绪只能用这 12 个键：快乐 joy、爱意 love、自豪 pride、愤怒 anger、焦虑 anxiety、恐惧 fear、悲伤 sadness、内疚 shame、厌恶 disgust、嫉妒 envy、惊讶 surprise、困惑 confusion。
- 每个键给整数档 1–5（正数=升高，负数=降低）：1 只用于轻微、低强度的波动；2–3 是常规档，普通事件请优先给 2 或 3；4–5 强弱档只用于确实强烈、非常在意的情绪，不要为了表现而轻易给 4–5 档。
- 一轮里所有情绪档位的绝对值加起来不超过 8；大多数日常回合用 1–3 档，只有真正在意的事才给 4–5 档。
- 示例：普通聊天或小进展给 1~2 档；明确被夸、被冷落等给 2~3 档；强烈争吵或重大打击才给 4~5 档。
- 理智 reason 给整数 −3…+3（负数=更乱、更正数=更稳）。
- why 写一句不超过 20 字的理由，只给开发者看。
- line 可选：只有她会有明显的自我感受时才写一句不超过 40 字的第一人称内心话；称呼对方用「对方」，不要出现「你/您/她/他/TA」，不要出现数字。
- reflect：只有当本轮最后一次是「智能体说」、且已经 2 分钟没人回时才写 true，其余一律 false。
- 只输出一个 JSON 对象，不要标题、不要解释、不要代码块之外的字。

输出格式：
{"changes":{"anger":2},"reason":-1,"why":"被直接否定","line":"他又这样说，我不太想接话。"}
```

**User（`BraEval.buildInput`，`braineval.go:287-317`）**

固定结构如下；`{{...}}` 是插值：

```text
【她是谁（节选）】
{{persona：TrimSpace 后按 rune 截 600}}

【她现在的情绪（显示点）】
anger 愤怒 {{emo["anger"]，格式 %.1f}}
anxiety 焦虑 {{emo["anxiety"]，格式 %.1f}}
confusion 困惑 {{emo["confusion"]，格式 %.1f}}
disgust 厌恶 {{emo["disgust"]，格式 %.1f}}
envy 嫉妒 {{emo["envy"]，格式 %.1f}}
fear 恐惧 {{emo["fear"]，格式 %.1f}}
joy 快乐 {{emo["joy"]，格式 %.1f}}
love 爱意 {{emo["love"]，格式 %.1f}}
pride 自豪 {{emo["pride"]，格式 %.1f}}
sadness 悲伤 {{emo["sadness"]，格式 %.1f}}
shame 内疚 {{emo["shame"]，格式 %.1f}}
surprise 惊讶 {{emo["surprise"]，格式 %.1f}}
reason 理智 {{reason，格式 %.1f}}

```

上述最后一行 `reason 理智 …` 结束后，按顺序插入以下可选段与必选段（各段前均有一个空行；段内每条末尾都有换行）：

[可选，仅 `len(hub)>0`]

```text
【最近发生（信息统筹，旧→新）】
{{hub[0]}}
{{hub[1]}}
...
```

[可选，仅 `TrimSpace(lastLine)!=""`]

```text
【她上一句内心话（只作参考，别顺着它继续放大）】
{{lastLine：原值按 rune 截 60（仅当 TrimSpace 非空时插入）}}
```

[必选，接在后面]

```text
【这一轮要判断的对话（旧→新）】
{{round[0]：TrimSpace}}
{{round[1]：TrimSpace}}
...

只输出 JSON。
```

排序与行组成依据：`buildInput` 将 `emotionKeys` 排序为上述字典序，逐行 `fmt.Sprintf("%s %s %.1f\n", key, emotionNames[key], emo[key])`；`round` 的每一行由 `noteBrainRound` 写成 `"["+slotLabel(agent, ActorUser)+"]："+TrimSpace(text)`，由 `finishBrainRound` 写成 `"["+slotLabel(agent, ActorAgent)+"]："+TrimSpace(text)`（`slotLabel` 对自己是 `我`，未设置昵称／昵称冲突时用户是 `用户`）。

### 4.3 解析与约束

- `ParseBraEval`（`braineval.go:218-268`）：允许围栏，取首 `{` 到尾 `}`；坏 JSON 报错，聊天不受影响。
- `changes` 只保留 `emotionKeys` 中的键；每值 clamp 到 `[-5,5]`，0 丢弃；按 `emotionKeys` 顺序累加绝对值，总和超过 **8** 的后续档位直接丢弃；`reason` clamp 到 `[-3,3]`；`why` trim 后按 rune 截 20；`line` 经 `sanitizeReflection`（含 `unwrapModelJSON`、去引号、折叠换行、按 rune 截 40；包含 `你/您/她/他/TA/ta` 则整句丢弃）；`reflect` 原样取 bool。
- 若 `changes` 为空、`reason==0`、`line==""` 且 `!reflect`，报「判断结果没有任何变化」；调用方只记失败，不写结果。
- 写入的 `summary` 由 `braEvalSummaryLine` 生成，例如 `愤怒 +2、理智 -1`；仅供人看，不进模型。

---

## 5. 反思／反刍：一句内心话（reflection）

### 5.1 两个入口，一个是真生产，一个是死路径

- **调用点**：`reflect.go:243`（`reflectOnEval`，生产可达）与 `reflect.go:307`（`reflectOnce`，当前全仓无调用方）。
- **状态**：
  - `reflectOnEval`：**生产调用**，由 §4 的 `evaluateRound` 在 `res.Reflect == true` 时 `go k.reflectOnEval(now)`（`braineval.go:753-755`）。
  - `reflectOnce` / `StartReflection`：**代码存在，但当前没有任何生产或测试调用方**；`main.go:469` 只有一段注释，实际没有调用 `StartReflection`。`reflectOnce` 里的「在线、沉默 2 分钟、20 秒检查」条件因此当前不生效。两类入口共用同一提示词，本卷一并保留，避免后续接线时遗漏。
- **模型（关键）**：两处都调 `callChatCompletion`，最终使用 **`cfg.Model` 主模型**，不是 `small_model`。虽然注释写「小脑」「written to the small brain」，实际模型槽位是主配置；HTTP 仍走通用聊天客户端（无 `temperature`/`max_tokens`），ctx 20 秒，需 Key。
- **触发／条件**：
  - `reflectOnEval(now)`（`reflect.go:218-264`）：从最近 24 小时 hub 找「最后一条 `FuncChat` 且 `Source=="chat"` 的智能体行，且其后没有更新的用户聊天行」；需 `LastReplySeq != seq`；距上次反思不足 10 分钟则跳过；无 Key 直接返回。注意此入口**没有**单独检查 `presence==online`，也没有显式检查「已满 2 分钟」——这些由 §4 提示词里的 `reflect` 规则让模型判断；`reflectCandidate` 只检查最后一条是否智能体、其后无用户。
  - `reflectOnce`（`reflect.go:284-335`）：`presence.State == PresenceOnline`；`reflectCandidate` 成立；`now - 最后智能体聊天时间 >= 2 分钟`；该 `seq` 未反思过；距上次反思 ≥10 分钟。失败时会把 `LastReplySeq` 设为当前 `seq` 并记 `LastAt`，避免每 20 秒重试。
- **输入来源**：只有 `reflectionSystem(agent)` 与固定 user 句；不带人格正文、历史、hub、记忆。`name`＝`TrimSpace(a.Name)`，为空回落 `这个智能体`。
- **输出给谁**：`sanitizeReflection` → `ensureQuestion` → 若失败／空则按入口处理；成功后写 hub：`Function:FuncBrain`、`Actor:ActorAgent`、`Text:line`、`KnowledgeInteroception`、`Importance:1`、`MemorySkip`、`VisibilityAgent`、`Source:"reflect"`。**不发到聊天、不写长期记忆**；只在信息统筹／提示词可见，供之后读取。`reflectOnEval` 成功写完后还要再确认模型思考期间没有新用户聊天；若已有新消息则丢弃。

### 5.2 提示词全文

**System（`reflectionSystem(agent)`，`reflect.go:117-128`；`{{name}}` 为插值）**

```text
你在写{{name}}的内心独白。
刚说完一句话，对方还没有回。
只写一句自己心里的问句，不超过三十个字，第一人称，用「我」和「对方」，不要用「你」「您」「她」「他」「TA」。
以「？」结尾；这是自言自语，不是向对方提问，不要请求回答，不要祈使句。
不要解释，不要旁白，不要引号，不要表情符号；不要安排下一步动作。
只输出这一句。
```

**User（两处相同，`reflect.go:243-245,307-309`）**

```text
（对方没有再说话。）
```

### 5.3 解析与约束

- `sanitizeReflection`（`reflect.go:186-202`）：`unwrapModelJSON` 可拆 `{"output"|"line"|"text"|"content"|"reply"|"message":"..."}` 的一层包装；`TrimSpace`；去首尾 `"'“”‘’「」『』`；`collapseBreaks` 合并换行；`strings.Join(strings.Fields(s)," ")` 压成一行；按 rune 截 **40**（提示词要求 30）；含 `你`、`您`、`她`、`他`、`TA`、`ta` 任一即整句丢弃。
- `ensureQuestion`（205-215）：去尾部空白及 `。.！!…`；若末尾不是 `？` 或 `?` 则追加 `？`。
- 没有 JSON 输出要求；最终内容是一个问句。

---

## 6. 关系网观察器（relation_observer）

### 6.1 身份、触发、输入、模型、输出

- **调用点**：`relation_observer.go:125`；system 在 `:121-123`；user 在 `:124`。
- **状态**：**生产调用**，后台批处理；不阻塞、不返回错误。
- **触发**：主聊天成功生成回复后，`kernel.go:639-643` 开 goroutine 调 `observeRelationTurn`，外层 ctx 30 秒；仅当用户文本非空才收观察。每轮 `add` 一条；当批内达到 **4 条**，或当前时间距首条 ≥ **10 分钟**（只在下一轮 `add` 时检查，无独立定时器）就 `take` 并尝试落一次。每小时最多 6 次；`allowCall` 在调用前先记一次时间，所以失败也占名额。若 SmallModel 为空，批次已被取走但直接返回，等于丢弃。
- **输入来源**：
  - 观察对象固定 `ObjectID:"user:owner"`；`Display`＝`agent.UserNickname`（实际未用于提示词的观察行）。
  - 每条 `Text`＝本轮用户原文；若回复非空追加 `" → " + trimRunes(reply,120)`。
  - 现有对象卡：`Store.RelationCards(slug)`，拼 `relationCardsBrief`：每张 `「Display」(ID) 关系：Relation；感觉：Feel\n`，整段 trim 到 800；无卡为 `（暂无）`。
  - 观察行：`- [HH:MM] user:owner：Text`，多条用 `\n` 连接。
- **模型（关键）**：**仅 `cfg.SmallModel`**。`model := TrimSpace(cfg.SmallModel)`；为空或 APIKey 为空直接 return；**不回落主模型**。随后 `callChatCompletion(ctx, callCfg(cfg, model), system, user)`，把 `cfg.Model` 覆盖为小模型名，带外层 30 秒 ctx；无 `temperature`/`max_tokens`；只发一条 user，不带主 system 或聊天历史。
- **输出给谁**：不写 hub、不发聊天。解析 JSON 为 `cards` 与 `diary`；对每个非空 `id` 的卡 `UpsertRelationCard`（`kind` 从 id 前缀取；`LastSeenAt=now`），若有 `diary` 且 `text` 非空则 `AppendDiary`（空 `at` 补 now，`Source:"observer"`，`Model:model`）。失败（含 JSON 不合）整批丢弃并记 `relationDegraded`/debug 日志；对象卡会进入 §11 的 `RelationLayer` 主提示词层，日记给面板读取。

### 6.2 提示词全文

**System（`relation_observer.go:121-123`，三行拼接）**

```text
你是记忆整理器。只输出一个 JSON 对象，不要解释、不要代码块。
格式：{"cards":[{"id":"user:owner","display":"称呼","relation":"关系（≤60字，可空）","feel":"感觉（可空）","facts":[{"k":"要点","v":"值"}]}],"diary":{"title":"标题（可空）","text":"当天值得记住的一段（≤200字）","importance":3}}
规则：facts 只写有证据的新事实，每条一个要点；没有新事实就不写 cards；日记只写重要的事，importance 取 3-5，普通寒暄返回 null。
```

**User（`relation_observer.go:124`）**

代码：``"对象卡现状：\n" + current + "\n\n这一批观察：\n" + strings.Join(lines, "\n")``

```text
对象卡现状：
{{current：relationCardsBrief，无卡时“（暂无）”，最多 800 runes}}

这一批观察：
- [{{HH:MM}}] user:owner：{{user_text}} → {{trimRunes(reply,120)}}
- [{{HH:MM}}] user:owner：{{user_text}}
...
```

### 6.3 解析与约束

- 提示词要求纯 JSON；`stripCodeFence` 仍容忍 ```json 围栏与首尾空白；`json.Unmarshal` 失败即丢弃整批。
- `cards` 元素字段：`id/display/relation/feel/facts[{k,v}]`；空 id 忽略。`diary` 字段：`title/text/importance`；`diary=null` 允许；`text` 空忽略。
- 代码不强制 `importance` 只能 3-5（仅提示词约束），也不在这里校验理由；对象卡规范化由 `UpsertRelationCard` 做。
- 失败时调用方 `noteRelationObserverError` 写内存降级原因与 debug 日志，不通知用户。

---


---

## 8. 结轮自激：心里的一句嘟囔（self-excite / mind）

### 8.1 身份、触发、输入、模型、输出

- **调用点**：`mind.go:193`（`maybeSelfExcite`）→ `callSmallModel`；system 在 `:145-155`；user 复用 `BraEval.buildInput`。
- **状态**：**生产调用**，与 §4 同一个 `BraEval.Enabled()` 开关；`runAgent` 的进程开关默认打开。
- **触发**：§4 `evaluateRound` 成功后调用 `maybeSelfExcite(res, now)`（`braineval.go:756`）。以下任一则跳过：`res.Reflect == true`（本轮改走反思）、`BraEval` 未启用、`mind.json` 的 `Paused == true`、距上次自激不足 **90 秒**、随机数 `rand.Float64() >= 0.5`（50% 概率）、无 API Key。通过后读取当前情绪、hub、人格，后台 goroutine 15 秒超时。
- **输入来源**：
  - `persona`＝`k.system`；
  - `emo, reason`＝当前 `DisplaySnapshot()`；
  - `hub`＝`hubLinesForEval(12)`（同 §4）；
  - `lastLine`＝`k.lastBrainEvalLine()`；
  - `round` 不是真实回合，而是写死的一行：`（这一轮说完了。）`。`buildInput` 仍按 §4 的完整结构拼，最后一段标题「【这一轮要判断的对话（旧→新）】」下就是这一行。
- **模型**：`small_model` 非空否则 `model`；`callSmallModel`（`temperature:0.2`、`max_tokens:900`）；15 秒 ctx。
- **输出给谁**：`sanitizeReflection(raw)` 再按 rune 截 40；空则丢弃。成功后写 hub：`Function:FuncBrain`、`Actor:ActorAgent`、`Text:line`、`KnowledgeInteroception`、`Importance:1`、`MemorySkip`、`VisibilityAgent`、`Source:"self"`；更新 `mind.json` 的 `selfAt`、`selfCount`。**不发聊天、不写长期记忆**，只作「大脑」中可见的念头。

### 8.2 提示词全文

**System（`selfExciteSystem(agent)`，`mind.go:145-155`；`{{name}}` 为插值）**

```text
你在写{{name}}心里的一句嘟囔。
只写一句，不超过三十个字，第一人称，用「我」和「对方」，不要用「你」「您」「她」「他」「TA」。
可以是陈述，也可以是自问；不是对对方说话，不要请求回答，不要祈使，不要安排动作。
不要解释，不要旁白，不要引号，不要表情符号，不要数字。
只输出这一句。
```

**User**：完全按 §4.2 的 `buildInput` 结构渲染，区别仅在于：

```text
【这一轮要判断的对话（旧→新）】
（这一轮说完了。）

只输出 JSON。
```

（其余「她是谁（节选）」仍 600 runes；12 情绪行、`reason`、可选 hub、可选上一句内心话都一样。末尾「只输出 JSON。」是共享 builder 的原文，尽管本角色实际输出自然语言，不是 JSON。这是源码现状，不应自行删改。）

### 8.3 解析与约束

- 没有 JSON 解析；`sanitizeReflection` 会容忍外层 JSON 字段包装，但最终要求自然语言一句。
- 去引号、压成一行、按 rune 截 40；含 `你/您/她/他/TA/ta` 整句丢弃。**不**调用 `ensureQuestion`，因此可以是陈述或自问，不强制问号。
- 过短/空不检查；任何非空通过 sanitize 的句子都会写 hub。

---


---

# 第三卷　动作模型（身体动作选择器）

> 身体动作选择器是唯一动作模型；立绘 AI 接线不属于动作模型，它的全文按新归类放在第四卷保姆接线分支。以下保留完整现役说明和原文，并附源码里仍存在但已停用的旧身体词表提示。

## 1. 角色 A：身体动作选择器（动作接管模型）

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
你是角色的身体动作选择器。根据给出的性格、情绪、场景、事件和当前可用形，选择最合适的一个形；不需要动作时选 none。行为用简短中文描述，不超过 24 个字。只输出一个 JSON 对象，不要 Markdown，不要解释：{"shape":"形id 或 none","behavior":"简短行为"}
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

1. **前端词汇表**：`frontend/src/emotion-visual/body/bridge.ts:84-141` `buildBodyVocabulary(stage)`：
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
- 渲染端 `applyBodyCommand` 执行 `action`（`frontend/src/emotion-visual/body/bridge.ts:278-292`）→ `body.enterLibraryAction` → 形真正开始后，从 `BodyRuntime` 的形起点队列取 `ShapeStart`；`shapeEvent()` 由前端措辞表生成 `{id:"action:<id>", label:"<行为短句>"}`（`frontend/src/emotion-visual/body/action-log.ts:427-439`）。例：`small_nod` 的默认句是 `轻轻点了点头。`，在 `joy` 下为 `高兴地点了点头。`（`action-log.ts:44-47`）；未登记模板用 `summary`/`label` 兜底（`action-log.ts:417-424`）。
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


---

# 第四卷　保姆模型（创建分支＋接线分支）

> 保姆创建向导的五处调用全文如下。其后的接线分支是立绘 AI 接线，按用户四类归属是保姆分支，不是动作模型；`/wake up bab_nanny` 当前是纯代码事实窗，没有模型提示词。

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

---

## 保姆接线分支：立绘 AI 接线（原属旧动作卷 §2，全文移入本卷）

> 原文件标题“角色 B：立绘接线视觉模型（保姆 AI 接线）”。按其实际调用方与用途，它是保姆的视觉标定分支，不属动作模型。以下为原文；小节号沿用原 03 卷。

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


---

# 附录　尚无文字的空白槽（不是现成提示词）

以下只在归属表里登记“未来要有文字”，现在源码里没有可直接沿用的现成合格内容；本次没有写任何新词，不能当提示词原文使用。

- **智能体 G-01..G-14：** 信息统筹读法、能力/回复/调用总则、关系网/记事本/文件夹说明、若干功能描述和功能指令、状态与心情条件短句、未来摘要/旧事读投影。
- **脑模型 B-G01..B-G07：** 写记忆、写长期记忆、独立写关系网、独立写记事本；另有摘要分块内部阶段可选，评估后内心话和回忆“直觉”叙事条件性不建。
- **动作模型 M-G01..M-G08：** 只选语义动作的新职责、动作目录用法、会话窗口、唯一 action 输出契约、防注入、占位符规则等；旧选形提示不能填。
- **保姆 N-G01、N-G04：** 仅为可选（保姆本体对话、创建统一角色 system）；N-G02/03是输入/声明缺口不是提示词。信息统筹核对卷的 C-G 是交叉索引，不重复计数。

完整编号、处置、依赖与待用户拍板项见 [05-提示词归属与空白总表.md](05-提示词归属与空白总表.md)。
