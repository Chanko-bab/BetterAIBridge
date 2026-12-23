# PBAB 四类框架：装卸、启用与运行逻辑（设计方案）

> 状态：设计稿（本轮只定方案，不改代码）
> 日期：2026-12-12
> 范围：绑定类 / 共享·共用型 / 共享·共处型 / 非绑定类
> 前置：`docs/plans/2026-12-11-pbab-p6.md`、`docs/PBAB-整体方案.md`、四份框架包（`_run-data/pbab-frameworks`）

## 0. 名词与判别

- 四类：`bound`（绑定）、`shared-common`（共用）、`shared-coexist`（共处）、`unbound`（前置/非绑）。
- 判别三问，顺序固定，答完即停：
  1. 有主人？→ `bound`
  2. 有成员？否 → `unbound`
  3. 成员互知（有在场表）？→ `shared-coexist`，否 → `shared-common`
- 判别只看声明，不看运行态：一个人入会的共处型仍是共处型。
- 旧包回退：`binding.mode=exclusive → bound`，`shared → shared-common`；都没有按 `bound`，并记迁移提示。

## 1. 状态机

一台机器上，一个模组有四个正交状态位：

| 位 | 取值 | 说明 |
|---|---|---|
| 安装 | 未装 / 已装 | 文件在 `modules/<id>/` |
| 绑定 | 未绑 / 已绑（owner 或 members） | 决定谁能用 |
| 启用 | 停用 / 启用 | 决定菜单是否出现、进程是否允许起 |
| 运行 | 未运行 / 运行中 | 进程与端口；无 entry 的包永远"未运行" |

派生规则：

- 菜单可见 = 已装 && 已启用 && 绑定命中 && 有权限；
- 可启动 = 已启用 && 绑定成立 && entry 非空 && 依赖齐；
- 可收事件 = 运行中 && 启用 && 权限开；
- 解绑（bound）= 停进程、清绑定、菜单消失、数据保留；
- 成员清零（shared）= 停进程、菜单消失、数据保留。

四类差异：

| 类 | 绑定成立条件 | 启用条件 | 停止条件 |
|---|---|---|---|
| bound | 恰 1 个 agent | 有 agent | 解绑 / 停用 |
| shared-common | ≥1 成员 | ≥1 成员 | 成员清零 / 停用 |
| shared-coexist | ≥1 成员 | ≥1 成员 | 成员清零 / 停用 |
| unbound | 不适用 | 允许启用即成立 | 停用 / 卸载 |

## 2. 存储布局

```
<AppData>/BetterAIBridgeNext/
├─ modules/<id>/module.json          声明（framework 块）
├─ module_bindings.json              { id: {type, agent?, members[], enabled} }
├─ module_permissions.json           { id: { agent: {context,memory,emotion} } }
├─ module_presence.json              运行态：{ id: [memberId...] }（仅 coexist）
├─ module_running/<id>.json          {pid, port, agent}
├─ data/<id>/                        私有（bound）
├─ data/<id>/pool/                  池（common）
├─ data/<id>/room/                   房间（coexist）
├─ data/<id>/members/<memberId>/     每人分片（common/coexist）
└─ data/<id>/global/                 全局（unbound）
```

写规则：注册表只由BAB写；`data/` 只由模组写；`presence` 只由BAB写、模组只读。

## 3. P0 地基（先做，其余都依赖它）

### 3.1 声明 schema v2

在 `module.json` 增加（现有解析器忽略未知字段，不破坏旧包）：

```json
"framework": {
  "type": "bound|shared-common|shared-coexist|unbound",
  "binding": {"shape": "owner|members|none"},
  "data": {"scope": "private|pool+slice|room+slice|global"},
  "delivery": {"recipients": "owner|perMember|presence|caller", "replyTo": "host|module|caller", "aggregate": "none|conversation"},
  "presence": false,
  "objects": ["我","用户","结束"],
  "menu": {"slot": "owner|eachMember|abilityPage"},
  "permissions": {"unit": "owner|member|launcher", "levels": 3},
  "lifecycle": {"stop": "unbind|lastLeave|never"},
  "gates": {"provides": [], "wants": [], "status": "recorded"}
}
```

缺省值按类型补齐；`type` 缺失走旧字段回退。

### 3.2 派生层（唯一判别点）

新增 `Class(m) Class`，并只由它派生四个函数：

