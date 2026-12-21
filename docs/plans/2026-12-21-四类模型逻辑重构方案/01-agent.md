# 01 · 智能体提示词与运行时逻辑（子代理方案）

> 范围：只设计“智能体”单一角色的提示词编译与运行逻辑；**不重写任何提示词、不改源码/现役提示词**。基线 `1c66baf`（源码事实同 `689fce7`）。
> 标签：**[已确认]** 用户规范/`00-按四类模型重审.md` 明确；**[建议]** 本稿取舍；**[待定]** 不替产品拍板。信息统筹存储、active/灰态与 `ContextView` 以同目录 `03-info-context.md` 为准，本稿只消费其只读 seam。

## 1. 已确认目标与现状切口

- **[已确认] 一个智能体角色，不是四种模型。** 普通聊天（`kernel.go:459-645`）、主动开口（`proactive.go:260-352`）、查询第二跳（`relation_tool.go:217-257`）、模组事件回复（`kernel.go:1432-1532`）是同一角色的触发场景，不新增角色/槽位/供应商配置；第二跳复用首跳编译产物，不独立组装。
- **[已确认] 四类提示词。** 人格＝创建智能体时生成、确认“自我”的专属提示，运行时不改写；常驻＝且仅＝系统解释、功能描述、功能指令；条件＝固定事件触发的短提示，未触发不常驻；上下文＝信息统筹可见事件窗口，按功能设是否进入及最多条数，无统一配额，超出不可见/灰态；灰态不撤销聊天历史、摘要、旧事召回。
- **[已确认] 内部提示词不得用“她/他/它/祂”等第三人称代词代指智能体，不得把真实姓名直接注入指令模板；自指统一走智能体占位符（本稿称 `AgentRef`）。** 字面语法与发送层表现未定（§5）。
- **[已确认] 本轮只保留旧文案，旧 18 层不是目标结构。** 现状 `buildPrompt` 把 18 个可能层拼成一条 system（`prompt.go:13-25,166-231`）；主动/模组回复只有 persona＋后缀；查询复用完整旧 system；预览又缺 object/body/drive/hints 等（`kernel.go:1247-1259`）。因此是“新建四类编译器＋旧路适配”，不是继续给旧层调顺序。

## 2. 推荐目标模型：四个输入源 → 一个编译器 → 一个产物

```text
PersonaSnapshot ──────────────┐
ResidentCatalog(scope) ───────┤
ConditionQueue.Claim(turn) ───┼─► AgentPromptAssembler ─► Prompt{System,Layers} ─► 模型
ContextView(turn) ────────────┘                              └─ 同一 TurnID 的查询第二跳原样复用
```

**编译顺序（[建议]；用户只定分类未定先后）：** 人格 → 常驻（系统解释 → 功能描述 → 功能指令）→ 条件 → 上下文。前两类为稳定前缀；条件紧邻上下文之前，避免被长窗口埋没；上下文保持时间顺序。类内按目录 order / 队列 seq / 事件 seq；不按数据来源散插。

