# 02 · 脑模型各分支独立化（子代理方案）

> 子代理只读分析后的设计建议；未改源码与现役提示词，不含提示词正文。基线 `1c66baf`（2026-12-21）。范围仅脑模型角色，不新增第五类大模型；智能体、动作、保姆另卷。
> 已对齐 [03-info-context.md](03-info-context.md)（plan-context 2026-12-21）：物理目录 `<agent>/entity/info/logs/<写入记忆|不写记忆>/<project>/<function>/<YYYY-MM-DD>.jsonl`，API bucket 仅标签 `write`/`none`；读侧为 `MemoryLogSource.ReadWrite(afterGraySeq, limit)`，多读者各自游标。全局模型槽位命名以总方案为准。“生产”指目标态保留为独立生产分支，不代表现已实现。

## 0. 结论

- **建议候选清单是 9 条脑分支（不是用户已定数量）**：7 条生产候选（写摘要、写记忆、写长期记忆、写情绪、写反思、写关系网、写记事本）+ 2 条辅助候选（回忆判断；结轮自念，保留待定）。用户确认的是职责类别方向，最终保留哪些分支、是否新增写记事本/保留两条辅助，待总方案 §八.5 拍板。“写记忆”目前根本没有模型分支；“写长期记忆”目前是纯规则。
- **一条分支 = 一个职责 = 一份提示引用 = 一次（或一组 map-reduce）调用 = 一种输出类型 = 一个 sink**。分块/合并只是写摘要的内部阶段，不是新分支。
- **[建议待 D7 确认] 所有分支走同一个逻辑 Brain 槽**；`small_model` 不是角色，`model` 也不应被脑分支偷偷借用。槽位配置属于 Brain 角色内部，不是第五类模型；若用户决定保留现有槽或允许分支 override，应在配置契约中明示，不能直接沿用现状错位。
- 多分支之间只通过“已提交数据 + 显式流水线”衔接，**绝不靠一条输出同时写多个职责，也不靠输出里的布尔字段触发另一分支**。
- 即时 raw memory append 应退役：`recordRef` 只负责入 Hub；灰态“写入记忆”日志是写记忆的可重放来源，提交成功后才 ack/推游标。
- **[建议待 D5/D6 确认] 写情绪应是唯一情绪语义写者**，规则/呈现层不与其并行写；是否允许规则回退必须明示。`shadow` 应零副作用（只留审计）。反思建议由确定性调度触发，不再听情绪分支输出里的 `reflect` 布尔字段，触发规则和自激去留待用户定。
- 主动开口、查询第二跳、模组事件回复都归 **Agent**，不进脑分支注册表，也不该出现在脑调用审计中。

## 1. 现状证据（当前代码，只读）

