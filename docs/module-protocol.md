# PBAB 协议（模组对外契约）

> 新模组开发采用“桥模型”（protocol 2）：见 `docs/module-bridge.md` 与 `pbab-python/README.md`。以下长文保留为现有运行时能力的详细参考。

PBAB 是“模组”的正式叫法（program for BAB），目录与代码 key 仍是 `mods`/`modules`。
这份文档只写**BAB与 PBAB 之间的契约**；页面怎么排版是实现细节。

## 1. 目录与清单

```
<数据根>/modules/<id>/
  module.json      # 清单（这份文档定义它）
  <entry>          # 可执行入口（由清单 entry 指定）
  config.json      # 配置（BAB写入；模组只读）
```

`module.json` 现有字段：`id`、`name`、`version`、`app`（要求的BAB版本，必须严格相等）、
`description`、`kind`、`entry`、`port`、`binding.mode`、`requires`、`bridge`。

## 2. 功能表（functions）

一个 PBAB 可以声明若干个“功能”，页面的二级菜单与后续的运行入口都按它生成：

```json
{
  "functions": [
    {"key": "send", "name": "发消息", "description": "在指定会话里发一条消息", "endpoint": "run"},
    {"key": "inbox", "name": "看收件箱", "endpoint": "detail"}
  ]
}
```

- `key`：功能标识，必填、在包内唯一；只允许BAB与模组共同约定的短名。
- `name`：展示名，必填。
- `description`：一句话说明；缺省时页面显示“模组没有写这一项的说明”。
- `endpoint`：固定动词之一，空 = 只展示、不可调用。四个动词：
  - `detail`：读详情（只读信息，不应产生副作用）；
  - `run`：跑一次（产生一次动作或一条事件）；
  - `append`：追加事件（把外部世界的事件写进信息统筹，不改模组状态）；
  - `execute`：执行指令（配置类、可带参数）。

校验在 `readManifest` 里做：缺 `key`/`name`、`key` 重复、`endpoint` 不在四词之内都会被拒绝。

## 3. 与信息统筹的对齐（命名）

- 事件的 `[项目]` = **PBAB 的 id**（模组注册时自带），不是智能体名、也不是场景名。
- 事件的 `[功能]` 由模组在写事件时给出（如 `chat`），与功能表的 `key` 同一套词表。
- 场景（用户的场景）只改**宿主自己的** `[项目]`；两者同处一个路径槽位，但归属不同，互不改名。

## 4. 当前实现状态

