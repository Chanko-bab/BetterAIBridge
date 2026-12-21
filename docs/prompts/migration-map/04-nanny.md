# 04 · 保姆模型提示词迁移映射

> 2026-12-21 · 只读清点；未改源码、现役提示词或迁移实现，只新增本文件；不写新提示词正文，只引原文锚点与归属。
> 依据：[总方案 §六、§七](../../plans/2026-12-21-四类模型逻辑重构方案.md)、[00-按四类模型重审](../00-按四类模型重审.md) §六、[05-nanny](../../plans/2026-12-21-四类模型逻辑重构方案/05-nanny.md)；原文见 [04-nanny.md](../04-nanny.md) §1–§5 与 [03-action.md](../03-action.md) §2。
> 源码基线：`689fce7`（行为）；当前 HEAD 仅文档提交。源码 `nanny.go`、`personapronoun.go`、`wiring_ai.go`、`wiring/prompt.ts`。

**读法与编号**

- `N-xx` = 一个**现役提示词模板单位**（system、user，或 user 内追加片段）；`N-Gxx` = 空白/缺口候选，**不是现役模板，不计入总数**。
- “目标分支/阶段”沿用 05 的**建议名**（分支拆法待用户确认）；`stage` 是同一业务分支的内部阶段，不另算模型分支，也不另设模型类型。
- 处置只用三类：**原串暂用**（本轮不改文字）；**迁位/归类**（归属改、文本不动）；**待文字重写**（保留原串并标注，后续提示词阶段处理）。
- 创建分支即使将来整体重写，只要 slot/职责保留，仍归 **①**；重写只产生新版本，不把单位移进 ②。

## 0. 总数核对（先看）

| 项 | 数量 | 明细 |
|---|---:|---|
| 现存 `N-xx` 单位 | **11** | 创建 9（N-01–N-09：8 条整消息 + 1 个追加片段）+ 接线 2（N-10–N-11） |
| 其中完整消息模板 | **10** | system 4（N-01/06/08/10）+ user 6（N-02/03/04/07/09/11） |
| 其中 user 追加片段 | **1** | N-05（人称重试，附在 N-04 第二插槽；不是独立请求） |
| 目标模型分支覆盖 | **5 / 5** | connectivity 2；persona 3；titles 2；style 2；wiring.vision 2 |
| ① 现存到位属 | **11** | 全部保留；创建 9 条若在文字阶段重写，slot 仍保留，仍在 ① |
| ② 立即删除 / 立即合并 | **0 / 0** | 无重复到可删的整条模板；仅 2 个归类迁移 + 2 个待重写标注 |
| ③ `N-G` 候选/缺口 | **4** | 必需新增提示词 **0**；可选/待定 4（N-G01 可选新分支；N-G02/03 既有输入缺口；N-G04 可选统一 role） |
| 迁移后 `N-xx` 预期 | **11** | 逻辑阶段只改归属/入口/插槽绑定，不增删模板；文字阶段换版本不换计数 |

> 计数口径：一个 `N-xx` 对应一个模板单位，不按 HTTP 次数计。`compileSections` 的人称重试复用 N-04（不重复计）；`RegenerateCustomStyle` 复用 N-08/09（不新增）；`RunNannyWiring` 的 N 批复用 N-10/N-11（不新增）。`N-G` 不计入 11。

## 1. 原文卷与 N 单位对照

| 原归档位置 | 小节（原文） | N 单位 | 按新规范归属 |
|---|---|---|---|
| 04 §3 P1 | `TestNanny` | N-01, N-02 | 保姆·`nanny.create.connectivity`（技术探针） |
| 04 §3 P2 | `compileVoice` | N-03 | 保姆·`nanny.create.persona` stage voice |
| 04 §3 P3 | `compileSections` + 人称重试 | N-04, N-05 | 保姆·`nanny.create.persona` stage sections / retryHint |
| 04 §3 P4 | `SuggestTitles` | N-06, N-07 | 保姆·`nanny.create.titles` |
| 04 §3 P5 | `AnalyzeCustomStyle` | N-08, N-09 | 保姆·`nanny.create.style`（设置页重生成同分支） |
| 03 §2.2 / §2.3 | `WIRING_PROMPT` / `nannyBatchPrompt` | N-10, N-11 | 保姆·`nanny.wiring.vision`（**不是动作模型**） |
| 04 §5.1 / 03 §2.5 | `/wake` 事实窗、无模型回合 | 无现役 N | 代码功能；未来对话只作候选 N-G01 |

