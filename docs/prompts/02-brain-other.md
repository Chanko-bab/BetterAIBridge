# 02 · 脑模型、辅助判断与其它非主聊天提示词

> **后续归类说明（2026-12-21）：** 按用户正式四类模型规范，主动开口、查询第二跳、模组事件回复都是**智能体**角色的调用场景，不应另算脑模型分支。本卷保留先前按调用来源归档的正文方便对照；权威角色归类与缺口见 [00-按四类模型重审.md](00-按四类模型重审.md)。

> **2026-12-23 补记（记忆 / `[回忆]`）：** §3 的 `recallGateSystem` 是用户对话侧旧闸门；System 首句已随 `[回想]`→`[回忆]` 改名改为「让智能体回忆过去的事」（下方 §3.2 已同步）。`[回忆]` 窗口（工具 `recall`）不再依赖这个闸门：它可按总目 / 日期 / 功能 / 关键词查询，结果写成第一人称 `[回忆][我]`（`MemorySkip`、`source=recall-result`），不再写 `[回忆][结果]`；旧 `mine` / `# 我想起来了` 自动召回层已退场。Memory 统计统一为 `MemoryTotals`（时间线条目 + 旧日日志行）。详见 [docs/memory-catalog.md](../memory-catalog.md) 与全量总集 2026-12-23 补记。

> 审计对象：`E:\MyProgram\BetterAIbridge-GO版\BetterAIBridge`
> 审计版本：分支 `feat/head-amplitude-budget`，HEAD `2924c23d80614c651843bda64ba4ab37ea7965e4`；本卷所引源码均与该 HEAD 一致。
> 范围：脑模型／辅助判断，以及不属于「主聊天、身体动作BAB主页、保姆」的其它生产提示词。
> 方法：只读静态审计生产 `.go` 源码与提示词来源；未运行模型，未改源码。

**约定**

- **生产调用**＝从真实启动路径或真实 UI 控件可达；会另行标明默认配置是否关闭。
- **仅测试／开发评估**＝只在 `_test.go`、开发模拟器或离线预览里可达。本卷将特别区分；`braineval.go` **不是**只有评估／测试才调用，见 §4。
- `{{...}}` 是本清单标注的运行时插值；`[可选…]` 是标注，不会原样发送。提示词正文都在 `text` 围栏内，正文中的中文引号、破折号、减号均按源码保留。
- 行号对应上述 HEAD。

## 0. 全仓调用点总清单

### 0.1 先看结论

- 生产 `.go` 一共 **21 个直接模型调用表达式**：`callChatCompletion` 12 处、`callSmallModel` 8 处、`callChatCompletionVision` 1 处。全部外部 LLM 请求最终都是 `POST {BaseURL}/chat/completions`（三个 helper 内部各有一份 HTTP 实现）；没有发现第四套聊天模型 HTTP 客户端或前端直连模型。
- 排除主聊天 1 处、`body_model.go` 1 处、`nanny.go` 5 处后，**本卷非保姆范围有 13 处调用点**：其中 12 处当前生产可达，1 处（`reflectOnce`）当前全仓无调用方。另有 1 处 **立绘接线视觉模型边界角色**（`wiring_ai.go`，功能名含“保姆 AI 接线”）；提示词全文归入 [03-action.md](03-action.md) §2，本卷 §12 只留索引，避免重复。
- 使用**主配置 `model`** 的辅助角色：`queryToolHop` 二次回灌、模组回复、主动开口；以及两个「名义上叫小脑、实际走主模型」的反思入口（`reflectOnEval` / `reflectOnce`）。
- 使用**小模型槽位 `small_model`，空则回落 `model`** 的角色：SmallBrain（小脑整理）、记忆压缩管线、回忆闸门、BrainEval 情绪裁判、自激内心话。
- `relation_observer` 是例外：**只读 `small_model`，为空直接不调，不回落主模型**。
- 小脑 `_summary` 摘要目前**没有进入主聊天提示词**：当前主聊天构造提示词时 `memory` 实参传的是空串，`readMemoryDigest` 无调用方；它只落盘并在记忆统计／设置里展示。详见 §1、§13。

### 0.2 所有直接调用点（21 处）

| ID | 调用点 | helper | 实际模型槽位 | 归属与状态 |
|---|---|---|---|---|
| C01 | `kernel.go:612` | `callChatCompletion` | `model`（主） | 主聊天；**本卷排除**（主卷） |
| C02 | `nanny.go:68` | `callChatCompletion` | 草稿 `model`（主） | 保姆·连通性测试；**排除** |
| C03 | `nanny.go:276` | `callChatCompletion` | 草稿 `model`（主） | 保姆·说话方式生成；**排除** |
| C04 | `nanny.go:305` | `callChatCompletion` | 草稿 `model`（主） | 保姆·人格四段生成；**排除** |
| C05 | `nanny.go:445` | `callChatCompletion` | 草稿 `model`（主） | 保姆·称呼建议；**排除** |
| C06 | `nanny.go:573` | `callChatCompletion` | 草稿 `model`（主） | 保姆·自定义性格情绪底子；**排除** |
| C07 | `proactive.go:345` | `callChatCompletion` | `model`（主） | **本卷 §10**；生产，默认关闭＋dry-run |
| C08 | `reflect.go:243` | `callChatCompletion` | `model`（主） | **本卷 §5**；`reflectOnEval`，生产可达 |
| C09 | `reflect.go:307` | `callChatCompletion` | `model`（主） | **本卷 §5**；`reflectOnce`，当前无调用方 |
| C10 | `relation_observer.go:125` | `callChatCompletion` | **仅 `small_model`** | **本卷 §6**；生产可达 |
| C11 | `relation_tool.go:252` | `callChatCompletion` | `model`（主） | **本卷 §7**；查询工具第二跳，生产可达 |
| C12 | `kernel.go:1504` | `callChatCompletion` | `model`（主） | **本卷 §9**；模组回复，生产可达 |
| S01 | `body_model.go:116` | `callSmallModel` | `body_model → small_model → model` | 身体动作BAB主页；**本卷排除** |
| S02 | `braineval.go:325` | `callSmallModel` | `small_model → model` | **本卷 §4**；生产可达（进程开关默认打开） |
| S03 | `kernel.go:672` | `callSmallModel` | `small_model → model` | **本卷 §3**；回忆闸门，生产可达 |
| S04 | `memory_pipeline.go:276` | `callSmallModel` | `small_model → model` | **本卷 §2**；生产可达 |
| S05 | `mind.go:193` | `callSmallModel` | `small_model → model` | **本卷 §8**；生产可达（同 §4 的开关） |
| S06 | `smallbrain.go:164` | `callSmallModel` | `small_model → model` | **本卷 §1**；单块／合并摘要 |
| S07 | `smallbrain.go:172` | `callSmallModel` | `small_model → model` | **本卷 §1**；分块摘要 |
| S08 | `smallbrain.go:180` | `callSmallModel` | `small_model → model` | **本卷 §1**；多块合并 |
| V01 | `wiring_ai.go:161` | `callChatCompletionVision` | `vision_model → model` | **边界**；正文见 [03-action.md](03-action.md) §2；本卷 §12 仅索引 |

### 0.3 公共传输层与配置

**`KernelConfig` 读取（`kernel.go:211-242` `readKernelConfig`）**

- 读取 `<agent>/entity/config/llm.json`；环境变量覆盖：`BAB_API_KEY`、`BAB_BASE_URL`、`BAB_MODEL`、`BAB_SMALL_MODEL`、`BAB_BODY_MODEL`（没有 `BAB_VISION_MODEL`）。
- `BaseURL` 为空回落 `https://api.openai.com/v1`；`Model` 为空回落 `gpt-4o-mini`。`SmallModel` 默认为空，各角色自行决定「空则回落 `Model`」。
- `k.config` 是 `NewKernel` 时读的快照；`SaveConfig`／`ReloadConfig` 才刷新。SmallBrain、记忆压缩管线、保姆接线在调用时重新 `readKernelConfig` 读盘。

**`callChatCompletion`（`kernel.go:1054-1118`）**