| 部分 | 状态 |
|---|---|
| 清单解析与校验 | 已实现（`module.go:readManifest`；含 author / registration / page / views / capabilities / aggregate） |
| 功能表随列表返回 | 已实现（`ModuleView.functions`，绑定已重生成） |
| 功能表 `functions` | 已实现（解析 + 校验；P1 起模组页第 2 栏按实例渲染，见 `docs/概念地图.md` §2.1.1） |
| 实例注册 / 审批 / 注销 / 三权限 | 已实现（`module_functions.go`：`functions.json` 落盘、`bindings.json` v2、面板四个方法 + 两个注册方法） |
| 注册入口（PBAB → BAB 的 HTTP 调用） | 已实现（P2）：BAB在 loopback 起回调网关，`POST /v1/functions/register`、`POST /v1/functions/unregister`、`GET /health`；token 首次生成后落盘复用（`<数据根>/module_token`，0600），走 `X-Bab-Token` 或 `Authorization: Bearer` |
| `detail/run/append/execute` 的 RPC 调用 | 已实现（P2）：BAB → 模组 `POST /v1/<verb>` + `GET /health`，5 秒超时、错误映射、`logs/module_rpc.log`；面板「测试调用」按 health→detail→run 跑一遍 |
| 事件上行（模组 → BAB → 内核 hub） | 已实现（P3）：`POST /v1/modules/event`（网关鉴权 + 实例/启用/「进入上下文」权限校验）→ 内核 `POST /v1/modules/event` 写 hub；拒绝写 `logs/module_rpc.log` 的 `event REJECT` 行 |
| 聚合与回复（P4） | 已实现（P4）：BAB按 `模组+实例` 聚合（`aggregate.windowMs`/`maxBatch`，急件 `importance>=3` 立刻 flush），调内核 `/v1/modules/reply` 拿一句回复并写 hub（`actor=智能体`、`references=本批 eventId`），再把回复回传模组 `run` |
| 动作注册建议（P5） | 已实现（P5）：`run` 响应里的 `register:[{kind,local,name}]` 由 BAB按清单 `registration` 落成实例（approval→待审批、auto→生效），幂等 |
| 回复内的动作调用（P5） | 已实现（P5 收尾）：内核回复的最后一行写 `<<call:动作名 {"参数":...}>>`，BAB解析后先调一次 `run`（payload `{instance,action,params}`、可回带 `register`），再把去掉标记的正文回传 `run`；参数 JSON 坏了整条不执行、正文照发；只在最后整行生效 |
| 端到端自动化（P5） | `module_e2e_test.go`：装包→绑定→待审批→批准→`context`→启用→网关事件（真 token）→聚合窗口→假内核回复→动作 run→注册建议→正文回传 |
| 运行指标（P6 硬化） | 已实现：`module_metrics.go` 计数聚合命中率/引用覆盖/拒绝率/平均回复与 RPC 延迟，`rejectByReason`/`memSkipByReason`/`emotionSkipByReason` 按原因拆；`metrics.json` 每天落盘一次，重启读回并标 `scope`（含历史/本次会话）；`ModuleMetrics`/`ModuleMetricsAll` 供模组页与全局日志页读取 |
| 审计视图（P6） | 已实现（P6）：`module_audit.go` 读 `logs/module_rpc.log` 尾部（默认 200 行、上限 500）并统计 ok/REJECT/失败；模组页「审计」卡 = 指标 6 格 + 本分钟限流额度 + 最近审计行，全局日志页多一张全模组总表 |
| 冷却与限流（P6 硬化） | 已实现：事件按「模组\|实例」每分钟 120 条、RPC 按模组每分钟 240 次（`module_limits.go`，固定分钟桶），超限 429/中文错误并记 `REJECT 限流`；审批被拒连续 3 次转「需在功能栏手动重置」，`ResetModuleFunction` 清零并回到待审批；`module_pressure_test.go` 与 `tools/p6-pressure.ps1` 覆盖 429/hub 不落行/health 200 |
| 权限消费（P7 B1） | 已实现：网关把实例 `memory/emotion` 权限随事件带给内核；记忆权限关→只进 hub 不写 `MemStore`，情绪权限关→不调 `NoteMessage`；内核回报 `memory/emotion` 布尔与原因，网关记 `memWrites/memSkips/emotionBumps/emotionSkips` 并按原因拆开 |
| 主动动作（P7 B2） | 已实现：回复链之外的 `run` 统一走 `Store.runAction`，按「模组\|实例\|动作」每分钟 60 次限流（`actionRates`，与 RPC 额度分开）；两条触发路径——回复正文里的 `<<act:名 {参数}>>`（思考中显式动作，剥掉后执行）与 `RunProactiveAction`（计划任务/面板）；指标 `actionCalls/actionFails` 按原因拆，失败只回一句话给调用方，不写 hub 正文。P3 起：模组页「动作」卡手动触发，`entity/config/action_schedule.json` 计划任务定时触发（30 秒一轮，失败也推进 lastRun） |
| 设置反馈（W3） | 已实现：`settings.schema.json` 字段校验（必填/类型/数字），错误按字段返回 `FieldErrors`（不写盘、报错不丢输入）；面板字段级红框 + `data-testid="settings-field-<key>"`；运行中且 `hotReload=false` 时显示 `ms-restart` 重启条，`RestartModule` 先停后启并通知管家 |
| 模组页与栏（W4） | 已实现：清单 `page` 声明栏与顺序（默认八栏、`hidden` 只占位不上页），`views` 支持 `html`（`ModuleViewHTML`，512KB/路径防越界）与 `iframe`（用运行端口）；安装即校验；运行时 `page.json` 加/减栏（≤20、`slot-N` 复用）；前端 `page_layout.ts` 纯函数 + 单栏挂载隔离 |
| 关系网与记事本（R1–R3） | 已实现：每智能体 `entity/relation/objects.json` 与 `entity/notes/diary-YYYY-MM-DD.jsonl`；当前关系网=对象级简要摘要（见 §4.16），页面与功能对象提示词同源；`[关系网：对象]` 走BAB内置工具（`FuncTool`，一次回灌）；面板只读；观察器是**智能体脑模型的关系摘要/日记分支**，后台攒批（4 条/10 分钟、每小时 ≤6 次）回写对象级 `relation/feel/events`（用户关系不写）与日记，模型解析 `small_model→主 model`、共用唯一用户 Key；失败整批丢弃并记 `relationDegraded`；**模组一律不可读写**（网关无 `/v1/relation`、`/v1/notes`） |
| 会话类功能（P7 B3） | 已实现（BAB侧聚合）：网关 accepted 的事件按 instance 记进 `convBook`，`ConversationList` 列表（按最近活动、标题取首条）、`ConversationOpen` 回最近 N 条并往模组审计补 `read` 行、`ConversationReply` 交回内核 `Chat`（照常写 hub/权限/指标）。内核没有独立会话存储，所以「会话」= 模组实例聚合视图，回复不绕过内核。模组页「会话」卡：列表 → 点开看最近 20 条 → 内联回复；回复成功后一来一回立刻写回会话视图；视图落盘 `modules/<id>/conversations.json`（P2，重启读回），主聊天拉历史往 `debug.log` 记 `audit chat-read` |
| 事件投递按类（P4-1） | 已实现：`module_dispatch.go` 按框架类算收件人——bound→绑定使用者；common→`member`（缺省唯一成员）；coexist→成员∩在场（风扇出，全空则「房间没有在场成员」）；unbound→403「非绑定类不写 hub，回执走 RPC 返回」。本机收件人走内核，离线成员只写 `agents/<slug>/entity/modules/inbox.jsonl` 引用；事件正文落 `modules/<id>/data/events.jsonl` 一份；回执带 `class/recipients/delivered/queued` |
| 事件去重（P4-1） | 已实现：请求带 `eventId` 时按 `module\|eventId` 10 分钟内只投一次，重试回 `{duplicate:true}`；缺省自增 id。内核失败按 502、成员非法/缺 member 按 400，并分别记 `rejectByReason` |
| 回执去向两态（P4-2） | 已实现：请求体 `replyTo ∈ {host,module}`，缺省 `module`（内核回复回传模组，`run` 带结果）；`host` 只留宿主场景、不回传模组，审计记 `reply host`；非法值 400 |
| 按成员分桶（P4-2） | 已实现：聚合键 = `(module, instance, member)`；`/v1/modules/reply` 与回传 `run` 的 payload 都带 `member`，模组能分辨「是谁回的」；收件取法：绑定=绑定使用者、共用=点名成员、共处=本机收件人 |
| 菜单入口（0.7.0） | 已实现：菜单按**模组**粒度，入口 = 「我的绑定」∪「选中里包含我」∪ 门使用（adopters 包含我）的模组；`AppService.VisibleFunctions(slug)` 仍保留（给需要实例级列表的调用方），但菜单栏不再用它；框架包/非绑定类只进已安装列表；PBAB 列表一模块一卡（UI-2），模组页配置卡补 `mod-section`（UI-1） |
| 四类绑定落地（P5 对齐） | 已实现：`framework.type` 是唯一权威（bound / shared-common / shared-coexist / unbound，缺 framework 的旧包按 bound）。`BindModule`/`UnbindModule` 只允许绑定类；共享类在 PBAB 页点「选中」弹 Popover 勾智能体（`SetModuleMembers`，空选中合法），模组页成员只读。安装不再问绑定：绑定类装完游离（`agent=""`），共享类装完无成员。取消选中只清成员、保留 `permissions` 记录不生效。模组页信息卡显示「类」，功能行带 `kind:local`、注销按钮常驻，作者 `page` 只写部分栏位时按默认补齐不吞栏 |
| 门注册表与占位（G0） | 已实现：9 扇门（tts/stt/llm.chat/memory.recall/memory.write/prompt.layer/view.avatar/storage/tools.web）登记为 single/multi + system/placeholder；`tools.web` 是占位门——能占、能路由，但没有系统实现。使用者写 `gates.json` |
| 门调用（G1） | 已实现：`POST /v1/gates/<name>`（`{agent,verb,args}`，内部 token）；`CallGate` 按路由表走 module（转发 `X-Bab-Module`+token）或 system；`missing` 报「门未开放」，使用者在跑但门进程掉了回落 system 并标 `owner-down`；系统实现目前只有 `tts → synthesize`；每次调用记 `debug.log` 一行 |
| 门占用（G2） | 已实现：启用/启动占门、停用/卸载释放、启动失败回滚；清单 `gates` 必须非绑定类、门已声明、不重复；`tools.web` 等占位门占用不校验版本、调用时没有系统实现则回落 `missing` |
| 门界面（0.7.0） | 已实现：PBAB 行只保留「换选」「卸载」，状态 badge 显示「已选 N 个 / 未选使用者」；换选弹 Popover 勾选使用者（`SetGateAdopters`）；门详情在门模组自己的模组页第一栏，启用/停用在模组页。 |
| 门自调用（P1-2） | 已实现：`CallGateFrom(caller, name, args)` 从 `X-Bab-Module` 取调用方；门模组调自己声明的门直接 400「不能调用自己声明的门」（否则会被转发回自己递归），审计 `route=rejected reason=self-call` |
| 依赖下载（W1） | 已实现：清单 `deps`（`{source,urls,sha256,size,target,license}`）只做下载+校验+解包，不执行安装脚本；缓存 `data/module_cache/<sha256>/payload`，可离线手放；zip/tar.gz 去单一顶层目录、拒越界与外部符号链接；安装失败不留 `modules/<id>`；`CheckModuleSource` 预检返回 `deps[]`（cached/download）；安装后写 `modules/<id>/deps.json` |
| 状态文件 BOM 容错（P0-1） | 已实现：`action_schedule.json`/`gates.json`/`metrics.json`/`conversations.json`/`module.json`/`module_running`/`module_functions.json`/`module_presence.json` 读入统一过 `trimBOM`；手改文件带 UTF-8 BOM 不再刷屏报错 |
| 成员与回合（W3-P1） | 已实现：`GET /v1/modules/members?instance=` 返回BAB成员表（`slug/name/owner`）+ 当前回合；`POST /v1/modules/turn` 开始/结束回合并写 hub 回合行；`POST /v1/modules/respond` 要求 `to/ref/text` 齐全，缺 ref 400，成功由 BAB写 hub；三者都要「主动动作」权限（`permissions[instance].actions`），绑定模组只有绑定使用者能代发；限流「模组」60/分 |
| 投递面（W3-P2） | 已实现：`POST /v1/modules/deliver` 投给成员（`to` 必须是成员、`ref/text` 必填），只落 `inbox.json`（每人 200 条封顶、不写 hub），目标不在内核时带 `preamble`；`GET /v1/modules/inbox`（`mark=1` 标记已读并清线索），读要上下文权限、投要动作权限，限流「模组」60/分 |
| 绑定三态 / 配置 / 日志 | 见 `module-binding.md`、`module-settings.md`、`module-log.md` |

权限存储：`bindings.json` 的 `permissions[instanceID] = {context,memory,emotion}`；注销实例时权限一并删除。启用开关与“停用即停进程”也记在这份绑定态里。

### 4.1 传输约定（P2）

- **端口**：清单写了 `port` 就用清单；没写由 BAB分配空闲端口，通过 `BAB_MODULE_PORT` 告知。端口与 token 一起写进 `module_running/<id>.json`（`port` 字段）和 `<数据根>/module_token`；BAB重启时模组若还在跑，就从这两处接回来（`adoptRunningPort`），不会因为“端口只在内存”而报 token 不匹配 / 没声明 port。
- **环境变量**：`BAB_MODULE_PORT`、`BAB_MODULE_TOKEN`、`BAB_LAUNCHER_URL`、`BAB_MODULE_ID`、`BAB_MODULE_DATA`（原有的 `BAB_DATA_ROOT`/`BAB_AGENT_ROOT`/`BAB_ENTITY` 保留）。
- **PBAB → BAB**：`POST {BAB_LAUNCHER_URL}/v1/functions/register`（body `{kind,local,name}`，头 `X-Bab-Module: <id>`）；`unregister`（body `{id,reason}`）。token 不对 → 401，BAB不回显 token。
- **BAB → PBAB**：`GET /health`，`POST /v1/detail|run|append|execute`，body 为 JSON 对象，响应也必须是 JSON 对象；401 提示“token 不匹配”、404 提示“没实现该动词”、5 秒超时提示“没响应”。
- **验收**：模组页「测试调用」对 `examples/pbab-http` 得到 health/detail/run 三行 ok；停掉模组后同按钮给出“没声明 port / 没有正在运行的端口”。BAB退出时模组还在跑（独占/服务）→ 重开BAB，模组页仍显示「运行中」，测试调用 health 仍 ok（端口与 token 从记录里接回）。