| 事实 | 证据（基线 `1c66baf`） |
|---|---|
| 脑调用槽位分散且错位 | SmallBrain 用 `small_model→model`（smallbrain.go:155-159）；日摘要同（memory_pipeline.go:260-264）；BrainEval 同（braineval.go:321-325）；回忆判断同（kernel.go:661-664）；自激同（mind.go:189-193）。观察器**只用** `small_model`，空则直接返回（relation_observer.go:110-113），且批已 `take`（:99-107），等于丢批。两处反思走 `callChatCompletion` 主 `model`（reflect.go:234-243、293-309）。 |
| 两套摘要并存，一套是断头路 | SmallBrain 读 `entity/memory/<日>.txt` 写 `_summary/`（smallbrain.go:150-187、264-289）；日摘要读 Hub pending 写 `daily/`（memory_pipeline.go:189-215、252-280）。Agent 主提示的摘要只来自 `daily/`（kernel.go:538、584；memlayers.go:118-146），`memory` 实参传空（kernel.go:584），`_summary` 不进主提示；设置页“立即整理”实际调 `FoldMemoryNow`→日摘要管线（appservice.go:443-449），不是 SmallBrain。 |
| raw memory 不经模型 | `recordRef` 在入 Hub 后按 `MemoryWrite` 立即 `mem.Append` 原文到 `entity/memory/<日>.txt`（kernel.go:708-730；hub.go:425-436；memstore.go:45）；写记忆无独立提示。 |
| 长期记忆纯规则 | `foldOldLocked` 把前天及更早的 daily 摘要经 `foldSummaryToMine` 规则折进 `mine.jsonl`（memory_pipeline.go:182、385-419、421-461）。 |
| 情绪分支名实不清且 shadow 有副作用 | 进程开关 `EnableBrainEval(true)`（main.go:444）使 `Enabled()` 为真；默认 `mind.json` 是 `enabled=false,shadow=true`（mindconfig.go:24），故 `Writing()` 假、`ApplyBands` 不跑（braineval.go:131-135、715-719）；但模型照样调（:325），照样写 Hub“直觉/思考”（:735-752），并照样触发反思/自激（:753-756）。一次输出还含 `changes/reason/why/line/reflect` 五种职责（:60-66）。 |
| 反思走错槽位、双入口且输入单薄 | `reflectOnEval`（生产）与 `reflectOnce`（无 caller）都走主配置（reflect.go:234-243、293-309）；`main.go:469` 只有注释，未调 `StartReflection`；生产路径由 BrainEval 的 `res.Reflect` 触发（braineval.go:753-755）；两次调用 user 只有固定一句，不带被反思的那条发言（reflect.go:243-245、307-309）。 |
| 关系网与记事本挤在一次 JSON | 同一提示/解析同时产出 `cards` 与 `diary`（relation_observer.go:121-164）；两张表落 `entity/relation/objects.json`、`entity/notes/diary-<日>.jsonl`（relation_store.go:77-83）。`TestGatewayHasNoRelationOrNotesRoutes` 锁定模组网关没有 relation/notes 路由，AppService 只读（relation_gateway_test.go:12-65），该红线须保留。 |
| 额外脑分支与 Agent 路径 | 回忆判断（kernel.go:661-695）和自激（mind.go:158-210）是额外模型调用；自激复用 BrainEval 的 `buildInput`（mind.go:184），而该 builder 末尾写“只输出 JSON”（braineval.go:315），自激却要自然语言。主聊天（kernel.go:612）、查询第二跳（:624、relation_tool.go:252）、主动开口（proactive.go:345）、模组回复（kernel.go:1504）均为 Agent 场景。 |

## 2. 分支边界清单

### 2.1 共同约定

- 新分支 ID 统一 `brain.<领域>.<动作>`；不再用泛化的“小脑/SmallBrain”命名新代码，旧名只用于迁移对照。
- **槽位**：逻辑 `Brain` 槽，建议落为 `brain_model`（字段名以总规范为准）；默认所有分支共用，可按分支 override 但 override 仍属 Brain 角色。分支不得直接读 `cfg.Model/cfg.SmallModel`。空槽/缺 Key 时按各分支降级，不再静默改走 Agent 主模型；迁移兼容策略见 §6、待定 D7。
- **输入**由调用方/调度器组装成强类型快照传入；分支不直接扫 Hub、不改全局状态。**输出**只含本职责的业务字段；ID、时间、来源、模型、提示词版本、sink 路径一律由代码补，模型不得指定写哪里。
- **模式**：每个分支独立 `off | shadow | live`（配置建议 `entity/config/brain.json`，不要再塞进 `mind.json`）；`shadow` 可调模型、解析、校验、记审计，但**不提交 sink、不触发下游**。
- 下表“模型槽”均为 Brain；“失败降级”均指该分支自身行为，不牵扯其他分支。

### 2.2 清单（每条均含职责/输入/输出/sink/触发/槽位/降级）