- `POST {BaseURL}/chat/completions`（若 `BaseURL` 已以 `/chat/completions` 结尾则不再拼接），`Authorization: Bearer {APIKey}`。
- 请求体只有 `model`＝`cfg.Model`、`messages`、`stream:false`。`messages` 先放非空 `system`，再放传入的 `history`；`at` 字段不发送。
- **不发送 `temperature`、`max_tokens`**。HTTP 客户端超时 60 秒；读取 `choices[0].message.content`，`TrimSpace` 后返回；空则报错。

**`callSmallModel`（`smallbrain.go:330-391`）**

- 同样是 `POST {BaseURL}/chat/completions`，`Authorization: Bearer {APIKey}`。
- 固定只发两条：`system`、`user`。请求体：`model`、`messages`、`stream:false`、`temperature:0.2`、`max_tokens:900`。
- HTTP 客户端超时 180 秒；读取 `choices[0].message.content` 并返回用量（token 只被 SmallBrain 记账，其它调用方忽略）。空回复／非 2xx 报错。

**`callChatCompletionVision`（`wiring_ai.go:318-378`）**

- `POST {BaseURL}/chat/completions`；`system` 是字符串，`user.content` 是数组：先 `{"type":"text","text":user}`，再依次追加 `image_url` data URL（JPEG，PNG 自动识别）。
- 请求体：`model`、`messages`、`stream:false`、`max_tokens:2000`、`thinking:{"type":"disabled"}`；无 `temperature`；超时 120 秒。

### 0.4 指定候选文件核对（哪些不直接调 LLM）

| 文件／入口 | 是否直接调 LLM | 事实与落点 |
|---|---|---|
| `module_conversation.go` | **否** | 会话列表／打开只读写 `conversations.json`；`ConversationReply`（307-336）调 `s.kernel.Chat` → 主聊天（C01），没有自己的提示词。 |
| `module_aggregate.go` | **否** | 只向本机 `POST {KernelURL}/v1/modules/reply`（226-281），最终模型调用是 `kernel.go:1504`（§9）。 |
| `relation_view.go` | **否** | `RelationLayer` 纯字符串拼接，≤300 字，在 `kernel.go:583-584` 作为主聊天提示词的「我和这个对象」层注入；`objectBlock` 只包 `# 我和这个对象`。没有模型调用。 |
| `relation_store.go`；`relation_tool.go:80-213` | **否** | 对象卡／日记读写、查询关系卡与功能目录都是本地数据读取；只有 `queryToolHop` 在拿到结果后做第二跳模型调用（§7）。 |
| `brain.go`、`emotion.go`、`recall.go`、`memlayers.go`、`memstore.go` | **否** | 情绪／基质／规则召回／记忆层拼接；没有模型 HTTP。`recallgate.go` 的模型部分由 `kernel.go:672` 发起（§3）。 |
| `live2d_prompt.go`、`live2d_actions.go`、`live2d_expr.go` | **否** | 立绘动作词表与标记解析，不调用聊天模型；身体动作BAB主页在 `body_model.go`（排除）。 |
| `nanny_feed.go`、`AppService.OpenNannyWindow`、`/wake up bab_nanny` | **否** | 保姆栏是本地事实汇总；整行命令只开窗，不写记忆、不进模型。保姆生成模型的 5 处全在 `nanny.go`（排除）。 |
| `stt.go:145`、`tts.go:335` | **否（非聊天提示词）** | 分别调兼容 `/audio/transcriptions`、`/audio/speech`；语音服务 HTTP，不是聊天补全，也没有这里的 system/user 提示词。 |
| `_test.go` 中的 httptest／假模型 | 仅测试 | `braineval_test.go`、`smallbrain_test.go`、`relation_observer_test.go`、`module_conversation_test.go` 等用本地假服务器验证；不构成生产提示词。 |

---

## 1. 小脑：记忆压成摘要（SmallBrain）

### 1.1 身份、触发、输入、模型、输出去向

- **调用点**：`smallbrain.go:164`（单块／合并）、`:172`（分块）、`:180`（多块合并）；`:331` `callSmallModel`。
- **状态**：**生产调用**。两条可达路径：
  1. **自动**：`kernel.go:876-898` `maybeDigest`。聊天回复收尾路径（普通回复 `:637`、澄清句 `:578`、无 Key 本地回复 `:608`）都会调用；`SmallBrain.ShouldRun` 要求 `entity/memory` 总量 ≥ `NextBytes`。初始阈值 **450,000 字节**，每整理一次把下一次阈值设为 `total + 200,000`。后台 ctx 10 分钟。
  2. **CLI**：`--digest-memory <slug>`（`main.go:42,133-146`）直接 `Kernel.DigestMemory` → `SmallBrain.Run`，ctx 10 分钟。这是操作者命令，不是测试专用。
- **不是 SmallBrain 的入口**：设置页「立即整理一次」`AppService.DigestMemoryNow`（`appservice.go:445-457`）实际调 `Kernel.FoldMemoryNow` → **记忆压缩管线**（§2），不调用 SmallBrain；函数注释/文档里的「小脑跑一轮」与实现不符。见 §13。
- **并发**：`SmallBrain.Run` 自带互斥，已有任务则返回 `skipped: 已经有一个整理任务在跑`；记忆不足阈值返回 skipped；原文为空返回 skipped；失败不推进 state，下一次重试。
- **输入来源**：只读 `<agent>/entity/memory/`，按文件名 `YYYY.MM.DD.txt` 取日文件，新→旧整份累加，直到覆盖 `total - LastBytes`；只读记忆原文，不带人格、聊天历史、情绪。将文本按行切成 ≤60,000 runes 的块（尽量不切断一行）。`state` 在 `entity/state/smallbrain.json`。
- **模型**：调用时重新读 `llm.json`；`small_model` 非空用它，否则 `model`。必须有 `APIKey`。走 `callSmallModel`：`temperature:0.2`、`max_tokens:900`、HTTP 超时 180 秒。
- **输出给谁**：清理并截到 **1500 runes**，新建 `<agent>/entity/memory/_summary/YYYY.MM.DD.HHMM.md`（不覆盖已有文件，同名加 `-2`…；文件头 `# YYYY-MM-DD HH:MM 小脑整理`）。更新 `smallbrain.json`（模型、用量、日调用数）。自动路径成功后额外写一条 hub：`[大脑][我]：（我把最近这段记忆理了理）`，`MemorySkip`，`Source:"smallbrain"`。
- **当前消费端**：`AppService.MemoryStats` 的 `digest`、`AppService.MemoryDigest`（`appservice.go:405,439-440`）从 `_summary` 取最新摘要给设置／详情；归档会复制 `_summary`。**主聊天当前没有用它**：`kernel.go:584,589` 调 `BuildPromptWithObjectAndBody` 时 `memory` 参数传 `""`，`prompt.go:449 readMemoryDigest` 没有调用方，`prompt.go` 的 `memory` 层因此为空。也就是说角色仍在生产调用，但当前输出不进入主提示词。

### 1.2 角色 A：单块摘要／多块最终合并

**System（`smallBrainSystem`，`smallbrain.go:29-37`；单块与多块合并共用）**

```text
你是一个只做记忆整理的助手。
你不扮演任何角色，不写对话，不猜测气氛，不评价用户。
你收到的是一段时间里记下来的流水账，每行格式是 [日期][时间][项目][功能][人物]：正文。
请把它压成一段给同一个人以后翻看的摘要：
- 用第一人称「我」写，只写她当时确实知道的事；
- 保留人物、承诺、偏好、正在做的事、还没结束的事；琐碎寒暄可以丢；
- 不写数字评分、不写系统或提示词、不写「记忆库」「摘要」这类词；
- 按时间顺序，3–12 行，每行一句话，总数不超过 1500 字；
- 只输出摘要正文，不要标题、不要代码块、不要解释。
```

**User——单块（`chunks == 1`，`smallbrain.go:164`）**

代码：`"以下是这段时间记下来的事：\n\n" + chunks[0]`

```text
以下是这段时间记下来的事：

{{chunks[0]：整段流水账原文}}
```

**User——多块合并（`chunks > 1`，`smallbrain.go:180-181`）**

代码：`"以下是同一个人这段时间的要点片段，请合并成一段完整的摘要：\n\n" + strings.Join(parts, "\n\n")`。每一块先由 §1.3 生成要点，`parts` 按块序，以两个换行连接。

```text
以下是同一个人这段时间的要点片段，请合并成一段完整的摘要：

{{parts[0]}}

{{parts[1]}}
...
```