### 4.2 事件上行（P3）

- **PBAB → BAB**：`POST {BAB_LAUNCHER_URL}/v1/modules/event`，头同注册（`X-Bab-Token` + `X-Bab-Module`），body：
  `{instance, text, intent?, actor?("user"|"agent"|"guest"), references?[], visibility?("agent"|"debug"), importance?, summary?}`
- **网关校验顺序**：模块存在 → 已绑定 → 已启用 → 实例存在 → 实例 `active` → `permissions[instance].context`；失败 403，`text` 空 400，内核不可达/拒收 502。
- **BAB → 内核**：`POST {KernelURL}/v1/modules/event`，字段 `project=模组名`、`function=实例 kind`、`actor` 归一成 `用户/智能体/第三方`、`source="pbab:<id>"`、`knowledge=observed`；内核写 `entity/state/message_hub.jsonl`，失败 `{ok:false}`。
- **actor 归一**：`user→用户`、`agent→智能体`、`guest→第三方`；`hint` 仍然只是 `intent`，不是 actor。
- **可见性**：只允许 `agent`/`debug`，其余按 400 拒。
- **权限消费**：`context` 在网关消费；`memory`/`emotion` 自 P7 B1 起由网关随事件带给内核并真正生效（记忆写入、情绪判定），见 §4.5。
- **验收**：`pbab-http-demo` 启用后推 3 条（用户/智能体/第三方+hint），hub 得到 3 行，`project="HTTP 参考实现"`、`function="msg"`、`source="pbab:pbab-http-demo"`；关掉「进入上下文」后同样推送被拒，`logs/module_rpc.log` 出现 `REJECT … 实例没开「进入上下文」权限` 且 hub 不增行。

### 4.3 聚合与回复（P4）

- **触发**：只有 `actor=用户/第三方` 且 `intent≠hint` 的事件进聚合；`actor=智能体`（模组转述智能体自己的话）与 `hint` 只落 hub，不引发回复，避免自说自话。
- **窗口**：按 `模组 + 实例` 分组；`aggregate.windowMs`（默认 5000ms）内静默即 flush，`aggregate.maxBatch`（默认 20）即凑批 flush，`importance >= 3` 即急件 flush。
- **回话**：BAB `POST {KernelURL}/v1/modules/reply`，带 `project/function/instance/description/prompt/events[]`；内核把 `description`、`agentPrompt`、本批事件拼进系统提示，复用最近的聊天上下文调一次模型，写下一行 hub（`actor=智能体`、`intent=reply`、`references=本批 eventId`、`source="pbab:<id>"`），返回 `{ok,reply,id}`。
- **回传**：BAB把 `{instance,reply,references}` 交给模组 `run`；失败只记 `回传模组失败`，不撤 hub 里已写下的回复。
- **日志**：`OK reply <instance> id=<hubId> refs=<n>`、`REJECT 回复失败：…`、`REJECT 回传模组失败：…`。
- **验收**：同一实例两条事件在 5 秒内到达，只产生一条回复且 `references` 含两条 eventId；单测 `module_aggregate_test.go`（窗口内 2 条 → 1 次内核调用、1 次 run 回传；agent/hint 不入窗）。

### 4.4 观测与治理（P6）

- **指标口径**（P6 硬化后）：聚合命中率 = 回复引用到的 eventId 总数 / 进入聚合窗口的事件数；引用覆盖（前端展示名，内部仍叫 `refCompleteRate`）= `references` 数 ≥ 本批事件数的回复 / 成功回复数；拒绝率 = 被拒的 `module_event` / 收到的 `module_event`（分母含被拒）；平均回复 = 批内第一条事件入窗 → 回复写进 hub；平均 RPC = BAB → 模组调用耗时。对外只承诺这四个比率 + 本分钟额度，不构成 SLA 或配额。
- **指标落盘**：每个模组的累计计数与最后活动/最后错误写 `modules/<id>/metrics.json`，每天最多落一次（`module_metrics_persist.go`）；重启读回后视图带 `scope` 字段（`含历史（自 YYYY-MM-DD）` / `本次会话`），前端在指标卡右上角展示，避免把历史数当本次成绩。
- **按原因拆分**：`rejectByReason`、`memSkipByReason`、`emotionSkipByReason` 三个 map 直接进指标视图，P7 验收按原因对数。
- **审计行**：`module_rpc.log` 记录 `health/detail/run/append/execute` 的 ok/失败/HTTP、事件接收与拒绝、回复成功与失败、限流；文件超过 2 MB 轮转到 `.1`（同 `module.log`）；不写正文，只写字段与耗时。
- **限流**：事件按「模组|实例」每分钟 120 条（`eventLimitPerMin`），在 gate 通过后、转发内核前计数；RPC 按模组每分钟 240 次（`rpcLimitPerMin`），`health` 不占额度。超限只拒绝，不写 hub。固定分钟桶（跨分钟即换桶，不滑动）。
- **审批三振**：拒绝记 `rejectCount` 与 `retryAfter`（now+10 分钟）；批准或手动重置清零；`rejectCount≥3` 时自动重试被拒（「已被连续拒绝 3 次，需要在功能栏手动重置」）。
- **拒绝计数唯一性**：一次 `module_event` 无论走到哪条拒绝分支，都只 `rejected++` 一次并只归一个原因；`module_reject_once_test.go` 用表驱动锁定 8 条分支。
- **导出**：`AppService.ExportMetrics(dir, format)` 只认 `csv` / `json`。CSV 首行是口径注释（scope 列说明「本次会话 / 含历史」，比率不构成 SLA），第二行是固定表头，一行一模块；JSON 带 `exportedAt`、`note`、`rows`，字段与 `ModuleMetricsView` 一致。默认落在 `<数据根>/exports/metrics-<时间戳>.<fmt>`；指标里有计数但已卸载的模组也会导出，避免「导出后对不上」。
- **日文件与历史**：每天第一次折叠把当天增量写 `modules/<id>/metrics-YYYY-MM-DD.json`，只保留最近 14 天（写入时顺带清理）；`MetricsHistory(id, days)` 返回最近 1–30 天的日视图，按日期倒序、缺日直接跳过；前端审计卡据此画「近 7 天」表。
- **阈值提示**：`MetricsAlerts()` 当前只看三类——拒绝率 ≥50% 且样本 ≥20、引用覆盖 <50% 且成功回复 ≥20、RPC 失败率 ≥50% 且调用 ≥20；同一模组同一类 10 分钟内只报一次（内存冷却表），只弹提示、不阻断任何请求。这是本机诊断，不承诺 SLA。
- **压测**：`module_pressure_test.go` 用 httptest 网关 + 真内核打 200 条/8 并发，断言 429、hub 不落行、`/health` 全程 200；真机等价脚本 `tools/p6-pressure.ps1`。

### 4.5 权限消费（P7 B1）

