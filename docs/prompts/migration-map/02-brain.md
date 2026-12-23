# 02 · 脑模型提示词迁移映射

> **2026-12-23 补记（记忆 / `[回忆]`）：** 本卷为 `689fce7` 基线。B-04 的 `recallGateSystem` 是用户对话侧旧闸门，System 首句「回想过去的事」已随 `[回想]`→`[回忆]` 改名改为「回忆过去的事」；`[回忆]` 窗口（工具 `recall`）已落地且不再依赖此闸门，可按总目/日期/功能/关键词查询，结果写成第一人称 `[回忆][我]`（`MemorySkip`、`source=recall-result`），不再写 `[回忆][结果]`。旧 `mine` / `# 我想起来了` 自动召回层已退场；Memory 统计统一为 `MemoryTotals`（时间线条目 + 旧日日志行）。详见 [docs/memory-catalog.md](../../memory-catalog.md) 与全量总集 2026-12-23 补记。

> 2026-12-21 · 只读清点；未改源码、现役提示词或迁移实现，只新增本文件。
> 依据：[总方案 §四、§七、§八](../../plans/2026-12-21-四类模型逻辑重构方案.md)、[00-按四类模型重审](../00-按四类模型重审.md) §二/§四、[02-brain 逻辑方案](../../plans/2026-12-21-四类模型逻辑重构方案/02-brain.md)；原文见 [02-brain-other.md](../02-brain-other.md) §1–§8。
> 源码基线：`689fce7`（行为；当前 HEAD 仅文档提交）。涉及 `smallbrain.go`、`memory_pipeline.go`、`recallgate.go`、`kernel.go`、`braineval.go`、`reflect.go`、`relation_observer.go`、`mind.go`、`main.go`。

**读法、编号**

- `B-xx` = 一个现役脑提示词单位（含它自己的 system、user 与输出约束；按调用族/职责计，不把 system、user 各编一号）；`B-Gxx` = 空白/缺口，不是现役模板，**不加入 B 总数**。
- 口径：**9 个 B 单位覆盖 00 §二 Brain 的 10 个调用表达式**。B-01 含两个调用表达式（单块/多块合并）和两种 user 变体；B-02 是一块；B-06/B-07 共用同一个 `reflectionSystem` 模板但路径不同，B-07 无调用方。**不按 HTTP 次数计。**
- 目标分支名沿用 02-brain/总方案 §四的**候选名**：写摘要、写记忆、写长期记忆、写情绪、写反思、写关系网、写记事本、回忆判断、结轮自念；是否保留全部、是否新增记事本/保留两条辅助，由总方案 §八.5 与 D4/D5/D6 决定，**9 不是已定规格**。
- 处置口径：**原串暂用** = 本轮不改该段文字，只改归属/槽/输入源/落点，重写轮再改（旧代词/称呼仍在重写清单，不等同合规）；**拆改** = 只保留同一职责的主体段作过渡，删除混入的其它职责并改写输入，不能整串沿用；**拆分重写** = 一条串服务多个 sink，原串停用，拆成独立提示且文字须重写，拆出片段只作起草素材；**移除** = 整条不再进入目标；**空白** = 无现存可用文字，文字必须新写（本表不写新措辞）。
- 现役可达性（基线）：B-01 阈值/CLI；B-02 仅 B-01 多块；B-03 启动、定时、回复后、立即整理；B-04 规则门 `maybe`；B-05、B-09 由进程开关打开（默认 shadow 也调模型）；B-06 由 B-05 的 `res.Reflect` 触发；B-07 无 caller；B-08 观察批且 `small_model` 非空。

## 0. 总数核对（先看）