### 1.3 角色 B：分块压要点（仅 `chunks > 1` 时逐块调用）

**System（`smallBrainChunkSystem`，`smallbrain.go:39-41`）**

```text
你是一个只做记忆整理的助手。你不扮演任何角色，也不和用户对话。
下面是一段流水账的一个片段，请压成 3–6 行第一人称要点，只保留人物、承诺、偏好、正在做的事和没结束的事。
不要标题、不要解释，只输出要点正文。
```

**User（`smallbrain.go:172-173`）**

代码：`fmt.Sprintf("第 %d/%d 段：\n\n%s", i+1, len(chunks), c)`

```text
第 {{i+1}}/{{len(chunks)}} 段：

{{c：第 i 块原文，≤60,000 runes}}
```

### 1.4 解析与约束

- 三处都只取 `choices[0].message.content`，无 JSON 或分隔符要求。
- `Run` 对最终摘要做 `strings.TrimSpace` 后按 rune 截到 1500；空摘要报错「小脑返回了空摘要」。
- 分块调用任意一块失败则整次失败，不写摘要；合并结果为空同样失败。
- 摘要由代码加文件头、写 `_summary`；不是模型输出的一部分。

---

## 2. 记忆压缩管线：当日流水摘要（memory_pipeline）

### 2.1 身份、触发、输入、模型、输出

- **调用点**：`memory_pipeline.go:276`（`callSmallModel`）；提示词常量在 `:252-257`。
- **状态**：**生产调用**，可选并带规则兜底。
- **触发**：
  - `Kernel.StartMemory`（`kernel.go:817-822`）在 `runAgent` 启动时调用；立即 `Tick` 一次，之后每 **10 分钟**一次（`memory_tick`）。
  - 每次助手消息落盘后 `appendAssistantWith` 在 `kernel.go:929-931` 异步 `Tick` 一次。
  - 跨天滚动、补跑；设置页「立即整理一次」`DigestMemoryNow` → `FoldMemoryNow`（`memory_pipeline.go:487-494`）强制 `flushLocked(..., force=true)` 再折旧摘要。
  - 默认 `MemoryConfig{Enabled:true, UseModel:true, BufferEvents:40, BufferRunes:3000, DailyRunes:1600}`；配置在 `<agent>/entity/config/memory.json`。`Enabled=false` 完全不跑；`UseModel=false` 只走规则压缩。
  - 非跨天的普通 `Tick` 只有在待压事件数 ≥`BufferEvents`（默认 40）**或**估算 runes ≥`BufferRunes`（默认 3000）时压；跨天／`FoldNow` 强制压。
- **输入来源**：`hub.Recent(2000)` 中序号 > `LastSummarizedSeq` 的事件；剔除 `VisibilityDebug`、功能不在 `memRoundFunctions` 的事件、空文本。每条先经 `localizeEventText` → `simpleEventLine(agent, e.LineWith(agent))`，把
  `[YYYY-MM-DD][HH:MM][项目][功能][对象]：正文` 收成 `YYYY-MM-DD HH:MM 对象：正文`；最后整段按 rune 截 **6000**。不读人格或聊天历史快照；输入就是待压 hub 行。
- **模型**：调用时重读 `llm.json`；`small_model` 非空否则 `model`；需 Key。走 `callSmallModel`（`temperature:0.2`、`max_tokens:900`），外层 ctx 12 秒。
- **输出给谁**：`cleanSummaryLines(out, 8, DailyRunes)` 清洗后追加到 `<agent>/entity/memory/daily/YYYY.MM.DD.md`，每行前加 `- `；更新 `entity/state/memory.json`。每日摘要由 `MemLayers.SummaryBlock` 读入主聊天提示词的「信息统筹日志摘要」层（`kernel.go:538,584`）；旧日摘要还会折叠到 `mine.jsonl`（[我的记忆]）。失败、无 Key、超时、空返回 → `ruleCompressEvents` 规则压缩，不阻塞聊天。

### 2.2 提示词全文

**System（`memoryCompressSystem`，`memory_pipeline.go:252-257`）**

```text
你是记忆整理器。把下面的流水压成给当事人以后翻看的摘要：
- 第一人称「我」，其他人用流水里对他们的称呼；
- 每行一句，最多八行，同一件事合并成一行；
- 只留人物、承诺、偏好、正在做的事、还没结束的事；
- 状态、网络、报错、调试、数字都不要；
- 不要标题，不要编号，不要解释，只输出正文行。
```

**User（`memory_pipeline.go:268-276`）**

无固定前缀、无 JSON 包装；每条事件一行，整段 trim 到 6000 runes：

```text
{{事件 1：YYYY-MM-DD HH:MM 对象：正文}}
{{事件 2：YYYY-MM-DD HH:MM 对象：正文}}
...
```

### 2.3 解析与约束

- `cleanSummaryLines`（283-307）：`TrimSpace`；去首尾三反引号围栏；逐行去空白、去行首 `-*0123456789.、) `；每行超 120 runes 截断；最多 8 行；若拼接后超过 `DailyRunes`，保留前 `len(lines)/2+1` 行。没有模型 JSON 约束。
- 失败时 `p.state.Failures++`，走规则压缩；若规则压缩结果也为空，仍会把 `LastSummarizedSeq` 推进到本批最后事件，避免重复压同一批。

---

## 3. 回忆判断闸门（recall classifier）

### 3.1 身份、触发、输入、模型、输出

- **调用点**：`kernel.go:672`（`classifyRecall`）；`callSmallModel`；system 在 `recallgate.go:196-207`。
- **状态**：**生产调用**，条件触发。
- **触发**：每条主聊天用户输入先 `PlanRecall(text)`（纯规则）。只有结果 `Kind == "maybe"` 才调模型——即：没有否定词、不是祈使提醒、没有明确回忆线索词，但有时间或对象线索且是问句。有明确线索（`direct`）或只有线索无实质（`clarify`）都不调模型。`classifyRecall` 按原句文本缓存；成功和失败都写缓存（失败写规则结果），所以同句不重复调用。
- **输入来源**：当前用户原句 `text`；`recent`＝`k.memLayers.LiveWindow(k.hub.Recent(12), k.agent, time.Now())`。此调用发生在当前用户事件写入 hub **之前**（`kernel.go:504-515`），因此 `recent` 只含先前事件；当前句另放在「这一句」。模型调用外层 ctx 2.5 秒。
- **模型**：`small_model` 非空否则 `model`；需 Key；`callSmallModel`（`temperature:0.2`、`max_tokens:900`）。无 Key 直接返回规则计划。
- **输出给谁**：`parseRecallGate` 得到 `RecallPlan` 返回给聊天回合，决定是否读旧事、读哪段、如何组装主聊天提示词；只有模型改变规则判定的 `Kind` 时额外写一条 hub「直觉」：`[直觉][我]：我觉出她在问过去的事。` 或 `我觉出她不是真的在问过去。`（`FuncSmallBrain`，`Source:"intuition"`，不直接发给用户）。

### 3.2 提示词全文

**System（`recallGateSystem`，`recallgate.go:196-207`）**

```text
你是一个回忆判断器。看清这一句是不是在让智能体回忆过去的事，以及到底指哪件事。

只输出一个 JSON 对象，不要解释、不要代码块：
{"recall": true 或 false, "when": "原句里的时间词，没有就空", "about": "要回忆的那件事，两三个词", "why": "一句话理由"}

规则：
- 只是随口说「记得带伞」「别忘了吃饭」这类提醒，recall 为 false。
- 句子在说「我不记得了」「想不起来了」，recall 为 false。
- 只有真的在问过去的事，才 recall 为 true。
- about 必须是句子或材料里能对上的东西，不能自己编；对不上就留空。
- when 只能抄原句里出现的时间词，不能推算、不能补。
- 不要重复用户原句，不要把整句抄进 about。
```

**User（`kernel.go:669`）**

代码：`"最近的对话：\n" + recent + "\n\n这一句：" + text`

```text
最近的对话：
{{recent：与此前 hub 的 LiveWindow，可能为空}}

这一句：{{text}}
```

### 3.3 解析与约束