## 2. ① 逻辑修复后：现存单位当前位属（N-01–N-11）

| ID | 角色 | 当前来源与标识 | 目标分支 / 内部阶段 | 处理与说明 |
|---|---|---|---|---|
| N-01 | system | `TestNanny`（`nanny.go:69`）：“你是连通性测试。只回复两个字：可以。”；请求 `:68-70` | `nanny.create.connectivity` / probe-system | **原串暂用**；仅技术探针，非生产生成、非 persona 步骤；只判回复非空，不校验“可以” |
| N-02 | user | `TestNanny`（`nanny.go:70`）：`ping` | `nanny.create.connectivity` / probe-user | **原串暂用**；1 次调用；不落盘、不写日志；探针是否单列见 05 §8 |
| N-03 | user | `nannyVoiceUser`（`nanny.go:105-107`；调用 `:276-277`）：单个 `%s` ← `personaFeature`（`Race·Identity`，`:224-236`） | `nanny.create.persona` / stage **voice**（第 1 步） | **原串暂用**；无 system；结果仅作中间材料（<20 rune 丢弃并用固定兜底），不落盘、不原样展示 |
| N-04 | user | `nannySectionsUser`（`nanny.go:109-135`；调用 `:305-306`）：两个 `%s`（voice、materials）；固定材料由 `personaMaterials`（`:239-270`）渲染 | `nanny.create.persona` / stage **sections**（主生成；重试复用本模板） | **原串暂用**；无 system；`材料：…/我对待除对方外的人：…` 是本模板的代码渲染，不另立 N；最终人格仅经确认的 `CreateAgentFromDraft` 落盘 |
| N-05 | user 追加片段 | `personaRetryHint`（`personapronoun.go:56-59`）：`上一版把对方写成了「…」。请重写：…`；拼接 `nanny.go:303`，触发 `:181-182` | `nanny.create.persona` / stage **sections.retryHint** | **原串暂用**；最多追加 1 次，随 N-04 第二插槽；非独立消息/分支；文字重写时是否并入 N-04 见 §5 |
| N-06 | system | `SuggestTitles`（`nanny.go:432`）：“你是 BAB 的保姆程序。根据……给出 4 个……称呼……”；请求 `:445-446` | `nanny.create.titles` / system | **原串暂用**；产物仅称呼候选供 UI，不单独落盘；整体文字重写仍保留本 slot |
| N-07 | user | `SuggestTitles`（`nanny.go:433-442`）：名字 + 关系/性格/用户昵称条件拼行 | `nanny.create.titles` / user | **原串暂用**；“性格”行当前常缺（N-G02）；`String(array)` 消费修复属代码，不是模板变更 |
| N-08 | system | `AnalyzeCustomStyle`（`nanny.go:545-555`）：“你是 BAB 的保姆程序。把用户写下的性格，转成一套情绪底子，只输出 JSON……”；请求 `:573` | `nanny.create.style` / system | **原串暂用**；向导生成/重新生成与设置页 `RegenerateCustomStyle` 共用本分支；产物是静态 profile，不属脑模型“写情绪” |
| N-09 | user | `AnalyzeCustomStyle`（`nanny.go:556-569`）：名字/性别/种族/身份/关系 + `用户写的性格`（CustomStyle 优先，空则 Personality） | `nanny.create.style` / user | **原串暂用**；业务上仅用于自定义性格（后端门待补，见 05 §4）；重生成缺 `Race/Identity` 属数据修复（N-G02），不新增模板 |
| N-10 | system | `WIRING_PROMPT`（`frontend/src/emotion-visual/tether/wiring/prompt.ts:6-45`）；`buildPrompt` `:47-49` → `calib-ai.ts:36-44` → `prompt.md`（`probe_wiring.go:150-154`）→ `wiring_ai.go:109-112,161` | `nanny.wiring.vision` / system | **迁位/归类**（03 §2 → 保姆接线）+ **原串暂用**；标注**待文字重写/待对齐**（N-G03）；不属动作模型 |
| N-11 | user（+图） | `nannyBatchPrompt`（`wiring_ai.go:214-235`；调用 `:157,161`）：批次说明 + 每行 `index/CN/candidate/range/low/high` 文字，随后按序附 pair 图（`:318-333`）；每 6 行一批（`:23,134-148`） | `nanny.wiring.vision` / user（同一 job 的 1..N 批） | **迁位/归类**（03 §2 → 保姆接线）+ **原串暂用**；多批只属一分支；标注**待文字重写/待对齐**（N-G03） |

