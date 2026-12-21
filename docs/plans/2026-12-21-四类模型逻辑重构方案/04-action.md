# 04 · 动作模型与形的自动机（子代理方案）

> **用户后续确认，覆盖本篇旧建议：** 主动机是**智能体通过正式回复 `[身体]` 目标动作**驱动，不再由关键词门控调用动作模型；独立动作模型只负责自动机。二者由开关互斥，是否允许关闭档待定。因此本篇 §0.4、§2 中把“主动机”也交给动作模型、以及 §4 把 active 当作动作模型触发通道的内容**作废**；本篇关于自动机只选语义动作、形由代码解析、行为短句唯一来源、竞态修正的技术分析仍有效。以 [总方案 §五](../2026-12-21-四类模型逻辑重构方案.md) 修订版为准。

> 基线：2026-12-21 工作树只读核对；不改源码、不改现役提示词、不写提示词新措辞。依据：`00-按四类模型重审.md` §五、`03-action.md` §1；旧设计 `2026-12-14-提线接入设计.md` 只用于理解 active/auto 原意，旧实现不是目标。**推荐**与**待用户定**分开列在 §4、§6。

## 0. 结论

1. **一个动作模型，只选语义 action。** 输入是代码选定的有界会话窗口 + 本次可执行的语义动作目录（`id`+`描述`）+ 可选场景；输出只有 `{"action":"<id>|none"}`。模型看不到 form id、形表、当前形、`behavior`、priority/source、模式。
2. **动作与形是两层。** 动作＝“想表达什么”（模型选）；形＝“当前立绘用哪个模板、怎么演”（代码的 ShapeResolver + 既有 BodyRuntime 形自动机决定）。
3. **行为短句只有一个所有者：按实际启动的形取句的前端措辞表。** 模型不再产 `behavior`；Go 不存第二套文案；现有 78 个动作模板 ↔ 78 条显式短语全部对齐。
4. **active/auto 改为互斥持久模式。** 任一时刻只有一个通道能调用动作模型；auto 不再接收任何直接用户聊天；切换＝epoch++、取消在途、清待处理，旧结果不能下发。
5. **优先级/去抖简化。** 模式互斥后没有双机竞争；同通道 active latest-wins、auto 忙丢；不新增触发器去抖；`BodyContext` 2s 日志去重保持原样。

## 1. 现状事实（只读核对）

| # | 事实 | 依据 |
|---|---|---|
| F1 | 模型输入＝单条事件 + 性格/主导情绪/执行模式（`Mode`，被代码误写成“档位”）/场景 + 可用形表；输出 `shape`（形 id）+ `behavior`；没有会话历史。生产调用传的是 `active`/`auto`，只有单测拿 `anime` 之类当档位。 | `body_model.go:13-28,39-60`；`body_machine.go:99-115,130,162`；`body_model_test.go` |
| F2 | `behavior` 只校验 1–24 rune，随后丢弃；派发只用 `ShapeID`。 | `body_model.go:85-93`；`body_machine.go:140,172` |
| F3 | 最终行为句来自前端：实际 `ShapeStart` → `shapePhrase` → `/body/report` → `BodyContext`。 | `action-log.ts:399-438`；`bridge.ts:411-452`；`body-log.test.ts:59`；`body.go:155-167` |
| F4 | 两机并行：`Chat` 每次 `go HandleUserText`；`recordRef` 每个非 body Hub 事件 `go HandleHubEvent`。auto 只跳过“命中 bodyGate 的用户聊天”，未命中者照走 auto（与注释不符）。 | `kernel.go:520-522,716-718`；`body_machine.go:143-158` |
| F5 | 无总开关/持久模式；`Mode` 只是请求字符串，却被拼成给模型看的“档位”。两路各自 15s 超时 goroutine，无 single-flight、取消、去重；priority 固定 active=0 / auto=2。 | `body_machine.go:120-173`；`body_model.go:43`；`kernel.go:31-39` |
| F6 | Go→前端经 Wails `body:command`。桥把非 debug 的 source 一律当 `manual`；运行层只有 debug 能抢占，auto 忙时拒绝、manual 忙时入队——所以 Go 的 auto 动作实际按 manual 入队。 | `main.go:486-488`；`live2d.ts:36-40`；`bridge.ts:194-209`；`runtime.ts:2158-2206` |
| F7 | `SaveConfig` 重建 `KernelConfig`，会丢 `small_model/body_model/vision_model`；若把模式塞进 `llm.json`，保存模型设置可能把它抹掉。 | `kernel.go:404-445`（424-429） |
| F8 | 情绪 band/delta 是独立规则通道，不调动作模型；active 会取消 delta 回退定时器，auto 不会。 | `body_machine.go:58-83,124-126,145-173` |