```go
menus(agent)      // bound: agent==owner；common/coexist: agent∈members；unbound: 无
recipients(ev)    // bound: [owner]；common: [ev.member]；coexist: members∩presence；unbound: [caller]
dataDir(m, a?)    // private / pool+slice / room+slice / global
stopWhen(m)       // unbind / lastLeave / lastLeave / never
```

其余逻辑（安装校验、依赖、门记录、审计、指标）四类共用，不再分叉。

### 3.3 验收

- 旧包可安装、可运行，行为不变；
- 四个框架包可安装（已用 `CheckModuleSource` 验证通过）；
- 单测覆盖 `Class` 四值 + 四个派生函数各一例。

## 4. P1 安装流程（四类）

### 4.1 通用管线

```
选包 → CheckModuleSource
     → 预览页：类型、绑定形状、依赖项、门（只读）、权限默认
     → 按类型要输入：
        bound   ：选 1 个智能体
        common  ：选 ≥1 成员
        coexist ：选 ≥1 成员
        unbound ：无（确认能力页登记）
     → 写入 modules/ + bindings（enabled=false）
     → 提示"已安装未启用"
```

失败即整包回滚（现有 staging 机制），不留半装。

### 4.2 每类安装要点

| 类 | 必填输入 | 额外校验 | 写入 |
|---|---|---|---|
| bound | agent | agent 存在 | bindings{type,agent}；permissions 初始化 owner 三档 |
| common | members[] | 成员存在、去重 | bindings{type,members}；池目录建立 |
| coexist | members[] | 同上 | bindings{type,members}；room/ 建立；presence=members |
| unbound | 无 | 包内含 provides 则记录 | bindings{type}；global/ 建立 |

### 4.3 卸载

通用：停进程 → 清 running/presence → 移 `modules/<id>/` → 保留 `data/` 与备份。

类特有：

- bound：清 agent 绑定与权限；
- common：清成员表；池数据保留（可选"一并清除"）；
- coexist：清成员表与 presence；成员对象在关系网标记"位置已注销"，不删卡；
- unbound：从能力页移除；调用方名单清空。

### 4.4 覆盖安装/升级

同 id 视为升级：先停、备份旧目录、保留 data 与 bindings，按新声明重新校验类型；类型变更（如 bound→coexist）需显式确认，并把 owner 转为 members[0]。

## 5. P2 启用 / 停用 / 启停

- **启用**：`enabled=true`；菜单开始出现；允许启动进程。
- **停用**：先停进程，再 `enabled=false`；菜单消失；事件不再接收；数据保留。
- **启动**：仅当可启动（§1）；写 running 记录；失败写 `lastError`。
- **停止**：按 `stopWhen`：bound 解绑即停；shared 成员清零即停；unbound 不启进程。
- **幂等**：重复启用/启动不产生第二个进程；running 记录与真实 pid 不符时按"崩溃残留"清理（已有 adopt 逻辑复用）。
- **崩溃恢复**：BAB重启后，running 记录存在且端口可达 → 收养；不可达 → 清理并置未运行。

### 5.1 实现记录（2026-12-12）

- `SetModuleEnabled(id,on,agent)`（`module_functions.go`）：只改 `enabled`，不代拉进程；启用前 `ensureBindingReady` 按类校验（bound 要主人、缺省可补 agent；common/coexist 要 ≥1 成员；unbound 允许）；重复调用幂等；停用先 `StopModule`（幂等），数据与绑定保留。
- `StartModule` 增加类守卫（`module.go`）：非绑定类拒绝启动（"只登记到能力页"），绑定类无主人拒绝启动。
- 单测 `module_enable_test.go`：启停幂等、按类校验、非绑定不可启动、重复启动复用同一 PID。

### 5.2 崩溃恢复（2026-12-12）

- `moduleRunningPID`：记录里的 pid 不活 → 删记录、置未运行；pid 活但带端口 → 先 `/health` 探活（带 `X-Bab-Module` token，800ms×2），200 才算运行并接回端口；401/超时/拒连 → 按半启动清理记录、不接端口。
- 已收养过的端口（`ports.get(id)==record.port`）不再重复探活，避免列表每次请求都打网络。
- 旧记录无 `port` 字段：保持"先认运行、不猜端口"的原行为（升级兼容）。
- 单测 `module_recovery_test.go` 4 项；`module_restart_test.go` 的收养用例改为真实 `/health` 服务。

## 6. P3 绑定 / 成员 / 在场

### 6.1 接口