**不属于模板单位（不编号）：** `personaFeature`/`personaMaterials` 是渲染器；`validateDraft`、`assemblePersona`、`extractJSONObject`、`cleanMarkdownReply`、`nannyConfig` 是代码；错误提示、UI 文案、`nanny_feed` 事实文本不是模型提示词。`nanny.code.facts`、`nanny.code.wake` 按 05 是**代码功能**，0 条提示词（不列为缺口；N-G01 只是未来可选对话分支）。

### 2.1 单位边界速查（防止多算/误删）

| 问题 | 判断 | 依据 |
|---|---|---|
| N-03 与 N-04 是两个模型分支吗？ | **否**，同一 `nanny.create.persona` 的 voice→sections 两步；N-05 是重试附加片段 | `nanny.go:141-190,273-319`；05 §1 |
| N-05 是独立 system/user 请求吗？ | **否**，只在人称命中时附到 N-04 第二插槽，最多 1 次 | `nanny.go:181-182,301-304`；`personapronoun.go:56-59` |
| 设置页重生成有另一套 N 吗？ | **否**，复用 N-08/N-09 同一分支；只换入口与落盘 | `nanny.go:649-669` |
| 接线多批是否多个 N？ | **否**，N-10 固定 system + N-11 批次 user 模板循环 1..N 批；合并为一个结果 | `wiring_ai.go:156-201,214-235` |
| `TestNanny` 算生产生成吗？ | **否**，技术探针（N-01/N-02），只返回 error；不是 persona 步骤 | `nanny.go:59-78`；05 §1 |
| `facts`/`/wake` 缺提示词吗？ | **否**，是代码功能；只有未来要对话才立 N-G01 | `nanny_feed.go:66-120`；`conversation.ts:173-184` |

### 2.2 动态插槽（是 N 的渲染输入，不另立单位）

| 单位 | 动态输入/渲染 | 说明 |
|---|---|---|
| N-03 | `personaFeature(Race, Identity)` → `%s`（都空则“普通智能体”） | 不含名字/性格/关系/年龄 |
| N-04 | `%s1 = voice`（空或 <20 rune 用固定兜底句）；`%s2 = personaMaterials` + 可选重试 hint | 材料行含 name、selfName、race、identity、gender、personality、年龄/身高/体重/喜好、userNickname、relation、userTitle |
| N-05 | `issues`（`你/您/用户/她/他`，去引号后检出） | 追加在 N-04 第二插槽末尾；仅 `personaIssues` 非空触发 |
| N-07 | `Name`；`Relation`/`Personality`/`UserNickname` 各自非空才加行 | `Personality` 当前常空（N-G02） |
| N-09 | `Name`；`Gender`/`Race`/`Identity`/`Relation` 非空才加；`source = CustomStyle` 空则 `Personality` | 重生成入口缺 Race/Identity（N-G02） |
| N-11 | `batch` 6 行内 `index/CN/candidate/range/low/high` + 批次号 `batchNo/batchTotal` + pair 图序列 | 批内 1-based 序号；图片顺序与文字一致；参数由 `nannyBatchPrompt` 渲染（`wiring_ai.go:214-235`） |

## 3. ② 将移除/合并：判断（当前 0 删 / 0 合）

**结论：保姆组在逻辑修复阶段没有可立即删除或合并的整条模板。** 逐项判断：

