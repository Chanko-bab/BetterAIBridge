# PBAB 协议（模组对外契约）

PBAB 是“模组”的正式叫法（program for BAB），目录与代码 key 仍是 `mods`/`modules`。
这份文档只写**启动器与 PBAB 之间的契约**；页面怎么排版是实现细节。

## 1. 目录与清单

```
<数据根>/modules/<id>/
  module.json      # 清单（这份文档定义它）
  <entry>          # 可执行入口（由清单 entry 指定）
  config.json      # 配置（启动器写入；模组只读）
```

`module.json` 现有字段：`id`、`name`、`version`、`app`（要求的启动器版本，必须严格相等）、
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

- `key`：功能标识，必填、在包内唯一；只允许启动器与模组共同约定的短名。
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
| 注册入口（PBAB → 启动器 的 HTTP 调用） | 已实现（P2）：启动器在 loopback 起回调网关，`POST /v1/functions/register`、`POST /v1/functions/unregister`、`GET /health`；token 每次启动随机，走 `X-Bab-Token` 或 `Authorization: Bearer` |
| `detail/run/append/execute` 的 RPC 调用 | 已实现（P2）：启动器 → 模组 `POST /v1/<verb>` + `GET /health`，5 秒超时、错误映射、`logs/module_rpc.log`；面板「测试调用」按 health→detail→run 跑一遍 |
| 事件上行（模组 → 启动器 → 内核 hub） | 已实现（P3）：`POST /v1/modules/event`（网关鉴权 + 实例/启用/「进入上下文」权限校验）→ 内核 `POST /v1/modules/event` 写 hub；拒绝写 `logs/module_rpc.log` 的 `event REJECT` 行 |
| 聚合与回复（P4） | 已实现（P4）：启动器按 `模组+实例` 聚合（`aggregate.windowMs`/`maxBatch`，急件 `importance>=3` 立刻 flush），调内核 `/v1/modules/reply` 拿一句回复并写 hub（`actor=智能体`、`references=本批 eventId`），再把回复回传模组 `run` |
| 动作注册建议（P5） | 已实现（P5）：`run` 响应里的 `register:[{kind,local,name}]` 由启动器按清单 `registration` 落成实例（approval→待审批、auto→生效），幂等 |
| 回复内的动作调用（P5） | 已实现（P5 收尾）：内核回复的最后一行写 `<<call:动作名 {"参数":...}>>`，启动器解析后先调一次 `run`（payload `{instance,action,params}`、可回带 `register`），再把去掉标记的正文回传 `run`；参数 JSON 坏了整条不执行、正文照发；只在最后整行生效 |
| 端到端自动化（P5） | `module_e2e_test.go`：装包→绑定→待审批→批准→`context`→启用→网关事件（真 token）→聚合窗口→假内核回复→动作 run→注册建议→正文回传 |
| 绑定三态 / 配置 / 日志 | 见 `module-binding.md`、`module-settings.md`、`module-log.md` |

权限存储：`bindings.json` 的 `permissions[instanceID] = {context,memory,emotion}`；注销实例时权限一并删除。启用开关与“停用即停进程”也记在这份绑定态里。

### 4.1 传输约定（P2）

- **端口**：清单写了 `port` 就用清单；没写由启动器分配空闲端口，通过 `BAB_MODULE_PORT` 告知。端口只在本进程内存里记着（`store.ports`），重启后由模组重新绑定。
- **环境变量**：`BAB_MODULE_PORT`、`BAB_MODULE_TOKEN`、`BAB_LAUNCHER_URL`、`BAB_MODULE_ID`、`BAB_MODULE_DATA`（原有的 `BAB_DATA_ROOT`/`BAB_AGENT_ROOT`/`BAB_ENTITY` 保留）。
- **PBAB → 启动器**：`POST {BAB_LAUNCHER_URL}/v1/functions/register`（body `{kind,local,name}`，头 `X-Bab-Module: <id>`）；`unregister`（body `{id,reason}`）。token 不对 → 401，启动器不回显 token。
- **启动器 → PBAB**：`GET /health`，`POST /v1/detail|run|append|execute`，body 为 JSON 对象，响应也必须是 JSON 对象；401 提示“token 不匹配”、404 提示“没实现该动词”、5 秒超时提示“没响应”。
- **验收**：模组页「测试调用」对 `examples/pbab-http` 得到 health/detail/run 三行 ok；停掉模组后同按钮给出“没声明 port / 没有正在运行的端口”。

