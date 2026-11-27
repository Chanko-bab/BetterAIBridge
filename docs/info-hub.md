# 信息统筹（Info Hub）与桥壳

本文描述 v0.7.0-dev 里信息统筹的**规则**与**能力**，以及模组桥在这一版的「壳」。
桥的完整协议在 `模组安装方案.txt`，这里只实现启动器能自洽的那部分。

## 1. 定位

一条事件只有一种写法：

```
[时间][项目][功能][对象]：事件
```

- 时间：`2026-11-27 22:14`（记忆文件里用 `[HH:MM]`，日期在文件名与首行）。
- 项目：`BAB`（启动器自身）、`system`（将来）、`<模组项目名>`（桥接入后）。
- 功能：启动器内置 `聊天 / 回忆 / 大脑 / 系统`；模组各自注册。
- 对象：`用户 / 智能体 / 第三方昵称`（旧文档里的「人物」）。
- 冒号用全角，字段之间不加空格。

所有来源（聊天、回忆、情绪/相遇/小脑回执、系统）都经 `Hub.Emit` 写入
`entity/state/message_hub.jsonl`，没有第二条写入口。

## 2. 意图与能力

节点声明**能力**，事件声明**意图**，两者分开：

| 能力 | 含义 | 启动器内置 |
|---|---|---|
| `callable` | 可被调用（工具/模组功能） | 暂无 |
| `replyable` | 可进入回复 | 聊天、回忆 |
| `hint_only` | 只作上下文，不期待回复 | 大脑、系统 |

| 意图 | 去向 | 写记忆 |
|---|---|---|
| `call` | 调用路由（未接入） | 否 |
| `reply` | 进入对话回复 | 由功能的默认级别决定 |
| `hint` | 只进上下文池 | 默认不写（降为 `digest`） |

默认意图按功能推导：聊天/回忆 → `reply`，大脑/系统 → `hint`；调用方可以显式覆盖。

## 3. 记忆分级

| 级别 | 含义 |
|---|---|
| `write` | 追加到 `entity/memory/YYYY.MM.DD.txt` |
| `digest` | 只留在 hub，供小脑将来整理 |
| `skip` | 纯管道，不参与任何记忆 |

硬规则：

1. `visibility=debug` 的事件**永不**写记忆，即使调用方写了 `Memory=write`。
2. `intent=hint` 且调用方没指定记忆级别时，若功能默认是 `write`，降为 `digest`。
3. 显式 `Memory=write` 会被保留——前提是写记忆的那段代码**已经**把行写进了记忆文件（相遇行是唯一例子）。

## 4. 冷却、序号、引用

- 冷却键 `cooldown` 相同且 10 分钟内重复 → 丢弃；`importance=3` 可突破。
- `seq` 单调递增，重启后从文件里最后一条恢复；`ID = 20261127T221401-42`。
- `references` 记录「这条回复是由哪些事件触发的」，目前只有回忆层预留，尚未自动填充。

## 5. 启动器内置功能表

| 功能 | 能力 | 默认意图 | 记忆 |
|---|---|---|---|
| 聊天 | replyable | reply | write |
| 回忆 | replyable | reply | write |
| 大脑 | hint_only | hint | digest |
| 系统 | hint_only | hint | skip |

## 6. 模组桥的壳

`module.json` 可选一个 `bridge` 块：

```json
{
  "id": "qq",
  "name": "QQ",
  "version": "0.6.5",
  "bridge": {
    "project_id": "QQ",
    "display_name": "QQ 模组",
    "introduction": "把 QQ 消息接进来",
    "prompt": "……",
    "permissions": ["memory.write"],
    "functions": [
      {
        "id": "qq_chat",
        "displayName": "QQ 聊天",
        "capabilities": ["replyable"],
        "defaultIntent": "reply",
        "memory": "write",
        "aggregateMs": 8000,
        "maxBatch": 20
      }
    ]
  }
}
```

校验规则（`bridge.go`）：

- `project_id` 必填、≤32 字、不带空格与方括号，且全局唯一（不同模块不能抢同一个项目名）。
- 至少注册一个功能；功能 id 在模块内唯一。
- `capabilities` 只能取 `callable/replyable/hint_only`，且至少一个。
- `defaultIntent` 只能取 `call/reply/hint`；`memory` 只能取 `write/digest/skip`。
- `aggregateMs` 0–60000、`maxBatch` 0–200。

这一版只做**注册与校验**：不启动模组进程、不发令牌、不联网、不做调用路由、不做聚合窗口。
桥的「只读可见」位置在日志页的「功能与桥（壳）」卡。

## 7. 可观测

- 日志页「信息统筹（只读）」：按 项目→功能 分组，意图/记忆徽章，回复/提示/调用/写记忆 四个筛选，关键词搜索。
- 日志页「功能与桥（壳）」：启动器四个功能 + 每个模块声明的功能 + 校验问题。
- CLI：`--hub-stats <slug> --days N` 输出按功能/记忆级别的计数。

## 8. 这一版没做

- 聚合窗口与 `maxBatch` 的运行时行为（配置只是被校验与展示）。
- `call` 意图的调用路由、工具注册。
- 模组进程、令牌鉴权、`/bridge/*` 端点、push 事件。
- `references` 的自动回填。
