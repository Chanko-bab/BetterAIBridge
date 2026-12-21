# 03 信息统筹：上下文与事件流转 / 存储（子代理方案）

> 只读分析后的目标设计，**未实现，不改源码、不改现役提示词**。基线 `feat/head-amplitude-budget`（源码 `689fce7`；当前 HEAD 为文档提交）。本卷负责事件、上下文窗口、灰态、日志树与存储 seam。
> 分工：智能体系统/功能提示词（含“可回应/可调用”的写法）归 01；写记忆/摘要等脑模型分支与游标归 02；本卷只定义它们读什么、何时读、幂等与恢复约定，不设计提示词措辞。

## 1. 结论与现状证据

**目标判断：** 上下文 = 每个功能各自一份有界 active FIFO；“灰”只表示“不再出现在智能体的信息统筹上下文”，不是删除用户记录，也不是摘要/旧事召回的撤销开关。BAB 不设跨功能总条数，也不保留按轮数、字数截断的隐藏上限。日志树只收灰态事件；active 事件只存在于内部状态，灰化时立即落日志。

| 现状（均已只读核对） | 证据 | 目标处理 |
|---|---|---|
| 所有接受事件先写单个 `message_hub.jsonl`；`recordRef` 随后按 `Memory=write` 立即 raw-append `entity/memory/<日期>.txt` | `hub.go:304-399`、`kernel.go:708-731`、`memstore.go:45-53` | emit 只入上下文状态，不写记忆文件；灰态才落日志；写记忆交给 02 |
| `LiveWindow` 硬编码五功能，按 16 条用户发言成轮、4500 字；`buildPrompt` 再截 2000 字 | `memlayers.go:56-116`、`prompt.go:17,169` | 改为每功能 `include/maxEntries` 的事件条数；删轮/字数上限（本卷只给数据，不拼提示词） |
| `身体` 独立 `BodyContext` 固定 2 条、仅内存、200 字预算；也写 `[身体]` Hub 行 | `body.go:100-166`、`body_bridge.go:218-230`、`prompt.go:133-138` | 统一成普通事件；默认 `include=true,max=2`，可改任意值；不再由独立层限 2 |
| 灰只等于 `visibility=debug`/仪表 UI 压暗，没有“上下文满额灰态” | `logs.ts:95-106`、`hub.go:357-360` | 灰态=`contextState=grayed`，独立于 debug；debug 永不进上下文且不进“写记忆” |
| 记忆三值 write/digest/skip、逐事件可覆盖；hint 会把 write 降成 digest | `hub.go:31-45,343-360,425-436` | 日志二分：`write`→写入记忆；`digest/skip`→不写记忆（保留 legacy 标记）；intent 不再暗中改记忆归属 |
| 摘要、mine、recall 有独立层和独立文件 | `kernel.go:537-565,1257-1258`、`memlayers.go:118-163`、`memory_pipeline.go:217-239` | 保持独立，不读 `contextState`；不因灰态/调小上限/关闭功能而删除、截断或撤销 |
| capabilities、intent 是声明/展示元数据，未统一门控回复/调用 | `hub.go:38-81`、`bridge.go:190-205` | 能力仍按功能声明；提示词如何写归 01；信息统筹只提供目录，不按能力过滤事件 |

## 2. 领域模型