```
BindModule(id, agent)                 // bound
SetModuleMembers(id, members[])       // common/coexist
PresenceOf(id) []string               // coexist
Join(id, agent) / Leave(id, agent)    // coexist，写 presence + 事件
```

### 6.2 在场语义（首版）

- presence 初始 = members；
- 成员增删即 join/leave 事件，fan-out 给其余成员；
- 会话超时离开先不做，留到下一版。

### 6.3 权限

- 键：`(module, agent)`；bound 只有 owner 一行；shared 每成员一行；
- 三档：上下文 / 记忆 / 情绪，默认全关（与现状一致）；
- unbound：不建三档，只存 `callers[]`（默认 `["launcher"]`），本轮只记录不启用。

### 6.4 实现记录（2026-12-12）

- `SetModuleMembers(id,members)`（`module_presence.go`）：只对共用/共处类；去重、逐个校验智能体存在；写 `bindings.members`；共处类同时把在场裁成"成员 ∩ 原在场"；成员清零且在启用态时触发停止。
- `ModulePresence(id)`：共处读 `data/room/presence.json`，文件缺失回退成员名单；共用直接返回成员。
- `JoinModule/LeaveModule`：共处限定；非成员不能进；进出幂等，写 presence（`{version,members,updated}`），并落一行审计（`presence <slug> join/leave`）。
- `ModuleView` 增 `members`/`presence`，列表页与模组页都能读到。
- 模组页「功能」卡顶部加成员/在场条：共用只显成员，共处显成员+在场并提供加入/离开；「管理成员」展开勾选（`ListAgents`）后 `SetModuleMembers` 保存。
- 单测 `module_presence_test.go` 4 项（按类校验、进出幂等、共用无在场、成员清零触发停止）。

## 7. P4 事件投递与回复

```
POST /v1/modules/event {module, function, object, text, refs, mentions}
 → 校验：运行中、function 存在、权限开、限流
 → 判类取 recipients
    bound   : hub(owner)
    common  : hub(ev.member)
    coexist : ∀m∈members∩presence: hub(m)，同一 event id
    unbound : 拒绝写 hub（回执走 RPC 返回）
 → replyTo=host   : 追加宿主场景事件 + 触发一次宿主回合
 → replyTo=module : 只落位置（房间自己就是场景）
 → 审计一行、指标一格
```

- 去重：以 event id 为准；共处 fan-out 只存引用，不复制正文；
- 回复聚合：`aggregate=conversation` 沿用现有聚合窗口，按 `(module,function,member)` 分桶；
- 非绑定类无 hub、无 replyTo。

### 7.1 P4-1 实现记录（2026-12-12）

- `module_dispatch.go`：`planEventRecipients` 按类算收件人（bound→owner；common→`member`，缺省唯一成员；coexist→成员∩在场，空则「房间没有在场成员」；unbound→`errUnboundNoHub`）。
- 收件人 = 当前内核主人（`Store.kernelAgent`，main.go 启动时 `SetKernelAgent(slug)`）→ POST `/v1/modules/event`；其余→`agents/<slug>/entity/modules/inbox.jsonl` 只存 `{id,module,function,object,at}`（不复制正文）。
- 事件正文落模组一次：`modules/<id>/data/events.jsonl`（id/位置/对象/actor/text/refs/mentions/recipients）。
- 去重：客户端带 `eventId` 时按 `module|eventId` 10 分钟内只投一次，第二次回 `{duplicate:true}`。
- 回执：`{ok,id,class,recipients,delivered,queued,memory*,emotion*}`；unbound 403，成员非法/缺 member 400，内核失败 502。
- 聚合窗口：仅当 `delivered` 含本机内核（或未记内核主人）才 `enqueueModuleEvent`，避免给离线成员误开批次。
- 测试 `module_dispatch_test.go` 6 项（收件人表、unbound 403、共处 fan-out+引用、共用点名、去重）；全量 `go test` 13.183s 绿。
- 待办（P4-2）：`replyTo` 两态、聚合桶改 `(module,function,member)`、共处回复回给发起成员。

### 7.2 P4-2 回执去向与按成员分桶（2026-12-12）

