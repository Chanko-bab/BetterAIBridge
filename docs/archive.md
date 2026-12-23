# 存档格式与导入规则

存档是「把整个智能体带走」的唯一格式：扩展名 `.babpak`，本质是 zip。新版写 `bab-archive/2`，旧 Python 版是 `bab-archive/1`，导入同时认这两种，也认直接改名的 `.zip`。

> 2026-12-23 硬化口径：托盘「存档」已移除，只保留BAB主页卡片的右键「存档」；同一智能体 5 分钟内不能二次导出；导入必须验证 API Key，没有可用 Key 或验证失败时导入直接失败，不会创建智能体、不会写 `setup.json`、不会产生「待补全」；模板导出、多选批量导入、旧导入摘要/批量补全 Modal 已删除，旧模板包仍可只读兼容。

## 1. 放在哪

- 默认目录：`C:\BetterAIBridge 存档`（C 盘根目录不可写时退回 `%USERPROFILE%\Documents\BetterAIBridge 存档` / 用户主目录；再失败退回 `<数据根>/archives`）。导出弹窗显示实际完整路径。
- 文件名：`存档-<名字>-<YYYYMMDD-HHMM>.babpak`，名字里的 `\ / : * ? " < > |` 与控制字符会被去掉。
- 环境变量 `BAB_ARCHIVE_DIR` 只给测试/便携场景改目录用，普通用户不用管。

## 2. v2 包里有什么

```
manifest.json
agent.json
avatar
entity/persona/persona.md
entity/config/llm.json
entity/config/appearance.json
entity/state/chat.jsonl
entity/memory/…
entity/relation/…   entity/notes/…
entity/brain/…  entity/drives/…  entity/emotion/…  entity/appearance/…
files/…（智能体文件夹）
```

存档是**备份一份**：带人格、配置、记忆、关系网、记事本、情绪、立绘背景、聊天窗口，以及 `files/`（智能体文件夹）。导出只是复制，原目录不动、不删、不移；导入也会解到新智能体，不覆盖原智能体。
**不带**：`modules/`（模组与模组数据）、`entity/config/window.json`（本机窗口偏好）。旧包若没有 `files/`，导入后文件夹为空。

旧包如果在智能体根目录下带过一份 `manifest.json`，会在 zip 里形成第二份 manifest，预检读到旧名字；新导出已只写一份，遇到这种旧包重新导出一份即可。

`manifest.json`：

```json
{
  "format": "bab-archive/2",
  "app": "BetterAIBridge",
  "app_version": "0.7.0",
  "name": "小兰",
  "note": "",
  "created": "2026-11-29T15:57:04+08:00",
  "files": 19,
  "bytes": 833505,
  "has_api_key": false,
  "chat": {"lines": 4, "first_at": "…", "last_at": "…"},
  "memory": {"lines": 5, "days": 2, "digests": 0},
  "sections": ["persona", "config", "memory", "relation", "notes", "state", "emotion", "appearance", "files"]
}
```

`sections` 是给预检面板看的概览（不是逐目录白名单）：基础八项固定写；包内确实带了 `files/` 文件时追加 `"files"`，没带就不虚报。`section_bytes` 记录每组（`core`/`chat`/`observation`/`assets`）实际未压缩字节。

导出白名单：

- 顶层收 `agent.json`、`avatar`、`entity/`、`files/`。**模组永远不进存档**：模组装在 `<数据根>/modules/`，是 BAB全局的，同一个数据根下的所有智能体看到的是同一份；根目录其它残留文件（例如旧 `manifest.json`）也不进包，避免 zip 里出现第二份 manifest。
- 导入时同样只留 `agent.json`、`avatar`、`entity/`、`files/`：包里若混入 `modules/` 或其它顶层目录会被丢弃，`entity/config/window.json` 也会被删掉（窗口偏好不跨机器）。
- 跳过 `logs`、`log`、`node_modules`、`__pycache__`、`.git`、`.venv`、`venv`、`cache`、`.cache`、`tmp`、`.tmp`。
- 跳过 `.log`、`.tmp`、`.part`、`.syso`、`.bak`、`.new`。