### 2.1 键、事件与字段（新模型 `InfoEvent`，旧 `HubEvent` 只作输入兼容）
- **来源键 `SourceKey{Project,Function}`**：能力、上下文策略、日志分层的唯一归属键。内置项目为 `BAB`（10 个功能见 §5 表）；模组使用 bridge 声明的 `projectId`+function id。`event.Source`（chat/body/pbab/…）只是产生点备注，**不是**来源键。
- 未登记 key：`include=false`、`maxEntries=0`、`memoryDisposition=none`，仍进“不写记忆”树并记 catalog issue；绝不静默进入上下文/记忆。
- 事件字段：`id`（稳定唯一）、`seq`（每智能体单调，进入顺序）、`at`（事件发生时刻，保留旧行渲染）、`admittedAt`；`project,function,actor,text,summary,intent,references,knowledge,visibility,importance,source` 及查询展示用 `askKind/askScope/askTarget`；`memoryDisposition∈{write,none}`、`memoryReason`；`contextState∈{active,grayed}`、`grayedAt`、`grayReason∈{overflow,disabled,debug,migrated}`、`graySeq`（每智能体灰化序号，供记忆游标）、`policyRevision`；可选 `dedupeKey`。能力不入事件；`intent` 仅是产生方的期望（call/reply/hint），不是权限。
- **生命周期（单向、终态）：** 接受即按策略进入 `active` 或直接 `grayed`；`active --(新事件超额 / 调低 max / 关闭 include)--> grayed`；`grayed` 不再变回 active。扩容或重新开启 include **不复活**旧灰条，只让后续新事件按新额度进入。`active` 永不含 debug；`debug` 事件跳过排队直接 `grayed(debug)`，不占额度且强制 `memoryDisposition=none`。
- **不变量：** 每个功能 active 是其已接受序列的尾部，`len(active)≤maxEntries`；`include=false ⇒ 0 active`；`maxEntries=0` 且 include=true ⇒ 新事件立即灰（`overflow`）。`maxEntries` 计**事件条数**（所有 actor、用户与智能体都算，按功能独立，不按轮/字/其他功能）；只约束 active，灰态不计入额度；`maxEntries` 为任意非负整数，BAB 不设上限（含 `0`）。
- **记忆归属**：`memoryDisposition` 在准入时一次定死，`memoryReason` 记 `function_default|module_permission|producer_write|debug|inferred|permission_off|legacy`。默认由功能目录决定；显式声明仅限拥有该来源权限者（内置产生方/模组网关权限），`debug` 与 `KnowledgeInferred` 一票否决。灰态不决定记忆归属；`intent=hint` 不再把 write 降级。
- **能力与 intent**：`FunctionCapabilities`（replyable/callable/hint_only）与 `defaultIntent` 随功能目录（`BuiltinFunctions`/模组声明）只读提供；01 决定哪些功能可回应/可调用以及怎么写进提示词。信息统筹的准入、灰化、记忆都不读能力；脑模型也不读能力。上下文的“可回应/可调用”不是事件字段，也不在“上下文”设置页编辑。

## 3. 目标数据流：emit → 上下文 → 灰态 → 日志 → 下游

### 3.1 一次 Emit（每智能体单写者、串行锁）
1. `InfoStore.Emit(agent,{event,dedupeKey})`：校验空文本/actor/visibility；解析 `SourceKey`、有效策略与记忆归属；先做原有 cooldown 抑制（被抑制不算接受、不落日志）。带 `dedupeKey` 的重试返回原事件结果（同 id/seq），不新增。分配 `id,seq`（从 journal 恢复，重启不回退）。
2. 判定：`visibility=debug`→立即灰(`debug`)；否则 `!include`→立即灰(`disabled`)；否则压入该功能 active 尾部；`len(active)>maxEntries` 时从**该功能**队首逐条弹出→灰(`overflow`)；其它功能队列完全不动。
3. 将“本事件快照（初态 active 或 grayed）+ 本次全部灰化转换（id、graySeq、reason、grayedAt、policyRevision）”作为**一个原子批次**追加 `journal.jsonl` 并 fsync/落盘。**这一步成功才算 accepted**；写失败则 Emit 失败、不改内存态，可安全重试。
4. 对本次新灰化条目（含立即灰）**同步**追加到日志树对应文件：`logs/<写入记忆|不写记忆>/<project>/<function>/<YYYY-MM-DD>.jsonl`；写入前按 `(logPath,eventID)` 幂等检查。正常路径 Emit 返回前日志已落盘；若日志写失败，journal 已提交、灰态不回退，标记 pending，由启动/下次 Emit/定时器重试并暴露健康状态（写记忆读取不得越过未落盘的 graySeq）。
5. 更新内存投影并通知 UI；只有 active 会出现在上下文读取；灰化条目立即可在树中按灰态查看。日志行包含事件完整快照 + `graySeq,grayedAt,grayReason,policyRevision,memoryDisposition,memoryReason`。