- `replyTo` 两态：请求体 `replyTo ∈ {host,module}`，缺省 `module`；非法值 400。`host` 时内核回复只留宿主场景（hub 已写），**不回传模组**，审计记 `reply host …（只留宿主场景）`；`module` 保持旧行为（`run` 回传，房间自己就是场景）。
- 聚合键改为 `aggKey{Module,Instance,Member}`：同一实例按收件成员分桶，避免共处/共用把不同成员的批次混在一起。
- 批次带成员：`/v1/modules/reply` 请求体增 `member`；回传 `run` 的 payload 增 `member`，模组能分辨「是谁回的」。收件取法：绑定=主人、共用=点名成员、共处=本机收件人。
- 内核 `moduleReplyBody` 接受 `member`（当前只透传，未进提示词）。
- 顺手修：会话列表同毫秒写入的排序抖动——`conversationBook.lastTick` 单调时钟兜底（`noteConversation`）。
- 测试 `module_replyto_test.go` 3 项（非法 replyTo 400、host 不回传、按成员两桶）；全量 `go test` 14.608s 绿、vet 绿、build exit 0（17,805,312 B @21:11:08）。

## 8. P5 菜单与可见性

- **两个菜单概念分开**：中菜单栏 = 模组页入口（只列绑定/成员相关模组）；功能菜单（模组页内部、后续二级入口）= 功能层 `functions[].key`；
- 功能层的可见性来源：`visibleFunctions(agent)`（已启用、有 functions、按类可见）；
- 四类：bound 只主人；common/coexist 每成员；unbound 不进人菜单；
- 无 entry 的包（框架包）只进"已安装"列表，不进功能菜单。

### 8.1 P5-1 实现记录（2026-12-12，21:55 纠正）

- **概念纠正**：中菜单栏 = **模组的页入口**（只显示绑定给我的、或我是成员的模组），不是功能层列表；「功能层」属于模组页内部与后续二级入口，不在这里展开成行。
- 中菜单栏改回模组级：`ListModules` 过滤 `boundToMe || members.includes(slug) || mode=shared`；点进模组页。模组页的进入校验同步允许「成员」。
- 后端 `AppService.VisibleFunctions(slug)` 保留（已启用/有 functions/按类可见，每 `functions[].key` 一行），供后续功能菜单/二级入口使用；本轮不接到中菜单栏。
- UI-1：模组页「配置」卡的无 schema / 读取失败两条分支补 `mod-section`，与其余卡片间距一致。
- UI-2：PBAB 列表改「一模块一卡」（`.pab-list` gap + `.pab-row` 成卡），点行名进模组页（禁用态也能看信息/日志）；按钮点击不触发行跳转。
- 测试 `module_visible_functions_test.go` 2 项（四类可见性/未启用/非成员；框架包不进菜单）保持；全量 go test 14.801s 绿、tsc 0、vitest 33、build exit 0（17,810,432 B @21:40:33）。
- 待确认：中菜单栏的「选中的」是否指用户手动 pin 的模组（当前实现为「成员/绑定」两种来源）。

## 9. P6 宿主侧接线（最小）

- 关系网：仅 coexist 的 join/leave 与首次见成员时 upsert 卡（来源=位置），绑定/共用不写卡；
- 记事本：仅引用 event id，不复制正文；非绑定类暂不供料；
- 两者都不写 hub、不改事件。

## 10. 门（定稿 2026-12-12，G0–G2 已实现 2026-12-13）

实现记录见 `docs/plans/2026-12-12-pbab-gates.md` §9；协议表见 `docs/module-protocol.md` §4.8。v1 已实现：注册表 9 扇门、使用者 `gates.json`、路由七行表、`CallGate` + `/v1/gates/<name>` 转发、启用/启动占门与停用/卸载释放、PBAB 门行 badge 与换选。系统门只落了 `tts`，其余 `Implemented=false`；自调用拦截留到 G3。

### 10.1 模型

- 门 = BAB声明的**具名能力位**：`{名字, 契约(verb + JSON 形状 + gateVersion), kind: single|multi, 默认槽位: system|placeholder}`。
- 每扇门生来带一个默认槽位：
  - `system`：BAB自带实现（把现有路径包一层，不搬逻辑）；
  - `placeholder`：占位——只声明名字与契约，还没有实现（`tools.web` 就是这样，Go 侧没有内建 web 工具）。
- 门模组 = 占住某扇门的模组，分两类：**替换型**（占 `system` 门，如 `tts`）与**填充型**（占 `placeholder` 门，如 `tools.web`）。
- 运行时状态 `GateBook{名字 → {默认槽位, 占有人, 使用者[]}}`：**占有人不落盘**，重启后由已启用模组重新占；**使用者是用户意图**，落 `gates.json`。
- 四类框架与门正交：门的“写不写状态、谁提供、谁采用”是另一套，不改变绑定/共用/共处的判别。