- `parseRecallGate`（`recallgate.go:217-252`）取输出第一个 `{` 到最后一个 `}` 做 JSON；无对象／坏 JSON → 返回原规则计划（实现先把 `out.From="model"`，坏输出仍直接返回；调用方继续按原 `Kind`；失败不会写直觉事件）。
- 字段：`recall bool`、`when string`、`about string`、`why string`。
- `recall=false` → `Kind:"skip"`、`Why:"model:no"`。
- `about` trim 后不足 2 runes，或命中 `recallStopTerms` 停用词 → `Kind:"clarify"`、`Why:"model:thin"`。
- 否则 `Kind:"direct"`；`about`→`Arg`；`when` trim 后超过 20 runes 视为无，回落规则抽到的 `base.When`；`Why:"model:"+why`。
- 无 JSON 代码块要求，但解析器能容忍前后杂字（取首尾花括号）。

---

## 4. 小脑情绪裁判（BrainEval）

### 4.1 身份、触发、输入、模型、输出

- **调用点**：`braineval.go:325`（`BraEval.Evaluate`）→ `callSmallModel`；system 在 `:41-58`；user 由 `:287-317 buildInput` 拼。
- **状态**：**生产调用，并非仅测试／开发评估**。`main.go:444` 在实际智能体进程 `NewKernel` 后调用 `kernel.EnableBrainEval(true)`；`BraEval.Enabled()` 返回「进程开关 `b.enabled` **或** `mind.json.enabled`」。因此生产进程启动后，即使 `mind.json` 默认 `{"enabled":false,"shadow":true}`，评估仍会调用模型；`mind.json` 的 `enabled` 与 `shadow` 只决定 `Writing()`（`enabled && !shadow`）是否真正 `ApplyBands` 写情绪，否则走 `PreviewBands` 只预览。**默认配置的实际行为是「调模型＋只预览＋记账」**。测试默认不调 `EnableBrainEval`，故不污染计数。
- **触发**：
  - `Kernel.Chat` 收到用户输入时 `noteBrainRound(text)`（`kernel.go:525`；`braineval.go:618-627`）追加一行 `[用户称呼]：正文`。
  - 助手回复经由前端回执后 `finishReply` → `appendAssistantWith`（`kernel.go:933`）调 `finishBrainRound` 追加 `[我]：正文`。
  - 一轮＝**两次「收到→回复」**（`roundExchanges >= 2`）才 `flushBrainRound("round")`；不足两次的半轮由 30 分钟定时器 `dropHalfRound` 丢弃；收到新消息会重置该定时器。`Enabled()` 为假或正文空白则不记。只覆盖正常聊天／回忆回复；主动开口直接写历史，不走 `finishBrainRound`。
  - `evaluateRound`（`braineval.go:682-758`）：需 Key 且 `hub.LastSeq()>0`；后台 goroutine，15 秒超时；同一 `seq` 有新旧去重 `beLatest`。
- **输入来源**：
  - `persona`＝`k.system`（`readPersona`，`persona.md`，最多 4000 runes；`buildInput` 再截前 **600**）。
  - `emo, reason`＝`k.emotion.DisplaySnapshot()`：12 情绪显示点（内部单位换算后保留 1 位小数）与理智值（保留 1 位小数）。
  - `hub`＝`hubLinesForEval(12)`：最近 6 小时内最多 24 条（`n*2`）hub 事件，去 `VisibilityDebug`，用 `e.LineWith(agent)` 原文，取最后 **12** 行。
  - `lastLine`＝上一次 `braineval.json` 记录的 `last.line`（若有），`buildInput` 截 60。
  - `round`＝上述本轮用户行与助手行，按追加顺序。
- **模型**：`small_model → model`；`callSmallModel`（`temperature:0.2`、`max_tokens:900`），ctx 15 秒。
- **输出给谁**：
  - 写 `entity/state/braineval.json`（calls/failures/last/recent 等）并追加 `entity/state/braineval.jsonl`。
  - 若 `Writing()`：按结果改情绪（`ApplyBands`）；否则只算预览（`PreviewBands`）。随后按最近 6 轮更新 `mind.json` 的暂停／恢复状态。
  - `thought := braEvalThought(res.Line)`；`Line` 空则用 `Why` 转成括号内的念头。
  - 若有 `thought`：写 hub `FuncSmallBrain`（直觉）Text≤80，`IntentHint`，`MemorySkip`，`Source:"intuition"`。
  - 若 `thought` 或 `summary` 非空：写 hub `FuncBrain`，Text 只放 `thought`（不带上限括号），数值摘要放 `Summary`（仅人看，不进提示词），`VisibilityAgent`，`MemorySkip`，`Source:"braineval"`。
  - `res.Reflect=true` → 触发 §5 的 `reflectOnEval`；`maybeSelfExcite` 只在 `Reflect=false` 时可能触发 §8。

### 4.2 提示词全文

**System（`braEvalSystem`，`braineval.go:41-58`）**

```text
你是一个情绪判断器，只为同一个角色服务。你不扮演角色，不写对话。
你收到的是：这个角色的人格节选、她现在的情绪读数、最近发生的事、以及这一轮对话（可能有一句，也可能有几轮）。
请判断：这一轮对话让她哪些情绪往哪走、走多少，以及理智往哪走；按整轮合起来算，不要逐句叠加。

规则：
- 只判断「被影响」的方向和强度，不重设绝对值；没波动就输出空的 changes。
- 情绪只能用这 12 个键：快乐 joy、爱意 love、自豪 pride、愤怒 anger、焦虑 anxiety、恐惧 fear、悲伤 sadness、内疚 shame、厌恶 disgust、嫉妒 envy、惊讶 surprise、困惑 confusion。
- 每个键给整数档 1–5（正数=升高，负数=降低）：1 只用于轻微、低强度的波动；2–3 是常规档，普通事件请优先给 2 或 3；4–5 强弱档只用于确实强烈、非常在意的情绪，不要为了表现而轻易给 4–5 档。
- 一轮里所有情绪档位的绝对值加起来不超过 8；大多数日常回合用 1–3 档，只有真正在意的事才给 4–5 档。
- 示例：普通聊天或小进展给 1~2 档；明确被夸、被冷落等给 2~3 档；强烈争吵或重大打击才给 4~5 档。
- 理智 reason 给整数 −3…+3（负数=更乱、更正数=更稳）。
- why 写一句不超过 20 字的理由，只给开发者看。
- line 可选：只有她会有明显的自我感受时才写一句不超过 40 字的第一人称内心话；称呼对方用「对方」，不要出现「你/您/她/他/TA」，不要出现数字。
- reflect：只有当本轮最后一次是「智能体说」、且已经 2 分钟没人回时才写 true，其余一律 false。
- 只输出一个 JSON 对象，不要标题、不要解释、不要代码块之外的字。

输出格式：
{"changes":{"anger":2},"reason":-1,"why":"被直接否定","line":"他又这样说，我不太想接话。"}
```

**User（`BraEval.buildInput`，`braineval.go:287-317`）**

固定结构如下；`{{...}}` 是插值：

```text
【她是谁（节选）】
{{persona：TrimSpace 后按 rune 截 600}}

【她现在的情绪（显示点）】
anger 愤怒 {{emo["anger"]，格式 %.1f}}
anxiety 焦虑 {{emo["anxiety"]，格式 %.1f}}
confusion 困惑 {{emo["confusion"]，格式 %.1f}}
disgust 厌恶 {{emo["disgust"]，格式 %.1f}}
envy 嫉妒 {{emo["envy"]，格式 %.1f}}
fear 恐惧 {{emo["fear"]，格式 %.1f}}
joy 快乐 {{emo["joy"]，格式 %.1f}}
love 爱意 {{emo["love"]，格式 %.1f}}
pride 自豪 {{emo["pride"]，格式 %.1f}}
sadness 悲伤 {{emo["sadness"]，格式 %.1f}}
shame 内疚 {{emo["shame"]，格式 %.1f}}
surprise 惊讶 {{emo["surprise"]，格式 %.1f}}
reason 理智 {{reason，格式 %.1f}}

```

上述最后一行 `reason 理智 …` 结束后，按顺序插入以下可选段与必选段（各段前均有一个空行；段内每条末尾都有换行）：

[可选，仅 `len(hub)>0`]

```text
【最近发生（信息统筹，旧→新）】
{{hub[0]}}
{{hub[1]}}
...
```

[可选，仅 `TrimSpace(lastLine)!=""`]