### 3.2 策略变更（同一把锁、同一 journal/日志路径）
- 内置设置服务提交 `{expectedRevision, changes:[{project:"BAB",function,include,maxEntries}]}`；revision 冲突整体拒绝。仅允许内置目录 key；模组 key 返回 `not_owned`。
- 逐 key 应用：`include true→false` ⇒ 该功能全部 active 变灰(`disabled`)；`maxEntries` 变小 ⇒ 该功能队首弹出到 `len=新值`（灰 `overflow`）；`false→true` 或调大 ⇒ 只更新额度，不复活灰条。灰化与 journal 同批提交后立即落日志。仅影响被改功能。
- 模组上下文策略由模组开发者设置（§4）；变更后由所有者通过保存钩子调用 `ReconcilePolicy(agent,key)`，走同一灰化算法；未声明策略的模组功能默认 `include=false,max=0`（与现状“不进 LiveWindow”一致）。

### 3.3 存储布局、持久化范围与崩溃恢复
```
<agent>/entity/info/journal.jsonl                         # 内部 WAL：emit 快照 + 灰化转换；非用户日志树，脑不读
<agent>/entity/info/logs/<写入记忆|不写记忆>/<project>/<function>/<YYYY-MM-DD>.jsonl   # 灰态不可变日志（唯一对外日志树）
<agent>/entity/config/context-policy.json                 # 内置上下文策略（按智能体；launcher 写；带 revision）
<data>/modules/<moduleId>/config.json 等                   # 模组策略/权限，模组所有（不写入内置策略文件）
```
- **实际写日志时点：灰化时**（超额/关闭/调低/立即灰/迁移回填），不是 emit 时。active 事件正文持久在 `journal.jsonl`（否则崩溃会丢上下文），journal 不是“日志”，UI/脑/记忆都不从 journal 读业务日志。日志行不可改写、不删除；记忆消费后也不删。day 取 `at` 的本地日期（无则 admittedAt）；调小上限后旧日事件可能补写旧日文件，读取按 `graySeq` 排序，记忆游标也按 `graySeq`。
- 日志桶取事件**实际** `memoryDisposition`（不是功能默认，因此某功能可能同时出现在两棵树，如权限关闭的模组事件）；路径段由 Store 对 project/function 做稳定转义（保留中文/字母数字，转义路径保留字并消除大小写碰撞）；业务键永远是原始 `(project,function)`，路径由 Store 返回，不反解析。旧 `message_hub.jsonl`、`entity/memory/**`、`chat.jsonl` 均不由此流程改写。
- **防重复**：emit 重试靠 `dedupeKey`；cooldown 是准入前抑制、不产生日志；每个事件最多一次灰化；日志追加以 `(logPath,eventID)` 幂等；启动扫描各日志 ID（或等价索引）核对；修改策略/重启/重试不会重复落同一行。
- **崩溃恢复**：启动时①载入内置与模组策略；②忽略 journal 末尾残行，重放全部完整批次，重建 seq/graySeq、各功能 active FIFO、灰态、dedupe 表；③扫描日志树，对“journal 已灰但日志缺行”的条目按 graySeq 顺序补写（**journal 先、日志后**，日志不会超前于状态）；④继续 pending 重试，再对外服务。残行=未 accepted，调用方重试即可。只允许 kernel 单写者（OS 锁/单进程），启动器与前端只读；模组事件必须经 kernel 的 `/v1/modules/event` 进入。
- **写记忆读取**：02 的 `MemoryLogSource.ReadWrite(afterGraySeq,limit)` 只读**已落盘**的 `写入记忆` 日志，按 graySeq 连续读取；脑模型写入记忆时记录来源 eventID（/graySeq 批次），成功后才 ack 游标；崩溃重放按来源 ID 幂等去重。至少一次消费、日志永不删；未落盘/未 ack 不丢。`不写记忆` 日志永不进写记忆分支。**允许多个独立读者**：`brain.memory.write` 是必需读者；`brain.relation`/`brain.notes` 等是否同读该日志由 02 定，若读则各自游标、幂等键、失败域与 ack，互不推进对方游标；03 不限制读者数。摘要/摘要仓库按 02 方案读已提交记忆记录，不直读灰日志；mine/recall 走各自独立数据与游标，均不因灰态变化。旧管线切源由 02 决定，本卷只保证不耦合。