### 10.2 路由（纯函数，单测打表）

| 默认槽位 | 使用者含我 | 占有人 | 路由 |
|---|---|---|---|
| system | 否 | 任意 | 系统 |
| system | 是 | 在跑 | 门模组 |
| system | 是 | 没在跑/已停 | 系统 + 审计告警 |
| system | 是 | 崩溃 | 系统 + 审计 `reason=owner-down` |
| placeholder | — | 在跑 | 门模组（全员生效） |
| placeholder | — | 没在跑/没有 | 失败：`<门> 未开放（占位门，还没有模组提供）` |
| 任意（multi） | — | 在跑 | 按注册顺序串，全员生效 |

- **使用者为空 = 全员走默认槽位**：启用门模组本身不改变任何人的行为，只有「换选」改变——“谁走新门”。
- **不跨槽位回退**：`placeholder` 门没有系统兜底，占有人不在就是明确失败，不做静默降级。
- **失败不重试、不缓存**：使用者回落后，下一次调用重新查表。

### 10.3 门清单（v1，BAB静态声明）

| 门 | kind | 默认槽位 | 备注 |
|---|---|---|---|
| `tts` | single | system | `tts.go` 的 edge/system/openai/local 包一层 |
| `stt` | single | system | `stt.go` 的 `recognize*` |
| `llm.chat` | single | system | 现有内核/供应商调用 |
| `memory.recall` | single | system | `MemoryDigest` 检索 |
| `memory.write` | multi | system | 落盘链 |
| `prompt.layer` | multi | system | `compileSections` 那套 |
| `view.avatar` | single | system | 立绘文件 |
| `storage` | single | system | 数据目录 |
| `tools.web` | single | placeholder | 无系统实现；有模组即全员生效 |

- **只能占、不能造**：模组 `provides` 必须是清单里的名字，未知门在安装时报错并列出已有门。
- **占位门契约未冻结**：`gateVersion` 允许 v0.x 小步走，系统实现落地时冻结 v1；`system` 门从 v1 起只增不改。
- 门清单随BAB版本走，不允许模组动态注册门。

### 10.4 生命周期与失效

- 启用/停用门模组：占用/释放占有人；冲突报“`tts` 已被 X 占用”。
- 崩溃/被停：使用者回落（`system`）或失败（`placeholder`），审计 `gate <名> adopt=<slug> route=system|missing reason=owner-down`。
- 卸载门模组：清空该门的使用者并写审计；使用者回落默认槽位。
- 换选即时生效：内核不缓存“我的 TTS 是哪个”，每次门调用问BAB（或按 turn 刷新）。
- 智能体被删：从所有门的 `使用者[]` 里剪掉。
- 契约版本不符：启用失败并写明“`tts` 契约 v2，模组声明 v1”。

### 10.5 存储、审计与限流

- `gates.json`（根目录）只存用户意图：`{"tts": {"adopters": ["slug"]}}`；`multi` 门的链由已启用模组的注册顺序决定。
- 审计行：`gate <名> adopt=<slug> route=system|module|missing`。
- 限流桶：`gate|<名>`，按门不按人（避免一个门被 N 个智能体各放一份配额）。

### 10.6 调用路径

- 统一 `POST /v1/gates/<name>`，BAB转发给占有人（single）或按注册顺序串行（multi）；模组之间不直连，token 不外泄。
- 契约固定 verb + JSON 形状；模组按 `gateVersion` 校验。

### 10.7 UI

- PBAB 门模组行：替换型 `门：tts（系统门）· 2/4 个智能体`；填充型 `门：tools.web（占位门，未开放）· 全员`。
- 「换选」只对 `single` + `system` 门可用（选“哪些智能体走新门”）；`placeholder` 与 `multi` 门禁用换选，按钮置灰并说明原因。
- 换选弹层每个智能体旁标「系统 / 新门」；设置页「门 → 默认槽位 / 占有人 / 使用者」只读展示，冲突在启用时 toast。

### 10.8 实现时的验收

- 路由打表（10.2 全部行 × 有/无系统实现）；
- 使用者为空 = 全走默认槽位（现有四个框架包启用后行为不变）；
- 停用/卸载 → 使用者回落 + 审计行；
- `multi` / `placeholder` 门的换选接口返回“不支持”；
- 契约版本不符 → 启用失败。

## 11. 失败态与恢复