**病因一句话：** 模型越权选了内部形，又被要求写一句不会使用的 behavior；输入缺会话；代码同时启动两条互不排斥的触发链，靠关键词互相让路、靠 priority 补救。

## 2. 目标分层与归属

```
会话/事件事实（Hub + history）
  │ 代码选窗、标记触发
  ▼
ActionRequest ──► ActionModel（唯一模型调用；只输出语义 action 或 none）
                      ▼ 校验 id 属于本次可执行动作目录
                ActionResolver（纯代码：再校验可用性；single-flight/epoch 之后）
                      ▼ 语义 action id
                ShapeResolver（纯代码：动作目录的有序候选形 ∩ 最新 allowed）
                      ▼ 形模板 id + 通道/优先级
                BodyCommand ──► BodyBridge ──► BodyRuntime 形自动机（进入/过渡/队列/中断）
                                                      ▼ 实际 ShapeStart 事实
                BodyEvent.Label ◄── 唯一措辞表（按实际形模板 id + 确定性语气）
                      ▼
                BodyEvent.Label → BodyReport 普通 `[身体]` 事件 → InfoStore active → 上下文
                （BodyContext 仅可留作 UI 快照，不再决定主提示的条数或内容）
```

| 层/所有者 | 拥有 | 明确不拥有 |
|---|---|---|
| **动作模型** | 根据会话内容在给定目录中选一个语义 action 或 none | 形 id/形表/当前形、behavior 文案、priority/source、模式、可演性、参数/时长、是否真正播放 |
| **动作域代码（Go）** | 会话窗口选择、动作目录（id/描述/候选形映射）、触发 predicate、输出校验、模式状态机、single-flight/epoch、action→形解析、BodyCommand、结果日志/失败记录 | 形动画/过渡/队列/独显/中断（BodyRuntime 已有）；最终行为短句 |
| **形自动机/执行层（前端 BodyRuntime）** | 形库与模板、神×档位可演策略、fromSpirit/过渡、队列、实际启动的形 | 语义动作选择、动作模型调用、提示词 |
| **措辞表（前端 code）** | 实际启动的形→行为短句与语气选择 | 动作选择、形选择、模型输入 |

**边界铁律：**
- 送进模型的内容只有：有界会话窗口、本次可执行动作的 `{id, description}`、可选场景标签；**不含形 id、形表、当前形、behavior 模板、优先级、mode、内部命令字段**。解析层也只接受目录里的语义 id。
- 模型决定 **what（动作）**；代码决定 **which shape / whether / when（形与播放）**。同一语义动作在不同神/档位下可由不同候选形实现，ShapeResolver 取第一可用者。
- 性格/当前情绪不建议继续作为模型选动作的必填输入：它们更适合由代码用于候选形选择与语气；场景标签是否保留待定（§6）。

## 3. 动作目录、形目录、协议与行为短句

### 3.1 动作目录 vs 形目录