## 4. Seam、服务接口与权限隔离

```go
type SourceKey struct{ Project, Function string }
type ContextPolicy struct{ Include bool; MaxEntries int; Revision int64 }
type EmitRequest struct{ Event HubEvent; DedupeKey string }
type EmitResult struct{ ID string; Seq int64; State string; GrayReason string; LogPath string; Pending bool }
type InfoStore interface {
    Emit(agent string, req EmitRequest) (EmitResult, error)                       // 准入+active FIFO+灰化+journal+日志
    SetBuiltinPolicy(agent string, expectedRev int64, changes []PolicyChange) (PolicyResult, error) // 仅内置 key
    ReconcilePolicy(agent string, key SourceKey) (PolicyResult, error)           // 模组策略变更后重放灰化
    Active(agent string) ([]InfoEvent, error)                                     // 仅 active；上下文唯一来源
    Tree(agent string, q TreeQuery) (LogTree, error)                             // 仅灰态日志树
    Entries(agent string, q LogQuery) ([]LogEntry, Cursor, error)                // 灰态分页
    Recover(agent string) error
}
type ContextRequest struct{ Agent, TurnKind string; Now time.Time } // TurnKind 仅标注，不改可见集
type ContextEntry struct { ID string; Seq int64; At, Project, Function, DisplayName, Actor, ActorLabel, Text, Summary, Intent, Knowledge string; References []string; AskKind, AskScope, AskTarget string }
type ContextFunctionSummary struct { Project, Function, DisplayName string; Include bool; MaxEntries, ActiveCount int }
type ContextWindow struct { Entries []ContextEntry; Functions []ContextFunctionSummary } // 仅 active，Seq 升序；无 HiddenIDs/灰文本
type ContextView interface { Select(req ContextRequest) (ContextWindow, error) }
type MemoryLogSource interface { ReadWrite(agent string, afterGraySeq int64, limit int) ([]LogEntry, error) }
type BuiltinContextSettings interface { List(agent string) ContextSettingsView; Save(agent string, rev int64, p []PolicyChange) (PolicyResult, error) }
type CapabilityCatalog interface { Functions(agent string) []FunctionView }       // 01 提示词/展示只读
```
- **职责边界**：`ContextView.Select`（01）只消费 `InfoStore.Active` 返回的全部 active（`Entries`，Seq 升序），不得直接读 journal/日志/`contextState`，不得再用轮数/字数/总条数筛选/截断，不返回 `VisibleIDs/HiddenIDs` 或灰文本（ID 从 `Entries` 取；灰日志只经日志树给 UI/只读接口）。若同一事件已在 `messages/history` 或条件层出现，01 可在**本次编译副本**不重复渲染（呈现去重），但不得改 active/灰态/额度、不回写 store。模组回复/调用的本次事件批是**触发输入**（由调用方或条件队列提交），不是 `ContextView`，不得按事件 ID 从灰日志/日志树回查；`include=false` 的可回应/可调用功能仍可按其能力触发一次显式回复/调用（见 §7-11，待用户确认）。`MemoryLogSource`（02）只读灰态写入记忆日志（可有多个读者）；不得读 Active、不得按灰态/能力过滤记忆。`InfoStore` 不写记忆/摘要/mine/提示词/聊天历史；01 不写事件；脑模型不决定能力。用户历史读 `chat.jsonl`，与灰态无关；`PromptPreview` 复用同一 `ContextView.Select`，不另造窗口。
- **内置 vs 模组开发者设置隔离**：

