# 记忆总目与 [回忆]

> 2026-12-23。口径来自用户原话：『让你来决定每个模块记忆怎么去排……排出来的结果就是可以通过[回忆]功能查询的总目/日期，智能体回忆时，只说[我]什么时候发生了什么，系统通过你排的内容，将事件用[回忆][我]写出。』以及『Memory 统计……给我统一好』。

## 一、一句话

记忆不再只是一摞按时间层堆放的行：**时间线仍是唯一的数据，但它有了「按功能/来源」和「按日期」两种排法（总目）**；`[回忆]` 窗口按总目、日期、功能或关键词去查；查到的每条旧事被系统写成第一人称的 `[…][模组][回忆][我]：什么时候，我做了什么`。设置页与存档/报告共用同一套计数。

## 二、记忆怎么排（总目）

数据源仍是 `entity/memory/timeline.json`（层：今天 / 最近 / 一月内 / 一月前 / 几月前 / 一年前 / 几年前 / 很久以前），外加保留在 `entity/memory/YYYY.MM.DD.txt` 的旧日日志（层 `旧日志`）。总目是它们的**只读视图**（`memory_catalog.go`），不是第二份存储。旧日志进总目，是为了让旧事件仍能按日期/关键词被 `[回忆]` 找到，也让「总目条数 = 统一统计的 Entries」。

- **按功能/来源**：每条记忆归到 `[模组][功能]`（来源位置），例如 `BAB·对话`、`BAB·思考`、`QQ·对话`。默认场景 BAB 的本地功能显示为 `对话` / `思考`，有模组或非默认场景时显示 `QQ·对话` / `家·对话`。
- **按日期**：每天多少条、分别来自哪些功能；覆盖范围（最早→最晚）。
- **每条记忆的字段**：`id / layer / at / day / when / module / function / actor / body`。`when` 是 `2026年12月10日`，`body` 是剥掉行头后的正文。
- 新写入：`MemoryTimeline.Capture` 直接把灰事件的模组/功能/对象写进 `MemoryTimelineItem`（`module / function / actor`）。
- 旧条目：没有字段时，从正文的 `[时间][模组][功能][对象]：` 行头解析；连行头都没有（脑模型压缩出的句子）归到 `未分`，**不丢条目**。
- 旧时间线里不认识的层名（如更早的 `前不久`）也会进总目，不会因为层名退役而看不见。
- **旧日志**（`旧日志` 层）：根层 `YYYY.MM.DD.txt` 的事件行逐行解析（新版 `[日期][时间][模组][功能][对象]：` 行头，或旧式 `09:10 我：…`）；带行头的按行头归模组/功能/对象，旧式行归 `旧日志/未分`。它们的 `day` 以文件名为准（与统一统计的天数一致）。
- **总目 `Total` = `MemoryTotals.Entries`（时间线条目 + 旧日志行），`DayCount` = `MemoryTotals.Days`**；旧 `mine.jsonl` / `daily` 仍只作统计附注，不进总目（它们是旧日志的派生汇总）。

总目长这样（`OverviewText`，也是 `[回忆]` 问「总目」时返回的内容）：

```
我记得这些日子（共 5 条 · 4 天 · 2025-12-01 到 2026-12-22）：
按功能：对话 2 条/2 天；思考 1 条/1 天；QQ·对话 1 条/1 天；未分 1 条/1 天
按日期：
- 2026-12-22（1 条）：对话 1
- 2026-12-20（1 条）：思考 1
- 2026-12-10（2 条）：对话 1、未分 1
- 2025-12-01（1 条）：QQ·对话 1
```

导出（设置页「导出 XX 的记忆」）现在先是 `## 总目`（总览 + 按日期），再是 `## 按层`（今天 / 最近 / … 原文）与 `## 旧日志`（旧日日志原文行），见 `MemoryTimeline.Markdown`。

## 三、`[回忆]` 怎么查