| 分支（状态） | 单一职责：输入 → 输出 schema | 唯一 sink | 触发 | 模型槽 · 失败降级 |
|---|---|---|---|---|
| `brain.summary` 写摘要（生产；两套并一） | 已提交记忆记录批次（period、recordID+正文）→ `SummaryDraft{period, lines[]}` | 摘要仓库（独立于灰日志/活跃上下文；目录待 D2，建议 `memory/summary/`）；period、来源、版本由代码加 | 记忆提交后的周期/日滚/阈值调度；迁移期旧 daily 可按旧游标独立继续，但不得喂写记忆 | Brain；解析/校验/写入失败不写半篇、不覆盖旧摘要，候选留待重试；规则摘要只能显式回退且标 `origin=rule`（D3） |
| `brain.memory.write` 写记忆（目标生产；当前缺席） | 灰日志“写入记忆”批：`afterGraySeq`、`graySeq` 连续的已落盘条目（含 eventID）+结构化事件、规则版本 → `MemoryRecordDraft[]`；每条须引 `sourceEventIDs ⊆ 输入`；记录字段待记忆规则 | 记忆文件夹正式记录（唯一模型写者）；幂等键按 `sourceEventID`/既有条目 ID；代码加 ID、时间、来源（eventID/graySeq 批） | 灰日志出现新的“写入记忆”批；**提交成功才 ack、才推 `afterGraySeq`** | Brain；解析/校验/写失败不 ack、不推游标，至少一次重试；不用规则文本冒充模型记忆；“不写记忆”日志永不输入；迁移前旧 write 灰日志不回灌 |
| `brain.memory.longterm` 写长期记忆（生产；规则→模型） | 较早的已提交记忆/摘要候选 + 证据引用 → `LongTermRecordDraft[]`（带 evidence refs） | 长期记忆库（现 `mine.jsonl` 承接；旧事召回独立消费） | 跨日/候选批次游标；每批一次 | Brain；失败保留候选、不记 folded、不推游标；规则折叠只作显式 fallback 并标 `origin=rule`（D3） |
| `brain.emotion` 写情绪（生产候选；建议拆成只写情绪，唯一写者待 D5 确认） | 人格节选、当前情绪+理智（带 revision）、本轮对话 → `EmotionDelta{changes(12 键，整数档), reasonDelta, why?}`；建议**无 line/reflect/动作** | 情绪状态提交器（若规则引擎保留，需明确谁唯一生效）：校验白名单/上限/单轮总量/版本后一次 apply；`why` 只进审计，不进 Hub | 成轮完成调度（沿用并配置化现有成轮规则） | Brain；无效/失败不改状态；规则引擎是否可作显式互斥回退并标 `origin` 待 D5；`shadow` 应只审计，不写状态/Hub、不触发反思或自激 |
| `brain.reflect` 写反思（生产；改槽+去耦+单入口） | 人格引用（统一智能体占位符）、最后一条智能体聊天 `{seq,at,text}`、沉默证据/now → `InnerUtterance{text}` | Hub 一条「思考」(FuncBrain)：`Source=reflect`、`MemorySkip`、`VisibilityAgent`；不发聊天、不进记忆 | 确定性调度：最后是智能体聊天且其后无用户行、在线、≥2 分钟、冷却 10 分钟、每条回复至多一次；调用后再验无新消息；**不读其他分支输出** | Brain；失败/空/过期不写；只保留一个入口（确定性 tick），删除由情绪 `reflect` 字段触发的路径及无 caller 的重复入口（二选一，其余废弃） |
| `brain.relation` 写关系网（生产；从观察器拆出） | 观察批（事件/回合 ID、对象、时间、文本）+ 现有关系卡快照 → `RelationCardPatch[]{id,display?,relation?,feel?,facts[{k,v,evidenceEventIDs}]}`；**无 diary** | `entity/relation/objects.json`（经 Store；模组网关 no-route 红线不变） | 独立批次/游标调度；建议同读“写入记忆”灰日志（`afterGraySeq` 自持，03 §3.3 允许多读者）；是否启用与对象范围由 D4 定 | Brain；整批校验后幂等提交；失败保留批、不写半卡；预算只计真实调用；空槽不再静默丢批 |
| `brain.notes` 写记事本（生产；从观察器拆出） | 记事本/日记观察批（对象、事件 refs、重要事项；不含卡片字段）→ `DiaryDraft{title?, text, importance?}` | `entity/notes/diary-<日>.jsonl`；`at/source/model/id` 由代码补 | 独立批次/游标调度；可与 `brain.relation` 同读一份日志但各自游标、分别调用、分别失败 | Brain；失败保留批、重试，不写半条；不得写关系卡 |
| `brain.recall.judge` 回忆判断（辅助候选，保留待定） | 当前用户句 + 调用方显式传入的有界只读窗口快照 → `RecallDecision{recall, when?, about?, why?}` | 仅当轮召回计划 + 缓存；不写 Hub/记忆/关系 | 规则预门返回 `maybe` 时（现有条件）；2.5s 超时 + 按句缓存 | Brain；失败/超时/坏 JSON 沿用规则计划；不再附带写“直觉”Hub 行 |
| `brain.self-talk` 结轮自念（辅助候选，保留待定） | 人格引用 + 调用方显式传入的结轮只读快照 → `InnerUtterance{text}` | Hub 一条「思考」(FuncBrain)：`Source=self`、`MemorySkip`、`VisibilityAgent` | 独立的后轮确定性调度（冷却/概率可配）；**不依赖情绪分支成功**，不由情绪输出派生 | Brain；失败直接跳过；若保留，删除对 `BraEval.buildInput` 的复用；若不保留整条下线（D6） |