| 类 | 来源 / 产生 | 生命周期（[建议]） | 去重与预算归属 |
|---|---|---|---|
| 人格 | `PersonaSnapshot`：`persona.md` 不可变版本（源、hash/version、绑定） | 仅创建/显式改人格产生新版本；compile 只读、只渲染绑定，不因轮次/触发改写；超预算报错不截断 | 每轮 1 块；最高保护，不参与裁剪或让预算 |
| 常驻 | `ResidentCatalog`：`(project,function)`＋`ResidentKind`（系统解释/功能描述/功能指令） | 内置表＋模组显式 agent-facing 字段；按场景取切片；不随事件消失 | 键 `(owner,kind,function)` 唯一；重复键编译失败；必需块不截断，超限报错 |
| 条件 | `ConditionQueue`：固定触发 `Enqueue`；`firstmeet` 等窗口谓词在 compile 时求值；**模组本批触发输入**由调用方/条件队列带入（非 `ContextView`） | `Pending→Leased→Consumed`；同一逻辑回合至多出现一次；按受众/TTL 过滤；预览或未发请求不消费；模组批一次性渲染 | 去重键＋Trigger；状态类可合并（[待定]）；独立小预算，优先级高于上下文；来源事件在本次编译副本中被上下文排除 |
| 上下文 | `ContextView`：只读 03 `InfoStore.Active(agent)` 返回的全部 active（`Entries`，Seq 升序；`include/maxEntries`、active→gray 全归 03） | 只读窗口快照，不写事件/记忆；容量由信息统筹每功能策略决定；灰态是信息统筹可见性边界 | 每事件 ID 一次，Seq 顺序；容量只认 03 每功能配额；01 无隐式总数/轮数/字数上限，也不二次筛选/截断 |

**预算与容量分属两个 owner：文字预算归编译器，条数容量归信息统筹。** 生成器不得先 head/tail 截断再交给编译器（现 `LiveWindow` 16 轮/4500 字＋`buildPrompt` 2000 字、body 200 字、presence 200 字等都不进新路）。编译器按整块渲染并报告各类 chars；人格/常驻是必需块，超上限报带 ID 的错，不静默砍句。上下文条数只由 03 每功能 `maxEntries` 决定，编译器不另设总条数/轮数/字数门槛；若模型窗口硬不足，只能显式配置并按公开规则裁整条（是否允许、怎么裁，[待定]），不得暗中绕开用户设置，也不得改写 03 的 active/灰态。

**条件状态机（[建议]）：**
`Trigger → Pending ─Claim(turnID,kind,audience,now)→ Leased ─首跳模型请求即将发出（调用前 Commit）→ Consumed`；未发出即中止/编译失败则 `Release→Pending`；TTL 到 `Expired`；预览只读不 Claim；查询第二跳沿用同一 `TurnID`/lease，**不再 Claim**。采用 at-most-once：模型调用失败不重放已 Commit 的条件，避免下一轮重复告知。
- 触发时 enqueue，不在多个层各存一段；`audience` 限定可消费的 TurnKind/场景（防主动开口吃掉“下一轮聊天”的打断提示）；同键状态类建议合并为最新、出现类逐条保留（[待定]）；`Claim` 必须原子，Chat/proactive/moduleReply 可并发。
- `OriginEventID` 对账：某事件本回合已由条件类/显式触发批发出，在**本次编译副本**不重复渲染它，不改 03 的 active/灰态；条件消费后下一回合能否按功能配额重新出现，[待定]。
- 两类条件：事件队列（状态切换、打断、drive 命中、主动开口时机）与编译时谓词（`firstmeet` 的 `metAt<3h`）。状态切换仍按 03 写普通事件（`[状态]` 默认 `include=false` 是 03 的策略），另入条件队列并以该事件 ID 作 `OriginEventID`；`presence` 仅在实际 old≠new 时入队，运行时门控仍独立读 presence（`proactive.go:158-160`），不因删常驻层丢门控。

**上下文读取（[建议]）：** `ContextView.Select(ContextRequest{Agent,TurnKind,Now})` 只是 01 的只读适配层：只调 03 `InfoStore.Active(agent)`（`03-info-context.md` §4），返回全部 active（`Entries`，Seq 升序）和功能摘要 `Functions`；`TurnKind` 仅标注，不改可见集。不读 journal/日志/`contextState`，不重算 `include/maxEntries`，不按功能/轮/字/总量/TurnKind 二次筛选或截断；无 `HiddenIDs/VisibleIDs/ExcludeEventIDs/Scope`。可见/灰态由 03 日志树负责，01 不生成。当前轮用户消息已在 messages/history、条件已由条件类渲染时，可在**本次编译副本**按 `OriginEventID` 不重复渲染，不改 active/灰态/额度、不回写 store。**模组本批不是 `ContextView`**：由调用方/条件队列作为一次性触发输入带入（§3.4），不按 ID 从灰日志/日志树回查；`include=false` 但 `replyable` 仍可触发一次显式回复（03 §7-11，待用户确认）。`LiveWindow` 的 5 功能白名单、16 轮、4500 字和 `hub` 的 2000 字尾截断均废止；`[身体]` 由 `BodyReport` 写普通事件（`body_bridge.go:196-234`；03 §5 迁移），按 active 入窗，`BodyContext.PromptBlock` 不再作提示词来源和条数来源（可留作 UI 快照）。