窗口名 `FuncRecall` 从 `回想` 改回用户叫的 **`回忆`**；旧行/旧配置里的 `回想` 在读取层映射到 `回忆`（`legacyFunctionNames`、旧 `info_context.json` 规则键、旧灰日志行都兼容），不迁移原始数据。工具名仍是 `recall`、工具参数仍是 `question`。

`MemoryTimeline.CatalogRecallText(question, now, maxRunes)` / `catalogRecall` 先按问题形状分流：

| 问法 | 命中 | 结果 |
| --- | --- | --- |
| 总目 / 目录 / 索引 / 清单 / 哪些天 / 记过什么 | 总览 | 按功能 + 按日期的索引（可带功能过滤，如「对话总目」） |
| `2026年12月10日`、`12月10日`、`昨天`、`上周`、`上个月`、`去年`、`2025年12月`、`最近3天`、`5天前`… | 日期/区间 | 该日期/区间内的旧事，按时间顺序的第一人称句子；可叠加功能过滤（「上周对话里发生了什么」）。没有记录时明确说「没有这一段」，不编。 |
| 只报功能名（`思考`、`对话的记忆`、`对话总目`） | 功能 | 该功能的所有旧事（按时间顺序，带「我记得这些和「X」有关的事」） |
| 其它（`看海`、`上次对话里说的看海`） | 不进总目 | 走原来的关键词检索：仍只查不能直接读的旧层（一月内及更早），把条目转成第一人称；再补旧日志关键词命中（最多 2 条）；记事本按关键词补。 |

- 日期解析不依赖「记得/回忆」语气词（进了 `[回忆]` 窗口本身就是线索）。用 `memoryDateSpanOf`；明确日期复用 `recall.go` 的 `parseDates`，相对时间支持今天/昨天/前天/大前天、去年/今年/前年、上/上上/这个月、上周/上上周/这周、最近 N 天、N 天前、这几天。区间按 `YYYY-MM-DD` 字符串闭区间比较。
- 总览还会带最近 3 条记事本重要条目（没有确定时间，写成「我还记得记事本上写着：…」）；日期/关键词查询按问题词匹配记事本。
- 预算沿用 `recallBudgetRunes = 1200`：总目按新→旧列日期，超了写「还有 N 天没列完」；日期/功能按时间顺序保留前若干条并注明「另有 N 条没列出」。

## 四、`[回忆][我]` 第一人称写回

`dispatchRecallWindow` 写两行，**对象都是「我」**：

```
[2026-12-23 12:05][BAB][回忆][我]：2025年12月
[2026-12-23 12:05][BAB][回忆][我]：2025年12月1日，阿辰对我说：我们说好周末去看海
```

- 请求行仍是智能体在 `[回忆]` 窗口里说的问题（`IntentReply`，`source=recall-window`）。
- 结果行是智能体自己的回忆（`Actor=ActorAgent` → 对象 `我`，`IntentHint`，`KnowledgeInteroception`，`Memory=MemorySkip`，`source=recall-result`，`References` 指向请求）。不再写成 `[回忆][结果]` 的条目清单。
- 正文是 `memoryFirstPersonEntry` 生成的第一人称「什么时候，我做了什么」：
  - 自己说的（对象 `我` 或没有对象）：`2026年12月10日，我去海边`（正文已以「我」开头就不再重复加「我」）；
  - 对方说的：有昵称时 `2026年12月10日，阿辰对我说：在吗`；旧行只有角色词 `用户` 时写 `2026年12月10日，你对我说：在吗`；第三方保留称呼；
  - 查询结果（对象 `结果`）：`2026年12月10日，我查到：…`；
  - 脑模型压缩的无行头句子：`2026年12月10日，我想养一只猫`；
  - 记事本：没有确定时间，不编日期，写「我还记得记事本上写着：…」。