| 情形 | 表现 | 恢复 |
|---|---|---|
| 缺依赖 | 安装阻断或不可用 | 补齐后重装/重试 |
| 缺门 | `placeholder` 门无人提供时调用失败（明确文案）；`system` 门回落系统 | 装/启用提供该门的模组 |
| 绑定为空 | 菜单不出现，标"未绑定" | 绑定后出现 |
| 成员清零 | 自动停，标"无人" | 重新加成员 |
| 进程崩溃 | running 残留 | 收养或清理 |
| 权限全关 | 事件不投递，审计仍记 | 打开权限 |
| 数据损坏 | 模组自报 | 备份恢复（data 不清） |

## 12. 优先级与排期

| 优先级 | 内容 | 产出 | 依赖 |
|---|---|---|---|
| P0-1 | schema v2 + 回退 | 结构体、读旧包 | —（2026-12-12 完成：`ModuleFramework` 全字段 + 非法 type 拒绝 + 缺省按绑定） |
| P0-2 | Class + 四派生 | `framework.go`、单测 | P0-1（2026-12-12 完成：`module_framework.go` + `module_framework_test.go`，菜单/收件人/数据目录/停止条件四派生） |
| P1-1 | 安装管线（四类输入） | 预览页、绑定写入 | P0（2026-12-12 完成：`InstallModuleWith` + `normalizeInstallBinding`；`InstallModuleFileWith` 绑定；安装页四类BAB主页；装完 enabled=false） |
| P1-2 | 卸载与连带 | 清 presence、对象标记 | P1-1（2026-12-12 完成：卸载保留 `data/` 到备份；共处类写 `removed.json` 成员标记；结果带 `class`/`dataDir`） |
| P2-1 | 启用/停用/启停幂等 | 状态位、崩溃恢复 | P1（2026-12-12 完成：`SetModuleEnabled` 不代拉进程 + 按类校验 + 幂等；`StartModule` 类守卫） |
| P2-2 | 崩溃收养与残留清理 | 探活、旧记录兼容 | P2-1（2026-12-12 完成：`/health` 可达才收养；不可达清记录置未运行；旧记录无 port 保持兼容） |
| P3-1 | 绑定/成员/在场接口 | API + 绑定页 | P1（2026-12-12 完成：`SetModuleMembers`/`ModulePresence`/`Join`/`Leave` + 模组页成员条；权限按成员留 P5-2） |
| P4-1 | 四类投递 + 去重 | 路由、hub 写入 | P0-2 |
| P4-2 | replyTo 两态 + 聚合 | 宿主回合 / 位置落笔 | P4-1 |
| P5-1 | 菜单按功能层 | `visibleFunctions` | P0-2（2026-12-12 完成：`AppService.VisibleFunctions` + 菜单栏改功能层 + UI-1 间距、UI-2 一模块一卡） |
| P5-2 | 权限按成员 | 三档/成员、调用方名单 | P3-1 |
| P6-1 | 关系网/记事本接线 | upsert、引用 | P3-1 |
| P6-2 | 门记录 | 解析/展示 | P0-1 |
| 收口 | 四类端到端基线 | 钟表×2、房间、上网 stub | 全部 |

## 13. 验收矩阵

| 场景 | 期望 |
|---|---|
| 装 bound 钟表 | 只出现在 A 菜单；未启用不出现 |
| 解绑 | 进程停、菜单消失、数据在 |
| 装 common 闹钟（A、B） | 各自可见；B 看不到 A 的记录；事件不互串 |
| 成员清零 | 自动停、菜单消失 |
| 装 coexist 房间（A、B、C） | 三人菜单同一位置；进出有对象事件；发言广播 |
| 最后一人退会 | 停止、成员对象标记注销 |
| 装 unbound 上网 stub | 不进任何人菜单；能力页可查；调用回报文 |
| 覆盖安装 | 数据与绑定保留；类型变更需确认 |
| 崩溃重启 | 收养或清理 running；无重复进程 |

## 14. 未决项

1. 共处的"可见性"是否按成员级开关（当前：房间级策略，成员三档之外不做）。
2. 非绑定类的调用方身份（当前：只记 `launcher`）。
3. 共用型是否允许池内互相可见的只读视图（当前：不允许）。
4. 在场超时离开（当前：不做）。
5. 门 v1 先接口化哪几扇 `system` 门（建议先 `tts`/`stt`/`tools.web` 三扇打通链路，其余只声明占位）。