- **流转**：网关 `handleModuleEvent` 用 `Store.instancePermissions(moduleID, inst.ID)` 读 `bindings.json`，把 `memory/emotion` 两个布尔随 `kernelEventPayload` 带给内核；内核不读BAB存储。
- **记忆**：`memory=false` 时内核给事件写 `Memory: skip`，`recordRef` 只在「明确不是 skip」且 `MemoryWorthy` 时才落 `MemStore`；事件本身照常进 hub（可见，只是不进记忆）。
- **情绪**：`emotion=false` 时不调 `EmotionEngine.NoteMessage`；`emotion=true` 时按 `actor==用户` 传入 `isOwner`，与聊天路径一致。
- **回报**：内核响应 `{"ok":true,"id":"…","memory":bool,"memoryReason":"权限未开/不值得记","emotion":bool,"emotionReason":"权限未开/情绪引擎不可用"}`；网关据此记 `memWrite`/`memSkip(reason)`、`emotionBump`/`emotionSkip(reason)`。
- **指标**：`memWrites/memSkips/memSkipByReason`、`emotionBumps/emotionSkips/emotionSkipByReason` 进 `ModuleMetrics`，模组页审计卡新增「记忆」「情绪」两格与三行原因拆解（拒绝/记忆跳过/情绪跳过）。
- **验收**：`module_permission_test.go`——权限关：hub +1、记忆不含、情绪值不变、`memWrites=0` 且 `memSkipByReason["权限未开"]=1`；权限开：记忆含、情绪值变化、`memWrites=1`、`emotionBumps=1`。

### 4.6 主动动作与会话（P7 B2/B3）

- **主动 run 的唯一出口**：`Store.runAction(moduleID, instance, action, source, params)`；`source` 取 `reply`/`thinking`/`proactive`，审计行写成 `action <名> (<source>)`。
- **限流**：键是 `模组|实例|动作`（`actionRateKey`），每分钟 60 次；与 RPC 额度（240/分）分开，一个动作打满不连累同实例的其他动作，也不占 RPC 额度之外的账。
- **两条触发**：① 回复正文里写 `<<act:动作名 {"参数":...}>>`，`extractActTokens` 把所有 token 剥掉后逐个执行（JSON 坏了只丢参数、正文照发）；② `AppService.RunProactiveAction(id, instance, action, params)`，给计划任务/面板直接调。
- **失败话术**：`actionFailLine` 只回一句「动作「X」没成功：<短原因>。」；原因分「限流/模组没运行/模组没响应/模组返回错误/token 不匹配/调用失败」，同时进 `actionFailReason` 与 `lastError`。失败不写 hub 正文（`ChatReply`/`ProactiveActionResult.Message` 回给调用方）。
- **指标**：`actionCalls/actionFails/actionFailReason`、本分钟 `actionThisMinute/actionLimit`（按前缀汇总已用额度），随 `metrics.json` 一起落盘。
- **会话视图**：`noteConversation` 在网关 accepted 后按 instance 记账（标题取首条、最多 30 条），`ConversationList` 按最近活动排序，`ConversationOpen(instance,limit)` 回最近 N 条并写 `read <instance>` 审计行，`ConversationReply(instance,text)` 调用内核 `Chat`（不直接写 hub），成功后再把这句与内核回复 `noteConversation` 回视图，面板上立刻能看到一来一回。
- **持久化（P2）**：视图写在 `modules/<id>/conversations.json`（每次 30 条封顶，`version: 1`）；记事件只标脏，2 秒定时冲刷，打开会话/回复成功时同步冲一次。新进程第一次 `ConversationList`/`ConversationOpen` 扫 `modules/*/conversations.json` 读回，所以重启后会话列表还在。
- **读也留痕（P2）**：模组会话的 `read` 行仍落 `module_rpc.log`；主聊天面板拉历史（`ChatHistory`）往 `debug.log` 写 `audit chat-read slug=<slug> turns=<n>`，日志页可见。
- **面板**：模组页「会话」卡（`frontend/src/panel/module/conversations.ts`）只列本模组的实例；点开走 `ConversationOpen`、回复走 `ConversationReply`，错误原样显示在卡片里。
- **主动动作卡（P3）**：模组页「动作」卡（`frontend/src/panel/module/actions.ts`）是手动入口——选一个已批准实例、填动作名与 JSON 参数，走 `RunProactiveAction`；成功显示模组响应，失败显示一句原因，与 `<<act:…>>` 同一出口（限流、指标、审计完全一致）。
- **计划任务入口（P3）**：智能体目录 `entity/config/action_schedule.json` 列任务（`module/instance/action/params/everySec/enabled`，`lastRun` 由程序回写）；后台 `actionScheduleLoop` 每 30 秒看一次，到期就走 `RunProactiveAction`，`source` 记 `proactive`。文件不存在/停用 = 什么都不做；失败也写 `lastRun`，坏任务不会每 30 秒重打。改文件后无需重启，下一轮自动生效。
- **验收**：`module_proactive_test.go`（解析/限流/指标/话术/跨分钟）、`module_conversation_test.go`（列表排序、行数上限、open 限额与 read 审计、回复成功后一来一回入视图、无内核时 reply 报错）、`module_conversation_persist_test.go`（重启后读回、盘上 30 条封顶、坏文件不 panic）与 `action_schedule_test.go`（到点跑、没到点不跑、停用不算、失败也推进 `lastRun`）。

### 4.7 四类绑定与「选中」（P5 对齐）

> **当前口径（0.7.0，以 §4.14 与 `docs/术语表.md` 为准）**：本段/§4.8 是早期设计记录；其中“启用=接入体系、PBAB 行内启停、门模组没有模组页、全员默认、占位门只读、只有 single+system 看 adopters、广播/多播全员”等旧说法已作废。
> 现在：绑定/选中只决定**使用者**，决定菜单入口与门路由；模组页「启用/停用」会同时开启并拉起/停止进程；PBAB 只装卸与绑选；所有门类型都按选中的使用者路由；门模组有自己的模组页。

| 模组（`framework.type`） | 装完 | PBAB 行按钮 | 模组页成员 | 菜单入口 |
|---|---|---|---|---|
| 绑定模组（`bound`，含缺 framework 旧包） | 游离（`agent=""`） | 绑定 / 解绑 | 绑定使用者只读 | 我的绑定里有它 |
| 共用模组（`shared-common`） | 无成员 | 选中 / 换选（Popover 勾智能体） | 只读 chips | 选中里包含我 |
| 共处模组（`shared-coexist`） | 无成员 | 选中 / 换选（Popover 勾智能体） | 只读 chips + 在场 | 选中里包含我 |
| 门模组（`unbound`，别名 `gate`） | 不绑 | 换选（选“哪些智能体用我的门”，成员各自仍可被其他门模组换选） | 无模组页 | 只进已安装列表 |

- **行不跳页**：PBAB 行本身不再进模组页（误触多）；模组页只从中菜单栏进。门模组有自己的模组页（信息/配置/日志），PBAB 行只保留「换选」「卸载」；门详情在模组页第一栏，PBAB 下方保留只读门总览。
- **命名**：界面统一叫「绑定模组／共用模组／共处模组／门模组」；清单里的 `framework.type` 仍是 `bound / shared-common / shared-coexist / unbound`（`gate` 作为 `unbound` 的别名接受，读出来仍归一为 unbound）。
- **安装不问绑定**：`normalizeInstallBinding` 对绑定模组允许空 agent、对共享模组允许空 members；绑定/选中都在 PBAB 页之后做。装完默认未启用。
- **选中**：`SetModuleMembers(id, slugs)`；只校验智能体存在，空列表合法（= 取消选中）。取消选中清 `members`，`permissions` 里该成员的记录保留但不再生效，重新选回时沿用。
- **类权威**：`BindModule`/`UnbindModule` 对非绑定类直接报错（文案指向「选中」）；`StartModule` 按类校验绑定/选中/门使用者条件；启用/停用只在模组页，选中/绑定不要求启用。
- **模组页**：信息卡显示「类」（绑定/共用/共处/非绑定）；功能行左列带 `kind:local`，右侧常驻「注销这个实例」；作者 `page` 只写部分栏位时按 functions/config/log 顺序补齐，不吞栏。
- **测试**：`module_select_test.go`（绑定类可绑/解绑，共享类拒绝 Bind/Unbind、选中与清空）、`module_test.go`（旧包按绑定类、共享类走选中）、`module_install_binding_test.go`（装完游离/无成员合法）。

### 4.8 门（G0 注册表 / G1 调用 / G2 占用与换选）