| 对象 | 写者 | 读/消费者 | 禁止 |
|---|---|---|---|
| 内置 `context-policy` | launcher 内置设置服务，经 `SetBuiltinPolicy`，按智能体 | InfoStore 策略解析、01 Active、设置页 | 模组写；01/02 写；写入非内置 key |
| 模组 context 策略 | 模组开发者自己的配置/schema（模组页） | InfoStore（只读 provider）、展示只读 | 内置“上下文”页/API 写模组 key；模组写内置策略；未声明默认进入上下文 |
| 事件/灰态/日志 | 仅 kernel 的 InfoStore | 01(Active)、02(write 日志)、UI 树 | UI/模组直写 store 文件；外部绕过 kernel emit |
| capability/intent 声明 | 内置功能表/模组 manifest 所有者 | 01 提示词组装、目录展示 | 上下文设置页编辑能力；脑模型读取/决定能力 |

- 内置策略按智能体（`<agent>/entity/config/context-policy.json`）；模组 config 现状为安装级 `modules/<id>/config.json`，故模组策略默认跨绑定智能体共享（见 §7 待定）。命名冲突：保留 `BAB` 给内置（模组 projectId 校验需拒绝 `BAB`）；模组 projectId 唯一，function 在 project 内唯一；匹配大小写按规范化规则，未知/冲突 key 按 §2.1 拒绝进入上下文。

## 5. 迁移（旧 hub / mem → 新模型）

**一次性迁移（在 kernel 开始接收新事件之前；`entity/info/migration.json` 记录阶段与 legacySeq/graySeq 水位；崩溃可重跑，旧文件只读保留）**
- 读全部 `message_hub.jsonl`（若存在），按旧 `seq` 顺序 normalize；旧行缺 id 时生成 `legacy-<seq>`，保留 old seq（冲突顺延），旧 `at/project/function/...` 原样保留，旧显示名映射仍只在读层。
- 记忆映射按**旧行已存值**（不按新默认重算）：旧 `write` 且非 debug/inferred→`write`；旧 `digest`→`none`+`legacyDisposition="digest"`；旧 `skip`→`none`；debug/inferred→`none`；旧 hint 降级后的 digest 亦然。桶按实际 disposition。旧 `message_hub.jsonl` 不动，只读归档。
- 上下文 seed：对每个 `include=true` 的内置功能，从旧事件中取该功能最新 `maxEntries` 条非 debug 事件作为 `active`，其余旧事件全部 `grayed(migrated)` 并回填日志树（write/none→项目→功能→日期）；旧 live 窗口外历史也进树（现状日志页仍能看到）。旧 body 行按普通 `[身体]` 事件回填，active seed 同样取最新 2。
- 记忆基线：迁移产生的灰日志**不回灌**给新写记忆脑模型（避免与旧 `entity/memory`、daily、mine 重复）；02 的 `afterGraySeq` 初始化为迁移结束水位；只有迁移后新灰的 write 日志进入新写记忆链路。如需对旧日志重抽取，应作独立显式“重建记忆”任务（见 §7）。
- 旧记忆文件 `entity/memory/*.txt`（raw）、`daily/*.md`、`mine.jsonl`、`_summary/` 全部保留、不改写；`recordRef` 不再立即 raw-append；旧 recall 继续可读旧日文件；02 接管前旧摘要/mine 管线可继续按独立游标读旧/内部事件，由 02 决定切源；任何灰态/策略波动不影响它们。
- **body**：旧 `BodyContext` 不再作为提示词来源与条数来源（可留作 UI 快照）；`BodyReport` 改为 emit 普通事件 `{project:BAB,function:身体,actor:智能体,text:行为句,knowledge:interoception,memory:none,source:"body"}`；`[身体]` 与其它功能共用上下文/灰化/日志；默认 `include=true,max=2` 由策略 seed 给出，可改任意值。旧的独立 `bodyPromptBudgetRunes=200` 与 `bodyBlock` 专用层退出信息统筹路径（01 统一样式）。
- **状态**：旧 `[状态]` 行全部回填（默认 `include=false`，直接灰 `migrated`）；新 `NotePresence` 仍写普通事件但默认不进上下文；条件提示是否由 01 单独生成不归本卷；如要进上下文，用户在设置里开启即可，不自动重复。旧事件缺 `Memory` 的按旧 normalize（skip）→none。
- 迁移默认策略 seed（**值为建议，需用户确认**；括号内为关闭时保留的额度，重新开启后生效）：