| | 动作目录（新增，语义层） | 形目录（现状，执行层） |
|---|---|---|
| 内容 | `action id`、模型可读描述、有序候选形模板 id（仅代码字段） | `tether/form-library.json`：78 个 action 模板、dynamic/formless/speech、神倾向/档位策略、相位/过渡、legacy 别名 |
| 谁读 | 模型只读过滤后的 `{id, description}`；候选字段永不渲染 | ShapeResolver、BodyRuntime、策略代码；从不直接给动作模型 |
| 所有者 | 动作域代码与仓库数据，人工审核；不由模型生成、不由前端文案反推 | 现有前端形库与 `form-library.ts` 策略；可演性唯一 owner |
| 变更约束 | 契约测试：候选 id 必须存在于形库且可达；动作 id 不得与形模板 id 同名 | 形库增删改触发候选/可演性契约测试 |

- **动作 ID ownership**：动作目录作者/评审者拥有；稳定、小写 snake、语义命名（如 `nod_agree`），与形模板 id 分命名空间，不得把 `small_nod` 这类内部 id 当公开动作 id。**动作描述 ownership**：动作目录拥有，供模型理解“像什么/何时用”；不是展示文案，不写入日志或 `[身体]` 行。提示词正文措辞不在本稿。
- **目录内容未定**：可先用现有 78 个动作模板 1:1 播种 78 个语义动作（新 id + 人写描述 + 单候选），也可先合并成更粗动作并给多候选；**分组粒度是产品/目录设计，待用户定**。示例仅示形：语义 `nod_agree` 的候选可为 `small_nod`；是否含 `nod_deep`/`nod_double` 由目录定，不由模型选。
- **可执行动作集合**：代码用前端上报的 `allowed` 动作模板（`bridge.ts:112-117` → `/body/report` → `bodyVocab.Actions`）与目录候选求交；≥1 个候选可用，该语义动作才进入模型目录。前端仍是神×档位策略的唯一 owner，Go 不复制策略。

### 3.2 请求/输出协议（只定字段，不写提示词文案）

```go
type ActionRequest struct {
    Trigger ActionTrigger   // 代码字段：channel/ref/at；不作为可篡改的模型输入
    Window  []ActionLine    // 代码选定的有界最近会话，旧→新；含触发消息/事件
    Scene   string          // 可选标签（待定，可能为空）
    Actions []ActionOption  // 仅本次可执行语义动作：{ID, Description}
}
type ActionOption   struct { ID, Description string }
type ActionDecision struct { Action string `json:"action"` } // 目录 id 或 "none"
```

- 输出 schema 只含 `action` 一个字段；**不含 `shape/form/behavior`**。严格解析：单个 JSON 对象、无未知字段、无尾随内容（可保留剥一层代码围栏的兼容）；`action` 必须等于本次 `Actions` 里的 id 或 `"none"`。
- **结果分两类：** 模型返回合法 `"none"` 是正常的“本回合不动作”，记 `no_action`，不是失败，不重试。真正的失败/无动作结果包括：目录为空不调模型；超时/HTTP 错/坏 JSON/未知 action；解析成功后状态变化导致无可用候选；`DispatchBodyCommand` 拒绝（渲染器未连、未知形、忙/独显等）。失败均不降级到别的动作/形、不重试（推荐 v1）。统一写 `ActionOutcome{RequestID,Channel,ActionID,ShapeID,Status,Reason}` 供调试/测试，不打扰用户、不进聊天正文。
- **会话窗口**：代码从权威 history/Hub 读最近 N 条/预算内切片，保证含触发项（若为事件则追加事件行）；不得只截成单条 Event；旧事件行与当前触发可区分。N/预算/来源待用户定（推荐先最近 12 行或约 1200 rune，实现时定常量并测试）。

### 3.3 行为短句：唯一来源，避免双源