- 结果 `Memory=MemorySkip`：回忆写回只进信息统筹（`[回忆]` 的默认上下文规则 `include=true, max=10`），不写记忆、不进时间线，避免自己回忆自己、越滚越多。
- 旧的关键词检索 `RecallOlder` 不动（仍只查一月内及更早）；`memory_recall.go` 把它的命中转成第一人称再写回。旧的 `DetectRecall`/`PlanRecall`/`recallGate` 仍在（用户对话侧「记得吗」判断），与本窗口无关。

### 命名取舍：`[回忆]` vs `[回想]`

- 用户明确说 `[回忆]` 和 `[回忆][我]`。实现上把 `FuncRecall` 的显示值改为 `回忆`，工具仍叫 `recall`。
- 兼容：`displayFunction` 保留 `回想 → 回忆` 的读层映射；旧 `info_context.json` 的 `…|回想` 规则键在加载时规整到 `…|回忆`；旧灰日志 `Function=回想` 读入时规整；前端日志页 `legacy` 映射 `"回想": "回忆"`。原始 hub / 灰日志 / 时间线 JSON 不改写。
- 影响面：`vocab.go`、`hub.go`、`prompt_system.go`、`agent_tools.go`、`info.go`、`frontend/src/panel/logs/page.ts` 及对应测试。

## 五、Memory 统计统一

唯一口径在 `memory_stats.go`：

```go
type MemorySourceFile struct { Name string; Raw []byte }   // 相对智能体目录的斜杠路径
type MemoryTotals struct {
    Entries int; Days int; Digests int
    TimelineEntries int; LegacyLines int
    LegacyMine int; LegacyDaily int
    OldestDay, NewestDay string; Bytes int64
}
func MemoryTotalsFromDir(agentDir string) MemoryTotals
func MemoryTotalsFromFiles(files []MemorySourceFile) MemoryTotals   // zip 预检
func memoryTotalsArchiveStat(t MemoryTotals) ArchiveMemoryStat      // Lines=Entries, Days, Digests
```

- **Entries = TimelineEntries + LegacyLines**。`TimelineEntries` = `timeline.json` 所有层条目数；`LegacyLines` = `entity/memory/YYYY.MM.DD.txt`（也认 `YYYY-MM-DD.txt`）根层旧日文件事件行（`[` 开头行 + 旧式 `09:10 我：` 行）。两份是不同文件里的记录，并存时都算。
- `mine.jsonl` 可见条数 → `LegacyMine`、`daily/*.md` → `LegacyDaily`，只作附注**不叠加进 Entries**（它们是旧日志派生的汇总，叠加会重复）；`_summary/**/*.md` → `Digests`。
- **Days** = 被计入条目的日期去重：时间线取 `item.at` 前 10 位，旧 txt 取文件名（`YYYY.MM.DD`→`YYYY-MM-DD`）。`OldestDay/NewestDay` 同源。
- **Bytes** = 被计入的来源文件原始字节数（`timeline.json` + 有事件的旧 txt），是磁盘占用口径。
- 消费方（全部走同一 helper）：
  - 设置页：`MemoryTimeline.MemStats()`（`Lines=Entries`、`Files`=非空时间线层数、`Entries/Days/TimelineEntries/LegacyLines/Digests/...` 细项）、`MemoryTimeline.Stats()`（`entries/days/timelineEntries/legacyLines/legacyMine/legacyDaily/digests/oldestDay/newestDay/bytes/catalogDays/functions`）、`MemoryLayers()` 再叠加回忆命中数；前端 `frontend/src/panel/settings/memory.ts` 显示「记忆条数（时间线 T + 旧日志 L）/ 天数 / 大小 / 范围 / 层数」和「按功能」。
  - 存档：`archive.go` 的 `memoryStatOf`、`InspectArchive`（`MemoryTotalsFromFiles`）、`ArchiveDraft`、导入后 `ImportReport`（`memoryStatOf`）；旧 v1 嵌套日记忆在传给 helper 前把名字规整成 `entity/memory/<basename>`（archive-hardening 做的读取侧规整，不改包内路径）。
  - 导出 manifest 与导入报告、纸面导入第 2 页「记忆条数」同一个 `Entries`。