1. **无重复/死模板。** 8 条创建消息 + 1 个重试片段各有职责：N-01/02 是探针；N-03→N-04（+N-05）是 persona 同一业务的两步/重试；N-06/07 只产称呼；N-08/09 只产情绪底子。N-06 与 N-08 都以“你是 BAB 的保姆程序”开头，但任务/输出不同，不是重复。`RegenerateCustomStyle` 复用 N-08/09，无第二份。旧 `docs/change-plan.md` 里的 `nannyVoiceSystem`/`nannySectionsSystem` 等非现役，不入账。
2. **接线误归动作：只是归类迁移，不是移除。** N-10/N-11 原在 `03-action.md` §2 的“角色 B”；归 `nanny.wiring.vision` 只改文档/代码归属与入口，模板原文与条数不变。03 可留来源索引，但不再把这两条算作动作提示词；`03-action.md` 迁移图 §0 已把 WIRING 排除出动作，本卷 N-10/N-11 接住，不重复计数。**② 只记 2 个归类迁移，0 删除。**
3. **prompt 声称与 payload 不一致：先标注，不当下删。** N-10 称输入含 `manifest.json` 全量参数、`base.jpg`、`shots`（`prompt.ts:12-15`）、固定“21 行自由度”（`:13`）、“必须覆盖全部 dofs”（`:30`）；实际 N-11 只发批内 `candidate/range/low/high` 文字 + pair 图（`wiring_ai.go:214-235,318-333`），`base.jpg`、全量 params、`std/target/current` 未发送，缺失 index 仍被接受（`:172-187`）。**判断：保留 N-10/N-11 原文并标 `待文字重写/待对齐`（N-G03），本轮不删字段、不改文案。** 直接删字只会掩盖不一致，也不能替代“补 payload”或“重写声明”的二选一。
4. **创建分支整体文字重写、但仍留 slot → 仍归 ①。** N-03–N-09 的旧人称/“我”视角/字数/关系规则将来若重写，只产生新版本，分支与单位仍在 ①。N-05 可在文字重写时考虑并入 N-04（**候选，不当下合并**）；N-03/N-04 是否合并为一次调用属逻辑方案（05 当前意见：保留两步）。
5. **“看起来缺”的字段，属输入修复而非模板删改。** N-07 性格行常缺、N-09 重生成缺 Race/Identity、N-04 未吃有效性格/Supplement，均归 N-G02；不因此从 ① 移除任何模板。
6. **不另立重复单位。** 不为 `RegenerateCustomStyle`、`RunNannyWiring` 的每批、`TestNanny` 的再次调用另设 N 编号；同一分支/同一模板复用。

| ② 分类 | 单位 | 数量 | 处置 |
|---|---|---:|---|
| 立即移除 | — | 0 | 无 |
| 立即合并 | — | 0 | 无（N-05 并入 N-04 仅文字重写候选） |
| 仅归类迁移 | N-10, N-11 | 2 | `03-action.md` §2 → 保姆 `nanny.wiring.vision`；原文保留 |
| 标注待文字重写、不删 | N-10, N-11 | 2 | 字段/范围声称不一致，转 N-G03；两单位仍在 ① |
| 旧文档/死名称 | 非现役 | — | `change-plan` 旧提示名不入账，不当作待删现役 |

## 4. ③ 空白与缺口（N-Gxx，均不计入 11 个 N-xx）

| ID | 空白/缺口 | 现状（代码事实） | 若采用需补什么 | 建议 / 待定 |
|---|---|---|---|---|
| N-G01 | 保姆本体 `/wake` 对话（**可选新分支**） | 纯代码彩蛋/事实窗：`conversation.ts:173-184` 整行拦截 → `OpenNannyWindow`（`main.go:555`）；`nanny_feed.go:68-72` 只返回 facts；无模型调用、无 prompt、无会话/槽位 | 若用户要“能问答/诊断”：新增独立 `nanny.wake.chat` 分支（05 B 案）：能力 system、facts/日志白名单与脱敏、自有会话（不放 agent 目录）、权限与 UI 输入 | **默认不建**（05 推荐 A）；用户决定；若批准，unit 数 TBD（至少 system+user），不计入当前必需/总数 |
| N-G02 | 创建输入/材料缺口（**不是新模板**） | `draft.personality` 从未赋值（`create.ts:27`）；`CompilePersona` 只读 `req.Personality`（`nanny.go:253`），不吃 style/custom；N-07 的“性格”行因此常缺；`Supplement` 收集并落盘（`create.ts:257`、`nanny.go:503`）但所有保姆分支未消费；`RegenerateCustomStyle` 未带 Race/Identity（`:655-660`） | 逻辑阶段：统一“有效性格”供 N-04/N-07，补重生成字段；是否把 `Supplement` 加入 N-04 材料、是否进入称呼，需用户定（改文字属后续 prompt 阶段） | **待用户定**；不需要新 N；推荐先修数据/输入一致性 |
| N-G03 | 接线 N-10/N-11 的输入/声明缺口（**不是新分支**） | 见 §3.3：prompt 声称 `base.jpg`、全量 params、21 行、全量 dofs；实际只发批内行与 pair 图；Go 按 known 过滤并允许缺 index（`wiring_ai.go:129-132,172-187`） | 二选一：A 代码补 payload（全量 params 列表、base.jpg、完整性与“21 行”动态化）；B 经 prompt owner 同意后重写 N-10（及 N-11 说明）收敛声明；或分阶段 | **待用户/owner 定**；保留 N-10/N-11 原文并标注；不删、不改 |
| N-G04 | 创建分支统一“保姆角色” system（**可选**） | N-03/N-04 的 system 传空、不发送；N-01 是“连通性测试”；N-06/N-08 才称“你是 BAB 的保姆程序”；当前没有统一 nanny 角色底/system | 若需要一致身份与边界，可评估给创建分支加一条共享 system（或保持各模板自述）；涉及新增/重写文字，须用户定 | **可选、不计必需**；05 未要求；先不动文案 |