## 3. API Key

- 默认**不带走**：打包时把 `entity/config/llm.json` 里的 `api_key` 删掉，`has_api_key=false`。
- 只有导出面板勾选「包含 API Key」才带上；拿到存档的人也能用这份额度，面板里有这句提示。
- 旧模板导出已删除：新导出不再生成 `template` / `blank` 标记，也不再提供「模板/分组/观测/素材」勾选项。旧模板包里的 `template`/`blank` 仍能被 `InspectArchive` 只读识别，但旧模板通常不带 Key，按下面的规则会导入失败。
- **导入必须验证 API Key**（见 §7.5）：
  - 有效 Key 的来源：导入向导第 1 页填写的「API Key」，或存档自带（`entity/config/llm.json` 的 `api_key`，包括 v1 旧档）；两者同时存在时以向导填写的为准。
  - 没有可用 Key、接口返回 401/403、额度用完/限流/5xx、网络不通或超时——一律**导入失败**，返回可读原因；不创建智能体、不留临时目录、不写 `setup.json`。
  - 存档自带的 Key 只由后端读取并用于验证与落盘，**不会回显到前端**：`InspectArchive` / `ArchiveDraft` / `ImportResult.Agent` 里都没有 Key 字段。
  - 验证通过的有效连接（API Key / API 地址 / 模型）会写进新智能体的 `entity/config/llm.json`；v1 旧档也把验证通过的 Key 落盘（不再一律丢弃）。

## 3.5 导出限制

- **同一智能体 5 分钟内不能二次导出**。限制在 `AppService.ExportAgentArchive`（用户实际走的入口）上强制：开始导出即在进程内占位（并发双击也只会打包一次）、成功保留；失败会撤销占位，可立即重试。冷却按「数据根 + 智能体 slug」隔离。
- **冷却时间戳持久化**：每次导出开始先从数据根读 `<数据根>/archive_export_gate.json`（`{"last":{"<slug>":"RFC3339Nano"}}`），成功导出才原子写入（`.tmp` → rename），失败不写盘；所以重启BAB主页/重开 Store 后 5 分钟内仍会被拦住。文件在数据根、不在 agent 目录里，绝不会被收进存档；`Store.ExportAgentArchive` 低层接口不限冷却。
- 冷却期内再次导出会返回可读错误（含剩余时间，如「请 4 分 30 秒后再试」），前端 toast 显示；导出弹窗底部也写明「同一智能体 5 分钟内不能重复导出」。
- `Store.ExportAgentArchive` 低层接口不限冷却（批量备份/既有测试直接用 Store 时不受影响）。

## 4. 聊天记录只带最近一段

聊天记录不是记忆，智能体读的是记忆与摘要；存档里的聊天只用来「下次打开知道聊到哪」。

- 窗口：最近 **14 天**，至少 **200 条**，最多 **2000 条**。
- 先按时间切 14 天；剩下的不足 200 条就从更早补到 200；超过 2000 只留最新 2000。
- 导出只改包内副本，不动本机 `chat.jsonl`。

## 4.5 体积预算与截断

- 导出按四组收文件：`core`（人格/配置/记忆/关系/记事/状态/情绪/立绘背景）、`chat`（`entity/state/chat.jsonl`）、`observation`（`message_hub.jsonl`、`braineval.jsonl`、`memory/mine.jsonl`、`self/versions/`）、`assets`（头像、立绘素材与 `files/` 智能体文件夹）。
- 用户入口固定备份口径 `core+chat+assets`（BAB主页导出的 `AppService.ExportAgentArchive` 不再接收分组/模板参数；`Store.ExportAgentArchive` 的 `Groups` 只是低层选项，留空表示全带；`Store.ExportAgent` 也按备份口径导出）。`observation` 不在备份内。
- `manifest.section_bytes` 记录每组未压缩字节；实测一个小体量智能体约 core 80 KB、chat 10 KB、observation 180 KB、assets 1 MB。
- 截断只改包内副本，不动本机：
  - `message_hub.jsonl` 只留最近 7 天；
  - `entity/memory/mine.jsonl` 只留最近 1 年；
  - `braineval.jsonl` 只留最近 500 轮；
  - `entity/self/versions/` 只留 5 份。
