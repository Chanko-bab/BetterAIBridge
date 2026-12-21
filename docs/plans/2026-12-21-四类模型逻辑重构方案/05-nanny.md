# 05 · 保姆模型分支边界（子代理方案）

> 2026-12-21 · 只读分析，未改源码/现役提示词。基线 `1c66baf`（仅文档提交，行为同 00 卷 `689fce7`）。
> 依据：`docs/prompts/00-按四类模型重审.md` §六、`04-nanny.md`、`03-action.md` §2；源码 `nanny.go`、`wiring_ai.go`、`nanny_feed.go`、`main.go:552-577`、`conversation.ts:173-201`、`calib-ai.ts`、`prompt.ts`。
> 本文只定归属、入口、契约、迁移；提示词文本重写另立任务。

## 0. 结论

1. **保姆是一个顶层角色，不是一次模型调用**；本稿**建议**按职责拆为 **5 个模型分支 + 2 个代码功能**（分支数量/拆法待用户确认，尤其连通性探针是否单列、称呼/情绪底子是否各单列）。当前 6 个生产模型调用点（向导 5 + 接线 1）都能归入这些建议职责，不产生新“模型类型”；同一业务分支内的多步、重试、分批不另算。
2. 创建向导 5 个调用点 ≠ 5 个分支：`compileVoice`→`compileSections`（含一次人称重试）是 **`nanny.create.persona` 的两步**；`TestNanny` 是技术探针；`SuggestTitles`、`AnalyzeCustomStyle` 各是独立分支。
3. `wiring_ai.go` 的视觉标定是独立保姆分支 **`nanny.wiring.vision`**，从 03 动作卷归位到保姆；与动作模型无关。
4. `/wake up bab_nanny` 当前是纯代码功能（彩蛋/事实窗）：无提示词、无槽位、无会话。**本轮建议保持**；独立对话分支须等能力/读取范围/提示词确认后另立。
5. 隔离红线：保姆模型分支只读本分支 Job DTO 与自身资源，不读/不写 agent 的 memory、hub、history、persona；写盘只走显式应用函数、probe-cache、保姆自有日志/状态。**当前不写 agent memory/hub 的行为保持不变。**

## 1. 顶层枚举与归属

```go
// 建议的 5 个模型分支（待确认）：每项应声明 kind、slot、PromptID/Version、输入/输出契约、权限。
// kind: model.business（业务） | model.probe（技术探针）
type NannyModelBranch string
const (
    NannyCreateConnectivity NannyModelBranch = "nanny.create.connectivity" // 模型·探针
    NannyCreatePersona      NannyModelBranch = "nanny.create.persona"      // 模型·业务（2 步 + 重试）
    NannyCreateTitles       NannyModelBranch = "nanny.create.titles"       // 模型·业务辅助
    NannyCreateStyle        NannyModelBranch = "nanny.create.style"        // 模型·业务（含设置页重生成）
    NannyWiringVision       NannyModelBranch = "nanny.wiring.vision"       // 模型·业务（视觉标定）
)
// 2 个代码功能：没有 prompt、没有模型槽；不得进入提示词注册表。
type NannyCodeFeature string
const (
    NannyCodeFacts NannyCodeFeature = "nanny.code.facts" // 事实聚合 / 保姆栏 / 事实窗
    NannyCodeWake  NannyCodeFeature = "nanny.code.wake"  // /wake 命令 → 开窗
)
```

`CreateAgentFromDraft`（提交）、`validateDraft`、`assemblePersona`、`RegenerateCustomStyle` 包装、`OpenNannyWindow`、`SaveProbeBatch`、标定 merge 都是支撑代码，**不是分支**；不因内部有 IO/HTTP 就加枚举，也不单独算提示词。

