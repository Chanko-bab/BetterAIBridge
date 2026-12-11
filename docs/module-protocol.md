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
| 注册入口（PBAB → 启动器 的 HTTP 调用） | **未接**：启动器侧实现已就位，但还没有 HTTP 监听/鉴权入口，也没有 PBAB 侧的调用端 |
| `detail/run/append/execute` 的 RPC 调用 | **仅有声明与展示**：启动器还没真的发这四个动词；等第一批真实 PBAB 时再按需接（届时补请求/响应 schema 与超时） |
| 绑定三态 / 配置 / 日志 | 见 `module-binding.md`、`module-settings.md`、`module-log.md` |

权限存储：`bindings.json` 的 `permissions[instanceID] = {context,memory,emotion}`；注销实例时权限一并删除。启用开关与“停用即停进程”也记在这份绑定态里。

## 5. 测试

`module_functions_test.go`：归一化（trim、endpoint 小写）、缺 name/重复 key/坏动词拒绝、旧包无 functions 照常读；以及实例注册→待审批→批准/拒绝（含拒绝冷却与 removed 恢复原 id）、三权限持久化与注销失效、`bindings.json` v1→v2 迁移、清单新字段（能力/registration/page/view 引用）校验。