- 现状前端 `ACTION_LOG_PHRASES` 的 key 就是 78 个动作模板 id（与形库 78/78 对齐，`body-log.test.ts:59`），由 `shapePhrase(actualStart)` 选语气；未登记形用 label/summary 兜底。这就是唯一显示文案源，**保留并收口在措辞表模块**。
- 新链路：模型不产文案 → 代码解析出实际启动的 `ShapeStart` → 按**实际启动的形模板 id** 取句（不按语义 action id、不按目录描述）→ `BodyEvent.Label` → `BodyReport` 写普通 `[身体]` 事件 → 信息统筹按功能额度进入上下文/灰态/日志。`BodyContext` 可留作 UI 快照，但不再是主提示来源。这样动作映射改了、候选形被换、或手动/空闲启动了同一个形，日志都描述真实发生的事。
- 禁止：Go 再维护一份“动作→句子”、目录描述复制成日志、把模型输出当行为句、按语义 action id 建第二张措辞表。跨包共享时只保留一个数据文件/一个函数 owner，其余引用它。

## 4. active / auto：互斥模式状态机（推荐 + 待定）

### 4.1 模式与触发集合

- `BodyActionMode ∈ {active, auto}`，per-agent；同一时刻只有一个值。**只约束“哪个通道可以调用动作模型并发出模型动作命令”**；情绪 band/delta、前端 autoSpirit/空闲动作等其它自动规则不在开关内（是否要一起关＝待用户定，§6）。
- **保留的 what 原意**：active＝用户明确要求的动作；auto＝无需用户明说的后台事件反应。旧设计里的“特殊事件/空闲/情绪由自动机处理”未在现码实现，不当作已确认需求（§6）。
- **active 模式**：只有直接用户消息且通过代码的显式请求 predicate（v1 可沿用 `bodyGate` 预筛，词表/规则归代码、不进 prompt）才触发；不处理任何 Hub 自动事件。
- **auto 模式**：只有新写入、agent 可见的 Hub 事件可触发，排除 `FuncBody/FuncPresence/FuncDebug`，并**排除所有 `FuncChat + ActorUser`（不只 gate 命中）**。这修复“未命中关键词的用户对话仍 auto”；用户明确要求的“点点头”不再由 auto 兜底，归 active。旧 auto 的“事件反应”原意保留；空闲/情绪/模组特殊事件是否都进入自动触发，不擅自补全（§6）。

### 4.2 状态转移与简化

| 事件 | active 模式 | auto 模式 |
|---|---|---|
| 用户消息 | 过 gate → latest-wins 决策；不过 → 忽略 | 忽略（不调 active，也不投 auto） |
| 新 agent 可见 Hub 事件 | 忽略 | 符合过滤 → 无在途则调模型；有在途则丢弃该触发 |
| 模型结果返回 | epoch/channel/模式不匹配 → 丢弃；否则用**最新**上报词汇解析候选并下发 | 同左 |
| 情绪 cue | 独立规则通道，不经过动作模型（建议保留现状） | 同左 |
| 模式切换 | 写盘成功后 epoch++、取消在途 ctx、清 pending、发事件；旧结果一律丢弃；切换本身不触发动作 | 同左 |

- 并发简化：每 kernel 一个 `ActionCoordinator`；**同一时刻至多一个在途模型调用、无触发队列**。active 新触发取消旧在途（latest-wins，以用户最新的话为准）；auto 在途时直接忙丢。旧设计“主动机必须生效、自动机可忙丢”的意思保留，但不再需要 active/auto 同场仲裁。
- 优先级：模型不产 priority/source。active 动作固定 priority=0、运行层按 manual（忙时入队不抢占）；auto 固定 priority=2、source 必须真正映射到运行层 `auto`（现桥把非 debug 全当 manual，需修，否则 auto 忙时会被入队）。**运行层“只有 debug 抢占”保持；active 是否应打断正在播放的形是产品决定，不擅改（§6）。**
- 去抖：触发器层不新增 timer/debounce；single-flight + latest-wins + epoch 已覆盖竞态。`BodyContext.Apply` 的 2s 同 id/同 label 去重保留（只影响行为行，不控制模型调用）。旧的 `HandleHubEvent` “跳过 gate 用户聊天”特例随互斥模式删除。