| 项 | 数量 | 明细 |
|---|---:|---|
| 现存 B-xx 单位 | **9** | B-01..B-09 |
| 对应 Brain 调用表达式 | **10** | B-01 :164/:180（2）；B-02 :172；B-03 :276；B-04 :672；B-05 :325；B-06 :243；B-07 :307（无 caller）；B-08 :125；B-09 :193 |
| ① 保留位属（含拆改/拆分） | **6** | B-03、B-04、B-05、B-06、B-08、B-09 |
| ② 整单位移除/合并 | **3** | B-01、B-02、B-07；B-05 部分段、B-08 整串拆分不另计 |
| ①+② | **9** | 6+3=9；无漏计/重计 |
| ③ B-G 空白/缺口 | **7** | 核心缺口 4（B-G01..04）；可选内部阶段 1（B-G05）；条件性、默认不建 2（B-G06..07） |
| 不属本角色（不编号） | **3 场景** | queryToolHop、proactive、moduleReply → Agent；主聊天在 01 卷，不重复 |

- 00 §二口径对照：Brain 10 = SmallBrain 3 + 每日压缩 1 + 回忆闸门 1 + BrainEval 1 + 反思 2 + 关系观察 1 + 自激 1。本表全部覆盖；动作 1、保姆 6、Agent 4 不在本文计数。
- 目标候选覆盖见 §6；B-G 不是分支，B-G05 是内部阶段，B-G06/07 只有用户批准保留相应叙事时才建。

### 0.1 现役调用点、槽位、触发与落点（基线证据，不是目标）

| ID | 现役调用表达式 | 当前模型槽 | 当前触发 | 当前落点 / 消费 |
|---|---|---|---|---|
| B-01 | `smallbrain.go:164`、`:180` `callSmallModel` | `small_model→model` | `maybeDigest` 阈值/CLI；多块时先经 B-02 | `entity/memory/_summary/`；当前不进 Agent 主提示 |
| B-02 | `smallbrain.go:172` `callSmallModel` | `small_model→model` | 仅 B-01 文本分块 >1 时逐块 | 只作为 B-01 合并输入，无外部落点 |
| B-03 | `memory_pipeline.go:276` `callSmallModel` | `small_model→model` | 启动 Tick、10 分钟、每轮回复后、跨天、`FoldNow` | `entity/memory/daily/` → `SummaryBlock`（Agent）；失败规则回退 |
| B-04 | `kernel.go:672` `callSmallModel` | `small_model→model` | `PlanRecall` 返回 `maybe`；2.5s 超时、按句缓存 | 当轮 `RecallPlan`；模型改判时另写 Hub“直觉” |
| B-05 | `braineval.go:325` `callSmallModel` | `small_model→model` | `evaluateRound` 成轮；`Enabled()` = 进程开关或 `mind.json.enabled` | 预览/写入情绪 + Hub 直觉/思考 + 触发 B-06/B-09 |
| B-06 | `reflect.go:243` `callChatCompletion` | **主 `model`** | B-05 输出 `res.Reflect=true` 后异步；10 分钟冷却、每条回复一次 | Hub `Source=reflect`（`FuncBrain`，`MemorySkip`） |
| B-07 | `reflect.go:307` `callChatCompletion` | **主 `model`** | 无 caller；`StartReflection` 未被 `main.go` 调用（:469 仅注释） | 仅模板/测试辅助；无实际落点 |
| B-08 | `relation_observer.go:125` `callChatCompletion` | **只读 `small_model`**；空则不调、不回落 | 观察批达 4 条或首条起 10 分钟；每智能体每小时 ≤6 次 | 关系卡 `entity/relation/objects.json` + 记事本 `entity/notes/diary-*.jsonl` |
| B-09 | `mind.go:193` `callSmallModel` | `small_model→model` | B-05 成功后；`res.Reflect=false`、未暂停、90s 冷却、50% 概率 | Hub `Source=self`（`FuncBrain`，`MemorySkip`） |

> 上表是基线现状（与 00 §二、原文 02 卷一致）：B-07 是唯一无 caller 的模板；其余调用表达式当前可达，B-04/B-09 为条件可达。目标统一 Brain 槽、shadow 无副作用、单写者与幂等契约见 02-brain §2–§3；本映射只处理提示词单位去向。

## 1. ① 逻辑修复后：现存提示词当前位属（6 个单位）

下表只列目标仍保留位属的 B 单位；B-01/B-02/B-07 见 ②。目标 schema、输入、触发、槽位的完整契约以 02-brain §2 为准；本表只回答“这段现存提示词去哪、放在哪一段、暂留还是要拆改”。