```text
【她上一句内心话（只作参考，别顺着它继续放大）】
{{lastLine：原值按 rune 截 60（仅当 TrimSpace 非空时插入）}}
```

[必选，接在后面]

```text
【这一轮要判断的对话（旧→新）】
{{round[0]：TrimSpace}}
{{round[1]：TrimSpace}}
...

只输出 JSON。
```

排序与行组成依据：`buildInput` 将 `emotionKeys` 排序为上述字典序，逐行 `fmt.Sprintf("%s %s %.1f\n", key, emotionNames[key], emo[key])`；`round` 的每一行由 `noteBrainRound` 写成 `"["+slotLabel(agent, ActorUser)+"]："+TrimSpace(text)`，由 `finishBrainRound` 写成 `"["+slotLabel(agent, ActorAgent)+"]："+TrimSpace(text)`（`slotLabel` 对自己是 `我`，未设置昵称／昵称冲突时用户是 `用户`）。

### 4.3 解析与约束

- `ParseBraEval`（`braineval.go:218-268`）：允许围栏，取首 `{` 到尾 `}`；坏 JSON 报错，聊天不受影响。
- `changes` 只保留 `emotionKeys` 中的键；每值 clamp 到 `[-5,5]`，0 丢弃；按 `emotionKeys` 顺序累加绝对值，总和超过 **8** 的后续档位直接丢弃；`reason` clamp 到 `[-3,3]`；`why` trim 后按 rune 截 20；`line` 经 `sanitizeReflection`（含 `unwrapModelJSON`、去引号、折叠换行、按 rune 截 40；包含 `你/您/她/他/TA/ta` 则整句丢弃）；`reflect` 原样取 bool。
- 若 `changes` 为空、`reason==0`、`line==""` 且 `!reflect`，报「判断结果没有任何变化」；调用方只记失败，不写结果。
- 写入的 `summary` 由 `braEvalSummaryLine` 生成，例如 `愤怒 +2、理智 -1`；仅供人看，不进模型。

---

## 5. 反思／反刍：一句内心话（reflection）

### 5.1 两个入口，一个是真生产，一个是死路径

- **调用点**：`reflect.go:243`（`reflectOnEval`，生产可达）与 `reflect.go:307`（`reflectOnce`，当前全仓无调用方）。
- **状态**：
  - `reflectOnEval`：**生产调用**，由 §4 的 `evaluateRound` 在 `res.Reflect == true` 时 `go k.reflectOnEval(now)`（`braineval.go:753-755`）。
  - `reflectOnce` / `StartReflection`：**代码存在，但当前没有任何生产或测试调用方**；`main.go:469` 只有一段注释，实际没有调用 `StartReflection`。`reflectOnce` 里的「在线、沉默 2 分钟、20 秒检查」条件因此当前不生效。两类入口共用同一提示词，本卷一并保留，避免后续接线时遗漏。
- **模型（关键）**：两处都调 `callChatCompletion`，最终使用 **`cfg.Model` 主模型**，不是 `small_model`。虽然注释写「小脑」「written to the small brain」，实际模型槽位是主配置；HTTP 仍走通用聊天客户端（无 `temperature`/`max_tokens`），ctx 20 秒，需 Key。
- **触发／条件**：
  - `reflectOnEval(now)`（`reflect.go:218-264`）：从最近 24 小时 hub 找「最后一条 `FuncChat` 且 `Source=="chat"` 的智能体行，且其后没有更新的用户聊天行」；需 `LastReplySeq != seq`；距上次反思不足 10 分钟则跳过；无 Key 直接返回。注意此入口**没有**单独检查 `presence==online`，也没有显式检查「已满 2 分钟」——这些由 §4 提示词里的 `reflect` 规则让模型判断；`reflectCandidate` 只检查最后一条是否智能体、其后无用户。
  - `reflectOnce`（`reflect.go:284-335`）：`presence.State == PresenceOnline`；`reflectCandidate` 成立；`now - 最后智能体聊天时间 >= 2 分钟`；该 `seq` 未反思过；距上次反思 ≥10 分钟。失败时会把 `LastReplySeq` 设为当前 `seq` 并记 `LastAt`，避免每 20 秒重试。
- **输入来源**：只有 `reflectionSystem(agent)` 与固定 user 句；不带人格正文、历史、hub、记忆。`name`＝`TrimSpace(a.Name)`，为空回落 `这个智能体`。
- **输出给谁**：`sanitizeReflection` → `ensureQuestion` → 若失败／空则按入口处理；成功后写 hub：`Function:FuncBrain`、`Actor:ActorAgent`、`Text:line`、`KnowledgeInteroception`、`Importance:1`、`MemorySkip`、`VisibilityAgent`、`Source:"reflect"`。**不发到聊天、不写长期记忆**；只在信息统筹／提示词可见，供之后读取。`reflectOnEval` 成功写完后还要再确认模型思考期间没有新用户聊天；若已有新消息则丢弃。

### 5.2 提示词全文

**System（`reflectionSystem(agent)`，`reflect.go:117-128`；`{{name}}` 为插值）**

```text
你在写{{name}}的内心独白。
刚说完一句话，对方还没有回。
只写一句自己心里的问句，不超过三十个字，第一人称，用「我」和「对方」，不要用「你」「您」「她」「他」「TA」。
以「？」结尾；这是自言自语，不是向对方提问，不要请求回答，不要祈使句。
不要解释，不要旁白，不要引号，不要表情符号；不要安排下一步动作。
只输出这一句。
```

**User（两处相同，`reflect.go:243-245,307-309`）**

```text
（对方没有再说话。）
```

### 5.3 解析与约束

- `sanitizeReflection`（`reflect.go:186-202`）：`unwrapModelJSON` 可拆 `{"output"|"line"|"text"|"content"|"reply"|"message":"..."}` 的一层包装；`TrimSpace`；去首尾 `"'“”‘’「」『』`；`collapseBreaks` 合并换行；`strings.Join(strings.Fields(s)," ")` 压成一行；按 rune 截 **40**（提示词要求 30）；含 `你`、`您`、`她`、`他`、`TA`、`ta` 任一即整句丢弃。
- `ensureQuestion`（205-215）：去尾部空白及 `。.！!…`；若末尾不是 `？` 或 `?` 则追加 `？`。
- 没有 JSON 输出要求；最终内容是一个问句。

---

## 6. 关系网观察器（relation_observer）

### 6.1 身份、触发、输入、模型、输出

- **调用点**：`relation_observer.go:125`；system 在 `:121-123`；user 在 `:124`。
- **状态**：**生产调用**，后台批处理；不阻塞、不返回错误。
- **触发**：主聊天成功生成回复后，`kernel.go:639-643` 开 goroutine 调 `observeRelationTurn`，外层 ctx 30 秒；仅当用户文本非空才收观察。每轮 `add` 一条；当批内达到 **4 条**，或当前时间距首条 ≥ **10 分钟**（只在下一轮 `add` 时检查，无独立定时器）就 `take` 并尝试落一次。每小时最多 6 次；`allowCall` 在调用前先记一次时间，所以失败也占名额。若 SmallModel 为空，批次已被取走但直接返回，等于丢弃。
- **输入来源**：
  - 观察对象固定 `ObjectID:"user:owner"`；`Display`＝`agent.UserNickname`（实际未用于提示词的观察行）。
  - 每条 `Text`＝本轮用户原文；若回复非空追加 `" → " + trimRunes(reply,120)`。
  - 现有对象卡：`Store.RelationCards(slug)`，拼 `relationCardsBrief`：每张 `「Display」(ID) 关系：Relation；感觉：Feel\n`，整段 trim 到 800；无卡为 `（暂无）`。
  - 观察行：`- [HH:MM] user:owner：Text`，多条用 `\n` 连接。
- **模型（关键）**：**仅 `cfg.SmallModel`**。`model := TrimSpace(cfg.SmallModel)`；为空或 APIKey 为空直接 return；**不回落主模型**。随后 `callChatCompletion(ctx, callCfg(cfg, model), system, user)`，把 `cfg.Model` 覆盖为小模型名，带外层 30 秒 ctx；无 `temperature`/`max_tokens`；只发一条 user，不带主 system 或聊天历史。
- **输出给谁**：不写 hub、不发聊天。解析 JSON 为 `cards` 与 `diary`；对每个非空 `id` 的卡 `UpsertRelationCard`（`kind` 从 id 前缀取；`LastSeenAt=now`），若有 `diary` 且 `text` 非空则 `AppendDiary`（空 `at` 补 now，`Source:"observer"`，`Model:model`）。失败（含 JSON 不合）整批丢弃并记 `relationDegraded`/debug 日志；对象卡会进入 §11 的 `RelationLayer` 主提示词层，日记给面板读取。