| 分支 | 类型 | 现状入口 → 运行逻辑 | 槽位 | 产物 / 落盘 |
|---|---|---|---|---|
| `nanny.create.connectivity` | 模型·探针 | `TestNanny`（`nanny.go:61`）→ 1 次 `callChatCompletion`（`:68`）；只验非空回复 | `nanny.text` | 仅 `error`；不落盘、不写日志；不是 persona 的一步 |
| `nanny.create.persona` | 模型·业务 | `CompilePersona`（`:141`）→ `compileVoice`（`:276`）→ `compileSections`（`:305`）；人称不合格 `:182` 再调 1 次；`assemblePersona` 为代码 | `nanny.text` | 返回人格文本；仅 `CreateAgentFromDraft`（`:472`）确认后写 `persona.md`；失败记 `logs/persona_gen/` |
| `nanny.create.titles` | 模型·业务辅助 | `SuggestTitles`（`:424`）→ 1 次（`:445`） | `nanny.text` | `[]string` 候选，仅进草稿 UI；不落盘 |
| `nanny.create.style` | 模型·业务 | `AnalyzeCustomStyle`（`:527`）→ 1 次（`:573`）；向导生成/重新生成与设置页 `RegenerateCustomStyle`（`:649`）是**同一分支**的两个入口 | `nanny.text` | `CustomStyleProfile`；创建确认或设置页重生成写 `entity/emotion/profile.json` |
| `nanny.wiring.vision` | 模型·业务（视觉） | `RunNannyWiring`（`wiring_ai.go:82`）→ 每 6 行一批循环 `callChatCompletionVision`（`:161`）；所有批属同一 job | `nanny.vision` | `WiringReply` 合并 rows；仅写 `<probeDir>/result.json`；前端合入标定 localStorage |
| `nanny.code.facts` | 代码 | `NannyFacts`（`nanny_feed.go:68`）、`DismissNannyFacts`、`NotifyNanny`、保姆栏/事实窗 5 秒轮询 | — | 9 项事实只留 warn/bad；写 `state/nanny_feed.jsonl`、`state/nanny_dismissed.json`；不调模型 |
| `nanny.code.wake` | 代码 | 发送前整行匹配 → `OpenNannyWindow`（`conversation.ts:173-184`、`main.go:555`） | — | 只开窗/聚焦；不写 history/hub/memory、不发模型 |

**建议计数口径（非用户已定规格）：** 创建组按本建议 = 3 业务 + 1 探针 = 4 个模型分支；接线组 = 1 个；共 5 个、覆盖 6 个现状调用点。`compileVoice`、`compileSections`、重试是 `persona` 内部步骤；`RunNannyWiring` 的 N 批是 `wiring.vision` 内部批处理；`RegenerateCustomStyle` 不是新分支。`Persona` 的产物虽成为智能体人格提示词，生成它的仍是保姆分支；`Style` 只生成静态情绪底子配置，不是脑模型的“写情绪”分支。视觉/JSON/探针都不改变顶层角色，仍归保姆。

## 2. 隔离边界：四道墙

- **上下文墙：** 模型分支的 prompt 只由本分支 `*Job` DTO 构造；不接收 `Kernel`、`Prompt`、`BuildPrompt*` 结果，不读 `persona.md`、memory、hub、summary、history、emotion 作为上下文。设置页重生成只把已保存 agent 的显式字段装进 `StyleJob`，不读人格正文。
- **槽位墙：** 新增 `NannyModelResolver`，只解析 `nanny.*` 槽；**禁止回落到** `KernelConfig.Model / SmallModel / BodyModel`，也不调用 `readKernelConfig`。`nanny.text` 与 `nanny.vision` 独立：缺 `nanny.text` 就报配置错误，不许拿 agent 主模型或视觉槽顶替。
- **数据/权限墙：** 模型分支只返回结果；不写 agent memory/hub/history/agent.json/persona.md/llm.json。唯一落盘：wiring 写 probe 目录 `result.json`，persona 失败写保姆自有 `logs/persona_gen/`；人格/情绪底色由用户确认后的应用函数写入。
- **入口墙：** 分支由服务端固定枚举/调用点选定，不从请求字符串、文件名或 `prompt.md` 选 prompt；不提供通用 `Call(branch, prompt)` 入口。`/wake` 命令在**聊天入口持久化之前**由共享命令路由识别，其他入口不得把它当普通聊天。