- 导入前先看磁盘：需要 `解压大小 × 1.1 + 8 MB`，不够就拒绝，报「磁盘空间不足：解压要 X，Y 只剩 Z」，不会解出半个目录。

## 5. 保护阈值

导入前会检查，不合格直接拒绝，不会解出半个目录：

| 检查 | 规则 |
| --- | --- |
| 成员数 | ≤ 200,000 |
| 路径 | 拒绝 `..`、绝对路径、卷名、symlink |
| 单文件 | > 256 MB 且压缩比 > 1000:1 → 拒绝 |
| 解压总量 | ≤ 目标盘可用空间 × 0.9 |
| 磁盘预检（导出） | 目标盘剩余 < 总量 × 0.6 + 1 MB → 报「磁盘空间不足」 |

导出先写 `.part`，成功后 `os.Rename`；失败删掉 `.part`。zip 由 Go 标准库自动切 zip64，不做体积硬上限。

## 6. 旧版（v1）导入

v1 是旧 Python 版的 `entity/` 白名单包。导入会在本机新建一个智能体，不覆盖现有的：

1. 人格：`entity/persona/persona.md` 直传；没有就拒绝导入。
2. 配置：`entity/config/llm.json` 取 `api_base`、`model`、`entity_name`、`relation`、`user_title`、`style`、`gender`。**Key**：正式导入先验证再写 `api_key`（见 §3、§7.5）；直接调 `Store` 的低层导入不带 Key 时仍不落盘旧 Key，并在 `warnings` 里说明。
3. 关系：`主人 / 朋友 / 家人 / 恋人 / 搭档 / 老师` 保留，空也保留，其它一律「陌生」。
4. 性格：`style` 命中 16 套才写 `Style`，否则进 `Personality`。
5. 记忆：`internal/<门>/YYYY.MM.DD.txt` 与 `external/<program>/<分类>/…` 全量合并成单线记忆，新写入行格式 `[日期][时间][项目][功能][人物]：原文`；旧 `[HH:MM]` 行读取时按文件名补日期。
6. `.raw/*.jsonl` 只在同一天没有 `.txt` 时用来补空缺，避免重复。
7. `_summary/*.md` 原样复制到 `entity/memory/_summary/`。
8. 情绪：`entity/emotion/state.json` 原样落盘，读取时由情绪引擎把旧的 `act1000` 与 `calm` 换算成 `act10000` 与 `reason`。
9. 自我档案：`entity/self/` 整目录复制。
10. 头像：`entity/face.png`（或 `persona/face.png`、`config/face.png`）写成 `avatar`。
11. 聊天：`entity/state/sessions.json` 只取用户门，优先级 `web:owner → qq:owner → bili:owner`；没有用户门就退到条数最多的 session 并在报告里写明。时间归一成带 `+08:00` 的 RFC3339，只留 `role/content`，相邻重复去重，同样套 14 天/200/2000 窗口。

### 门 → 项目/功能/人物

| 旧目录 | 项目 | 功能 | 人物 |
| --- | --- | --- | --- |
| `internal/owner`、`internal/web_owner` | BAB | 聊天 | 用户 |
| `internal/qq_owner` | QQ | 私聊 | 用户 |
| `internal/bili_owner` | B站 | 私信 | 用户 |
| `internal/qq_group_<号>` | QQ | 群聊 | 第三方 |
| `internal/qq_friend_<号>` | QQ | 私聊 | 第三方 |
| `internal/bili_other_<mid>` | B站 | 私信 | 第三方 |
| `external/program_qq/<分类>` | QQ | `<分类>` | 第三方 |
| `external/program_bilibili/<分类>` | B站 | `<分类>` | 第三方 |
| 其它、未知 | BAB | 聊天 | 第三方 |

`owner` 与 `web_owner` 是旧版同一扇门的两种叫法（旧版叫「主人门」是历史疏漏，现在统一叫「用户门」）。

### 确定性规则