| ID | 源位置（现役；原文卷） | 目标 branch | 目标位置：system / user / 输出 schema | 处置 | 状态与前提 |
|---|---|---|---|---|---|
| B-03 | 每日压缩 `memoryCompressSystem`（memory_pipeline.go:252-257）+ user 事件行（:268-276，调用 :276）；原文 02 §2.2；现写 daily，供 Agent 的 SummaryBlock | `brain.summary`（写摘要） | **system**：B-03 原 system 搬出管线，暂作唯一摘要提示；**user**：改为已提交记忆记录批（旧“Hub pending → simpleEventLine”换源）；**schema**：`SummaryDraft{period, lines[]}`；`cleanSummaryLines` 可暂用 | 原串暂用（system 主体）+ 输入换源/迁位 | 生产候选；**两套摘要选 B-03 作唯一底稿**，B-01/B-02 退役（见②）。读已提交记忆、写摘要仓库，管线和模型槽都迁出；迁移期旧 daily 消费者可暂留（D2），但不得喂 B2；是否 chunk 见 B-G05 |
| B-04 | 回忆判断 `recallGateSystem`（recallgate.go:196-207）+ user“最近的对话…这一句”（kernel.go:669；调用 :672）；原文 02 §3.2 | `brain.recall.judge`（回忆判断，辅助候选） | **system**：原串暂用；**user**：两段结构暂用，但 `recent` 改为调用方显式传入的有界只读快照（不直读 Active/Hub）；**schema**：`RecallDecision{recall, when?, about?, why?}`；不再产 Hub“直觉” | 原串暂用 + 迁位/去副作用 | 辅助候选，是否保留模型判断待 D6；保留则走 Brain 槽，2.5s 超时、按句缓存属代码；去掉 `kernel.go:684-693` 的直觉写入 |
| B-05 | `braEvalSystem`（braineval.go:41-58）+ `buildInput`（:287-317；调用 :325）；原文 02 §4.2；现输出 changes/reason/why/line/reflect | `brain.emotion`（写情绪） | **system**：只保留情绪判断主体（12 键/档位/理智/why/JSON 规则）作底稿；删除 `line` 可选输出、`reflect` 判定及含二者的输出示例；**user**：`buildInput` 重写为情绪输入（去掉“上一句内心话”块；`她是谁/她现在的情绪` 等标题改 AgentRef/中性）；**schema**：`EmotionDelta{changes, reasonDelta, why?}` | 拆改（不整串保留） | 生产候选；**不是整串移除**——若 D5 决定规则引擎独占写情绪，则 B-05 整条移入②待定。唯一写者/规则回退待 D5；shadow 应仅审计；`why` 只进审计，不再由代码转 Hub 念头 |
| B-06 | `reflectionSystem`（reflect.go:117-128）+ 固定 user（:243-245，`reflectOnEval`）；原文 02 §5.2；由 B-05 的 `res.Reflect` 触发，主 model | `brain.reflect`（写反思） | **system**：原串暂用，名字拼接改 AgentRef；**user**：固定句须改为/补上“最后一条智能体聊天 `{seq,at,text}` + 沉默事实”的输入（当前缺，重写）；**schema**：`InnerUtterance{text}` | 原串暂用（system）+ 输入重写 | 生产；改 Brain 槽，改确定性调度单入口（在线、无新消息、≥2 分钟、冷却、每条一次）；B-07 删除；只落 Hub `Source=reflect`，不进聊天/记忆；触发参数非文案 |
| B-08 | 关系观察器 system（relation_observer.go:121-123）+ user（:124；调用 :125）；原文 02 §6.2；一 JSON 同时 cards+diary，落关系与记事本 | `brain.relation`（写关系网）+ `brain.notes`（写记事本，候选） | **原串必须拆**：cards 指令/字段只可作 `brain.relation` 的 system 起草素材 → B-G03；diary 指令只可作 `brain.notes` 的 system 起草素材 → B-G04；**user**拆两套（现卡快照+观察批 / 记事本观察批）；**schema**：`RelationCardPatch[]` / `DiaryDraft`，互不携带 | 拆分重写（原复合串停用） | 两分支各自一次调用、Brain 槽、游标/幂等/失败域/ack；03 已允许多读者，是否采用及对象范围待 D4；原串不得以“暂时保留”为名继续一次写两库；只读面板与网关 no-route 红线保留 |
| B-09 | `selfExciteSystem`（mind.go:145-155）+ user 复用 `BraEval.buildInput`（mind.go:184；调用 :193）；原文 02 §8.2；B-05 成功后概率触发，写 Hub `Source=self` | `brain.self-talk`（结轮自念，辅助候选） | **system**：原串暂用，名字拼接改 AgentRef；**user**：取消共享 `buildInput`，改用本分支的结轮只读快照 builder（重写；不得沿用“只输出 JSON”尾句）；**schema**：`InnerUtterance{text}` | 原串暂用（system）+ 输入重写 | 保留与否待 D6；若保留，独立调度/冷却/概率、与情绪分支成功解耦；若不保留则整条移入②待定；不得再复用 B-05 输入拼装 |