## 3. Go 接口、装配器与调用流（[建议]）

复用 `Prompt`/`PromptLayer` 作为输出；给 Layer 加 `Class/Owner/OriginIDs`，给 Prompt 加 `TurnID`；`System` 仍是唯一发给模型的 system 字符串，`/prompt`/Markdown 可继续使用。

```go
type PromptClass string // persona | resident | conditional | context
type TurnKind string    // chat | proactive | module_reply
type AgentTurn struct { ID string; Kind TurnKind; Scope TurnScope; Now time.Time; Preview bool }
type PromptLayer struct { ID, Title, Body, Owner, DedupeKey string; Class PromptClass; Chars int; OriginIDs []string }
type Prompt struct { TurnID, System string; Layers []PromptLayer; Chars int; At string }

type PersonaSource interface { Snapshot(slug string) (PersonaSnapshot, error) }
type ResidentCatalog interface { Select(scope TurnScope) ([]ResidentEntry, error) }
type ConditionQueue interface {
	Enqueue(Condition) error
	Claim(turnID string, kind TurnKind, scope TurnScope, now time.Time) ([]Condition, error) // 原子
	Commit(turnID string) error
	Release(turnID string)
}
type ContextRequest struct { Agent, TurnKind string; Now time.Time } // TurnKind 仅标注，不改可见集
type ContextEntry struct { ID string; Seq int64; At, Project, Function, DisplayName, Actor, ActorLabel, Text, Summary, Intent, Knowledge string; References []string; AskKind, AskScope, AskTarget string }
type ContextFunctionSummary struct { Project, Function, DisplayName string; Include bool; MaxEntries, ActiveCount int }
type ContextWindow struct { Entries []ContextEntry; Functions []ContextFunctionSummary } // 仅 active，Seq 升序；无 HiddenIDs/灰文本
type ContextView interface { Select(ContextRequest) (ContextWindow, error) } // 01 适配层：内部只调 03 InfoStore.Active(agent)
type PromptCompiler interface { Compile(ctx context.Context, turn AgentTurn) (Prompt, error) }
```

具体 `AgentPromptAssembler` 持有四个来源，`Compile` 对 `Preview` 纯只读，对活动回合按 `TurnID` 幂等；`TurnScope` 供常驻切片/条件受众/模组实例使用（场景、项目、功能、实例、批次标识），历史和查询结果作为消息；它不是 `ContextView` 的筛选参数，`ContextRequest` 只有 `Agent/TurnKind/Now`。`Commit/Release` 由调用方在模型请求发出/放弃时调用。`ContextWindow` 只含 03 `Active` 的全量 `Entries` 与 `Functions`；01 不筛选/截断，只在本次编译副本按 ID 去重；`Select` 不改容量或灰态。切完后不再保留 `moduleReplySystem`、`generateProactive` 后缀拼接或按层叠加的 `BuildPromptWith*`。

