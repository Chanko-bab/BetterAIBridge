# PBAB 整体方案（规划 · 目标 · 设计 · 概念）

> 版本：2026-12-11 定稿草案。上游是《模组安装方案.txt》，词表以《模组概念规范 v2》为准。
> 本文回答四个问题：**要往哪走（目标）、现在是什么（设计）、先做什么（规划）、怎么算做完（验收）**。

---

## 1. 目标与边界

### 1.1 要解决什么

现在BAB已经能：装/卸/绑 PBAB、显示模组页、菜单栏三段、场景化标题。缺的是**让 PBAB 真正参与对话**：

- 模组产生的事件进不了信息统筹；
- BAB的四个动词调不到模组；
- 功能只能在清单里静态声明，运行中无法新增（QQ 加了群，系统不知道）。

### 1.2 目标结果（一句话）

一个 PBAB 能在**不重启BAB**的前提下：被智能体发现 → 调动 → 注册成功能 → 产生事件 → 进入上下文/记忆/情绪 → 得到带引用的功能层回复，全程可授权、可审计、可回滚。

### 1.3 边界（明确不做）

- 不做模组的自动发现/自动安装（安装仍是用户手选 `.pbab`）。
- 不做跨机器网络（只 loopback）。
- 不做模组 UI 的自定义脚本（展示栏只支持 text/list/table/link 四种）。
- 不改聊天为“多对象群聊”——聊天仍是单对象，但走同一套事件路径。

---

## 2. 概念（速查）

完整定义见 `模组概念规范.md`，此处只列骨架：

```
PBAB(项目) ─┬─ 功能类型 kind（能力声明：callable/replyable/hint_only）
            ├─ 功能实例 instance（真正参与：事件/权限/聚合/菜单）
            ├─ 展示栏 view（只读，detail 取数）
            └─ 配置 config（schema 表单）

事件 = [日期][时间][项目][实例][对象]：内容 + intents + references + visibility
权限 = context / memory / emotion（实例粒度，默认全关）
启用 = 单开关（参与 + 自动拉起进程）
审批 = 注册的外部限制（auto / approval）
```

三条铁律：`[项目]` 只写 PBAB id；`[功能]` 只写实例 id；`discover` 是保留实例。

---

## 3. 设计

### 3.1 分层

```
┌─────────────── 前端（Wails WebView）───────────────┐
│ BAB主页 │ 面板（菜单栏三段）│ PBAB 管理页 │ 模组页     │
│        菜单中段: 已绑定 PBAB → 模组页               │
└───────────────┬────────────────────────────────────┘
                │ Wails bindings（现有 AppService）
┌───────────────┴──── BAB（Go 主进程）─────────────┐
│ 模块管理器（安装/绑定/列表）                        │
│ 功能注册表（functions.json：实例/审批态）           │
│ 事件网关（token 校验→绑定→实例→权限→hub）          │
│ 聚合器（5s/20 条，生成功能层回复请求）              │
│ 模组 RPC 客户端（detail/run/append/execute）        │
│ 审计（module_rpc.log / 拒绝日志 / 注入日志）        │
└───────────────┬────────────────────────────────────┘
                │ loopback HTTP + Bearer
┌───────────────┴────────────┐   ┌───────────────────┐
│ 模组进程（PBAB，自起 HTTP）│   │ 内核（现有 7 路由）│
└────────────────────────────┘   │ /chat /state ...  │
                                 └───────────────────┘
```

### 3.2 数据落点

```
<数据根>/
  modules/<id>/
    module.json          清单（作者）
    functions.json       实例 + 审批态（BAB写）
    config.json          模组配置（BAB写）
    logs/module.log      进程输出
    data/                模组数据（独占/按智能体/全局）
  bindings.json          绑定 + 启用 + 三权限（BAB写）
  module_rpc.log         四动词调用审计
  agents/<slug>/memory/message_hub.jsonl   事件流
```

### 3.3 两条主数据流

**上行（事件）**：模组 `POST /v1/modules/event` → 校验（token→绑定→实例 active→启用→权限）→ 写 hub → `reply` 进聚合 → 生成回复请求 → 内核 `/chat` → 回复写 hub（`object=agent`，`references` 本批）。

**下行（动作）**：智能体需要动作 → BAB `POST /run`（function=kind）→ 模组执行 → 返回 `{ok,data,register?}` → 注册/审批 → 实例 active。

### 3.4 状态机

| 层 | 状态 | 驱动 |
|---|---|---|
| 模块 | installed → bound → enabled → running | 用户操作；running 由 enabled 驱动 |
| 实例 | pending → active → removed（rejected 终点） | 注册 API + 用户审批 |
| 权限 | 三元组，默认全关 | 用户在功能栏切换 |

### 3.5 安全与治理