## 3. 接口/服务拆分与契约

### 3.1 服务与入口

- **`NannyService`（新增，不依赖 `*Kernel`/`*Store`）：** 按分支暴露强类型方法：`ProbeConnectivity(ctx, NannyTextConfig) error`、`CompilePersona(ctx, PersonaJob) (PersonaDraft, error)`、`SuggestTitles(ctx, TitleJob) ([]string, error)`、`AnalyzeStyle(ctx, StyleJob) (*CustomStyleProfile, error)`、`RunWiring(ctx, WiringJob) (WiringReply, error)`。`CompilePersona` 内部编排 voice→sections→最多一次人称重试，调用方不感知技术步骤。Wails 的 `AppService` 方法降为薄适配器：构造 DTO → 调服务 → 显式应用结果。
- **`NannyPromptRegistry`（建议）：** `NannyModelBranch → {Kind, Slot, PromptID, Version, MessageBuilder, OutputParser, Limits, Permission}`，只登记已确认的模型分支（上面 5 条是建议拆分，不锁死数量）；代码功能不在表内。提示词归 Go 代码所有（或由单一真源生成），不由前端/请求/落盘文件提供；每次调用建议记录 branch、prompt version、slot、model、耗时，不记录 Key。当前文本不重写，迁移时只加 ID/版本并保持原文。
- **`NannyModelResolver`：** 保姆自有配置（建议 `<dataRoot>/config/nanny.json`：`{"text":{...},"vision":{...}}`，**launcher 级、不在 agent 目录**）。向导第 1 步是第一个配置入口；`TestNanny` 只用本次传入快照、不落盘 Key；`CreateAgentFromDraft` 确认创建时才写入 nanny 配置，并把用户确认的 text 配置**单向复制**到新 agent 的 `llm.json`（两份独立保存，供智能体使用，不与保姆共享引用）。设置页重生成读 `nanny.text`，接线读 `nanny.vision`；接线 job 只带 probe 目录与 manifest，不用 agent slug 解析模型，也不把该 agent 的任何上下文带给模型。
- **`NannyFactsService` / `NannyCommandRouter`：** 纯代码，独立于 `NannyService`，不实现模型接口；前者聚合事实并管 nanny 自有状态/日志，后者把 `/wake` 转成代码动作（开窗），不进入 `Kernel.Chat`。

### 3.2 输入/输出契约

| 分支 | 输入 DTO（边界一次构造） | 输出与后验 |
|---|---|---|
| `connectivity` | `NannyTextConfig{APIKey,BaseURL,Model}` | 仅 `error`；回复非空即可（保持现状，不校验“可以”） |
| `persona` | `PersonaJob{Feature, Materials}`：由 `CreateDraft → PersonaInput` 纯函数一次生成（名字、自称、种族、身份、性别、**有效性格**、年龄/身高/体重/喜好、对方昵称、关系、称呼；Supplement/Style 见 §8） | `PersonaDraft{Text}`：必需“我是谁/我的性格”，40–350 rune，人称问题≤1 次重试；错误分 voice/sections/assemble/draft；只返回，不自行落盘 |
| `titles` | `TitleJob{Name,Relation,EffectivePersonality,UserNickname}` | `[]string` ≤4 条、每条≤12 rune、去重；前端按数组消费，不 `String()` |
| `style` | `StyleJob{Name,Gender,Race,Identity,Relation,CustomSource}`；仅 `自定义` 可调；`CustomSource` 为空按现状回退 `Personality` | `*CustomStyleProfile` 且 `validateGenerated` 通过；不自行落盘；应用函数只写 `entity/emotion/profile.json` |
| `wiring` | `WiringJob{ProbeDir（必须位于 probe-cache 内）, Manifest(全量 params+dofs), PromptID/Version, BatchSize}`；pair 图由服务按 manifest 读 | `WiringReply`（保留 `Text` 或类型化 rows）：按批 `index∈batch`、`param∈known` 过滤，缺失 index 策略须明确；只写 `<probeDir>/result.json` |