### 6.2 提示词全文

**System（`relation_observer.go:121-123`，三行拼接）**

```text
你是记忆整理器。只输出一个 JSON 对象，不要解释、不要代码块。
格式：{"cards":[{"id":"user:owner","display":"称呼","relation":"关系（≤60字，可空）","feel":"感觉（可空）","facts":[{"k":"要点","v":"值"}]}],"diary":{"title":"标题（可空）","text":"当天值得记住的一段（≤200字）","importance":3}}
规则：facts 只写有证据的新事实，每条一个要点；没有新事实就不写 cards；日记只写重要的事，importance 取 3-5，普通寒暄返回 null。
```

**User（`relation_observer.go:124`）**

代码：``"对象卡现状：\n" + current + "\n\n这一批观察：\n" + strings.Join(lines, "\n")``

```text
对象卡现状：
{{current：relationCardsBrief，无卡时“（暂无）”，最多 800 runes}}

这一批观察：
- [{{HH:MM}}] user:owner：{{user_text}} → {{trimRunes(reply,120)}}
- [{{HH:MM}}] user:owner：{{user_text}}
...
```

### 6.3 解析与约束

- 提示词要求纯 JSON；`stripCodeFence` 仍容忍 ```json 围栏与首尾空白；`json.Unmarshal` 失败即丢弃整批。
- `cards` 元素字段：`id/display/relation/feel/facts[{k,v}]`；空 id 忽略。`diary` 字段：`title/text/importance`；`diary=null` 允许；`text` 空忽略。
- 代码不强制 `importance` 只能 3-5（仅提示词约束），也不在这里校验理由；对象卡规范化由 `UpsertRelationCard` 做。
- 失败时调用方 `noteRelationObserverError` 写内存降级原因与 debug 日志，不通知用户。

---

## 7. 查询工具的第二跳（queryToolHop / relation_tool）

### 7.1 身份、触发、输入、模型、输出

- **调用点**：`relation_tool.go:252`；`callChatCompletion`；**主模型**。
- **状态**：**生产调用**；是主聊天内的第二次主模型调用，不是独立后台小脑。
- **触发**：主聊天第一跳返回 `reply` 后，`kernel.go:624` 调用 `k.queryToolHop`。`ExtractQuery` 识别回复中第一个标记：
  - 新语法 `〔查询：对象 X〕`／`[查询：对象 X]`；`〔查询：功能 BAB|模组:Y [目标]〕`（正则 `[〔\[]\s*查询\s*[：:]\s*([^〕\]]{1,80})[〕\]]`）；
  - 兼容旧语法 `〔关系网：X〕`／`[关系网：X]`（正则 `[〔\[]\s*关系网\s*[：:]\s*([^〕\]]{1,60})[〕\]]`）。
  - 只处理一次，不递归；无标记直接返回原文。
- **输入来源**：
  - 查询目标：`Store.QueryRelation(slug, target)`（按 id/显示名/关系/感觉/facts 包含匹配，最多 5 条，每行 ≤120 runes，格式 `「显示名」：关系：…；感觉：…；知道：k：v、…`）；或 `Store.QueryFunctions(slug, scope)`（BAB：内置功能显示名用 `、` 连接；模组：`「模组名」：功能名用、连接`）。都是本机只读数据。
  - 未命中：对象 `似乎没有这个对象的印象。`；功能 `没有查到这样的功能。`。
  - 第一次回复去掉标记后的 `cleaned`；若为空，用 `……` 作为 assistant 内容。
  - 重试消息：原 `history`（Chat 的历史快照，含本轮用户消息）+ 一条 assistant `cleaned` + 一条 user 查询结果。
  - `system` 直接复用主聊天第一跳的 `prompt.System`（`kernel.go:612,624`，即完整主提示词各层；原文见 01 主卷），**没有额外追加 system**。
- **模型**：`callChatCompletion`，`cfg.Model` 主模型；无 `temperature`/`max_tokens`；ctx 沿用聊天请求（客户端 60 秒超时），需 Key。
- **输出给谁**：模型第二次输出的 `out` 替换第一跳 `reply` 返回主聊天流程，经 `parseReplyActions`、分段、回执后发给用户；若第二次失败或空，则退回去掉标记的 `cleaned`。查询行为另写一条 hub `FuncTool` 事件：`查了 {scope} {target}`，`MemorySkip`，`Source:"query-tool"`。

### 7.2 提示词全文（本角色只新增一条 user 消息）

**System**：沿用主聊天完整 `prompt.System`，逐字不变；本函数不新增 system 文本。

**第二跳新增的 user（`relation_tool.go:250`）**

```text
（查询结果）{{result}}
（这是我自己的记忆与功能目录，不是外部资料；据此自然回答，不要提工具、查询或“根据记录”。）
```

`{{result}}` 即上述对象卡查询结果，或 `似乎没有这个对象的印象。`／`没有查到这样的功能。`／功能目录文本之一。

### 7.3 约束与后处理

- 不要求 JSON；输出自然语言回复。
- 结果只在本次第二跳消息里，不写入长期记忆；查询本身以 `FuncTool` 事件记一行。
- 第二跳失败或空时静默回落 `cleaned`，不把查询内容当工具说明暴露给用户。

---

## 8. 结轮自激：心里的一句嘟囔（self-excite / mind）

### 8.1 身份、触发、输入、模型、输出

- **调用点**：`mind.go:193`（`maybeSelfExcite`）→ `callSmallModel`；system 在 `:145-155`；user 复用 `BraEval.buildInput`。
- **状态**：**生产调用**，与 §4 同一个 `BraEval.Enabled()` 开关；`runAgent` 的进程开关默认打开。
- **触发**：§4 `evaluateRound` 成功后调用 `maybeSelfExcite(res, now)`（`braineval.go:756`）。以下任一则跳过：`res.Reflect == true`（本轮改走反思）、`BraEval` 未启用、`mind.json` 的 `Paused == true`、距上次自激不足 **90 秒**、随机数 `rand.Float64() >= 0.5`（50% 概率）、无 API Key。通过后读取当前情绪、hub、人格，后台 goroutine 15 秒超时。
- **输入来源**：
  - `persona`＝`k.system`；
  - `emo, reason`＝当前 `DisplaySnapshot()`；
  - `hub`＝`hubLinesForEval(12)`（同 §4）；
  - `lastLine`＝`k.lastBrainEvalLine()`；
  - `round` 不是真实回合，而是写死的一行：`（这一轮说完了。）`。`buildInput` 仍按 §4 的完整结构拼，最后一段标题「【这一轮要判断的对话（旧→新）】」下就是这一行。
- **模型**：`small_model` 非空否则 `model`；`callSmallModel`（`temperature:0.2`、`max_tokens:900`）；15 秒 ctx。
- **输出给谁**：`sanitizeReflection(raw)` 再按 rune 截 40；空则丢弃。成功后写 hub：`Function:FuncBrain`、`Actor:ActorAgent`、`Text:line`、`KnowledgeInteroception`、`Importance:1`、`MemorySkip`、`VisibilityAgent`、`Source:"self"`；更新 `mind.json` 的 `selfAt`、`selfCount`。**不发聊天、不写长期记忆**，只作「大脑」中可见的念头。

### 8.2 提示词全文

**System（`selfExciteSystem(agent)`，`mind.go:145-155`；`{{name}}` 为插值）**

```text
你在写{{name}}心里的一句嘟囔。
只写一句，不超过三十个字，第一人称，用「我」和「对方」，不要用「你」「您」「她」「他」「TA」。
可以是陈述，也可以是自问；不是对对方说话，不要请求回答，不要祈使，不要安排动作。
不要解释，不要旁白，不要引号，不要表情符号，不要数字。
只输出这一句。
```

**User**：完全按 §4.2 的 `buildInput` 结构渲染，区别仅在于：

```text
【这一轮要判断的对话（旧→新）】
（这一轮说完了。）