- 层卡片（今天/最近/一月内/一月前及更早）仍是时间线拆分；当有旧日志行时设置页会注明「层卡片只数时间线；记忆条数另含旧日志 L 行」，两个数能对上。

## 六、代码地图

| 文件 | 内容 |
| --- | --- |
| `memory_catalog.go` | 总目结构/索引、行头解析、第一人称渲染、日期区间解析、`CatalogRecallText`/`catalogRecall` |
| `memory_recall.go` | `dispatchRecallWindow`（写 `[回忆][我]` 两行）、`recallFromMemory`（总目/日期/关键词/记事本） |
| `memory_timeline.go` | `MemoryTimelineItem` 加 `module/function/actor`；`Capture` 写来源；`Stats`/`MemStats` 接统一统计；`Markdown` 输出总目+按层 |
| `memory_stats.go` | 统一计数 helper（目录 / 字节 / 存档映射） |
| `memory_recall_test.go`、`memory_catalog_test.go`、`memory_stats_test.go` | 召回、总目、写回、统计 |
| `hub_v2_test.go`、`recall_test.go`、`prompt_test.go` | 旧的回想断言更新为 `[回忆][我]` |
| `vocab.go`、`hub.go`、`info.go`、`prompt_system.go`、`agent_tools.go`、`frontend/src/panel/logs/page.ts` | 命名与读层兼容 |

## 七、测试与验证

- `go test -count=1 -run 'TestMemory|TestRecall|TestMine|TestPrompt|TestHub|TestInfo|TestExportMine|TestBuildPrompt|TestArchive' .` 全绿。
- 新增：`TestMemoryCatalogGroupsByFunctionAndDate`、`TestMemoryCatalogDateQueriesAreFirstPerson`、`TestMemoryCatalogOverviewAndFunctionQueries`、`TestMemoryCatalogDateSpanUsesExistingTimeWords`、`TestMemoryFirstPersonRendering`、`TestMemoryRecallCatalogDispatchWritesFirstPersonRecallMe`、`TestMemoryCatalogCaptureKeepsSource`、`TestRecallRenameKeepsOldRowsAndRulesReadable`、`TestMemoryTotalsFromDirCountsTimelineAndLegacyOnce`、`TestMemoryTotalsFromFilesMatchesDir`、`TestMemoryTotalsEmptyAndCorruptTimeline`、`TestMemoryTimelineStatsUseUnifiedTotals`、`TestMemoryTimelineMarkdownIncludesCatalogAndLayers`。
- 全量 `go test -count=1 .`：既有 28 项（模组版本/门/更新）失败，其余通过；本次改动相关的记忆/回忆/存档/提示词测试均通过。
- 前端：`npx tsc --noEmit -p tsconfig.json` 通过；`npm test` 86 文件 676 测试全过（含 `memory-export.test.ts`）。

## 八、未做 / 边界

- 总目目前通过 `[回忆]` 窗口、设置页的「记忆总目」预览（`Stats()["catalog"]`，600 字内）与 Markdown 导出呈现；**没有**独立的总目浏览页（用户要的是 [回忆] 可查，已满足）。
- 关键词检索仍只查一月内及更早（今天/最近直接读）；总目/日期/功能查询覆盖全部层。如果用户希望「关键词也查今天/最近」，需要再定。
- 脑模型压缩提示词 `memoryCompressSystem` / `compressMemoryTimeline` 未改；压缩后的条目仍归 `未分` 来源，直到以后让压缩输出保留来源。
- 旧 `mine.jsonl` / `daily` / `_summary` 仍只做附注与存档摘要数，不参与 [回忆] 查询（是旧日志的派生汇总，不重复计入）；老 txt 的逐日事件行已进总目/日期/关键词。
- 回忆结果事件用 `ActorAgent`（对象 我），与请求同为 `[回忆][我]`：请求是问句、结果是第一人称旧事。若以后要给结果一个单独的对象标记，需另定。