**权限（保持现状，明确化）：** 模型分支不写 agent memory/hub/history；`CreateAgentFromDraft` 与 `RegenerateCustomStyle` 是用户动作触发的应用函数（非模型分支），只写 `persona.md`、`emotion/profile.json`、新 agent 的 `llm.json`。`nanny.code.facts` 可读运行事实（含 `nanny_feed.go:249-261` 的 presence/away）并写 nanny 自有状态/日志，但这些事实**不得隐式传给任何提示词**；未来对话分支只能拿显式快照。Key 不进入 prompt、日志、渲染层；persona 失败日志保持只记 host/model/chars/snippet。

## 4. 当前接线中与分支隔离相关的 bug / 风险

1. **创建草稿“双源”，保姆看到的人格与提交不同：** `create.ts:27` 的 `draft.personality` 初始为空且无收集器赋值；`personaMaterials`（`nanny.go:253`）和 `SuggestTitles`（`:437`）直接读 `Personality`，只有提交处 `CreateAgentFromDraft`（`:482-488`）才从 style/custom 推导。因此向导选的底子/自定义性格不进入人格与称呼提示词，而落盘 `Agent.Personality` 却有值。`Supplement` 已收集（`create.ts:257`）并落盘（`nanny.go:503`），但保姆分支从未消费，属输入契约断线。
2. **重生成输入缩水 + 前置门只在 UI：** `RegenerateCustomStyle` 重建 `CreateDraft` 时未带 `Race`/`Identity`（`nanny.go:655-660`），与向导首次生成不一致；`AnalyzeCustomStyle` 自身不校验 `Style=="自定义"`（`:527-540`），只有界面约束，其他调用方可绕过。
3. **接线借用 agent 主模型：** `RunNannyWiring` 取 agent 的 `VisionModel → Model`（`wiring_ai.go:119-122`）；`CreateWithProfile` 只写 `model`（`store.go:403-408`），前端没有 `vision_model` 输入（`calib-ai.ts:29` 固定传 `visionModel:""`），`manifest.vision` 只是说明（`manifest.ts:79`）。实际接线调用的是 agent 主模型；换智能体模型会悄悄改变接线，非视觉模型会报错。且 `readKernelConfig` 的 env/默认（`kernel.go:205-234`）与 `nannyConfig` 默认（`nanny.go:43-57`）不同，存在两套解析。
4. **WIRING prompt 不在 Go 注册表，且与 payload 不符：** prompt 唯一源在前端 `prompt.ts`，经 `SaveProbeBatch` 落成 `prompt.md`（`probe_wiring.go:150-154`），Go 原样读取（`wiring_ai.go:109-112`）不校验；任何调用方都可传入任意 prompt。文本称输入含 `manifest.json` 全量参数、`base.jpg`、`shots`（`prompt.ts:12-15`）、“21 行自由度”（`:13`）、“覆盖全部 dofs”（`:30`）；实际 user 只有批内 `candidate/range/low/high` 文字 + pair 图（`wiring_ai.go:214-235,318-333`）——`base.jpg`、全量 params、`std/target/current` 从未发送，模型只在服务端 known 集合里被过滤（`:129-132,172-187`），缺失 index 也被接受。“全量覆盖”与分批范围语义冲突。现有 `wiring.test.ts` 只测 merge/parse，无 Go 接线契约测试。
5. **`/wake` 只在发送 UI 拦截：** 整行匹配在 `conversation.ts:173-184`；`runTurn` 直接 `SendChat`（`:144-150`），Go 侧无 `/wake` 处理（仅 `appservice.go:114-121` 开窗函数）。其他入口/直接调用/未来重构会把该行当普通聊天写 history/hub/进模型，边界没有落在归属入口上。
6. **称呼输出契约错配：** 后端返回 `[]string`（`nanny.go:467`），前端 `String(array).split("\n")`（`create.ts:350-354`），多个候选被逗号拼成一个 chip；这是接口消费问题，不是提示词问题。