### 2.3 不计入脑分支 / 不默认新设

- 主动开口、查询第二跳、模组事件回复是 **Agent** 的不同场景，入口分别为 proactive.go:345、kernel.go:624（relation_tool.go:252）、kernel.go:1504；不应按“小脑/辅助”入册，也不由脑槽供模型。
- `EmotionEngine` 的规则打分/提交、`PromptBlock`、`RelationLayer`、`SummaryBlock` 是确定性写入/展示/读取投影，不是模型分支；建议只保留一个情绪提交入口、Agent 只读投影，但规则情绪与模型情绪谁生效（D5）待定。
- 写情绪曾附带的 `line`、回忆判断附带的“直觉”句：默认下线；如产品要保留，必须各立独立分支（自己的提示引用、输入、输出、sink、审计），不得搭车。是否保留列入 D5/D6。
- 写摘要的分块/合并是同一分支的内部阶段（每次子调用仍各记审计，带同一 branchID 与 stage）；不得为“分块摘要”另设分支。

## 3. 注册与 typed executor

以下注册/executor/审计设施是让单职责可验证的工程建议，不是用户已拍板的规格；最低必需是静态分支归属、类型化输入输出、单 sink 与可回退，不要求一次实现所有可选设施。

```text
BranchSpec{ID, Version, Role:"brain", PromptRef{ID, Version, Hash},
           InputType, OutputType, Sink, Slot:"brain",
           Mode off|shadow|live, Timeout, MaxAttempts, DedupeKey}
BrainRegistry[branchID] -> BranchSpec           // 静态注册，不从模型/前端动态加分支
Executor.Run(ctx, branchID, typedInput) -> Receipt // 单分支单次调用；解析、校验、审计
SinkAdapter.Commit(receipt) -> {sink, committedIDs} // 仅 executor 在通过校验后调用一次
```

- **防一输出多写**：① 每分支独立强类型 output，解析拒绝未知字段并校验必填/枚举/范围（关系卡类型没有 `diary`，情绪类型没有 `line/reflect`），不提供跨类型转换；② sink、目标、触发都由 BranchSpec/构造注入固定，模型输出不能携带路径/目标/开关，代码补 provenance；③ 每个存储只有一个声明写者，sink 内不做“顺手再写一处”；④ 触发只由确定性调度器/已提交流水线决定，输出中的布尔值/文本不得派生调用；⑤ 旧/新实现交接用同一 sink 的 owner 开关，任一时刻只一个写者，禁止并行双写。
- **幂等/重放**：每分支定义 `dedupeKey`（批游标、eventID 集、roundID 等）；重复输入返回已提交 receipt；提交成功后才 ack/推游标；崩溃重放不重复写；至少一次投递由 sink 幂等吸收。
- **提示词版本**：提示集中登记，`PromptRef{ID,Version,Hash(sha256)}` 钉在 BranchSpec；分支代码不内嵌散落提示；任何文案修改必须升 version，并由 golden 测试锁定 hash。版本只增不改，便于按版本对比行为。
- **调用审计**：追加 `entity/state/brain_calls.jsonl`，每次实际调用/跳过各一行，含 `callID、branchID、branchVersion、prompt{ID,Version,Hash}、inputHash、triggerRef(eventID/seq/roundID)、mode、slot、resolvedModel、status(committed|shadow|parse_error|validation_error|provider_error|skipped)、latencyMs、usage、attempt、outputHash、commit{sink,IDs}|noWriteReason、fallback、dedupeKey`。`why` 等理由只进审计或调试视图，不进 Hub。现有 `smallbrain.json/braineval.json` 计数降为审计的派生视图，不再各自记账。