| 功能 | include | maxEntries | 说明 |
|---|---:|---:|---|
| 对话 | true | 32 | 旧 16 条用户发言≈最多 32 条对话事件；按条数新口径近似 |
| 回想 | true | 8 | 旧 LiveWindow 收录 |
| 思考 | true | 16 | 旧 LiveWindow 收录 |
| 直觉 | true | 8 | 旧 LiveWindow 收录 |
| 现场 | true | 12 | 旧 LiveWindow 收录 |
| 身体 | true | 2 | 用户明确旧 2 条，可改任意值 |
| 心情 | false | (8) | 旧 mood 独立层；避免与 01 情绪层重复 |
| 状态 | false | (8) | 旧 LiveWindow 不含；条件提示归 01 |
| 查询 | false | (4) | 旧窗口不含；工具结果另有回灌 |
| 仪表 | false | (0) | debug 永不进上下文；策略开启也不放行 debug |

- 旧 `LiveWindow`/`memRoundFunctions`/16 轮/4500 字/`hubBudgetRunes=2000` 从上下文与提示词路径退出；旧 `HubLog`/旧日志卡在 cutover 后只读保留或下线（不双写旧 hub，避免两个事实源）。回滚只能回滚读取旧文件，新事件不会回写旧 hub（见 §7）。

## 6. UI 数据契约（“信息统筹（日志）”页新增“上下文”栏与树）

- **作用域**：内置上下文策略按智能体；选择者模式必须先选定/传入 `agent` 才能编辑；日志树若保留跨智能体只读聚合，每项带 `agent`，但不提供跨智能体批量改策略。模组功能不在此页出现；模组页只展示自己的设置。
- **上下文设置** `ContextSettings(agent)`（建议 AppService/HTTP 新读接口；以下字段名是契约）：
```json
{"agent":"...","revision":7,
 "functions":[{"key":{"project":"BAB","function":"身体"},"displayName":"身体","include":true,"maxEntries":2,
               "activeCount":2,"memoryDefault":"none","editable":true,"policyOwner":"builtin","note":""}],
 "unit":"event","minEntries":0,"maxEntries":null}
```
总是 10 个内置功能行（不显示模组）；`maxEntries:null`=不设业务上限（仅整数/非负/防溢出校验；UI 数字输入 min 0、step 1，不 clamp 用户值）。`SaveContextSettings(agent,{expectedRevision,changes:[{key,include,maxEntries}]})`：成功返回新 revision、完整设置及 `evicted:[{id,seq,grayReason}]`（同步已落日志）；冲突返回 `revision_conflict` 并回最新 revision；非内置 key 返回 `not_owned`；非法值整批拒绝。保存 `include=false` 时保留其 `maxEntries` 原值供下次开启。10 行无论 include 与否都可查看/编辑；`仪表` 行提示“调试事件永不进入上下文”，但仍可呈现开关（有效值为 false）或禁用（待定）。
- **日志树** `ContextTree(agent)`：根固定顺序“写入记忆/不写记忆”（文件目录同名中文；API `bucket` 值分别 `write`/`none`）→项目→功能；只统计灰态日志；空桶/空项目/空功能是否隐藏待定（建议默认隐藏空节点，另给 `includeEmpty` 开关）。
```json
{"agent":"...","revision":12,"buckets":[
 {"bucket":"write","label":"写入记忆","projects":[
   {"project":"BAB","functions":[{"function":"对话","displayName":"对话","count":42}]}]},
 {"bucket":"none","label":"不写记忆","projects":[]}]}
```
- **灰日志分页** `ContextEntries(agent,{bucket,project,function,beforeGraySeq,limit,q})`：仅 `contextState=grayed`；返回 `items:[{id,seq,graySeq,at,grayedAt,project,function,displayName,actor,role,text,summary,intent,references,knowledge,importance,visibility,memoryDisposition,memoryReason,grayReason,policyRevision,logPath}]` + `nextCursor`；按 graySeq 倒序取最近，分页/搜索不依赖“最近 3 天/1000 条”窗口；脑读取不受 UI 分页影响。`ContextActive(agent)` 可提供只读“当前活跃上下文”视图（同 Active 数据，按全局 seq 或按功能分组由 01/展示定），不计入日志树；若不做此视图，设置行至少显示 `activeCount`。
- **视觉约定**：灰行由 `contextState=grayed`（及 grayReason）驱动压暗/标“灰”；`visibility=debug` 是独立标记，不再拿来代替灰态；用户仍能读灰态全文/元数据，智能体上下文没有它们。`grayReason=migrated` 的旧条目标注迁移来源。旧“功能与桥（壳）”清单保持只读，不是策略入口；能力徽标（可回复/可调用）若显示也只能只读，说明“写法归功能提示词”。