## 5. `/wake up bab_nanny`：纯代码彩蛋还是独立对话分支

| 方案 | 条件 / 新增物 | 成本与风险 | 建议 |
|---|---|---|---|
| **A 纯代码彩蛋**（现状 + 边界收紧） | 不改模型；把整行命令识别收敛到共享聊天入口/后端命令路由；仍只开窗+读 facts | 低：无 prompt、无 token、无会话与隐私面；只是“保姆本体”不问答，只摆事实；文档明确它没有提示词 | **本轮推荐** |
| **B 新增 `nanny.wake.chat` 模型分支** | 另立需求：新 branch 与其 prompt（能力边界未写）、独立 session 存储（限 TTL/轮数/删除）、facts/日志读取白名单与脱敏、窗口输入框/错误 UI、限流超时、模型槽（`nanny.dialogue` 或显式复用 `nanny.text`） | 中高：需设计“能答什么/能读什么”，涉及日志隐私、费用、持久化、会话隔离；绝不可用 agent Chat/history/hub/memory，也不能复用智能体 system prompt | 仅当用户确认“保姆要能问答/诊断”后另立；先定可读范围 |

**推荐 A。** 若将来做 B，必须新增独立模型分支及其自有会话存储（置于数据根，不放 agent 目录），输入只含用户消息 + 显式事实快照/白名单诊断，输出不写 hub/memory/history；`nanny.code.facts` 与 `nanny.code.wake` 仍保持代码功能，不因加了对话就改归模型；在能力与提示词未定前不建空壳分支。

## 6. 迁移阶段（均不改提示词正文）

- **M0 登记：** 接受本文枚举/权限表；在代码加 `NannyModelBranch`/`NannyCodeFeature` 常量与空注册表骨架；标注各调用点归属；文档把 03 §2 引用改指保姆卷。测试锁定“模型分支=5、代码功能=2、代码功能无 prompt/slot”。
- **M1 服务与输入契约：** 抽出 `NannyService`/`NannyPromptRegistry`/Job 构造器；统一“有效性格”在保姆输入与提交处的计算；修创建草稿字段断线、重生成字段缺失、自定义风格门；称呼按数组消费；`/wake` 命令解析收敛到共享入口。仍可用现有 draft/agent 配置，先保行为等价。
- **M2 独立槽位：** 引入 launcher 级 nanny 配置与 `NannyModelResolver`；向导写入、创建单向复制；设置页重生成读 `nanny.text`、接线读 `nanny.vision`；删除 nanny 路径对 `readKernelConfig` 的直接依赖。旧安装过渡用唯一标记的 `LegacyNannyConfigAdapter`（只读 agent `model`/`vision_model→model`），有日志、可删除，不得扩散。
- **M3 接线契约：** WIRING prompt 收归注册表（单一真源、带版本/hash、随探测包留存快照）；决定并对齐“提示词声称的输入 vs 实际 payload”（补发 params/base.jpg，或经 prompt owner 同意后收敛文案）；明确分批完整性与缺失 index 策略；补 Go 契约测试。若选改文案，另开提示词任务，不在本阶段顺手改。
- **M4（可选）：** 只有决策为 B 时，新增 `nanny.wake.chat` 分支、自有 prompt/会话存储/UI/权限测试；否则止于 A，关闭该待定。

## 7. 测试