## 4. 现状问题如何归位或废弃

- **两套摘要 → 一条 `brain.summary`**：SmallBrain 的摘要提示与 `_summary/` 路径退役为历史数据；`memoryPipeline` 降为缓冲/跨日/游标调度器，不再自带压缩提示；日摘要规则压缩只可作显式、带 `origin=rule` 的降级。设置页“立即整理”改调用新写摘要分支并返回真实分支名。
- **即时 raw memory → 灰日志驱动 `brain.memory.write`**：`recordRef` 不再 `mem.Append` 原文，只负责 Hub 入账与灰态日志归属；“写入记忆”灰日志成为唯一来源；旧 `entity/memory/<日>.txt` 是历史档案，不直接喂新分支（要复用须另做导入迁移）。无模型时保留灰日志与游标，不用规则流水冒充已写记忆。
- **长期规则 fold → `brain.memory.longterm` 主写、规则仅回退**：`foldSummaryToMine` 不再是无条件唯一生产者；保留为显式 fallback/迁移工具并带 `origin=rule`；`foldedDays`/游标只有在成功提交或明确回退后才推进；已有 `mine` 不重折。
- **情绪 → 拆成 `brain.emotion` + 独立反思调度**：`BraEval` 的 `line` 不再由写情绪产出，`reflect` 字段删除；`why` 仅审计。进程开关、`mind.json.enabled`、`shadow` 三重语义合并为每分支 `mode`；shadow 零副作用。`EmotionEngine.ApplyBands` 保留为确定性校验/提交；规则 `NoteMessage` 是否继续直接写状态由 D5 定，但最终只能有一条写路径。
- **反思 → 一条分支一个入口**：统一走 Brain 槽；由确定性调度（现有 `reflectDue` 语义可保留配置化）触发；删去 `reflectOnEval` 的“由情绪输出触发”耦合与无 caller 的 `reflectOnce/StartReflection` 重复实现；输入补上被反思的发言，不再只有固定空句。
- **观察器 → `brain.relation` 与 `brain.notes` 两分支**：各用 Brain 槽、各一次调用、各一 sink；不再要求同一 JSON 同时 cards+diary；失败不互相拖累；空槽不丢批；保留关系/记事本的只读面板和网关 no-route 红线。日记当前落 `entity/notes/`，是否等同产品所说“记事本”待确认（D4）。
- **回忆判断/自激 → 只做辅助**：回忆判断只输出决策，不改 Hub；自激若留则独立 builder/trigger，与情绪结果解耦；两者不得再出现在写情绪/写摘要的提示里。Agent 三条路径从脑清单剥离并保留在 Agent 卷。

## 5. 与灰日志、记忆文件夹、Agent context 的接口