### 4.3 配置、持久化、切换事件

- 推荐独立文件 `agents/<slug>/entity/config/body.json`：`{"schema":1,"action_mode":"auto"}`。理由：`llm.json` 的 `SaveConfig` 会丢未知字段（F7）；模式是身体/渲染设置，不是模型供应商设置。
- 读取：NewKernel/Reload 时读；非法/缺失 → 明确回退并记日志（默认值待用户定：推荐迁移期先 `auto`，或首启要求显式选择，二选一待定）。
- 写入：`SetBodyActionMode(mode)` 校验枚举 → 原子写（temp+rename）→ 更新内存 mode/epoch → 发 `body:mode` `{mode, epoch}`；写失败则不改内存、返回错误（旧模式保持）。`GetBodyActionMode()` 供 UI/调试。建议 per-agent；是否要全局一个开关待定。
- 竞态：触发入队时带 `(mode, epoch)`；模型返回后在 coordinator 锁内复核 mode/epoch，再读最新 `bodySnapshot/bodyVocab` 解析；模式切换在同一锁下递增 epoch 并取消 ctx，因此旧频道结果不可能在切换后下发。Hub/行为事实先于触发记录，不受切换回放影响。切换事件只通知 UI/调试，不触发模型调用。

## 5. 类型/接口草案与迁移

### 5.1 类型（Go / TS 对齐）

```go
type BodyActionMode string
const (BodyActionModeActive BodyActionMode = "active"; BodyActionModeAuto BodyActionMode = "auto")
type ActionChannel string // "active" | "auto"，代码根据 mode 赋值，模型不可见
type ActionTrigger struct { Channel ActionChannel; Kind string; RefID string; At time.Time } // Kind: user_msg|hub_event
type ActionLine struct { Role string; Text string; At time.Time; IsTrigger bool }
type ActionOutcome struct { RequestID string; Channel ActionChannel; ActionID, ShapeID, Status, Reason string }
// BodyCommand 可加 ActionID string `json:"actionId,omitempty"` 仅观测；渲染/措辞不得以它代替实际形 id
```
```ts
type BodyActionMode = "active" | "auto";
interface BodyModeEvent { mode: BodyActionMode; epoch: number }
// bridge: source "active"→manual（运行层忙时入队），"auto"→auto（忙时拒绝）；不再一律 manual
```

### 5.2 迁移阶段（每阶段可独立回归、可停）

1. **冻结基线/补特征测试**：记录当前 active/auto 双触发、gate、behavior 丢弃、78 短语覆盖；不改行为。
2. **目录+纯函数 Resolver+措辞收口**（不接模型）：建动作目录（先 1:1 播种可，ID 独立）、`ShapeResolver` 纯函数（目录条目+最新 `allowed` → 形 id/无）、契约测试（候选存在、ID 不同命名空间、78 短语覆盖）；行为短句继续只由前端实际 `ShapeStart` 产生。
3. **动作新协议的准备与切换分开（提示词偏后）**：本轮代码阶段只建 window builder、语义动作目录、`ActionRequest/ActionDecision` 类型、严格解析器与 resolver，放在未启用开关后，不改变现役模型调用或提示词。真正把调用切到 `{"action":…}` 必须与后续动作提示词重写同批上线，并用快照测试确认模型输入无内部形 id/形表、输出无 `shape/behavior`；在文案未改前继续走旧协议，不把旧输出直译成新动作冒充切换完成。
4. **互斥模式机落地**：`action_mode` 持久化、API/事件、coordinator（single-flight/epoch/取消）；删除 `HandleHubEvent` 的 gate 特例与双路并行，auto 排除所有用户聊天；修 source 映射；旧路径保留到回归通过后切换。
5. **清理**：删除旧 `BodyActionRequest` 的形表输入与 `BodyActionChoice` 的 `shape/behavior` 协议、`bodyGate` 在 auto 的用途、旧 `BodyVocabularyPrompt`/`<<body:...>>` 死路（若确认无调用）；保留 `HandleEmotionCue`、BodyRuntime 规则；更新测试与调试面板显示 `ActionOutcome`。