- **声明**：清单可写 `"gates": [{"name":"tts","version":1}]`。带门的模组必须是**非绑定类**（`unbound`/`gate`），否则安装拒绝；门名必须在注册表里，重复声明拒绝。
- **注册表**：`gate_registry.go` 内置九扇门，`gate_store.go` 的 `gates.json` 只存使用者（`{"version":1,"gates":{"tts":{"adopters":[slug]}}}`），删除智能体时自动剪枝。所有门类型（single/placeholder/multi）都按选中的使用者路由：选中且占有人在跑走门模组，未选中走默认槽位；multi 仍是单人独占。
- **路由**（`gate_route.go`，七行表）：multi 有占 → `module`；single+placeholder 无占 → `missing`；single+system 采用且占有者在跑 → `module`；采用但占有者掉了 → `system`+`owner-down`；未采用 → `system`；`module` 路由没有占有者 → `system`。
- **调用**：`CallGate(name, {agent,verb,args})`，按上面的路由走；`module` 路由 POST 到模组的 `/v1/gates/<name>`（带 `X-Bab-Module` 与 token），`system` 路由当前只落了 `tts`（`synthesize`，带缓存），其余 `Implemented=false` 报「还没有系统实现」。限流 `gate|名` 240/分钟；每次调用写 `debug.log`：`gate 名 agent=… route=system|module|missing module=… reason=…`。
- **占用**：启用/启动时占门（失败回滚），停用/卸载释放；`OccupyGate` 是幂等的，冲突报「已被 X 占用」。占位门（`tools.web`）可以占、可以路由，但没有系统实现。门模组有自己的模组页；「启用/停用」在模组页：启用会占门并拉起进程（起不来记 `debug.log`，不回滚启用），停用先停进程再释放门。PBAB 行只做「换选」「卸载」。
- **换选**：PBAB 门行点「换选」→ `ListAgents` + `ModuleGates` 弹窗 → `SetGateAdopters(name, slugs)`；保存后 badge 立刻变「已选 N 个」。没勾的智能体走默认槽位（系统门）。占位门同样可以换选；未选中者走 missing（没有系统实现）。
- **自调用**：门模组调自己声明的门会被拒（400「不能调用自己声明的门」），避免转发回自己递归；审计记 `reason=self-call`。
- **门模组回连**：启动时由 BAB注入 `BAB_LAUNCHER_URL`（模块网关地址），门模组用它 `POST {BAB_LAUNCHER_URL}/v1/gates/<name>` 即可调别人的门；`gate-tts-demo` 启动时做一次自检（调自己声明的门应得 400），日志落 `gateway self-check ok: launcher=… self-call rejected(400)`。单测 `TestModuleStartInjectsLauncherURL` 验证该环境变量确实注入。
- **测试**：`gate_route_test.go`（路由七行表）、`gate_book_test.go`（占用冲突/幂等/版本规则）、`gate_store_test.go`（持久化、排序去重、多播与占位门拒绝换选、删智能体剪枝）、`gate_system_test.go`（未实现报错、tts 路径）、`gate_wiring_test.go`（门模组安装/启用占门/停用释放/未知门拒绝/绑定类拒绝/门视图使用者）、`gate_selfcall_test.go`（自己声明的门拒绝、别的模块不被误伤）。

### 4.9 安装期依赖（W1）

- **声明**：`"deps": [{"source":"voice","urls":["https://…/voice.zip"],"sha256":"<64hex>","size":123456,"target":"voice","license":"MIT"}]`。`source` 必填且只允许 `[A-Za-z0-9._-]`，重复拒绝；`urls` 只收 `https`（开发期允许 `http://127.0.0.1|localhost`），拒绝 userinfo；`sha256` 必须是 64 位小写十六进制；`target` 是相对模组目录的落点（缺省取 url 末段文件名），禁止绝对路径、盘符与 `..`；`size>0` 时严格校验。
- **下载**：`FetchDep` 按 `urls` 顺序尝试，落 `data/module_cache/<sha256>/payload`；已存在则校验大小与 sha 后直接复用（离线兜底 = 手动把文件按此路径放好）。失败错误里带缓存目录，UI 直接把这句话 toast 出来。
- **解包**：zip（按魔数 `PK\x03\x04` 识别）与 tar.gz 解到目标旁的临时目录，**去掉单一顶层目录**后整体移动；归档内路径拒绝绝对/盘符/`..`/NUL，符号链接只允许指向归档内，单文件与总量上限 2 GiB；普通文件直接复制。
- **安装接线**：`InstallModuleWith` 在 `checkModuleDir`、门声明、绑定规整之后、写入 `modules/` 之前调用 `applyDeps`；失败即返回，`modules/<id>` 不会出现半装目录。成功后在模组目录写 `deps.json`（只读清单 + 实际 payload 路径）。
- **预检**：`CheckModuleSource` 额外返回 `ModuleCheck.Deps`（`cached`/`download` 与字节数），安装对话框逐行展示；声明非法在预检阶段就是 `deps` issue，安装按钮禁用。
- **不做**：不执行 `installer`（只存在清单字段里）、不做版本回滚/卸载清理缓存（缓存按 sha 天然复用）。

### 4.10 成员、回合与投递（W3-P1/P2）

- **成员 = BAB 里的智能体**：模组不自己编「谁在群里」，成员表由 BAB给。`GET /v1/modules/members?instance=<id>` 返回 `{ok, members:[{slug,name,owner}], inTurn}`；要求该实例开了「进入上下文」权限（看不到成员的实例也读不到成员表）。
- **回合**：`POST /v1/modules/turn`，体 `{instance, agent, turn:"start"|"end"}`。状态按「模组|实例」记，`start` 标记 `inTurn`、`end` 清掉；开始/结束各往 hub 写一行「第 N 回合 · 开始/结束」，成员协作历史里能看到回合边界。
- **发言**：`POST /v1/modules/respond`，体 `{instance, agent, to, ref, text}`。`to`/`ref`/`text` 都是必填——没有引用号的发言不算「有回应」，直接 400；成功由 BAB写 hub（成员拿不到内核地址，也不自己写正文），返回内核回执 id。
- **动作权限**：上述 `turn`/`respond` 需要实例的「主动动作」权限（`bindings.json` 里 `permissions[instance].actions`，面板功能栏第四个开关，默认关）。没开返回 403「动作权限未开启」。这一条只约束成员入口，`<<act:…>>` 仍按 4.6 的老路径走（P2 再统一）。
- **绑定使用者**：绑定模组的 `bindings.agent` 是绑定使用者，只有绑定使用者能 `turn`/`respond`；其他人返回 403「不是绑定使用者，不能替它发言」。没有绑定使用者（共享模组）时不做这条限制。
- **限流**：成员入口按「模组」60 次/分钟（`actionRates`），与动作 60/分、RPC 240/分互不挤占。
- **收件箱线索**：每次成功发言记一句该 agent 的「上次内容」，P2 投递时如果对方不在内核里，用这句做回补首句（没读之前不覆盖）。
- **投递（P2）**：`POST /v1/modules/deliver` 体 `{instance,agent,to,ref,text}`——`to` 必须是 BAB 里的成员，`ref`/`text` 必填；投递只写目标成员的收件箱（`inbox.json`，按 agent 存，每人最多 200 条），**不写 hub**（hub 只记在场发言）。目标不在当前内核时带 `preamble`（那句「上次内容」）。`GET /v1/modules/inbox?instance=&agent=&mark=1` 读收件箱，`mark=1` 标记已读并清掉回补线索；读要「进入上下文」权限，投要「主动动作」权限，两者都按「模组」60 次/分限流。
- **验收**：`module_members_test.go`——成员表含绑定使用者标记、关上下文权限 403、turn 写回合行、respond 缺 ref 400/补齐后写 hub、关动作权限 403、非绑定使用者 403。

### 4.11 模组页与栏（W4）