- 一次性 `BAB_MODULE_TOKEN`，双向 Bearer；只绑 loopback；请求体 ≤1MB。
- 注册默认 `approval`；被拒记录保留，可再次申请（冷却见 §7.2）。
- 权限最小化：默认全关；开启后 `visibility=context` 才注入提示词。
- 审计：RPC、拒绝、注入、审批、聚合五类日志；不写敏感正文（只记字段类别与大小）。

---

## 4. 接口与清单

### 4.1 HTTP 契约

见规范 §4：信封 `{protocol:1,verb,module,function,params}`；四动词超时 3/15/3/15s；七个错误码；事件与注册两个上行路由。

### 4.2 `module.json` 完整字段

```json
{
  "id": "qq", "name": "QQ", "version": "1.0.0", "app": "0.7.0",
  "author": {"name": "…", "avatar": "assets/avatar.png"},
  "description": "面向用户的介绍",
  "binding": {"mode": "exclusive"},
  "registration": "approval",
  "port": 54321,
  "page": [{"slot": "functions"}, {"slot": "config"}, {"slot": "view", "key": "stats"}],
  "functions": [
    {"key": "groupchat", "name": "群聊", "description": "…", "agentPrompt": "…",
     "capabilities": ["replyable", "callable"], "endpoint": "append",
     "aggregate": {"windowMs": 8000, "maxBatch": 20}}
  ],
  "views": [{"key": "stats", "title": "统计", "kind": "table"}],
  "settings": {"schemaFile": "settings.schema.json"}
}
```

### 4.3 前端页面

- PBAB 管理页：装/卸/绑定/解绑（已完成）。
- 模组页：第 1 栏固定（作者/版本/适用版本/介绍/启用）+ 作者排序的栏位（functions/config/view/log）（部分完成）。
- 功能栏：实例列表 + 三权限开关 + Popover（用户说明 + 智能体提示词）（待做）。

---

## 5. 规划（六期）

> 工期是“相对估算”，按单人 + AI 协作；每期结束都必须过门禁（tsc/vitest/check-size/go test/build）并实机冒烟。

### P0 契约与数据层（1–2 天）

**目标**：把“标准格式”变成可读写的磁盘结构。

- [x] `module.json` schema 扩展：`author`、`page`、`registration`、`functions[].agentPrompt/capabilities/aggregate`、`views`
- [x] `functions.json` 读写 + 迁移（无文件 = 空）
- [x] `bindings.json` 升级：`{agent, enabled, permissions}` + 旧格式迁移
- [x] 审批 API：`ApproveModuleFunction(moduleID, instance, approve, reason)`
- [x] Go 单测：清单解析、旧格式迁移、审批状态机

**验收**：手写一份带 `author/page/functions/views` 的 module.json，BAB列表能读、非法字段能被拒。

### P1 功能栏与注册/审批（1–2 天）

**目标**：功能实例能在 UI 上出现、被授权。

- [x] 注册/注销 API（`POST /v1/modules/functions`，先只做BAB内部调用路径 + demo 包）
- [x] 功能栏渲染：实例行、状态点（pending/active/rejected）、三权限开关、Popover
- [x] 审批提示：toast + 功能栏内“待审批”行
- [x] 启用单开关接入（enabled → 自动拉起进程的骨架）

**验收**：用 demo PBAB 注册两个实例，一个 auto、一个 approval；批准后功能栏与菜单同步。

### P2 传输层（2–3 天）

**目标**：BAB真的能调模组。

- [x] 启动时生成 token、下发 `BAB_MODULE_TOKEN`/`BAB_LAUNCHER_URL`
- [x] `GET /health` 握手（10s）+ 失败标记
- [x] RPC 客户端：四动词、超时、错误映射、`module_rpc.log`
- [x] demo PBAB 提供 HTTP 服务与四个动词样例

**验收**：模组页点“测试调用”能拿到 demo 的 detail/run 返回；超时与 401 有明确提示。

### P3 事件上行（2 天）

**目标**：模组事件进 hub。

- [x] 内核路由 `POST /v1/modules/event`（token/绑定/实例/启用/权限校验）
- [x] hub 行字段扩展（project/function/actor/intent/references/visibility/source）+ 旧行兼容
- [x] `discover` 保留实例
- [x] 拒绝日志（`logs/module_rpc.log` 的 `event REJECT`）

**验收**：demo 推 3 条事件（user/agent/hint），hub 里字段齐全；未启用实例的事件被拒且留日志。

### P4 聚合与回复引用（2–3 天）

**目标**：功能层回复。

- [x] 聚合器（5s/20 条/urgent）
- [x] 回复请求 → 内核 `/v1/modules/reply`（prompt 注入功能说明 + 提示词）
- [x] 回复写 hub：`actor=智能体`、`references` 本批
- [x] 阶段二：回复回传模组（`run`）

**验收**：两条同实例事件 5s 内到达，只产生一条回复，且 `references` 含两条 eventId。

### P5 发现→动作→注册闭环（2–3 天）

**目标**：QQ 例子跑通。