**① 的判定要点（不另编号）**

- **两套摘要选 B-03**：B-03 在真实生产路径上（daily → Agent SummaryBlock）、输出短且有界、已被设置“立即整理”实际调用；B-01/B-02 的 `_summary` 断头、读旧 raw 文件且需 60k 分块/合并。B-03 搬出 `memoryPipeline` 作 `brain.summary` 底稿，管线只留缓冲/跨日/游标/规则 fallback（D3）；不是继续保留两套。
- **BrainEval 多职责拆分后是否整串移除**：否（推荐路径）。保留 B-05 的情绪判断主体作 `brain.emotion` 唯一现存底稿；`line/reflect` 段落与字段、`buildInput` 的上一句内心话块剥离（见②），由代码移除对应 Hub 写入和触发。若 D5 选规则引擎独占写情绪，则 B-05 整条进②。
- **B-08 没有“保留整串暂用”选项**：只要仍要求一次调用写关系卡+记事本，就违反单职责；必须拆。目标两篇独立提示 B-G03/B-G04 目前没有可用完整文本。B-04/B-09 是辅助候选而非确定分支；B-06 的输入缺口不构成新提示词单位，仍归 B-06。B-03/B-04/B-06/B-09 的“暂用”不免除重写清单（代词、AgentRef、输入事实缺失等）。

**① 的逐项补充（不改上表判定）**

- **B-03**：现 `daily/` 既写摘要又被 `SummaryBlock` 读入 Agent 主提示（kernel.go:538、584；memlayers.go:118-146）；`_summary` 不在主提示。改后旧 daily 只是迁移期独立旧消费者，不喂 B2；`FoldMemoryNow`/“立即整理”（appservice.go:443-449）应改走新写摘要分支，返回真实分支名，不能把旧管线称作 `brain.summary`。
- **B-04**：现 user 的 recent 直接来自 `memLayers.LiveWindow(k.hub.Recent(12))`（kernel.go:665-669），目标改由调用方传有界只读快照；2.5s/缓存/按句去重是代码，不是提示词。固定“直觉”句只是代码副作用（kernel.go:684-693），不在 B-04 提示文本里。
- **B-05**：现 `Enabled()` = 进程开关 OR `mind.enabled`（braineval.go:116-120）、`Writing()` = `enabled && !shadow`（:131-135）；所以 shadow 仍调模型、写 Hub、触发下游（:735-756）。目标改为分支 mode；这些副作用由代码迁移移除，不靠改文案。`line`/`reflect` 是输出协议的一部分，必须从 B-05 串和 schema 中删。
- **B-06**：现固定 user 只有“对方没有再说话”，不带被反思的发言；生产路径由 B-05 的 `res.Reflect` 触发（braineval.go:753-755）且走 main model。目标补 `lastAgentEvent` 输入、换 Brain 槽、由确定性调度触发；`reflectOnce`（B-07）是 dead path，不占用第二份提示。
- **B-08**：现槽位只认 `small_model`，空时批次已 `take` 再 return（relation_observer.go:99-113），等于丢批；目标的两分支各自调度/游标/失败域/ack。`TestGatewayHasNoRelationOrNotesRoutes` 与 AppService 只读（relation_gateway_test.go:12-65）必须保留，不能因拆分给模组开新路由。
- **B-09**：当前由 B-05 成功路径 `maybeSelfExcite`（braineval.go:756）触发；其 user 是 B-05 的 `buildInput`（含“只输出 JSON”尾句），目标要独立 builder/调度并去掉该尾句。是否保留该分支由 D6 定，而不是按现模板自动保留。

