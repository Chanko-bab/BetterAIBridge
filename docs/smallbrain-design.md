# 小脑（SmallBrain）设计

> 状态：v1 已实现（2026-11-20）。代码：`smallbrain.go`、`smallbrain_test.go`；
> 接线：`kernel.go` 的 `maybeDigest` / `DigestMemory`；命令行：`--digest-memory`。
> 相关：`docs/memory-store-design.md`（记忆只追加）、`docs/emotion-substrate-design.md`
> （基质）、`docs/prompt-layers.md`（第 5 层摘要）。

## 1. 它是什么

小脑是一个**只读记忆、只写摘要**的受限模型调用。它：

- 读 `entity/memory/*.txt`（原文），
- 调一次（太大时分块）模型，把这段时间压成 ≤1500 字，
- 写一份新的 `entity/memory/_summary/YYYY.MM.DD.HHMM.md`。

它不读人格、不读聊天上下文、不读情绪状态、不写记忆原文、不改任何已有文件。
大脑（`Kernel`）每轮只读**最新一份摘要**放进提示词第 5 层，两边没有共享的会话状态。

## 2. 隔离契约

| 方向 | 允许 | 禁止 |
|---|---|---|
| 小脑读 | `entity/memory/*.txt` | persona、chat.jsonl、emotion/state.json、hub |
| 小脑写 | `_summary/` 新文件、`entity/state/smallbrain.json` | 任何 `*.txt` 原文、旧摘要 |
| 大脑读 | 最新一份 `_summary/*.md` | 全部摘要、小脑的中间结果 |
| 大脑写 | 自己的记忆行 | 摘要文件 |

模型槽位也分开：`llm.json` 的 `small_model` 留空时回落到主模型，但**输入输出仍然只有上面这一条**。
两次调用之间不保留任何上下文。

## 3. 触发

按**记忆总量**（`entity/memory/*.txt` 的字节和），不按天：

1. 第一次：总量 ≥ **450 KB** 时整理一次；
2. 之后：每再增加 **200 KB**（总量 ≥ 上次整理时的总量 + 200 KB）整理一次；
3. 每次成功后把 `lastBytes = 当时总量`、`nextBytes = 总量 + 200 KB` 写进 `smallbrain.json`。

为什么是字节而不是条数：记忆行长短差很多，字节最接近「模型要读多少」。
450 KB ≈ 15 万汉字 ≈ 9–10 万 token，一次放不进 64K 上下文，所以必须分块（见 §4）。

## 4. 输入怎么选、怎么切

- **整份日文件**：从最新一天往前累加，直到覆盖「本次新增字节数」（`总量 − lastBytes`）。
  不把一天的文件切一半放进请求，避免摘要从半句话开始。
- **分块**：单块 ≤ **60,000 字**（约 4 万 token）。超出就
  「每块先压 3–6 行要点（map）→ 把要点合并成最终摘要（reduce）」。
- 提示词里只有三样东西：受限 system（见下）、分段编号、原文。
  没有用户名、没有人格、没有「你现在是……」这类角色设定。

受限 system（摘录）：

> 你是一个只做记忆整理的助手。你不扮演任何角色，不写对话，不猜测气氛，不评价用户。
> ……用第一人称「我」写，只写她当时确实知道的事；保留人物、承诺、偏好、正在做的事、
> 还没结束的事；不写数字评分、不写系统或提示词……

## 5. 输出

- 文件名 `_summary/YYYY.MM.DD.HHMM.md`，同一分钟重复时加 `-2`、`-3`，**永不覆盖**；
- 文件头 `# YYYY-MM-DD HH:MM 小脑整理`，正文 ≤1500 字；
- 只新建（`O_CREATE|O_EXCL`），不删除、不改写任何旧摘要。

## 6. 账本 `entity/state/smallbrain.json`

```json
{
  "schema": 1,
  "nextBytes": 650000,
  "lastBytes": 452000,
  "lastDigest": "2026.11.20.1156.md",
  "model": "deepseek-chat",
  "at": "2026-11-20T11:56:03+08:00",
  "calls": 3,
  "promptTokens": 42000,
  "completionTokens": 2600,
  "totalTokens": 44600,
  "callsByDay": { "2026-11-20": 3 }
}
```

`calls` 是**摘要次数**，`callsByDay` 记当天模型请求数（分块会 >1）。
token 用接口返回的 `usage`，拿不到就记 0，不估算。

## 7. 失败语义

- 模型报错 / 空回复 / 写文件失败：**不更新 state**，不改记忆，不留半份摘要；
- 下一次聊天结束时会再检查一次阈值，自动重试；
- 同一个智能体同时只允许一个整理任务（`running` 标志），并发触发直接跳过；
- 聊天永远不等摘要：`maybeDigest` 起后台 goroutine，超时 10 分钟。

## 8. 命令行

```powershell
# 手动跑一次（不看阈值，仍然要过 450k 才动）
bin\betteraibridge.exe --data devdata5 --digest-memory xiaolan

# 看它会不会跑（只读）
#   ShouldRun() 在壳里用；命令行跑一次就能看到 skipped/reason
```

输出是 JSON：`{skipped, reason, digest, path, files, chunks, model, tokens, bytes}`。

## 9. 测试

`smallbrain_test.go` 10 例：

- 未过阈值跳过且不写 state；
- 过阈值跑一次、摘要落盘、state/账本正确、第二次仍跳过；
- `small_model` 生效、留空回落主模型；
- 50 万字节触发分块与合并；
- HTTP 500 时 state 不前进、记忆字节不变、无摘要；
- 没有 Key 时明确报错；
- 同分钟两份摘要不互相覆盖；
- 切块按行、不丢字；
- 从新到旧整份取日文件；
- 日期文件名识别。

## 10. 不做什么（本版边界）

- 不做记忆检索 / recall 工具（那是「要求回忆」时的下一步）；
- 不做情绪摘要（情绪由 `emotion.go` + `brain.go` 自己走，小脑只碰记忆）；
- 不在 UI 里显示摘要正文（只在提示词里用）；
- 不做自动调参：阈值是先验值，等真实用量再调。