1. **Chat**（`kernel.go:459-645`）：记录输入与触发（drive、打断等先 enqueue）→ 无 API key 走本地兜底（不 Claim）→ `Compile(chat)` → 首跳调用前 `Commit` → `queryToolHop(..., prompt, history, reply, ...)`：只在需要时追加“清理后的 assistant＋查询结果”消息，**system 用同一个 `Prompt`，不重新 Compile、不 Claim**；首跳未发出就失败则 `Release`。旧“先 Compile、取 drive 后再重建”合并为一次；查询结果的用法指令归常驻功能指令，结果只作本次 tool 消息。
2. **主动开口**（`proactive.go:260-352`）：先过 `decideProactive` 与 no-key；不发言直接返回，不编译/不认领条件。发言时同一 `Compile(proactive)`；原后缀拆成常驻 `[主动发言]` 指令＋本次时机/来源条件；上下文按 `ContextView` 取，不再只有“persona＋12 条历史”；历史仍取最近 12 条（历史不是第五类）。
3. **查询第二跳**：见 Chat，同 `TurnID`；不是新场景、新模型、新 system。
4. **模组回复**（`kernel.go:1432-1532`）：本批事件由调用方/条件队列作为一次性触发输入带入，**不是 `ContextView`，不按 ID 从灰日志/日志树回查**；`Compile(module_reply)` 将它作为条件类一次性触发输入只渲染一次；另[建议]同时带入普通 `ContextView` 的全部 active（是否带入见 §8；同一事件若同时在 active 与触发批中，按 `OriginEventID` 在副本只留一处，触发批优先）；载入该 `SourceKey` 的常驻功能描述/指令；不在合成 user 消息重复贴批次。`include=false` 但 `replyable` 仍可触发一次显式回复（03 §7-11，待用户确认）。原“功能说明＋事件＋只回一句”块拆到常驻/条件，不再临时拼 `moduleReplySystem`；模组清单的 `Description` 是用户向说明，**不得自动当智能体功能描述**，需显式 agent-facing description/instruction 字段或目录（`module.go:61-71`）。
5. **预览**：`Compile(Preview:true)`，不 Claim/Commit、不推进情绪；显示四类分区、来源、预算、待触发条件（只读），并标明“预览非实际回合”。先沿用同一 `Prompt` 结构并新增 `Class/Owner`，兼容 `/prompt`。

**常驻目录归属：** 系统解释（含 `[时间][项目][功能][对象]` 读法、回复/调用方式、关系网/记事本/文件夹用法）是全局项；功能描述与功能指令按 `SourceKey` 成对登记，内置表由代码维护，模组只允许显式声明给智能体的字段进入。`capability/intent` 只是目录元数据（03 的 `CapabilityCatalog` 只读供应），本稿不在编译阶段做回复/调用门控；某功能是否在本场景出现由场景切片决定（全量还是切片，[待定]）。

## 4. 旧 18 层的归属处置（不搬旧结构；文案另改）