**不列为空白的情形：** `nanny.code.facts`（事实聚合/保姆栏/事实窗）与 `nanny.code.wake` 是代码功能，本就没有模型提示词/槽位；`personaMaterials` 固定行、错误提示、UI 文案不是模型模板；五条建议模型分支均已有现存单位，**必需缺失 prompt = 0**。

## 5. 待用户定（与本文/05 对应）

1. **N-G01：** `/wake` 是否升级为保姆本体模型对话？默认保持纯代码彩蛋（A）；若做，需要新分支、prompt、会话与读取权限，不占现 N-xx。
2. **N-G02：** 有效性格（预设/自定义）与 `Supplement` 是否进入 persona/称呼输入？重生成是否必须带全 Race/Identity？先定逻辑口径，再定 prompt 文字。
3. **N-G03：** 接线以 prompt 为准还是 payload 为准？补发 `params/base.jpg`，还是重写“21 行/全量覆盖/base.jpg”声明？是否要求每批覆盖所有 dof？确认前保持 N-10/N-11 原串。
4. **N-G04：** 创建分支是否要一条统一保姆 system？还是保持 N-06/N-08 各自角色句、N-03/N-04 无 system？
5. **N-01/N-02 探针：** 保持独立技术探针（05 推荐），还是并入 persona 首步/取消？若取消，未来将两单位移入 ②；当前不删。
6. **未来文字重写：** N-03–N-09 全部保留 slot；N-05 是否并入 N-04；N-06/N-08 的角色句是否统一到 N-G04；只在 prompt 阶段决定，不影响当前 N 编号与总数。

## 6. 核对与证据

- **创建：** N-01/02（探针 2）+ N-03/04/05（persona 3）+ N-06/07（titles 2）+ N-08/09（style 2）= **9**（8 整消息 + 1 片段）。
- **接线：** N-10/11 = **2**（1 system + 1 user[+图]）。
- **合计 11。** 按角色：system = N-01/06/08/10（4）；user = N-02/03/04/07/09/11（6）；user 追加片段 = N-05（1，不单独请求）。
- **分支覆盖：** `nanny.create.connectivity` N-01/02；`nanny.create.persona` N-03/04/05；`nanny.create.titles` N-06/07；`nanny.create.style` N-08/09；`nanny.wiring.vision` N-10/11。代码功能 0 条，符合 05。
- **② 复核：** 移除 0、合并 0、仅归类 2、待重写标注 2。**③ 复核：** N-G 4 条（必需 0、可选/待定 4），不加入 N-xx。逻辑阶段迁移后仍为 **11**；文字重写换版本不换计数。
- **证据：** `nanny.go:61-78,105-135,141-190,224-319,424-468,527-593,649-669`；`personapronoun.go:56-59`；`frontend/src/emotion-visual/tether/wiring/prompt.ts:6-49`；`wiring_ai.go:82-235,318-379`；`probe_wiring.go:150-154`；`04-nanny.md` §1–§5；`03-action.md` §2；`05-nanny.md` §1、§5；总方案 §六、§七。