- **注册表/枚举：** 已确认登记的每个模型分支都有槽、PromptID/Version、builder/parser、权限；不锁死为恰好 5 个；代码功能不在提示词表；不存在按请求选 prompt/分支的通用入口；无论是否单列 `connectivity`，它都不算 persona 业务步骤。
- **创建输入：** 选“温柔共情”/自定义时，保姆输入与提交使用同一有效性格；`Supplement` 按最终决定测；`RegenerateCustomStyle` 带齐 Race/Identity；非自定义风格被 `AnalyzeCustomStyle` 拒绝（若采纳该门）；`titles` 数组直传不合并。
- **分支内步骤：** persona 正常为 voice→sections 两次、人称命中最多加一次 sections；voice 失败不进入 sections；失败阶段码保持；`nanny_test.go` 现有用例全绿（含两阶段、人称重试、薄 voice、容错拼装）。
- **槽位隔离：** 假 resolver 记录槽/配置：wiring 只解 `nanny.vision`，设置页重生成只解 `nanny.text`；缺槽报错而非回落 `model/small_model/body_model`；旧 adapter 有标记且仅迁移期启用。
- **权限：** 临时数据根下逐分支跑：除允许路径外无写入；不读 agent memory/hub/persona；wiring/titles/style 后无 history/hub 变更；`/wake` 经共享入口无模型调用、无 history/hub/memory 写入，且整行精确匹配（多一字符仍按普通消息）。
- **接线契约：** prompt 版本与 payload 字段一致；每批 index/known 校验、缺失 index 策略、合并结果稳定；probe 目录逃逸被拒；`wiring.test.ts` 回归；新增 Go 侧 `RunNannyWiring`/`nannyBatchPrompt` 测试（当前缺）。
- **回归：** `go test .`、前端 vitest；提示词文本/版本变更须另有 golden/审阅记录，不混入本次重构。

## 8. 待定（需 owner/用户拍板）

1. **nanny 槽的范围：** 推荐 launcher 级共享 `nanny.text`/`nanny.vision`（向导+设置页配置）；还是每个 agent 一套 nanny 配置？接线是否必须绑定当前 agent 的视觉模型？（当前是隐式绑定 agent 主模型）
2. **persona 输入口径：** 有效性格（预设/自定义文案）是否进入 persona 材料？`Supplement` 是补进材料还是从向导废弃？`Style/CustomStyle` 是否只经有效性格进入？涉及 prompt 语义，须先定再改。
3. **探针归属：** `nanny.create.connectivity` 保持独立探针分支（推荐，独立 prompt/无产物），还是并入 persona 首步？是否仍只验非空、不校验“可以”？
4. **接线事实源：** 是 payload 向 prompt 补齐（全量 params、base.jpg、更完整 dof 行，需评估 token/图片成本），还是经同意收敛 prompt 的输入声明、“21 行”“全量覆盖”文案？每批是否必须覆盖所有 dof？
5. **`/wake`：** 保持 A 纯代码彩蛋（推荐），还是批准 B 对话分支？若 B，可读范围（仅 facts / 日志 / 代码）、时效与保留、脱敏、是否付费模型、是否跨会话。
6. **style 分支命名与门：** 设置页重生成也走 `nanny.create.style`；是否接受此 ID 或改名 `nanny.styleProfile`？是否允许非自定义风格生成情绪底色？
7. **保姆配置入口：** 设置页是否新增“保姆模型”卡（text/vision），或仅在创建向导首次填写后只读展示？旧安装何时强制迁移、何时删除 legacy fallback？

## 9. 源码索引

- 角色与现状：`docs/prompts/00-按四类模型重审.md` §六；`04-nanny.md` §1、§5；`03-action.md` §2。
- 创建：`nanny.go:43-78`（配置/探针）、`:141-190`（编排）、`:224-319`（Feature/Materials/两步）、`:424-468`（称呼）、`:472-523`（提交）、`:527-593`（情绪底色）、`:649-669`（重生成）；`create.ts:23-31,250-269,345-405`。
- 接线：`wiring_ai.go:82-201,214-235,318-379`；`prompt.ts:6-49`；`calib-ai.ts:13-101`；`probe_wiring.go:109-175`；`manifest.ts:51-83`。
- 彩蛋/事实：`conversation.ts:144-201`；`main.go:552-577`；`appservice.go:114-121`；`nanny_feed.go:66-120,249-261`；`main.ts:32-62`。
- 配置：`kernel.go:31-39,205-234`；`store.go:403-423`。
