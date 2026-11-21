# Hub v2：事件流、可写记忆与只读观察

> 对应 `hub.go`、`emotion.go` 的 notice、`kernel.go` 的 `record/drainNotices`。
> 上一版只有 `at/project/function/actor/text` 五个字段，写入点也只有聊天的两条。

## 1 一条事件长什么样

```json
{
  "seq": 42,
  "id": "20261121T161519-42",
  "at": "2026-11-21 16:15",
  "project": "BAB",
  "function": "聊天",
  "actor": "用户",
  "text": "今天好累",
  "knowledge": "told",
  "importance": 2,
  "visibility": "agent",
  "memory": "write",
  "cooldown": "",
  "source": "chat"
}
```

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `seq` | 单调递增 | 重启后从文件最后一行恢复，不重置 |
| `id` | `<时间戳>-<seq>` | 便于按 id 引用 |
| `knowledge` | `interoception` / `observed` / `told` / `capability` / `inferred` | 这条信息她是怎么知道的 |
| `importance` | 0–3 | 3 可以绕过冷却 |
| `visibility` | `agent` / `debug` | `debug` 永远不进提示词、不写记忆 |
| `memory` | `write` / `digest` / `skip` | 见第 2 节 |
| `cooldown` | 任意键 | 同键 10 分钟内只收第一条（`importance=3` 除外） |
| `source` | `chat` / `emotion` / `smallbrain` / `lifecycle` / `stimulus` / `mod` | 谁写的 |

旧行没有新字段时读出来补默认：`knowledge=observed`、`visibility=agent`、`memory=skip`，所以历史 `message_hub.jsonl` 不需要迁移。

## 2 记忆三级

| 级别 | 含义 | 现在谁会写 |
| --- | --- | --- |
| `write` | 进当天记忆文件，第二天能被 recall 查到 | 用户说话、智能体回话、回忆行、相遇行 |
| `digest` | 不进记忆文件，只留给小脑摘要与提示词 | 情绪到提示线时的那一句、理智越过 ±70 |
| `skip` | 只留在这条流里给人看 | 基质位移、系统整理记录、debug |

硬规则（`MemoryWorthy`）：

1. `text` 为空 → 不写；
2. `visibility == debug` → 不写；
3. `knowledge == inferred` → 不写（她猜的、别人转述的猜测都不算事实）。

再加一层分类（`classifyMemory`）：`聊天`/`回忆` 默认 `write`，`大脑` 默认 `digest`，其余 `skip`。

## 3 写入点一览

| 位置 | function | actor | knowledge | importance | memory |
| --- | --- | --- | --- | --- | --- |
| `Chat` 用户消息 | 聊天 | 用户 | told | 2 | write |
| `Chat` 智能体回复 | 聊天 | 智能体 | observed | 2 | write |
| 回忆回复 | 回忆 | 智能体 | interoception | 2 | write（**总结**，不是原文） |
| 相遇行 | 大脑 | 智能体 | interoception | 2 | write（`cooldown=meet`，只一次） |
| 情绪到提示线 | 大脑 | 智能体 | interoception | 2 | digest（`cooldown=emotion:<台词>`） |
| 理智越过 ±70 | 大脑 | 智能体 | interoception | 2 | digest（`cooldown=reason:high/low`） |
| 基质单次位移 ≥0.10 | 大脑 | 智能体 | interoception | 1 | skip（`cooldown=substrate:<键>`） |
| 小脑整理完成 | 系统 | 智能体 | capability | 1 | skip |

## 4 回忆写的是总结

`recallMemoryLine(reply, label)`：

1. 去掉 `〖…〗`、`【…】` 动作；
2. 去掉开头的「我想起来了 / 我想起来 / 我想起了 / 我记得 / 嗯，」；
3. 只取第一句（`。！？!?`）；
4. 折叠空白，超过 60 字截断并加「…」；
5. 空的话回落成「我又想起了一阵，但没抓住细节。」；
6. 有窗口标签时输出 `关于<标签>：<总结>`。

所以记忆里不会出现「用户问 → 整段回答」的原文复制，只有一条事件总结。

## 5 只读观察

- 日志页第二张卡「事件流（只读）」：时间、功能、人物、级别徽章、正文，可勾「只看写记忆的」；
- `AppService.HubEvents(limit)` 只读，不改文件、不进提示词；
- CLI：`betteraibridge.exe --hub-stats <slug> [--days 7]` 输出按 `function + memory` 分组的计数，用来发现「记忆里堆了太多垃圾」。

## 6 测试

`hub_v2_test.go` 12 例：seq/id 递增、旧行默认、冷却与 importance=3 绕过、分类、可写规则、统计分组、聊天事件字段、回忆不是原文、回忆压缩、情绪 notice 是 digest、基质 notice 是 debug、JSON 字段齐全。

## 7 还没做

- 模组事件接入（`source=mod`）——按用户要求放最后；
- 长句分段发送（旧版 `split_reply`：`max_len=42`、`max_parts=3`、动作只认全角〖〗）；
- 事件流的按天/按功能筛选（现在只有「只看写记忆的」一个开关）。