- **栏位清单**：`page: [{slot, key?, hidden?}]`。`slot` 取 `binding`（信息卡）/`functions`/`config`/`log`/`conversations`/`actions`/`audit`/`rpc`/`view`（配 `key`）/`view-<key>`。不写 `page` 就按默认顺序 `binding, functions, config, log, conversations, actions, audit, rpc` 补全；声明顺序优先、去重、`identity` 丢弃。
- **`hidden`**：声明了但不上页——占位不渲染，也不会被默认顺序补回来（`resolvedPageSlots` 保证）。
- **视图栏**：`views: [{key,title,kind?}]`，`kind = html | iframe`（默认 html）。`html` 读 `views/<key>.html`（`ModuleViewHTML`：key 正则、必须声明、路径前缀校验、≤512KB）；`iframe` 用 `http://127.0.0.1:<port>/`，没跑起来时显示说明而不是空框。
- **校验**：安装即校验（`validateModulePage` → `BridgeIssue` 进 `checkModuleDir`）：>20 栏、空 slot、`identity`、未知栏、重复栏、`view` 缺 key/未知 key/重复视图、非 view 带 key 全部拒。
- **运行时加栏**：`page.json`（`{version,slots:[{id,title}]}`，原子写）。`ModulePageSlots/AddModulePageSlot/RemoveModulePageSlot`：标题非空 ≤40 字、最多 20 栏、`slot-N` 取最小空闲可复用；删中间栏不影响其它 id。加出来的栏在页面底部按创建顺序排列，显示「这一栏还没有内容」并可移除。
- **前端**：`page_layout.ts` 是纯函数（`resolvedPageSlots`/`buildModulePageHtml(m, runtime, viewHtml?)` → `{identity, sections}`），vitest 覆盖默认顺序、声明保序、hidden、html 注入、iframe 端口、占位栏、缺失视图提示；`page.ts` 只负责取数据、注入视图 HTML、按 id 挂各栏（单栏挂载失败只坏自己那栏），页面级按钮先绑后挂。
- **验收**：`module_page_test.go`、`module_views_test.go`、`module_page_slots_test.go`；`frontend/test/panel-page-layout.test.ts` 6 个用例。

### 4.12 设置反馈（W3）

- **校验**：`settings.schema.json` 的字段在保存时按 `validateSettings` 校验（`required`、`string/number/boolean`、数字可解析、未知字段丢弃）。失败返回 `ModuleSettingsView{FieldErrors: {字段: 原因}}`（不是 error），因此前端能就地标红而不清空输入。
- **不丢输入**：面板 `settings.ts` 在失败时用刚才提交的 payload 覆盖 `values` 重新渲染，只给错误字段加 `.ms-invalid`/`.ms-err`，并滚动到第一个错误；成功才 `reload()`。
- **重启提示**：`ModuleSettingsView` 带 `running` 与 `restartRequired`（`running && !hotReload`）。前端渲染 `data-testid="ms-restart"` 条与「重启 PBAB」按钮，按钮调 `RestartModule`（先 `StopModule` 再 `StartModule`，成功后 `NotifyNanny`）。
- **清单**：`module.json` 可声明 `"hotReload": true` 表示改配置无需重启。
- **前端 testid**：`settings-field-<key>`、`ms-restart`；保存按钮沿用 `#mod-save-config`。

### 4.13 关系网与记事本（R1–R3）

> 2026-12-26 纠偏（见 4.16 与本轮方案）：关系网只记录非用户的功能对象；用户不是关系网对象，普通对话/模块回复不再从关系卡拉 `user:owner`；本地用户关系观察器不再写用户关系卡（日记保留）。本节中“本地用户关系常驻/user:owner 对象层”的旧描述不再生效，`facts` 不再作为事件或功能对象提示词内容。

- **红线**：两者都是智能体的本机记忆，**模组一律不得读写**；模组只能发事件，由 BAB 的观察器吸收。网关不注册 `/v1/relation`、`/v1/notes`。
- **关系卡**：`agents/<slug>/entity/relation/objects.json`，每智能体一份。字段 `id/display/kind/origin[]/relation/feel/facts[]/lastSeenAt/updatedAt/locked/revision`；`id` 稳定（`agent:`/`user:`/`third:`/`group:`），facts 按 `(k,source)` 去重、≤12 条，`locked` 卡只追加 facts、`relation` 不被覆盖。
- **日记**：`agents/<slug>/entity/notes/diary-YYYY-MM-DD.jsonl`，一条 `{id,at,title?,text,importance,refs,objects,source,model}`；只收 `importance>=3`、单条 ≤200 字、每天 ≤20 条；**不注入任何提示词**，只给人看；用户只读（可标星/删单条）。
- **注入**：仅「当前回复对象」一层（≤300 字、1 个对象），回合结束即断；聊天回合以 `user:owner` 为对象、`display` 取 `userNickname`，没有卡就整层丢弃（`relation_view.go` + `BuildPromptWithObject`，层 id `object`，标题「我和这个对象」）。主动查询走BAB内置工具 `[关系网]`，查不到回「似乎没有这个对象的印象。」
- **导出**：随智能体存档走（`entity/` 整目录），模组卸载不带走。
- **内置工具**：`vocab.FuncTool`（「工具」）只作提示、不写记忆；模型在回复里写 `[关系网：<对象>]` 时，`relation_tool.go` 提取查询，命中把结果作为一条 user 消息回灌**一次**（不递归），未命中回「似乎没有这个对象的印象。」；事件 `intent=hint`、`event=function:工具`。
- **面板**：`记忆` 页（`memory.ts`）只读展示关系网列表与记事本按天；数据来自 `AppService.RelationCards/DiaryDays/DiaryEntries`，没有任何模组入口。
- **观察器（R3，智能体脑模型分支）**：回合结束把「对方的话 + 我的回复」攒进 `relation_observer.go`；满 4 条或首条起 10 分钟调用一次（每小时 ≤6 次），发生在**智能体脑模型**下（`small_model` 优先，空则主 `model`，共用用户唯一 Key/Base URL；不是独立第五种模型/Key）；模组对象分支只输出 `cards[relation/feel/events]`，对象级覆盖更新（本地用户关系不写卡，日记保留）；坏 JSON 整批丢弃、原因记 `relationDegraded`。观察器永远不阻塞回复（后台 goroutine + 30s 超时）。

## 5. 测试

`module_settings_test.go` / `module_settings_fields_test.go`（W3）：字段类型与必填校验表驱动；保存失败返回 `FieldErrors` 且不落盘；`running` 与 `hotReload` 决定 `restartRequired`。

`module_functions_test.go`：归一化（trim、endpoint 小写）、缺 name/重复 key/坏动词拒绝、旧包无 functions 照常读；以及实例注册→待审批→批准/拒绝（含拒绝冷却与 removed 恢复原 id）、三权限持久化与注销失效、`bindings.json` v1→v2 迁移、清单新字段（能力/registration/page/view 引用）校验，以及 P6 三振（连续被拒 3 次转手动重置、重置回待审批并清零）。

`module_metrics_test.go`：事件/拒绝/入窗/批次/回复计数、比率与延迟、重启清零式隔离（新 Store 新计数）、回复失败只记失败不进命中率。

`module_metrics_persist_test.go`：重启后从 `metrics.json` 读回历史、跨天落盘把本次折进历史、乱翻 LastRoll 不重复折、以及「读盘一次、每天写一次」的副作用断言。

`module_reject_once_test.go`：表驱动 8 条拒绝分支各只 `rejected++` 一次、只归一个原因；放行事件不计拒绝。

`module_pressure_test.go`：httptest 网关 + 真内核，8 并发 200 条打「模组|实例」限流，断言 429 数、hub 只收放行、`/health` 全程 200、网关不卡死。

`relation_store_test.go`（R1）：关系卡 upsert 去重与 facts 上限、`locked` 只追加；日记 importance 门槛与每日上限、按天读取。
`relation_view_test.go`（R2a）：只注入当前对象、≤300 字、无卡整层丢弃；`relation_tool_test.go`（R2b）:`[关系网：对象]` 提取/命中/未命中回灌一次且事件为 hint；`relation_gateway_test.go`: 模组网关 `/v1/relation`、`/v1/notes` 均不可达（红线）。
`relation_observer_test.go`（R3）：4 条攒批触发一次、坏 JSON 整批丢弃且记 `relationDegraded`、每小时 6 次限流、10 分钟老化；`TestRelationObserverBrainModelResolutionWithSingleKey` 验证关系摘要分支 `small_model→主 model`、唯一用户 Key、无模型不调用。

`module_hardening_extra_test.go`：`ratio` 除零、`rateWindow` 跨分钟换桶与 `countAt` 归零、审计尾部 ok/REJECT/失败分类（含 200 行截断与缺日志空视图）。

`action_schedule_test.go`（P3）：计划任务到点才跑、未到点不跑、停用的不算、失败也把 `lastRun` 推进（不 30 秒重试）。

`module_permission_test.go`（P7 B1）：权限关时事件仍进 hub、记忆与情绪都不动、指标按「权限未开」记 skip；开权限后记忆写入、情绪值变化、指标记 write/bump，同一进程内两组数可对上。