- 编码：UTF-8 直接读；否则按 GBK 解。
- 坏行：问号过半的行跳过，计入 `skipped`。
- 空行、`#` 开头、日期/时段头、`-—·、` 前缀都按旧格式处理。
- 同日「人物 + 正文」重复只留第一条。
- 无法识别的目录计入 `skipped["未知目录"]`，不阻断导入。

## 7. 导入报告与记忆统计

每个被导入的智能体都会写 `entity/import-report.json`，包括：

- `format / legacy / name / slug / persona`
- `chatLines / chatFirst / chatLast / chatSession`
- `memoryLines / memoryDays / digests`
- `missing`（旧档缺头像/摘要）、`doors`、`skipped`、`warnings`

新导入的报告**不再有** `needsSetup / mandatory / setupFields`。旧数据里已经存在的 `setup.json` 仍能被 `AgentView` 读出（兼容修复用，见 §7.5）。

### 记忆统计唯一口径

记忆统计统一由 `memory_stats.go` 的 `MemoryTotals` 计算，禁止各处各数：

- `MemoryTotalsFromDir(agentDir)`：读落盘目录（`memoryStatOf` / 导入后报告用）。
- `MemoryTotalsFromFiles([]MemorySourceFile)`：读原始字节（`InspectArchive` 预检用）。
- `memoryTotalsArchiveStat(t)`：映射到 `ArchiveMemoryStat`（`Lines=Entries, Days=Days, Digests=Digests`）。

口径定义：

- **条数 `Entries`（= ArchiveMemoryStat.Lines）** = `timeline.json` 所有层条目数 + `entity/memory/` 根层旧日文件（`YYYY.MM.DD.txt` / `YYYY-MM-DD.txt`）的事件行数（`[` 开头的新格式行与旧式 `09:10 我：…` 都算一条）。两者相加，不互斥。
- **天数 `Days`**：按条目自身日期去重——timeline 取 `item.at` 的 `YYYY-MM-DD`，旧 txt 取文件名规整成 `YYYY-MM-DD`。
- **摘要 `Digests`**：`entity/memory/_summary/**/*.md` 的份数。
- 旧 `mine.jsonl`、`daily/*.md` 只作为附注，不再叠加进 `Entries`，避免重复计数。
- v1 旧档的日记忆在 `entity/memory/internal/<门>/` 等嵌套目录；`InspectArchive` 的 Legacy 分支会把它们的文件名规整成根层 `entity/memory/<YYYY.MM.DD>.txt` 再交给同一个 helper（只改传给 helper 的名字，不改真实条目）。

同一口径落到四处（页面显示均取这里的值）：

| 位置 | 字段 | 来源 |
| --- | --- | --- |
| 存档预检 `ArchiveInfo` | `memory.lines/days/digests` | `MemoryTotalsFromFiles` |
| 导入草稿 `ArchiveDraft` / 第 2 页「记忆」 | `memoryLines`（草稿只带条数，页面显示「X 条」） | `info.Memory.Lines` |
| 导入后 `ImportReport` / `import-report.json` | `memoryLines/memoryDays/digests` | `memoryStatOf`（v1 在复制摘要后重算） |
| 导出 `manifest.memory` | `lines/days/digests` | `memoryStatOf` |

## 7.5 导入流程：验证 Key、不再补全