## 2. ② 将移除 / 合并的提示词（整单位 3 个；另含单位内拆分）

### 2.1 整单位移除 / 合并（计入 ② 的 3 个）

| ID | 源位置（现役；原文卷） | 处置 | 原因 | 并入 / 替代 |
|---|---|---|---|---|
| B-01 | `smallBrainSystem`（smallbrain.go:29-37）+ user 单块/合并（:164、:180-181）；原文 02 §1.2；写 `_summary/` | **移除**（不沿用文字） | 与 B-03 重复的“摘要”职责；读旧 raw `entity/memory`、输出 `_summary/` 当前不进 Agent 主提示；大输入需 60k 分块与二次合并；保留入口更多，且“立即整理”实际不调它。保留 B-03 即无需第二套 | 并入 B-03（写摘要）；“给以后翻看的摘要/保留人物承诺偏好未竟事”等只作重写语义参考，不照搬文字；单块/合并 user 一并停用 |
| B-02 | `smallBrainChunkSystem`（smallbrain.go:39-41）+ user 第 i/n 段（:172-173）；原文 02 §1.3；只服务 B-01 多块 | **移除** | 仅 B-01 的内部阶段，无独立 sink；B-01 不留则无调用对象；目标摘要先由 B-03 按有界批处理，不默认造新分块阶段 | B-03；如确认需要 map-reduce，另建内部阶段 B-G05（非新分支） |
| B-07 | `reflectOnce` 调用 B-06 同一 `reflectionSystem` + 固定 user（reflect.go:307-309）；原文 02 §5.2；`main.go:469` 只有注释，无 caller | **移除**（dead path，仅模板） | 与 B-06 同文且无调用方；保留会形成“情绪布尔触发/定时触发”两套入口、两套状态与配额；目标只能一个确定性调度入口 | B-06（唯一保留的反思入口）；`reflectOnce/StartReflection` 模板/函数随之退场 |

### 2.2 单位内拆分 / 剥离（原单位已在①计，不重复计数）

- **B-08 原串停用、拆成两次独立调用**：理由是同一次输出同时写 `entity/relation/objects.json` 与 `entity/notes/diary-*.jsonl`，一题双输出无法靠“拆几个字段”修好；替代为 `brain.relation`（B-G03）与 `brain.notes`（B-G04）。原来的合并 JSON 解析、`cards`/`diary` 双落库、旧观察批速率限制与丢批代码一起退役；不得旧观察器与新两分支同时写。
- **B-05 中剥离的其它职责**：`line`（可选输出+示例+对应 Hub“直觉/思考”写入）与 `reflect`（判定+字段+对 B-06/B-09 的触发）从串中删除；`buildInput` 的“上一句内心话”块删除；`why` 保留但只作审计字段，不再由 `braEvalThought` 转成 Hub 行。B-05 的情绪判断主体仍在①；被剥离的 `line` 若经 D5 保留，另立 B-G06，不能塞回 B-05。
- **B-09 不再复用 B-05 的 buildInput**：该 builder 末尾的 JSON 约束与情绪输入结构都不属于“结轮自念”；改为 B-09 自己的输入 builder。B-09 是否保留仍由 D6 决定；若不保留，则整条移入②待定，而不是留下一个无 caller 的模板。
- **不把“旧模板重写”当移除**：B-03/B-04/B-05/B-06/B-09 的旧文若在后续提示词轮重写，只产生新版本，slot/单位仍在①；B-08 例外，因为它是混合职责整串停用并拆成新单位。

### 2.3 不属本角色（不编 B 号、不计入 9/10）