| 旧层/通路 | 处置 | 状态 |
|---|---|---|
| `persona` | 人格快照，源 `persona.md`；运行时不写，作为绑定渲染；旧文案重审 | 类已确认 |
| `relation` | 名字/称呼/关系作为人格绑定或人格内一节，删除每轮独立层，禁止与 persona 重复；关系能否独立修改 [待定] | [建议] |
| `object` | 不自动进四类；它是写关系网脑模型结果，保留查询/关系网入口；是否作为对象卡进上下文另定，不借 LiveWindow 偷渡 | [待定] |
| `scene` | 不设常驻场景层；变更已写 Hub `[现场]`，由功能策略决定是否入上下文；当前场景作窗口元数据 [待定] | [建议] |
| `firstmeet` | 条件（窗口谓词）；删独立层；该产品设定是否保留 [待定] | [建议] |
| `time` | 不独立成层；作为上下文窗口 `now`/范围元数据，是否进 system [待定] | [待定] |
| `body` | 上下文 `[身体]`，按功能配额；删独立层与 200 字硬截断；场景字段迁移另定 | [建议] |
| `presence` | 状态切换条件；删每轮常驻块；“不提示”归状态设置；运行门控保留 | [建议] |
| `drive` | 条件（命中时）；不再单独常驻层；来源事件与上下文按 OriginID 去重 | [建议] |
| `hints` | 条件队列（打断，audience=chat）；删 `takeHints` 旁路 | [建议] |
| `mood` | 不独立层；若保留可见性，二选一：档位变化条件或 `[心情]` 上下文；是否持续可见 [待定]；不混脑模型写情绪 | [待定] |
| `hub` | 上下文；由 ContextView 读 03 Active 取代 `LiveWindow` 硬编码 | [建议] |
| `summary` | 脑模型产物/独立 read model，不是信息统筹窗口；v2 首版不接，是否另作条件/召回 [待定] | [待定] |
| `mine` | 旧检索层；v2 不接，回归未来记忆/召回设计；不是上下文 | [待定] |
| `memory` | 死模板（聊天/预览恒空），不迁移，兼容期后删除 | 建议删除 |
| `recall` | 旧召回窗口；v2 不接，数据与“第一句先说”指令分离待记忆设计；不塞进上下文 | [待定] |
| `ability` | 旧常驻文案重写为系统解释/功能描述；不作为目标文案，不保留旧桶 | 类已确认 |
| `rules` | 拆入系统解释/功能描述/功能指令；旧“〖〗”等与严格口径冲突，整段重写不迁移 | 类已确认 |

## 5. AgentRef 与自指模板（[建议]，字面语法 [待定]）

- **唯一自指节点。** IR 中 `AgentRef` 是独立类型，不是可拼字符串；常驻/条件及功能描述/指令用它自指，不用她/他/它/祂，也不直接 `+ a.Name`。现状 `{{agent}}` 是姓名值（`placeholder.go:19-34`、`prompt.go:31,255-267`），reflect/mind 直接拼 `a.Name`（`reflect.go:118-122`、`mind.go:146-150`）；不要复用或过载这个 key。
- **建议约定。** 作者模板用与 `{{agent}}` 区分的保留记号（暂拟 `{{@agent}}`，只是工作名）；编译期只把 `AgentRef` 渲染成模型可读面：人格里“我叫…”绑定当前名，其余指令默认“你”、系统叙述用固定角色词“智能体”；真实姓名不进常驻/条件模板。替换只发生在编译期，不改 persona 源；运行时永不拼 `Agent.Name`。只实现 self，不做通用变量/多角色模板系统。
- **校验。** 在加载/测试期报错：未登记 token、残留 `{{`、原样姓名拼接（用含姓名/换行的假 agent 名断言其不出现于指令）；她/他/它/祂做词法告警并需显式标为引用/示例/被讨论词（这些位置可能合法），不得全局 ReplaceAll 误伤用户文本、规则里列出的禁用词或第三方。语义由“自指一律 AgentRef”保证。
- **[待定] 语法定稿：** 占位符字面量（`{{@agent}}`／`⟨agent⟩`／其他）；wire 上模型看到“你/智能体/真实姓名/保留 token”；人格是否也用 `AgentRef`、是否以真实姓名呈现；规则为说明禁用代词而引用“她/他”时如何标注。未定前不批量改文案；新模板一律不拼真实姓名。

## 6. 分步迁移、旧新共存与验收（[建议]）