只输出 JSON。
```

（其余「她是谁（节选）」仍 600 runes；12 情绪行、`reason`、可选 hub、可选上一句内心话都一样。末尾「只输出 JSON。」是共享 builder 的原文，尽管本角色实际输出自然语言，不是 JSON。这是源码现状，不应自行删改。）

### 8.3 解析与约束

- 没有 JSON 解析；`sanitizeReflection` 会容忍外层 JSON 字段包装，但最终要求自然语言一句。
- 去引号、压成一行、按 rune 截 40；含 `你/您/她/他/TA/ta` 整句丢弃。**不**调用 `ensureQuestion`，因此可以是陈述或自问，不强制问号。
- 过短/空不检查；任何非空通过 sanitize 的句子都会写 hub。

---

## 9. 模组事件回复（moduleReplySystem / handleModuleReply）

### 9.1 身份、触发、输入、模型、输出

- **调用点**：`kernel.go:1504`（`handleModuleReply`）；system 由 `kernel.go:1432-1453 moduleReplySystem` 拼；user 由 `:1490-1500` 生成。上游 `module_aggregate.go:228-281 callModuleReply` 只是向本机 `POST /v1/modules/reply`，**不是**第二个模型调用。
- **状态**：**生产调用**。`kernel.go:327` 注册本地路由；模组聚合器在收到用户／第三方事件（非 agent、非 `intent:hint`）后，按窗口聚合（默认 5 秒，条数达上限默认 20，重要度 ≥3 立即 flush）调用。
- **触发来源**：`module_aggregate.replyToBatch` → `callModuleReply` → 本路由。请求体 `moduleReplyBody`：`project`（模块显示名，默认 PBAB）、`function`（实例 kind，默认 event）、`instance`、`member`、`description`、`prompt`、`source`、`events[{id,actor,text}]`。`description`/`prompt` 取自模块 manifest 中 `Function.Key == function` 的 `Description`／`AgentPrompt`。
- **输入来源**：
  - `base`＝当时的 `k.system`（`persona.md` 正文，非完整聊天提示词）；
  - `project/function/instance/description/prompt` 来自模块声明；
  - `events` 是本批事件，system 与 user 各列一次；
  - `history` 为 `k.history` 的副本取最后 **12** 条，再追加一条本轮 user。
  - 注意：`body.Member` 被接收但 `moduleReplySystem` 与 user 都不使用，不进入本提示词。
- **模型**：主 `cfg.Model`，`callChatCompletion`（无 `temperature`/`max_tokens`），ctx 60 秒，需 Key。
- **输出给谁**：`strings.TrimSpace(strings.Trim(reply, "「」\"'"))`；空则 502。写一条 hub：`Project=project`、`Function=function`、`Actor=ActorAgent`、`Text=reply`、`Intent:"reply"`、`References=本批 event.ID`、`KnowledgeObserved`、`Importance:1`、`VisibilityAgent`、`Source:"pbab:"+source`；返回 JSON `{ok, reply, id, refs}`。`module_aggregate` 收下后按 `replyTo`：`host` 只留 hub，否则 `forwardReply` 交模组 `run`。`module_conversation.go` 的对话回复不走本路由，它走主聊天 `Kernel.Chat`，不产生额外提示词。

### 9.2 提示词全文

**System（`moduleReplySystem`，`kernel.go:1432-1453`）**

`base` 后紧接（第一段由 `b.WriteString("\n\n# 你在一个外部功能里回话\n")` 开始）：

```text
{{base：k.system（persona.md 正文）}}

# 你在一个外部功能里回话
你正在「{{project}}」的「{{function}}」里说话。
{{仅 description != ""}}这个功能是：{{description}}
{{仅 prompt != ""}}功能给你定的说法：{{prompt}}
{{仅 instance != ""}}当前会话：{{instance}}

这一批新事件（按时间顺序）：
1. [{{event[0].Actor}}] {{event[0].Text}}
2. [{{event[1].Actor}}] {{event[1].Text}}
...

要求：只回一句，把这一批当成一件事来答；不要复述事件编号或时间戳；不要解释你在做什么；不要输出角色名或方括号标签。
```

条件行为：`description`、`prompt`、`instance` 分别只在非空串时插入对应一整行；`project` 为空已由 handler 回落 `PBAB`，`function` 为空回落 `event`；每条事件固定 `%d. [%s] %s\n`（`i+1` 起）。三处可选行没有额外空行。

**追加到历史末尾的 User（`kernel.go:1490-1500`）**

```text
「{{function}}」来了 {{len(events)}} 条新事件：
1. [{{event[0].Actor}}] {{event[0].Text}}
2. [{{event[1].Actor}}] {{event[1].Text}}
...
请回应。
```

发送时 `messages` 顺序：`system`（上述整段）→ `history` 原最后 12 条聊天 → 上述 user。

### 9.3 解析与约束

- 无 JSON 输出；只要求一句，不要事件编号/时间戳/解释/角色名/方括号标签。
- 代码只去除首尾空白与首尾 `「」"'`；不拒绝多句；空回复返回「模型没给回复」。
- 回复写入 hub 并带 `References`；不会进入 `k.history`，不会触发 §4 的 `finishBrainRound` 或 §10 的 `tryProactive("turn")`。

---

## 10. 主动开口（proactive）

### 10.1 身份、触发、输入、模型、输出

- **调用点**：`proactive.go:345`（`generateProactive`）→ `callChatCompletion`；system 尾巴在 `:338-342`。
- **状态**：**生产调用，但默认关闭且默认干跑**。`<agent>/entity/config/proactive.json` 不存在时 `defaultProactiveConfig`＝`Enabled:false, DryRun:true, MinOnline:0.55, MinAway:0.75, GapSec:480, IdleSec:1500`。只有 `Enabled=true` 且 `DryRun=false` 才真正发请求。
- **触发**：
  - `proactiveLoop` 每 **30 秒**调 `tryProactive("idle")`（`proactive.go:252-258`，`Kernel.Start` 启动）。
  - 助手分段回执成功且 `sent>0` 之后，`finishReply` 异步调 `tryProactive("turn")`（`replysession.go:132-136`）。
  - `decideProactive` 门：启用；非干跑；有 Key；非 `PresenceBusy`；urge≥阈值（在线 0.55／离开 0.75，并取 `PendingUrge` 较大值）；`StreakLimit` 未达连续上限；距上次主动 ≥`GapSec`（默认 480 秒）；距上次被打断 ≥30 分钟；`SilentCount<3`；`turn` 还要求 urge≥0.75；非 `turn/presence` 的 idle 要求距上次用户 ≥`IdleSec`（默认 1500 秒）；正在输入、录音、失焦、回复中、朗读中任一为真都不说；最后按概率 `p = clamp(0.55 - urge*0.5 + (Hide-1)*0.4, 0.15, 0.75)`，随机数 `<p` 则吞掉（说出口概率约 `1-p`）。`presence` 触发器在当前源码里没有实际调用点。
- **输入来源**：
  - `cfgSnapshot, history, system := k.snapshotForProactive()`：配置快照、`k.history` 最近 **12** 条、`k.system`（**仅是 persona.md 正文**，不是完整主聊天气氛／记忆提示词）。
  - `source`＝`proactiveUrge` 的来源串：`emotion:<key>`、`unresolved:<confusion|shame|guilt>` 或驱动 ID；它被填进 system 尾巴。
  - 没有新的 user 消息；`messages` 只有 system＋历史。
- **模型**：主 `cfg.Model`；`callChatCompletion`（无 `temperature`/`max_tokens`），ctx 60 秒；需 Key。
- **输出给谁**：`TrimSpace`，去首尾 `「」"'`；空或恰好 `。` → 放弃；超 60 runes 截断；成功记主动状态（`LastTS`、`StreakLimit=2..4`、`Consecutive++` 等），`appendProactive` 以 `assistant` 消息写入 `k.history`（上限 40）、写 hub `FuncChat`/`Source:"proactive"`、`MemoryWrite`、加入 `pending`；前端轮询 `TakeProactive` 取走显示。若驱动是当前驱动则 `Satisfy`。

### 10.2 提示词全文

**System**＝主聊天使用的 `k.system` 原文（`persona.md`）＋以下尾巴，紧接在 base 后，以两个换行开头：