## 7. 开放决策（需用户确认；*为方案采用项）
1. *“最多几条”按**事件条数**（所有 actor 都算、只算 active、按功能独立）而非轮数/字数；`include=true,max=0` 允许且等效空窗口。若用户本意是“轮数”，整个容量模型需改为按轮分组，影响身体/思考等单条事件。
2. *active 不进用户日志树、只在“上下文/活跃”视图或设置计数里可见；灰化时才落树。需确认用户是否接受“刚进上下文的最新事件在日志树暂不可见”。若要求所有事件实时可见，需要单独的“活跃区”展示而不是把 active 混进树。
3. *`digest`→不写记忆（保留 legacy 标记）；若用户希望旧“思考/心情”的摘要材料继续作为新写记忆来源，应改为 `digest→write` 或由 02 的写记忆分支显式接收 `legacyDisposition=digest`，必须与 02 统一，避免双重喂入。
4. *记忆归属按事件准入时解析、桶按实际 disposition（同功能可出现在两桶）。若产品要求一个功能只能出现在一桶，则需把权限/否决设计成独立过滤，而不是同一功能双桶。
5. *迁移默认额度（§5 表）与“迁移旧 write 日志不回灌记忆”的基线；默认 32 等是保持体验的近似，旧 16 轮/4500 字无法精确换算为条数，请用户确认数值与是否要更小的初值。旧日志是否全量回填也待确认（方案建议全量）。
6. *debug/仪表：立即灰、进“不写记忆”树、永不 memory；或改成只进诊断区、不建树文件夹（旧交接的未决问题）。两者都不许进入 active。`仪表` include 开关是禁用还是“开启也无效但保留”待定。
7. 模组策略的粒度：现状 config 是安装级共享；目标是共享还是按智能体绑定覆盖？“模组页设置”由开发者 schema 提供字段、launcher 只渲染/写 config（现有模式）是否就是用户所指？模组策略变更是否需要影响当前绑定智能体的 active（方案会灰化）？未声明策略的模组功能默认不进上下文是否可接受？
8. 迁移/回滚与旧文件：旧 `message_hub.jsonl` 保留只读但不双写；旧摘要/mine 的生产切源由 02 定义；旧 raw memory 与新写记忆是否并存、旧 raw 是否只读 legacy；是否需要单独的“从旧日志重建记忆”任务。
9. 01 的提示词边界：`状态`/`心情`/`查询` 的独立条件/情绪/工具层是否保留（若保留则默认上下文关闭避免重复）；上下文内是全局按时间合并还是按功能分组、行格式由 01 决定；`summary`/`mine` 是否仍在主提示（本卷不绑灰态）。
10. 设置审计/重置：策略修改是否需写审计事件/审计日志（本卷建议只记 revision 与灰化原因）；是否提供恢复默认；日志无自动保留期（只增不删）是否符合预期；`activeCount`/树是否实时或轮询（现状 2s 轮询可沿用）。
11. **灰态与显式调用的边界（与 01 共同待确认）**：方案采用“灰只限制信息统筹上下文”；`include=false`/已灰的可回应、可调用功能仍由功能能力触发一次显式回复/调用，本次事件批作为调用输入由调用方/条件队列带入，不是 `ContextView`，也禁止从灰日志回查；显式输入是否另行受条数限制归 01/功能规则。若用户认为“灰了就连显式回复/调用也不能带上原文”，则需把可回应/可调用与 include 绑定，违背第四条口径，须用户明确。