| 原 02 卷位置 | 现在的归属 | 说明 |
|---|---|---|
| 查询第二跳 user（relation_tool.go:250-252；复用主 system） | **Agent · 查询第二跳** | 同一智能体的第二次调用场景，不是“小脑”；原文 02 §7；完整提示归 01 卷，不重复列 |
| 主动开口尾巴（proactive.go:338-345；persona + 尾部） | **Agent · 主动开口** | 原文 02 §10；不是新脑分支；按总方案走统一智能体编译器 |
| 模组事件回复 `moduleReplySystem` + batch user（kernel.go:1432-1453、1490-1504） | **Agent · 模组事件回复** | 原文 02 §9；不是脑模型；不重列 |

- 主聊天的第一跳与其余 Agent 场景见 01 卷；动作模型、保姆模型另卷，本文不补。**不属本角色**的条目不在这里重复全文，也不计入总数。
- **非提示词联动（不入 B 编号，但代码迁移要处理）**：`kernel.go:684-693` 回忆判断改写后写 Hub“直觉”；`braineval.go:735-752` 把 `line/why` 转成 Hub 直觉/思考；`braineval.go:753-756` 用 `reflect` 触发 B-06/B-09；`kernel.go:727` raw append；`memory_pipeline.go:309-351` `ruleCompressEvents`；observer 的 `take/allowCall` 丢批。这些不是提示词单位，由 02-brain §4–§6 的代码迁移处理。
- **确定性投影不是模型提示词**：`EmotionEngine.NoteMessage`/`PromptBlock`、`RelationLayer`、`SummaryBlock`、`braEvalSummaryLine`、`braEvalThought` 等是代码/读侧文本，不编号、不算 B-G；`NoteMessage` 若保留只作规则写者，不因此新增提示词。

## 3. ③ 空白提示词（B-Gxx，均不计入 9 个 B 单位）

**只列“当前没有可独立使用提示”的职责/缺口。** 已有文字但需重写的 B-03..B-09 仍在①，不因重写改列空白；B-G03/04 虽可从 B-08 拆出句子，但那是混合串的片段，不能独立成立，故按空白记。全部文字必须新写，本表不写新措辞。

| ID | 缺口 / 目标 branch | 现状（无 / 缺独立） | 最小必需输入事实（只列数据事实，不写提示句） | 依赖未决 |
|---|---|---|---|---|
| B-G01 | 写记忆 `brain.memory.write` | 完全无 prompt：`recordRef` 把原文 raw-append 到 `entity/memory`；没有模型分支 | 灰日志批 `afterGraySeq`/`graySeq` 连续的已落盘 write 条目：eventID、at、project、function、对象/actor、text、source；输出 `MemoryRecordDraft[]` 且每条能引 `sourceEventIDs`（记录字段/合并规则 D3 待定）；成功才 ack/推游标 | D1（03 当前稿的灰日志/迁移基线建议：旧 write 不回灌、`afterGraySeq` 从迁移结束水位起，额度等仍待用户确认）；D3 记忆业务规则；D7 AgentRef/槽；不得拿 B-03/B-05 文本代替 |
| B-G02 | 写长期记忆 `brain.memory.longterm` | 完全无 prompt：`foldOldLocked/foldSummaryToMine` 纯规则写 `mine.jsonl` | 较早的已提交记忆/摘要候选：记录 ID、正文、日期、来源/证据 ref、既有长期记忆引用（如去重需要）；输出 `LongTermRecordDraft[]` 带 evidence refs；“哪些值得长期 / 如何合并/过期”由 D3 定 | D3 长期化/合并/回退规则；D2 输入优先读摘要还是记忆记录；D7；规则 fold 只可降级并标 origin，不当作已有 prompt |
| B-G03 | 写关系网独立提示 `brain.relation` | 无独立 prompt：只有 B-08 的 cards 句子混在双输出串里；受 `small_model` 限制且与 diary 同调 | 当前关系卡快照（id/display/relation/feel/facts）、观察批（事件/回合 ID、对象、时间、文本、必要时回复）、证据 ref；输出 `RelationCardPatch[]`，**不得含 diary** | D4（是否同读 write 灰日志，03 §3.3 已允许多读者；对象范围、批次/预算/ack 粒度）；B-08 的卡段只作起草材料，不算独立提示 |
| B-G04 | 写记事本独立提示 `brain.notes` | 无独立 prompt：只有 B-08 的 `diary` 一句；与 cards 共用一次调用 | 记事本/日记观察批：事件 ref、对象、时间、文本、可能已有当天日记（去重需要）；输出 `DiaryDraft{title?,text,importance?}`；`importance` 取值范围/门槛是 D4 业务问题 | D4（diary 是否即产品“记事本”、对象/范围/触发/预算）；不得写关系卡；B-08 的 diary 句不足以独立成立 |
| B-G05 | 写摘要分块/合并内部阶段（可选；**非新分支**） | B-02 旧分块提示随 B-01 退役；已提交记忆记录没有分块/合并提示 | 若单批超过上下文：stage（chunk/merge）、段序号/总数、该段记忆记录、已有要点/已合并摘要；输出仍归 `SummaryDraft` 内部要点；B-03 为主提示 | D2（摘要批次边界/是否采用 map-reduce）；批次有界则可不建；建也仍是 `brain.summary` 内部步骤，不另设角色/分支 |
| B-G06 | 评估后内心话（**条件性**；仅 D5 决定保留时） | 无独立 prompt：现在只是 B-05 的 `line` 字段/示例；由代码转 Hub | 若保留：AgentRef、当轮对话/事件、可能当前情绪读数/判断结果（需最小化）；输出一句不发送的 `InnerUtterance`，sink/触发待定 | D5（是否保留、与 B-09 的区别、谁会看）；默认建议下线；不得由 B-05 顺带产生；不得直接复用 B-05 串 |
| B-G07 | 回忆判断“直觉”句（**条件性**；仅 D6 决定保留时） | 无 prompt：`kernel.go:684-693` 是代码固定句，不是模型提示 | 若保留：当前用户句、规则判断与模型决策的差异/理由（具体事实待定）；输出一句不发送的直觉说明；sink Hub | D6（是否保留叙事）；默认建议下线；不附在 B-04；若保留需独立分支/输入/调用/sink |