`module_proactive_test.go`（P7 B2）：`<<act:…>>` 解析（含坏 JSON 只丢参数）、60 次后按「实例|动作」限流且另一动作不受牵连、`actionCalls/actionFails/actionFailReason`、失败话术单句且含短原因、跨分钟重开。

`module_conversation_test.go`（P7 B3）：会话列表排序与标题、30 条封顶、`ConversationOpen` 只回最近 N 条并写 `read` 审计、没内核时 `ConversationReply` 明确报错。

`module_conversation_persist_test.go`（P2）：`conversations.json` 落盘后新 Store 读回标题/条数/最近几条；盘上也只留 30 条；坏文件读不出会话但不 panic。

`module_audit_test.go`：`module_rpc.log` 尾部读取（limit=3 只返回最后 3 行且 `truncated`）、ok/REJECT/失败三类计数、`appendRotated` 超限轮转到 `.1`。

`module_limits_test.go`：固定分钟窗口的放行/拦截/跨分钟重开；事件第 121 条 429 且 hub 不增行、指标记拒绝；RPC 额度用完后 `call` 直接报「限流」并计入失败。

`module_rpc_test.go`：假模组（httptest）跑 health/detail/run；未运行时报端口缺失、端口没人监听时报“连不上”；回调网关的 401、注册进待审批、注销三例。

`module_deps_test.go`（W1）：deps 合法形态与 target 推导、十类非法声明的表驱动拒绝、重复 source、`validateModuleDeps` 的 BridgeIssue、`sourceKey` 回退主机名。

`module_members_test.go`（W3-P1）：成员表含绑定使用者标记、关上下文权限 403、`turn` 写「第 N 回合 · 开始」行、`respond` 缺 ref 400 / 补齐后 200 且 hub 文可见、关「主动动作」权限 403、非绑定使用者代发 403。

`module_inbox_test.go`（W3-P2）：投递缺 `to`/缺 `ref`/非成员各自 400、关动作权限 403；两轮（A 投给不在场的 B → B 读未读 1 → mark 读走 → B 回投 A）；回补首句 `preamble` 带上且读走后清；收件箱重启后仍在；每人 200 条封顶保留最新。

`module_deps_fetch_test.go`（W1）：首下缓存复用（第二次不再请求）、sha 不符不落盘且错误带手动放置目录、404 回退第二个地址、大小不符报错。

`module_deps_unpack_test.go`（W1）：单顶层目录剥离、多顶层不剥层、tar.gz 同规则、普通文件复制、越界归档拒绝、`applyDeps` 遇错即停且已落部分保留。

`module_deps_install_test.go`（W1）：带 deps 安装后 payload 落到模组目录并写 `deps.json`、sha 失败不留 `modules/<id>`、预检 cached/download 两态、非法声明在预检就报 `deps` issue。

`module_page_test.go`（W4-T1）：默认八栏补全、声明保序与去重、identity/hidden、21 栏超限、表驱动六类非法、安装即拒坏 page。

`module_views_test.go`（W4-T2）：正常读取、`../../x`/`a&#47;b` 非法 key、未声明视图、超 512KB。

`module_page_slots_test.go`（W4-T3）：空表、slot-1/slot-2、删中间复用、重启读回、上限 20、空标题、删不存在、坏 `page.json` 空表。

`frontend/test/panel-page-layout.test.ts`（W4-T4）：默认顺序、声明保序去重、identity/hidden、html 注入、iframe 端口、占位栏、缺失视图提示。

### 4.14 四类框架、动态功能/对象、模组身份与门入口（12-23）

- **运行时补功能**：`POST /v1/functions/register` 除 `kind/local/name` 外接受完整声明（`description/agentPrompt/endpoint/capabilities/aggregate`）与 `objects`；未在清单声明的 kind 带声明字段即可后补（存 `functions_runtime.json`，与清单合并）；同实例重复注册按对象 id 合并。`run.register` 同样接受完整声明/objects。旧包只传三字段行为不变。
- **对象**：`objects:[{id,display,kind,role,hostRef,attrs,manages}]`；`POST /v1/functions/objects`（body `{instance,add,update,remove}`）对已注册实例增量维护。对象属于功能实例；`id` 稳定；`hostRef` 映射宿主身份（`user:owner`/`agent:<slug>`/`member:<slug>`），`role`/`attrs`/`manages` 由模组解释（如 QQ 管理号）。关系网仍只由宿主写。
- **事件对象/身份**：事件 `object` 按实例对象 id 解析（显示名兜底）；`[对象]` 显示 `display`；`HubEvent` 记 `ObjectID/ObjectRole`。模块回复的 system 会带 `identity` 块（由实例对象生成：自己/管理号/成员/宿主身份），只用于模组窗口，不含宿主关系卡。`/v1/modules/members` 仍只给成员表（slug/name/owner），不泄露关系印象。
- **模组页上下文**：`ModuleInfoContextSettings(id)` / `SetModuleInfoContext(id,function,include,max)`；行 = 当前模组已注册功能窗口，与日志页内置功能同一 `InfoStore` include/max 规则（键 `模组名|窗口名`）、同一保存/灰化逻辑。日志页 `InfoContextSettings` 仍只列内置功能。功能栏的「进入上下文」权限仍是写入闸门。
- **门模组**：不再靠 `unbound` 混装，`ModuleView.isGate` 由 gates 声明判定；`gateUse` 表示当前门声明的 adopters 里包含当前智能体（所有门类型统一，不再有全员默认；仅已启用）；中菜单 `fillModuleMenu` 与模组页访问纳入 `gateUse`；`ModuleView.gateViews` 供模组页第一栏展示门详情。门模组有自己的模组页，设置只在模组页；PBAB 只装卸与换选使用者/卸载，不放启停与门设置。
- **启用 = 开启并运行**：模组页只有一个开关「启用/停用」；点启用会调用 `SetModuleEnabled(true)` 再 `StartModule` 拉起进程；点停用会停进程并 `SetModuleEnabled(false)`。PBAB 不放启用/启动按钮；绑定/选中/换选只决定使用者，不再要求额外启用；后端 `StartModule` 仍要求模组已启用。
- **四个框架示例（protocol 2，2.0.0）**：`Project For BAB/{绑定模组,共用模组,共处模组,门模组}/` 各一个完整 `.pbab`；新源码在 `Project For BAB/开发者框架源码-v2/`，每包自带 `pbab_sdk`、`server.py`、`module.json`、`settings.schema.json`、`views/overview.html`、开发者 README。演示主线改为固定功能 + `sources` 待批准示例 + `host_context → sync_identities → sync_source`；不再用旧 `framework.py`、运行时补注册/对象增删、成员回合投递或旧 `binding` page 栏。旧包原样保存在 `Project For BAB/旧框架备份-20261225/`，旧源码 `_run-data/framework-src/` 不动。`framework_packages_test.go` 真实安装→绑定/选中/采用→启用→health→固定功能与身份/来源同步→批准来源→类专属 run 或三门调用→卸载释放；`framework_protocol_test.go` 继续覆盖动态对象、身份、模组上下文、gateUse、启用/启动分离。

### 4.15 共处多智能体聊天（0.7.0，MiniChat 1.0.0）

