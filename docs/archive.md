# 存档格式与导入规则

存档是「把整个智能体带走」的唯一格式：扩展名 `.babpak`，本质是 zip。新版写 `bab-archive/2`，旧 Python 版是 `bab-archive/1`，导入同时认这两种，也认直接改名的 `.zip`。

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
  "sections": ["persona", "config", "memory", "relation", "notes", "state", "emotion", "appearance"]
}
```

`section` 只是给预检面板看的概览；真正决定收哪些文件的是导出白名单：

- 顶层只收 `agent.json`、`avatar`、`entity/`。**模组永远不进存档**：模组装在 `<数据根>/modules/`，是启动器全局的，同一个数据根下的所有智能体看到的是同一份。
- 导入时同样只留这三项：包里若混入 `modules/`、`files/` 或其它顶层目录会被丢弃，`entity/config/window.json` 也会被删掉（窗口偏好不跨机器）。
- 跳过 `logs`、`log`、`node_modules`、`__pycache__`、`.git`、`.venv`、`venv`、`cache`、`.cache`、`tmp`、`.tmp`。
- 跳过 `.log`、`.tmp`、`.part`、`.syso`、`.bak`、`.new`。

## 3. API Key

- 默认**不带走**：打包时把 `entity/config/llm.json` 里的 `api_key` 置空，`has_api_key=false`。
- 只有导出面板勾选「包含 API Key」才带上；拿到存档的人也能用这份额度，面板里有这句提示。
- 旧版（v1）存档不论有没有 Key，导入时一律丢弃，并在报告里写一条警告。

## 3.5 模板导出（可分发）

导出面板可以勾「导出为模板（可分发）」，包留在磁盘上供别人导入：

- 清空 `agent.json` 的 `name`、`userNickname`、`userTitle`、`relation`，并在 manifest 写 `template: true`、`blank: ["agentName","userNickname","userTitle","relation"]`。
- 强制不带 Key（即使同时勾了「包含 API Key」）。
- 人格必须至少 20 字（去 BOM 后按字符算），否则报「模板人格太短」；人格本身保留，模板靠它定义“是谁”。
- 文件名回退成 `存档-BAB-模板-<YYYYMMDD-HHMM>.babpak`。
- 模板包导入后必须补全才能用（见 7.5）。

## 4. 聊天记录只带最近一段

聊天记录不是记忆，智能体读的是记忆与摘要；存档里的聊天只用来「下次打开知道聊到哪」。

- 窗口：最近 **14 天**，至少 **200 条**，最多 **2000 条**。
- 先按时间切 14 天；剩下的不足 200 条就从更早补到 200；超过 2000 只留最新 2000。
- 导出只改包内副本，不动本机 `chat.jsonl`。

## 4.5 体积预算与截断

- 导出按四组收文件：`core`（人格/配置/记忆/关系/记事/状态/情绪/立绘背景）、`chat`（`entity/state/chat.jsonl`）、`observation`（`message_hub.jsonl`、`braineval.jsonl`、`memory/mine.jsonl`、`self/versions/`）、`assets`（头像、立绘素材与 `files/` 智能体文件夹）。选择器导出弹窗固定 `core+chat+assets`，只问是否携带 API Key；`observation` 不在默认备份内。
- `manifest.section_bytes` 记录每组未压缩字节，导入预检直接展示；实测一个小体量智能体约 core 80 KB、chat 10 KB、observation 180 KB、assets 1 MB。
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
2. 配置：`entity/config/llm.json` 取 `api_base`、`model`、`entity_name`、`relation`、`user_title`、`style`、`gender`；**Key 丢空**。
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

## 7. 导入报告

每个被导入的智能体都会写 `entity/import-report.json`，包括：

- `format / legacy / name / slug / persona`
- `chatLines / chatFirst / chatLast / chatSession`
- `memoryLines / memoryDays / digests`
- `doors`（每个旧门进了多少行）、`skipped`（每种跳过原因计数）、`warnings`

P4「交给保姆修」暂时挂起：目前只做确定性规则，报告与 `entity/memory/_repair/` 目录位留给以后的保姆。

## 7.5 导入补全（模板与缺字段）

- 预检会算 `missing`：`agentName`、`userNickname`、`userTitle`、`relation`、`persona`、`apiKey`；模板包恒为 `needsSetup`，且 `mandatory=true`（不补全不让用）。
- 导入后 `ImportReport` 带 `needsSetup / mandatory / setupFields`，并写 `entity/config/setup.json {fields,mandatory,at}` 留痕。
- 补全接口：`CompleteImportedAgent(slug, patch)`（`AppService.CompleteArchiveSetup`），可改名字/昵称/称呼/关系/人格/Key/base_url/model；写入 `agent.json` 与 `entity/config/llm.json`，成功后删掉 `setup.json`。
- 前端复用“新建智能体”的四步表单做模态补全：名字必填、Key 模板必填，普通包可以「稍后」；导入多个包时可勾「应用到本次全部」。

## 8. 测试

- `archive_test.go`：v2 导出清单与剥 Key、勾选带 Key、聊天窗口 200/2000、v2 往返导入、v1 合成包（记忆合并、门映射、情绪、头像、聊天、无用户门警告）、路径穿越、伪 zip、门映射表、模板留白与人格校验、四组预算与截断、模板导入后补全、`testdata/legacy-v1.babpak` 真实 v1 包 fixture。
- `archive_manual_test.go`：设 `BAB_REAL_ENTITY` 指向真实旧库时，把一个 v1 包完整导入一遍（默认跳过）。

## 6. 旧存档缺头像/摘要

旧版存档可能没有 `entity/face.png`，也没有 `entity/memory/_summary/`。导入时**不补、不造**：

- 没头像 → 导入后头像为空，设置页「更换头像」补。
- 没摘要 → 记忆照常全量合并，摘要为空；等记忆到 450 KB 由小脑整理，或在设置里点「立即整理一次」。

`entity/import-report.json` 会写 `missing: ["avatar","summary"]`，导入预检面板也会显示一行「旧存档没有头像/摘要，导入后可在设置里补」，避免被当成导入失败。