## 8. 兼容与验收测试（建议至少这些；全部只读行为断言，不改现役提示词）

- **容量/FIFO**：每功能独立 N+1 条→仅该功能最旧 1 条灰；其他功能 active 不变；无总条数/轮数/字数截断；调低到 k→仅最旧超出灰；调高/关后重开→旧灰不复活；关闭→该功能全部 active 灰且后续直灰；`include=false` 的新事件不进 active；`max=0` 立即灰；debug 不占额度且永不在 Active；`PromptPreview` 与 Chat 使用同一 Active。
- **灰态语义**：灰化不修改/不删除 `chat.jsonl`、`daily/*`、`mine.jsonl`、旧 `entity/memory/*`；调小上限/关闭功能后 SummaryBlock、MineSearch、旧事召回结果与灰化前一致；灰态不是 `visibility=debug`；灰条目用户仍可读；灰条目在 agent Active 中永不出现（含重启后、迁移后）。
- **日志时点/分桶**：active 期间不写日志树；灰化（超额/关闭/调低/立即）后立即可读，位置为实际 disposition→project→function→日期；同功能权限不同事件可分别落两桶；日志后写字节不变；`none` 日志不进入写记忆读取；中文/模组 project/function 路径安全且两 key 不碰撞。
- **防重复/恢复**：同 `dedupeKey` 重试同 id 且不新增日志；cooldown 抑制无事件无日志；同一事件灰化一次，日志无重复 id；在 journal 提交后、日志写入前/写完未返回时强杀→重启补写恰好一次（扫描确认无重复/无缺失）；journal 残尾忽略、accepted 事件不丢；重启后 active 顺序/额度、seq、graySeq、revision 保持；并发 Emit 不超卖额度。
- **写记忆消费**：仅已落盘 write 灰日志被 `ReadWrite` 读到，none/active 不读到；正常写记忆后 ack、重启从游标继续；写入后未 ack 崩溃重试不重复记忆（按来源 eventID）；游标不越过未落盘 graySeq；迁移基线之前的 write 灰日志不被新写记忆重复消费。
- **权限/能力**：内置设置对模组 key 拒绝、模组无法写内置策略、UI 无跨写入口；capability 变更不改 active/灰态/记忆归属，intent=hint 的 write 不降级；01 只经 `ContextWindow` 拿全部 active（无 HiddenIDs/灰文本，不重算配额），显式回复批不读日志树；02 不拿 Active（接口/依赖测试）。
- **迁移**：旧 hub 总数=新 active+灰树回填（按过滤口径对账）；旧 seq/at/字段保留；旧 write→write、digest/skip→none+legacy、debug/inferred→none；身体旧 2 条 seed、状态默认 off；迁移中断可重跑且不重复；旧文件哈希不变；旧摘要/mine/recall 仍可用。
- **UI 契约**：列表恒 10 内置功能、模块不出现；revision 冲突不部分保存；调低上限响应含 evicted 且树可见；`maxEntries` 无上限 clamp、0 接受；树只含灰条目、分页/搜索无 3 天/1000 条截断、页面（非数据）可默认分页；灰/调试样式分离；`ContextActive` 与设置 `activeCount` 一致。