### 4.2 事件上行（P3）

- **PBAB → 启动器**：`POST {BAB_LAUNCHER_URL}/v1/modules/event`，头同注册（`X-Bab-Token` + `X-Bab-Module`），body：
  `{instance, text, intent?, actor?("user"|"agent"|"guest"), references?[], visibility?("agent"|"debug"), importance?, summary?}`
- **网关校验顺序**：模块存在 → 已绑定 → 已启用 → 实例存在 → 实例 `active` → `permissions[instance].context`；失败 403，`text` 空 400，内核不可达/拒收 502。
- **启动器 → 内核**：`POST {KernelURL}/v1/modules/event`，字段 `project=模组名`、`function=实例 kind`、`actor` 归一成 `用户/智能体/第三方`、`source="pbab:<id>"`、`knowledge=observed`；内核写 `entity/state/message_hub.jsonl`，失败 `{ok:false}`。
- **actor 归一**：`user→用户`、`agent→智能体`、`guest→第三方`；`hint` 仍然只是 `intent`，不是 actor。
- **可见性**：只允许 `agent`/`debug`，其余按 400 拒。
- **权限消费**：`context` 已消费；`memory`/`emotion` 已存储但**未消费**（记忆写入仍由 `MemoryWorthy` 判定，情绪/重要度只做提示）。
- **验收**：`pbab-http-demo` 启用后推 3 条（用户/智能体/第三方+hint），hub 得到 3 行，`project="HTTP 参考实现"`、`function="msg"`、`source="pbab:pbab-http-demo"`；关掉「进入上下文」后同样推送被拒，`logs/module_rpc.log` 出现 `REJECT … 实例没开「进入上下文」权限` 且 hub 不增行。

### 4.3 聚合与回复（P4）

- **触发**：只有 `actor=用户/第三方` 且 `intent≠hint` 的事件进聚合；`actor=智能体`（模组转述智能体自己的话）与 `hint` 只落 hub，不引发回复，避免自说自话。
- **窗口**：按 `模组 + 实例` 分组；`aggregate.windowMs`（默认 5000ms）内静默即 flush，`aggregate.maxBatch`（默认 20）即凑批 flush，`importance >= 3` 即急件 flush。
- **回话**：启动器 `POST {KernelURL}/v1/modules/reply`，带 `project/function/instance/description/prompt/events[]`；内核把 `description`、`agentPrompt`、本批事件拼进系统提示，复用最近的聊天上下文调一次模型，写下一行 hub（`actor=智能体`、`intent=reply`、`references=本批 eventId`、`source="pbab:<id>"`），返回 `{ok,reply,id}`。
- **回传**：启动器把 `{instance,reply,references}` 交给模组 `run`；失败只记 `回传模组失败`，不撤 hub 里已写下的回复。
- **日志**：`OK reply <instance> id=<hubId> refs=<n>`、`REJECT 回复失败：…`、`REJECT 回传模组失败：…`。
- **验收**：同一实例两条事件在 5 秒内到达，只产生一条回复且 `references` 含两条 eventId；单测 `module_aggregate_test.go`（窗口内 2 条 → 1 次内核调用、1 次 run 回传；agent/hint 不入窗）。

## 5. 测试

`module_functions_test.go`：归一化（trim、endpoint 小写）、缺 name/重复 key/坏动词拒绝、旧包无 functions 照常读；以及实例注册→待审批→批准/拒绝（含拒绝冷却与 removed 恢复原 id）、三权限持久化与注销失效、`bindings.json` v1→v2 迁移、清单新字段（能力/registration/page/view 引用）校验。

`module_rpc_test.go`：假模组（httptest）跑 health/detail/run；未运行时报端口缺失、端口没人监听时报“连不上”；回调网关的 401、注册进待审批、注销三例。