- BAB主页卡片右键「存档」是唯一导出入口；BAB主页底部「导入存档」是唯一导入入口（单个文件、纸面五步向导），旧的托盘「存档」、多选批量、旧导入摘要 Modal、旧批量补全 Modal 都已删除。
- 导入向导五步：身份确认（含 API Key/地址/模型）→ 智能体身份核验 2 页 → 智能体档案 2 页；最后一步「导入」才真正落盘。
- **强制验证**（`AppService.ImportArchive` / `ImportArchiveWithDraft` → `importArchiveValidated`）：
  1. 读取存档内 `entity/config/llm.json` 的连接信息（v2 用 `base_url`，v1 用 `api_base`），再用向导 patch 里的 `apiKey/baseUrl/model` 覆盖得到有效连接；空地址回退 `defaultDeepSeekBaseURL`，空模型按地址回退：DeepSeek 地址用 `defaultDeepSeekModel`（`deepseek-flash`），其它 OpenAI 兼容第三方地址沿用 `gpt-4o-mini`（与运行时读配置的通用回退同向）。
  2. 有效 Key 为空 → 直接失败：「这个存档没有可用的 API Key，请先填写有效的 API Key 再导入；导入已取消，没有创建智能体」。
  3. 用有效连接发一条最小 `chat/completions` 探针（20 秒超时）；401/403 →「API Key 无效」；402/429/5xx/网络不通/超时/空响应也都失败，错误文案带原因和「导入已取消，没有创建智能体」。
  4. 验证通过才调用 `Store.ImportArchiveFile`，把有效连接通过 `ArchiveImportOptions{APIKey, BaseURL, Model}` 写入新智能体 `llm.json`；然后应用向导改动（`ApplyArchiveImportPatch`）。
  5. 应用改动失败会 `rollbackImport` 掉刚建的智能体，不留下半成品。
- 失败时进度停在 `error`；纸面向导显示错误并回到第 1 页（含「API Key」的错误），方便直接改 Key 重试；不创建智能体、不写 `setup.json`、不留 `.import-*` 临时目录。
- **导入不再走旧补全 Modal**：导入成功即完成、关窗回BAB主页。`ArchiveInfo` 不再有 `needsSetup/mandatory`；`ImportReport` 不再有 `needsSetup/mandatory/setupFields`；`importArchiveV2` 不再调用 `writeSetupState`。缺名字/称呼/关系等可选字段不再阻断导入（名字在向导第 2 页必填），缺 Key 则直接失败。
- 旧模板包：`manifest.template` / `blank` 仍会被 `InspectArchive` 读进 `ArchiveInfo.Template/Blank`，不会报错；但模板导出已删，旧模板通常没有 Key，按上面的强制验证会失败。若某个旧模板包自带有效 Key，带 `name` 等 patch 可以正常导入，同样不会写 `setup.json`。
- 兼容修复：升级前已经带 `entity/config/setup.json` 的旧智能体仍会在卡片/聊天页显示「待补全」，仍可通过 `CompleteArchiveSetup`（`showArchiveSetup` 旧补全卡）补齐并删除 `setup.json`；这只是旧数据修复通道，新导入绝不会再进入该状态。

## 8. 测试

- `archive_test.go`：v2 导出清单与剥 Key、勾选带 Key、`Sections` 补 `files`、聊天窗口、v2 往返导入、v1 合成包与真实 v1 fixture、导入 Key 验证（无 Key / 401 / 网络失败均不创建智能体、不自造 `setup.json`、无 `.import-*` 残留）、存档自带 Key 后端验证且不回显前端、向导 Key 写入、旧模板包兼容读取但不产生待补全、patch 失败回滚、5 分钟导出冷却（AppService 强制、按智能体隔离、按数据根隔离、Store 直调不受影响、成功落盘/失败撤销、**重开 Store + 新 AppService 仍拦住**、时间戳不在 agent 目录也不进存档）、记忆统计统一口径（manifest / Info / Draft / 报告 / 磁盘 helper 同数）、旧 `setup.json` 兼容修复。
- `archive_import_wizard_test.go`：草稿字段（名字/统计/文件夹/人格）、第 2 页记忆条数同口径、`files/` 往返、patch 落盘、原文件夹不被改动。
- `archive_manual_test.go`：设 `BAB_REAL_ENTITY` 指向真实旧库时，把一个 v1 包完整导入一遍（默认跳过）。

## 9. 旧存档缺头像/摘要

旧版存档可能没有 `entity/face.png`，也没有 `entity/memory/_summary/`。导入时**不补、不造**：

- 没头像 → 导入后头像为空，设置页「更换头像」补。
- 没摘要 → 记忆照常全量合并，摘要为空；等记忆到 450 KB 由小脑整理，或在设置里点「立即整理一次」。

`entity/import-report.json` 会写 `missing: ["avatar","summary"]`；旧包缺头像/摘要不影响导入成功（它们与 API Key 不同，不是必须项），也不会因此产生 `setup.json`。