- **灰日志 → 脑**：03 定稿路径为 `<agent>/entity/info/logs/<写入记忆|不写记忆>/<project>/<function>/<YYYY-MM-DD>.jsonl`（API `bucket` 仅 `write`/`none` 标签；`journal.jsonl` 是内部 WAL，脑不读）。`brain.memory.write` 通过 `MemoryLogSource.ReadWrite(afterGraySeq, limit)` 只读**已落盘**的“写入记忆”日志，按 `graySeq` 连续、至少一次；写入时记来源 eventID/graySeq 批，**提交成功才 ack、才推 `afterGraySeq`**，崩溃按来源 ID 幂等去重；“不写记忆”永不进入；旧 `digest`→`none`+legacy。03 §3.3 已允许**多读者**：建议 `brain.relation`/`brain.notes` 也读同一日志，但各自 `afterGraySeq`/幂等键/失败域/ack，互不推进对方游标；是否采用、对象范围与预算仍由用户定（D4）。迁移前旧 write 灰日志不回灌新写记忆：`afterGraySeq` 初始化到迁移结束水位（03 §5），旧日志重抽取只能作独立“重建记忆”任务。
- **记忆文件夹 → 摘要/长期记忆/Agent**：`brain.memory.write` 是正式记忆记录的模型写者；`brain.summary`、`brain.memory.longterm` 只读**已提交**记忆（不读活跃上下文、不读半成品）；记录必须带来源 eventID/批游标，便于重放与审计。目录布局与业务规则不在本稿定。旧 raw、`_summary`、`daily`、`mine` 在迁移期保持可读；摘要/召回不被灰态撤销或改写。
- **Agent context ← 投影**：Agent 只从 Hub 活跃窗口和已提交数据读取投影（摘要、长时记忆召回命中、当下关系卡、情绪展示、记事本等按各自规则）；`SummaryBlock`/`PromptBlock`/`RelationLayer` 是读侧格式化，不属于脑调用。摘要是否进 Agent context、长短记忆是否常驻/按需，是 Agent 提示与读取配置决策（D2），不是脑分支的写权限。脑分支永不写 system/prompt，也不得启动 Agent 或动作/保姆调用。

| 编号 | 未确认决策 | 本稿建议 / 影响面 |
|---|---|---|
| D1 | 03 已定：active 存 journal、灰化时才写日志、旧 digest→`none`+legacy、旧 write 不回灌；仍需用户确认迁移额度与分类细则 | 02 按 03 定稿采用；“写入记忆”按事件实际 `memoryDisposition` 判定；决定 B2 的输入范围 |
| D2 | 写摘要的权威输入与消费：是否只读已提交记忆；是否保留“信息统筹日志摘要”进 Agent；旧 daily 消费者何时退役 | 建议只读已提交记忆，不直读灰日志/活跃区；旧 daily 迁移期独立跑、不喂 B2；是否进 Agent context 待定 |
| D3 | 写记忆/长期记忆的业务规则：记录粒度、合并/覆盖、重要性、过期、长期化条件、是否允规则回退 | 明确不在本稿定；本稿只定“模型写正式记录、回退必须显式标 origin、失败不推进游标” |
| D4 | 关系网/记事本是否也吃“写入记忆”灰日志（03 已允许多读者）；对象范围、批次/预算与 ack 粒度；diary 是否即记事本 | 建议同读灰日志但各自游标/幂等键/失败域/ack，互不推进；是否采用及范围、预算待用户定 |
| D5 | 情绪唯一写者：规则引擎何时可回退、是否停用 `NoteMessage` 直接改状态；是否保留评估后内心话；默认 shadow 是否强制零副作用 | 建议模型主写、规则仅显式互斥回退；shadow 仅审计；`line` 默认下线（要留另立分支） |
| D6 | 自激是否保留（概率/冷却）；回忆判断是否继续用模型；回忆/情绪“直觉”叙事是否下线 | 建议回忆判断保留为辅助、去掉直觉写入；自激保留为独立辅助或整体下线；“直觉”默认下线 |
| D7 | Brain 槽字段名与旧 `small_model/model` 迁移、是否允许分支 override；审计留存期/可读范围/PII | 需与总方案/用户对齐；建议默认全分支共用 Brain 槽，仅在显式兼容开关下暂时回落旧槽并在审计标记 `slotLegacy` |

## 6. 分阶段迁移（每阶段可独立回退）