- **内核登记**：`runAgent` 在 `kernel.Start` 后写 `<数据根>/running/kernels/<slug>.json`（`slug/url/pid/started`），退出只删自己 PID 的记录。`liveKernelURL` 先看 PID，再用 `/health` 200 确认；残留记录不会算在线。
- **名单**：`GET /v1/modules/roster?instance=<id>`（头 `X-Bab-Token` + `X-Bab-Module`，需该实例「进入上下文」权限）返回本模组 `members` 中选择中的成员：`slug/name/status/online/running`。`status` 为 `online / busy / away / offline`；只有进程在跑、内核可达且状态 `online` 的成员 `online=true`。不返回内核地址。
- **按成员回应**：`POST /v1/modules/agent-reply`（同鉴权/实例权限）body 含 `agent` 与模块回复字段（`window/events[]` 等）。宿主校验后把 `source/project/function/instance/member` 覆写成宿主登记值，并把请求转给该成员自己的内核 `POST /v1/modules/reply`。忙碌/离开/未运行返回 409，未选中 403；内核错误原状态透传，内核连不上 502。该代理只接受 `mode=module` 的会话，不绕过各成员自己的模型、人格和 hub 记录。该路径已改为先入站信息统筹再回复；MiniChat 主路径改用 `room-round`。
- **模组页端口**：`ListModules` 现在把运行记录里「实际端口」写入 `ModuleView.port`（以前运行中仍是 0，除非清单写了固定端口），否则动态端口的 `kind=iframe` 视图打不开。
- **MiniChat（原共处聊天）PBAB**：`Project For BAB/共处模组/MiniChat.pbab`（源码、测试与打包脚本在同级 `MiniChat-源码/`；旧 0.0.1 `共处聊天` 已归档到 `旧版-共处聊天-20261225/`，不再作为升级目标）。ID `minichat`、`protocol 2`、`framework.type=shared-coexist`；`chat` 是安装即存在的固定功能 `chat:fixed`，不再运行时注册 `chat:main`。模组页第一栏 `view-chat`（iframe，`height: fill`）即聊天窗口。自有 Python 服务把历史持久化到稳定状态根 `BAB_MODULE_DATA/room/room.json`；后台 `host_context → sync_identities` 绑定 MiniChat 里的成员/用户名字；用户新消息交宿主 `room-round` 调度（见 4.16）。模块解析 @名字/直接叫名字/“你们都·你俩·大家”等提及：被点名者回应，点名多人时每人各回一次；未点名时最先到点的一位发言。设置 `room_name`（默认 MiniChat）、`snow_enabled`（画面落雪开关）、`max_history`，热读取；圣诞只做画面，不加停止/重试/清空等操作。`views/chat.html` 为本地 CSS/canvas/SVG 圣诞画面 + 朴素聊天文案，`author.png` 为自绘雪景球图标。
- **验证**：`kernel_registry_test.go`、`module_roster_test.go`（名单四态、选中限制、上下文权限、字段覆盖、忙/离线/未选中拒绝）；`minichat_package_test.go` 真实安装/启动交付 `.pbab`，用两个假内核走完 protocol 2 固定功能、身份同步、信息统筹入站、iframe 端口、名单、用户 POST、先到点者回应、宿主概览与稳定数据根；PBAB 源码 `tests/test_minichat.py` 11 项（room-round 提交、多人回调、旧结果忽略、自然点名/群体称呼、设置与 HTTP 边界等）。

### 4.16 信息统筹唯一上下文与通用房间回复等待（2026-12-25）

- **唯一上下文**：协议 2 的模组房间对话（用户、其他成员、自己的旧回复）都进目标智能体自己的 Hub → InfoStore；`moduleReplySystemForBridge` 与 legacy `moduleReplySystem` 不再把 `events` 正文拼进 system，`events` 只做触发、引用 id（入站后映射成 Hub id）与补录元数据。功能概览/`agentPrompt` 仍是功能规则与说明，不是对话副本。模组窗口默认信息统筹 `Max` 从 20 提到 60；用户自定义规则与 `max_history` 不被覆盖。
- **入站**：kernel 新增 `POST /v1/modules/ingest`：按 `(模组,实例,房间消息id)` 持久去重并发 Hub 行；用户 → `ActorUser`，其他成员 → 成员显示名，本成员旧回复跳过（`recordAgentOutbound` 已写）；Hub 事件 id 映射返回给调用方。`/v1/modules/agent-reply` 由宿主标 `ingestEvents:true` 先入站再回复；`room-round` 调度前对每个候选先入站。
- **通用对象来源登记（用户除外）**：只有模组/功能对象进关系网；`moduleObjectRelationID` 对 `user:*` 不可用；用户观察器不写 user 卡，关系工具/普通对话/PromptPreview/界面均不读写用户对象。每个位置片只记录来源：`Module/Instance/Function`（实际窗口名，InfoStore function 槽，如 `[minichat][MiniChat]`）、`ObjectID/ObjectDisplay`（该位置上的本地对象 ID/昵称）、`FirstSeenAt/LastSeenAt`。**不记录聊天消息、没有 RelationEvent 事件流水、不从 Hub 回填聊天原文。** `kind=member+slug` → `agent:<slug>`/third；显式 `object` 走功能声明 `objects`/hostRef/objectDisplay；自己跳过。
- **旧数据位置校对**：`reconcileRelationFromHub(slug)` 只用 Hub 历史校对旧关系片的实际窗口名和最早“结识于”日期（按其他成员显示名匹配、不含自己/用户），**不把聊天原文/逐条消息写进关系网**；关系页/回复注入前/新消息入站前触发，幂等，无变化不写盘。
- **关系网内容 = 功能对象提示词（简要摘要）**：唯一生成器 `relationObjectContent(card)` 输出一个对象一份简要摘要：`对象：…`、`结识于 YYYY-MM-DD，来自 [模组][功能]`、其他位置 `与 [模组n][功能n] 下的「对象n」是同一个`、`与关系是：`、`对其的感觉是：`（一个最新感觉≤20字）、`有关的事件有：`（1–2件主要的事，合计≤100字，覆盖更新）。不按位置重复摘要、不出现聊天记录/facts/旧“印象/知道的/最近一次”。`AppService.RelationCards` 下发同一 `content`，页面原样渲染；模块回复（room-round、agent-reply、/modules/event 聚合）把同一 content 作为 `objectRelation` 注入，不再用旧 `moduleObjectRelationLayer` 格式、不再有 `revision≥2` 门槛。
- **五段提示词**：模块回复 system 顺序为 系统 → 人格 → `relationBlock(agent)`（创建时用户关系）→ 模组概览/规则 → 功能对象 content；之后才是信息统筹房间记录与回复窗口清单。模块回复补上独立 `relationBlock`；不再注入 `residentUserRelationLayer(user:owner)`；用户关系只来自创建时人格/关系字段。旧 `window_*` 工具指向当前模块窗口时与 `reply` 同路返回 `room-round`。
- **关系网视图**：每个对象一块，只渲染后端 content（对象名、主来源结识日期/位置、其他位置“下的对象n”、关系、感觉、事件摘要）；无类型徽章、位置计数、位置胶囊、逐位置小卡；对象块竖向间距按设置页标准 `--gap-rail: 24px`，`#rel2-body` 直接为 `.rel2-page` 容器。
- **通用房间回复 `POST /v1/modules/room-round`**：模块发 `instance/messageId/text/window/at/mentions[]/history[]`；宿主校验后：取消旧轮 → 入站到每个在线成员 → 普通消息（mentions 空）仍为随机 6–8 秒、先到点者唯一发言；有 `mentions` 时只让被点名的在线成员回应（1 秒起答），点到多位时每位各回一次、互不取消；被点名的成员不在线返回 `mention_offline`，不改由别人代答；沉默/失败不堵其他人。结果通过模块 `run` 回调（`action=room_round_result`）传回 `roundId/messageId/outcome/final/replies[]/reply/errors/silent`；普通单回复仍带 `reply`，多人回复用 `replies`。
- **兼容**：`/v1/modules/agent-reply` 保留并先入站；旧 `/v1/modules/event` 聚合保留原单内核自动回复窗口，不提供跨成员抢占；需要先到点者独占的多成员房间走 `room-round`。`/v1/modules/respond` 原本就经内核写 Hub，不收口改动。开发者框架只用 `host_context/sync_identities/sources`，没有额外上下文入口。
- **验证**：`module_inbound_test.go`（唯一上下文、去重）；`module_inbound_relation_test.go`（通用对象来源登记、ObjectID/ObjectDisplay、实际窗口名、用户不登记）；`relation_content_test.go`（一份简要摘要、下的对象n、20/100字与1–2条上限、覆盖更新、无聊天原文/facts）；`relation_hub_backfill_test.go`（只对齐窗口名/最早结识日期，不写聊天原文）；`relation_slice_test.go`（模块回复五段层级、同源对象内容、用户不注入）；`relation_view_test.go`/`relation_tool_test.go`（用户退出、非用户查询保留）；`module_room_reply_test.go`（点名/多人/离线/同源摘要提示）；`module_relation_observer_test.go`（小模型只输出关系/感觉/事件摘要并覆盖）；`agent_window_tools_test.go` 旧 window_* 回流；`minichat_package_test.go` 与 `tests/test_minichat.py` 11 项。