**测试清单**：解析（未知字段/未知 action/尾随垃圾/`none`）；可执行集合随 spirit×profile 变化；窗口含最近会话且不只是单条 event；模型输出无 form id 泄漏；Resolver 取第一可用候选、状态变化后不复用旧候选、无候选不降级；模式互斥（active 不收 Hub、auto 不收任何用户聊天）、auto 忙丢、active latest-wins 取消旧在途、切换后旧 epoch 结果不下发、取消/写盘失败不切模式、重启恢复；source/priority 映射到运行层（auto 忙拒绝、active 入队），debug 仍唯一抢占；行为短句 78/78 且只由实际 ShapeStart 产生；情绪 cue/2s 日志去重不受影响。现有需改写的测试：`body_model_test.go`、`body_machine_test.go`（`TestBodyDirectorActivePreemptsAutoToken`、`TestBodyDirectorAutoEventAndUserGate` 等）、`body_regression_test.go:TestActiveBeatsStaleAutoTimer`、`body-bridge-priority.test.ts`、`body-log.test.ts`；新增并发/模式/解析/契约测试。

## 6. 明确未决（需用户定，不猜产品效果）

1. **开关形态**：只允许 active↔auto 二选一，还是还要 `off`（都不调动作模型）？用户说“二者切换”，推荐先二选一；off 待定。
2. **默认值与迁移**：首次无 `body.json` 时默认 active 还是 auto（推荐 auto 保留后台反应，或首启要求选择）；升级旧实例如何定。
3. **开关作用范围**：是否也关掉情绪 band/delta 神切换、前端 autoSpirit 自动选神与空闲自动动作？本稿只关“动作模型调用及其动作命令”。
4. **触发归属**：模组/被交互等“特殊事件”算 active 还是 auto（旧设计说 active 含特殊事件，代码从未实现）；active 的 gate 是否保留词表、是否改成模型前判；gate 误命中（如“跳槽”命中“跳”）是否同批修。
5. **auto 是否永远不读用户聊天**：本稿推荐排除所有 `FuncChat+用户`（修复现漏）；若希望 auto 模式也响应普通聊天，需明确为产品选择并重新定义与 active 的边界。
6. **active 是否可打断正在播放的形**：当前运行层仅 debug 抢占、P0 只是队列排序；若要“用户明确要求立即打断”需另定运行层语义与拒绝/排队规则。
7. **model 输入保留哪些元数据**：性格/情绪/场景是否保留、场景是否中文标签；推荐仅保留场景（可空），性格→形/语气、情绪→形/语气。
8. **动作目录粒度与内容**：78 模板是否合并/拆分；具体语义 id、描述、候选映射由谁评审定稿；同一动作多候选的排序（推荐按目录序取第一可用；是否还要避免连续重复/冷却待定）。
9. **会话窗口预算与来源**：最近 N 行/字符预算/是否含 agent 可见系统事件与行为行；是否需要摘要或更早上下文（推荐仅最近会话，不引入摘要）。
10. **失败重试**：网络/解析失败是否允许一次重试（推荐 v1 不重试，避免重复动作与延迟）；失败是否只在调试面板可见。
11. **开关作用域**：per-agent（推荐，随身体/立绘）还是全局一个；UI 放设置页还是立绘/调试页。
12. **措辞表归属**：保留在前端 `action-log.ts`（推荐，单文件单 owner）还是抽共享包；无论哪种都不得在 Go 复制。

---
**本稿未做**：未改任何 `.go`/`.ts`/现役提示词；只读核对源码，未运行完整测试；所有产品取舍见 §6，提示词文案与具体目录内容不在本稿。