- **P0 契约基线（不改行为）**：登记经确认的候选分支（建议从上述有代码归属的职责起步，不锁定数量）、提示引用/版本/hash、typed input/output 与校验器、审计格式；旧调用经 legacy adapter 包一层仍走原行为。退出：现有测试全绿、基线提示 hash 与调用清单有 golden，任何新调用必须先有分支 ID。
- **P1 分支独立（不换数据源）**：统一 Brain 槽与每分支 mode；shadow 去副作用；观察器拆两分支；写情绪只出 `EmotionDelta` 并剥掉 `line/reflect`；反思改单一确定性入口与 Brain 槽；回忆/自激归辅助并各用自己的 input。退出：一次调用只落原职责 sink；旧/新不双写；槽位错误不再出现。
- **P2 记忆链移交（依赖 03 的 seam 与 D1-D4）**：先上灰日志写者与 `brain.memory.write`（先 shadow 对账，再 live）；`afterGraySeq` 从迁移结束水位起，旧 write 灰日志不回灌；切掉 `recordRef` raw append；`brain.summary` 改读已提交记忆，旧 daily 退为独立旧消费者；`brain.memory.longterm` 上线，规则 fold 退为显式 fallback；关系/记事本（若确认）改各自灰日志游标。退出：崩溃/重放幂等、`afterGraySeq` 与 ack 对账、不丢批、任一 sink 只有一个写者、各读者游标互不影响。
- **P3 清理与验收**：删除旧摘要/规则主路径、死反思入口、重复 builder、散落账本与 `EnableBrainEval(true)` 式进程开关；UI/统计改读审计与派生视图；按分支灰度 `shadow→live`，异常时可单分支回 `off`（保留旧数据只读）。退出：D1-D7 有结论并回写设计；跨分支/崩溃/降级验收通过，方可移除旧兼容路径。

## 7. 测试计划

**单元**
- 注册/校验：每条分支坏 JSON、空输出、未知字段、越界值、**跨职责字段**（情绪带 `line/reflect`、关系卡带 `diary`）均拒绝；未注册分支/非 brain 角色拒绝；PromptRef 缺版本或 hash 拒绝。
- 槽位/模式：所有已确认注册的分支都解析到其明确配置的槽（建议 Brain 独立槽，未定前可用显式兼容）；空槽/缺 Key 按各分支降级，不偷用 Agent 槽（除显式兼容开关并标审计）；`shadow` 仅审计，不写 sink/Hub/状态、不触发下游。这里的 `off/shadow` 是附加建议，最低必需只锁“已注册集合内单职责、无越权写入”。
- 触发/幂等：反思/自激/回忆的 due 是纯函数可测；重复批、重复 round、重复 eventID 返回同一 receipt；重试上限与退避；任何分支输出布尔/文本都不得触发另一分支。
- 提交/失败注入：sink 各步报错时不写半成品、不推游标；关系与记事本各成功/失败独立；至少一次重放后结果一致；审计一行一调用且能追到 commit IDs。

**集成**
- 记忆链：聊天事件 → 灰态 → “写入记忆”日志 → B2 → 已提交记忆 → B1 摘要；断言 emit 时无 raw append、“不写记忆”不进 B2、崩溃重启不重复写、摘要不覆盖旧文；旧 raw/daily/_summary/mine 可读且不误喂；迁移前 write 灰日志不回灌（`afterGraySeq` 起点）；`brain.memory.write` 与关系/记事本多读者各自 ack，互不推进对方游标。
- 关系/记事本：同一观察批触发两次独立调用；一方失败另一方照常提交（反之亦然）；空槽不丢批；网关 `/v1/relation`、`/v1/notes` 仍无路由且 AppService 保持只读（扩展 relation_gateway_test.go）。
- 情绪/反思：shadow 不写状态也不产生 Hub 念头；live 只提交一次且单写者；模型失败不改状态；反思仅由沉默调度触发、不因情绪结果触发，等待期间用户回话则丢弃；只存在一个入口。
- Agent 隔离：主动开口、查询第二跳、模组事件回复不出现在脑注册表/审计中，行为不变；脑分支不写 system/prompt、不触发 Agent/动作/保姆调用。
- 迁移/开关：旧数据加载、fold 不重复、旧摘要独立消费者与切换开关正确；同一 sink 任意时刻只有一个写者。