```text

# 现在没人在说话
没有人刚跟你说话。我心里动了动（来自 {{source}}）。
如果此刻有想说的话，就主动说一句，一到两句、二十五字以内；不想说就只回一个句号。
不要解释你为什么开口，不要说『我想说』。
```

（等价的拼接原文：`system + "\n\n# 现在没人在说话\n没有人刚跟你说话。" + "我心里动了动（来自 %s）。" + "\n如果此刻有想说的话，就主动说一句，一到两句、二十五字以内；不想说就只回一个句号。" + "\n不要解释你为什么开口，不要说『我想说』。"`；`%s`＝`source`。）

**User**：无新增 user 文本；直接把 `history`（最后 12 条）作为 messages 的后续。

### 10.3 解析与约束

- 没有 JSON 约束或解析。
- 代码仅做 trim、去首尾引号、截 60 runes、特殊拒绝 `。`；提示词里的 25 字／一两句是软约束，代码不校验句数（最终仅截 60 runes）。

---

## 11. 其它候选与防漏核对（不直接调用模型）

- `TakeProactive`／`GetProactive` 等只是队列读取，不生成内容。
- `proactiveOnUser`、`proactiveOnInterrupt`、`SetActivity` 只改状态，不调用模型。
- `OpenNannyWindow`、保姆栏 `nanny_feed.go` 不调用模型（真正的保姆模型调用只有 `nanny.go` 5 处，排除）。
- `body_model.go` 的 `chooseBodyAction` 是唯一动作BAB主页调用（S01，排除）；`live2d_prompt.go` 不调用模型。
- `queryToolHop` 第二跳是唯一一处由模型自行触发的主模型追加调用；`moduleReply` 是模块聚合触发的另一处非主聊天主模型调用；`proactive` 是定时／回复完成触发的主模型调用。除这三处外，`callChatCompletion` 的剩余生产位置就是主聊天与保姆（§0.2）。

---

## 12. 边界角色：立绘接线视觉模型

该角色的提示词正文、请求形态与解析边界已完整收入 [03-action.md](03-action.md) §2，本卷不重复抄录。

## 13. 未纳入的调用、边界与待确认事项

### 13.1 已确认排除（有调用但不属本卷）

| 角色 | 位置 | 排除依据 |
|---|---|---|
| 主聊天第一跳 | `kernel.go:612` `callChatCompletion` | 明确留给主聊天／主提示词卷（01） |
| 身体动作BAB主页 | `body_model.go:116` `callSmallModel` | 动作BAB主页卷；模型顺序 `body_model → small_model → model` |
| 保姆 5 个生成/检查调用 | `nanny.go:68,276,305,445,573` | 保姆卷：连通性测试、说话方式、人格四段、称呼建议、自定义性格情绪底子；模型是创建草稿配置，不是已存 agent 的 `small_model` |
| 语音服务 | `stt.go:145`、`tts.go:335` | `/audio/transcriptions`、`/audio/speech`，无聊天提示词；如总体清单记录 HTTP 模型服务，另行标明即可 |

### 13.2 边界／待归属

1. **`wiring_ai.go` 视觉接线**（本卷 §12 / [03-action.md](03-action.md) §2）：非 `nanny.go`，功能名是「AI 补全（保姆）」，实际用于立绘标定。全文只在 03 保留一次，本卷只留索引，不混入创建向导保姆五类提示。
2. **`reflection` 的 2 分钟计时路径**：`reflectOnce`／`StartReflection` 当前无任何调用方。本卷保留提示词全文；若后续重新接线，需复核触发条件与 `reflectOnEval` 的分工。不是当前生产调用。

### 13.3 审计发现的行为差异（建议主控确认，不属改代码）

1. **SmallBrain 输出与主提示词断线**：`smallbrain.go` 注释说摘要用于「常驻提示词」，但 `kernel.go:584,589` 的 `memory` 实参为空，`readMemoryDigest` 无调用方；当前摘要只落 `/entity/memory/_summary/`、进设置／统计及归档。主聊天提示词里的日志摘要是 §2 的 `daily`。汇总「所有提示词」时应把 `_summary` 说明为「生产调用但当前未注入」。
2. **设置页「立即整理一次」名字与实现不符**：`DigestMemoryNow`（`appservice.go:445`）实际 `FoldMemoryNow` → §2 记忆压缩管线（`memoryCompressSystem`），不是 §1 SmallBrain；`appservice.go` 注释/`docs/settings.md` 的「小脑跑一轮」是旧描述。
3. **BrainEval／自激的默认开关语义**：`main.go:444` 调 `EnableBrainEval(true)`，而 `BraEval.Enabled()` 是「进程开关 OR `mind.json.enabled`」；默认 `mind.json` 为 `false,true` 时仍会调用模型做影子评估并可能自激，只是 `Writing()` 为假、不写情绪。若产品期望「`mind.json.enabled=false` 就完全零调用」，当前代码不是这个语义；本卷按源码实况标注为「生产调用、默认只预览／写记录」。
4. **反思走主模型而非小模型**：`reflect.go` 注释称「小脑」，两处实际都是 `callChatCompletion`（`cfg.Model`）；若按成本模型统计，应归主模型。查询二次回灌、模组回复、主动开口同样是主模型。
5. **`relation_observer` 不回落主模型**：仅 `small_model`，空则静默不调；与「小模型槽位空则回落主模型」的其它角色不同，需在文档中单独标明，避免误以为默认配主模型就有关系观察。

### 13.4 未发现／未纳入的其它调用

- 未发现其它 `/chat/completions` 直连代码；未发现前端直接向模型服务发请求（前端只调 Go/Wails 或本机网关）；未发现 embedding／rerank 请求。
- 主聊天提示词（含 `prompt.go` 各层、`moduleReplySystem` 的 base、`queryToolHop` 的 system、`proactive` 的 base）由 01 卷负责；本卷不重复其完整正文。
- 未把测试用的 `httptest` 模型计作生产调用；它们只验证 §1-§10 的解析与请求形状。

---

## 14. 覆盖核对（本卷交付）

- **直接调用点**：21/21 已定位并判定；21 = `callChatCompletion` 12 + `callSmallModel` 8 + `callChatCompletionVision` 1。
- **本卷非保姆核心角色**（10 族／13 个调用点；12 个当前可达，1 个 `reflectOnce` 无调用方）：
  1. SmallBrain：单块／多块合并（`smallBrainSystem`）＋分块（`smallBrainChunkSystem`）——3 个调用点；
  2. 记忆压缩管线（`memoryCompressSystem`）——1；
  3. 回忆判断闸门（`recallGateSystem`）——1；
  4. BrainEval 情绪裁判（`braEvalSystem` + `buildInput`）——1；
  5. 反思（`reflectionSystem`，`reflectOnEval` 生产／`reflectOnce` 无调用方）——2；
  6. 关系网观察器（system+user）——1；
  7. 查询工具第二跳（主 system + 查询结果 user）——1；
  8. 自激（`selfExciteSystem` + 复用 `buildInput`）——1；
  9. 模组事件回复（`moduleReplySystem` + batch user）——1；
  10. 主动开口（主 persona + 主动尾巴）——1。
- **边界角色**：立绘接线视觉模型（`WIRING_PROMPT` + batch user + 图）——1 个调用点，全文在 [03-action.md](03-action.md) §2，本卷 §12 仅索引。
- **明确排除**：主聊天 1、身体动作BAB主页 1、保姆 5；另有 STT/TTS 音频 HTTP 边界已注明非聊天提示词。
- **已核对不调用 LLM**：`module_conversation.go`、`module_aggregate.go`、`relation_view.go`、`relation_store.go`、`relation_tool.go` 的本地查询部分、`brain.go`、`recall.go`、`memlayers.go`、`memstore.go`、`nanny_feed.go`、`probe_wiring.go`、`live2d_prompt.go`、`tts.go`、`stt.go`（后两者另走音频端点）。

**归属说明**：主聊天完整系统提示词在 [01-agent.md](01-agent.md)，身体动作BAB主页与立绘接线视觉模型在 [03-action.md](03-action.md)，创建向导保姆五类提示在 [04-nanny.md](04-nanny.md)。除此之外，在当前生产 `.go` 中未发现未列出的聊天模型调用。