- [x] 回复里的动作调用：模型最后一行写 `<<call:动作 {参数}>>`，BAB先执行一次 `run`（动作）再回传正文（`module_aggregate.go` 的 `parseCallToken`）
- [x] 动作响应里的 `register` 建议 → 注册/审批（`module_actions.go`，approval→待审批、auto→生效，幂等）
- [x] demo 模拟：发现群 → 进群 → 注册 → 事件 → 回复——demo 的 `run` 支持 `{"action":"join"}` 返回注册建议；端到端自动化 `module_e2e_test.go`（装包→绑定→审批→权限→启用→事件→窗口→回复→动作→注册→回传）

**验收**：脚本走完 §6 的端到端流程。

### P6 观测与治理（1–2 天）

- [x] 指标：聚合命中率、引用完整率、拒绝率、平均延迟（`module_metrics.go`，进程内计数、重启清零；`ModuleMetrics`/`ModuleMetricsAll`）
- [x] 审计视图（模组页 log 栏 + 全局日志页）：模组页「审计」卡（指标 6 格 + 本分钟限流额度 + `module_rpc.log` 尾部 200 行），全局日志页一张全模组指标总表（`module_audit.go`、`panel/module/audit.ts`、`panel/logs/pbab-audit.ts`）
- [x] 冷却/限流（审批被拒、RPC 频率）：审批被拒记连续次数、3 次转手动重置（`ResetModuleFunction`）；事件按「模组\|实例」每分钟 120 条、RPC 按模组每分钟 240 次（`module_limits.go`）

---

## 6. 端到端验收脚本（P5 后必须一次跑通）

1. 安装 demo PBAB（含 author/page/functions/views），绑定到“库蓉”，启用。
2. 模组推发现事件：`[QQ][discover][system]：被拉入群 12345`（hint）。
3. 智能体动作：`run(function=groupchat, params={join:"12345"})`。
4. demo 返回 `register: [{kind:"groupchat", local:"12345", name:"家人群"}]`；registration=approval → 功能栏出现“待审批”。
5. 用户批准 → 实例 active → 菜单/功能栏可见。
6. demo 推两条 `reply` 事件（对象 12345/a、12345/b）。
7. 5s 后产生一条回复，`references` 含两条 eventId，`object=agent`。
8. hub 可查、`module_rpc.log` 有三条调用记录、拒绝日志为空。
9. 关闭启用 → 再推事件被拒（日志可见）。
10. 重新启用 → 恢复。

---

## 7. 决策记录（含三个已定问题）

### 7.1 已定

| 问题 | 决定 | 理由 |
|---|---|---|
| 发现事件能否带 `call` | **允许，但不自动执行**：`intents=[call]` 仅表示“存在可调用动作”，由智能体显式 `run` | 避免“被拉群就自动进群”的越权 |
| 注销后重注册 | **同一 local = 同一实例**，恢复 id 与历史；只有事实变化才换 id | 按事实延续，历史连续 |
| 权限默认 | 全关；每开关一句解释 | 最小权限 |
| 启用/启动 | 收敛为“启用”单开关（参与+自动拉起）；手动停止仅调试 | 避免两个按钮语义打架 |
| view 取数 | 复用 `detail` + `params.view` | 不加第五个动词 |

### 7.2 三个小问题的裁决

1. **发现事件带 call**：允许，但不触发执行（见上表）；发现事件的 call 只在提示词里生成“可以做的事”。
2. **审批被拒后再申请**：允许，**冷却 10 分钟**（按实例），连续被拒 3 次转“需用户手动重置”，防骚扰。
3. **已失活实例的历史**：**可见但标注**（回忆/摘要可检索，事件行带 `removed` 标记），不参与新聚合。

### 7.3 仍开放（不阻塞 P0/P1）

- 共享/服务模组的实例权限是否允许“全智能体同一份”（当前按每智能体一份）。
- 功能申请的“权限继承/冲突回收”（方案 §5.3）在 P6 再定。

---

## 8. 风险

| 风险 | 影响 | 对策 |
|---|---|---|
| 模组端口冲突/未监听 | 调用全失败 | 握手 + 明确错误码 + 模组页“未运行”标记 |
| 事件洪泛 | 上下文爆炸 | 聚合窗口 + 每实例每分钟上限 |
| 权限误开 | 隐私泄露 | 默认全关 + 审批 + 注入日志 |
| 旧包不兼容 | 装不上 | `page/functions` 全可选，缺省走旧行为 |
| 传输层自造过多 | 生态难接 | 只 loopback + 四动词 + 一份 demo 参考实现 |

---

## 9. 一页总结

**方向**：从“能装模组”走到“模组能参与对话”。
**设计**：类型/实例两层功能模型 + 事件四元组路径 + 单开关启用 + 三权限 + 审批 + 聚合引用。
**规划**：P0 数据层 → P1 功能栏/审批 → P2 传输 → P3 事件 → P4 聚合回复 → P5 闭环 → P6 观测。
**第一刀**：P0/P1（不依赖网络，能独立验收）。