**不列为 B-G 的情形**

- B-03/B-04/B-05/B-06/B-09 已有文本（即使要重写/拆改），不算空白；B-07 已死，不算待补；B-01/B-02 是被合并退役，不是“缺提示”。
- 若用户删除写记事本/关系网或辅助分支（D4/D5/D6），对应 B-G 也不再建；**候选 9 条不等于确定规格**，所以空白数按候选缺口列，不反推为最终实现清单。
- 规则/投影（`EmotionEngine` 打分与 `PromptBlock`、`RelationLayer`、`SummaryBlock`）不是脑模型提示词，不列空白；写记忆/长期记忆的规则折叠不是提示，不列模板。

## 4. 与 D1–D7 / 总方案 §八的对应

1. **摘要选型（本映射的建议）**：选 B-03；若用户改选 B-01 为摘要底稿，则 B-01/B-02 留①、B-03 移②，本表映射需重出。D2 另定摘要只读已提交记忆、是否进 Agent context、旧 daily 何时退役；不建议回退到两套并存。
2. **D4**：关系网/记事本是否同读“写入记忆”灰日志（03 已允许多读者）、对象范围/批次/预算与 `diary` 是否即记事本——决定 B-G03/B-G04 是否建及输入事实；未定前不得让旧 B-08 继续吞两组职责。
3. **D5**：情绪写者唯一性与规则回退；若规则引擎独占写情绪，B-05 整条从①移②，B-G06 不必建。默认建议 `line` 下线，`why` 只审计。
4. **D6**：结轮自念是否保留、回忆判断是否继续用模型、回忆/情绪“直觉”叙事是否下线——分别决定 B-09、B-04、B-G07；不保留则整条移除。
5. **D1/D3**：B-G01/B-G02 的文字与输出 schema 依赖灰日志迁移基线和记忆/长期记忆业务规则；规则可先写“待定”，提示词不能靠旧规则冒充新分支。`afterGraySeq` 等代码契约见 03 §3.3/§5。
6. **D7 / AgentRef**：所有拟重写的 system（尤其 B-03/B-05/B-06/B-09）要按统一 `AgentRef` 契约改人名/第三人称；字面记号、渲染形态未定，不在这里造新记号，也不把“暂用旧文”当最终合规。