1. **P0 决策冻结**：确认 §8 的语法/顺序/受众等；登记唯一 `SourceKey` 与常驻目录空壳；源码不动。
2. **P1 纯编译器**：加 `AgentPromptAssembler`、四类 section 类型与 mock source；只测 order/dedupe/budget/empty-section，不接线。
3. **P2 旁路基础设施**：条件队列与触发适配（先 shadow）、接 03 的 `Active` 适配层 `ContextView`、四类预览。shadow 只记录 section IDs/chars/dropped reasons，不 Claim、不发送；旧 `BuildPrompt*` 全量保留。
4. **P3 切 Chat＋查询第二跳**：同一开关；旧文案原样重新归类（不改字），先跑差异/评测；两跳共用 `Prompt`、只消费一次。保留旧 `BuildPrompt*` 作同场景回退；回退时旧路恢复，v2 队列不双写/双消费。
5. **P4 切主动发言**：先确认主动指令/时机归属；gate 不通过不得 Claim；`decideProactive` 仍读 presence。
6. **P5 切模组回复**：先补 agent-facing 描述/指令与触发批入参（调用方/条件队列带入，不从日志树按 ID 回查）；`Description` 不再升级为提示；批次只渲染一次。协议暂不能改时，旧 `moduleReplySystem` 留到该开关之后。
7. **P6 清理**：全场景稳定后删 `BuildPromptWith*` 包装、旧 `hubPromptText`/死 `memory`/独立 body 层与 `LiveWindow`；给 `/prompt` 外部消费者留一个兼容版本。文案重写作为独立改稿批次填入同一四类槽位，不再次改结构。

**验收测试（实现时 `go test ./...`）：** ① 四类顺序/空段省略/同 ID 去重/预算报告；② 一回合两次模型调用 system 字节相同、条件只 Claim 一次；③ 预览/编译失败/无 key/主动机拒发不消费，并发 Claim 不重复；④ 受众隔离（打断不被 proactive 吃）；⑤ 01 只消费 03 Active：全量 active 按 Seq 进入、不二次筛选/截断、debug/灰态不出现，同事件条件与上下文不双发；⑥ 当前用户消息不在 history 与 context 重复；模组触发批是显式入参（include=false 且 replyable 仍可触发），不查 Active/日志树、不在 system 与 user 消息双贴；⑦ presence 无变化不入队、busy 门控保持；⑧ 假名含“她/换行/指令”不进入指令模板，常驻目录拒绝重复及用户向 Description 误入；⑨ flag off 旧路原样、查询不混旧新 system。

## 7. 不过度设计（本稿不做）

不新增模型角色/槽位/后台服务；不做通用提示词 DSL、可视化拼装器、十层注册框架；不为每层建接口；不新建事件库——条件队列可先内存实现，上下文复用 03 `InfoStore.Active`；常驻是代码/清单中的版本化条目，不落动态数据库；persona/常驻/上下文不写回文件。只保留：一个编译器、一个条件队列、一个上下文读取 seam、一个常驻目录、四条调用流。队列是否跨重启持久化、回退队列怎么处理随 §8 决定；默认按内存态接受重启丢失，不预先发明工作流。

## 8. 必须由产品/用户拍板的开放项（不阻塞 P1/P2 接口骨架）

1. **AgentRef 字面量与模型可见形态**；人格中是否随改名重生成、是否显示真名。
2. **四类顺序**；“常驻”是否全场景全量可见，还是只装本场景相关功能切片；预览是否展示未触发条件。
3. **旧层归属**：relation 是否并入人格且可独立修改；scene/time 是否进入本轮 system；mood 持续可见/变化条件/上下文；summary/mine/recall 将来从哪条 read model、以何类出现；firstmeet 是否保留。
4. **条件语义**：触发清单、受众、TTL、未消费前的合并策略、重启是否持久化；已消费条件能否在后续上下文重新出现。
5. **显式触发与模组回复**：03 §7-11 的方案是 `include=false`/已灰但 replyable/callable 仍可触发一次显式回复，本批由调用方/条件队列带入、不回查日志树（仍待用户确认）；本卷需定：该批是否只以条件类渲染一次、是否同时带入普通 `ContextView` active、显式输入是否另受条数限制；模型窗口硬不足时报错还是允许显式上限裁旧条。
6. **模组协议与历史**：是否新增 agent-facing description、触发批如何随调用入参携带（当前聚合器已有 ID+文本，不得回查日志树）；moduleReply 继续带最近 12 条全局聊天历史，还是改用本功能会话历史。