## 5. 提示词迁移顺序与验收（建议，不在本次执行）

1. **先落归属、不写新文案**：P1 先完成槽位/模式/单写者/去副作用；B-03、B-04、B-06、B-09 原串暂用但输入/触发/落点换新；B-05 拆改；B-08 必须停用复合串并拆两分支；B-01、B-02、B-07 删除，不能“先留着再说”。这些改动只改代码/接线与输入，不改 B-03/B-04/B-06/B-09 的 system 文案。
2. **再补空白**：D1/D3/D4 定清楚后，再为 B-G01（写记忆）、B-G02（写长期记忆）、B-G03/B-G04（独立关系网/记事本）写新提示与输入 builder；B-G05 仅在需要摘要 map-reduce 时建；B-G06/B-G07 默认不建，用户明确要保留叙事后才各立分支。
3. **最后才统一重写**：按总方案 §七 提示词阶段统一处理 AgentRef、代词、输出长度与内容规则；B-03/B-04/B-05/B-06/B-09 的“暂用”全部列入重写，不得把临时旧文当目标稿。B-01/B-02/B-07 的旧文不进入重写池；旧 raw/daily/_summary/mine 只读保留，不重新喂新写记忆。
4. **验收（提示词侧）**：每个实际请求能报出唯一 B 分支（或 B-G 新分支）+ Prompt 版本；B-05 不再要求 `line/reflect`，B-08 不再出现 cards+diary 同一次输出；B-01/B-02/B-07 无调用；B-06 只有一个入口；B-09 不再复用 B-05 的 `buildInput`；`shadow` 不会产生 Hub/状态写入；每个 sink 只有一个写者。模板旧文/AgentRef 清理结果由提示词版本与审计核对。

## 6. 核对与证据

- **覆盖核对**：9 B 单位 / 10 个 Brain 调用表达式，与 00 §二逐项闭合：SmallBrain 3 = B-01（2）+ B-02（1）；每日压缩 1 = B-03；回忆闸门 1 = B-04；BrainEval 1 = B-05；反思 2 = B-06 + B-07（dead）；关系观察 1 = B-08；自激 1 = B-09。B-01 的两种 user 和 B-06/B-07 共用 system 不重复计单位。
- **①/② 核对**：① = B-03、B-04、B-05、B-06、B-08、B-09（6）；② 整单位 = B-01、B-02、B-07（3）；6+3=9。B-05 的局部剥离、B-08 的整串拆分只在①计一次，②只说明处置，不增加计数。
- **③ 核对**：B-G01..B-G07 = 7（核心缺口 4：写记忆、写长期记忆、写关系网独立、写记事本独立；可选内部阶段 1：B-G05；条件性 2：B-G06/B-G07），全部不计入 9。
- **目标候选覆盖（非定案）**：写摘要 ← B-03（+B-G05 可选）；写记忆 ← B-G01；写长期记忆 ← B-G02；写情绪 ← B-05（+B-G06 条件）；写反思 ← B-06；写关系网 ← B-G03（B-08 拆出）；写记事本 ← B-G04（B-08 拆出）；回忆判断 ← B-04（辅助）；结轮自念 ← B-09（辅助）。D4/D5/D6 可删减，分支数与最终提示数待用户确认。
- **未计入**：Agent 场景 3 条（queryToolHop、proactive、moduleReply；主聊天在 01）；动作 1、保姆 6 不在脑卷；确定性投影/规则文本与非提示词副作用不编 B 号（证据见 §2.3）。
- **证据**：`smallbrain.go:29-41,164,172,180`；`memory_pipeline.go:252-257,268-276,309-351`；`recallgate.go:196-207` + `kernel.go:669-672,684-693`；`braineval.go:41-58,60-66,287-317,325,715-756`；`reflect.go:117-128,243-245,307-309` + `main.go:444,469`；`relation_observer.go:110-125,121-164`；`mind.go:145-155,184,193`；原文 02 §1.2–§8.2、§14；00 §二/§四；02-brain §2、§4–§6；总方案 §四、§七、§八.5。
