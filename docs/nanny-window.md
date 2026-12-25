# 保姆本体窗口（可互动模式）

> 2026-12-26 恢复可互动。这是隐藏彩蛋与开发期调试入口：只在仓库内部文档留维护记录，**不在更新说明、站点、关于页提**。

## 1. 它是什么

保姆是 BAB 里一个固定的只读工具人格：不是用户的智能体本人，不改任何东西，只负责看懂这个程序与当前智能体的现状、回答问题、给出能执行的下一步。

- 「对当前智能体全读」：只读当前智能体目录（`<数据根>/agents/<slug>/`）里的全部文本资料——人格、记忆、聊天原文、信息统筹、状态、配置。
- 「对程序文件全读」：只读 BAB 程序根里的源码、文档、前端与配置。
- **没有专门记忆库**：只有固定人设 + 只读工具现场查文件；不做检索、向量、长期记忆，不把任何东西写进智能体的记忆、人格、聊天或 `chat.jsonl`。
- 用当前智能体 `entity/config/llm.json` 的**主模型**（同 Key、同 BaseURL、同模型）；没有单独的保姆模型配置。

人设与开场白在 `nanny_prompt.go`（`nannyPersonaSystem` / `nannyOpeningLine`）。项目地图不写死旧版 Python 路径：每次提问注入当前时间与两个根的真实路径，由保姆用只读工具现查。

## 2. 怎么唤出（严格彩蛋）

在 BAB 聊天输入框里**整行**输入：

```
/wake up bab_nanny
```

- 发送时 `value.trim()` 后必须**逐字符相等**：区分大小写，不能带附件，不能多一个字。
- 例：`/wake up bab_nanny 你好`、`/wake up bab_nannr`、`/Wake up bab_nanny`、带附件发送 → 都按普通聊天处理（会进 chat/hub/memory、会发给智能体模型）。
- 正确的那一行不进聊天记录、不写记忆/信息统筹、不发给智能体模型；只调用 `AppService.OpenNannyWindow()` 开窗（已开则聚焦）。
- 没有菜单/设置/模组/桥入口；没有纠错、联想、自动补全提示；公开说明、站点、更新日志、关于页一个字不提。
- 前端拦截：`frontend/src/panel/chat/conversation.ts` 的 `send()`（在 `interrupt()` 之前）。
- 后端开窗：`appservice.go` 的 `OpenNannyWindow` → `main.go` 里注册的 `svc.openNanny`（560×620、无边框、透明底、不可缩放，URL `/?mode=nanny`，标题「保姆」）。

## 3. 窗口

- `frontend/src/nanny/window.ts`（DOM/交互）+ `frontend/src/nanny/chat-state.ts`（纯视图状态，可单测）。
- 打开先调 `AppService.NannyChatOpen()`：没有历史时显示原句开场白；有历史（2 小时内）直接续聊、不再重复开场白。
- 左保姆、右主人气泡；每条带 `MM-DD HH:MM` 时间。底部输入框 + 发送：Enter 发送，Shift+Enter 换行；等回复时输入框和发送禁用，并显示「正在看资料…」气泡；成功后才给双方填上时间。
- 错误用中文气泡显示（`（没回上：…）`）；失败的一轮不落盘。打开会话失败也让输入可用，再发一次会重新读会话。
- **不再摆 warn/bad 事实列表**；聊天页右侧保姆栏（`nanny_feed.go`）保持原样，两者互不替代、不共用数据。
- `main.ts` 的 `mode === "nanny"` 分支只调 `renderNannyWindow()`。

## 4. 只读工具

工具声明与分发：`nanny_read_tools.go`；路径解析/脱敏/列目录/读文本：`nanny_read.go`；搜索：`nanny_read_search.go`。

| 工具 | 用途 | 主要参数 |
|---|---|---|
| `list_dir` | 列目录（默认 200 项、最多 3 层） | `path`、`depth` |
| `read_file` | 带行号分段读文本（默认 200 行、最大 500 行；单次输出约 8000 字；单行上限 1200 字） | `path`、`start_line`、`max_lines` |
| `search_files` | 按关键词搜文本（不区分大小写），返回 `虚拟路径:行号: 内容`；默认 30 条、最多 50 条、最多扫 3000 个文件 | `path`、`query`、`max_hits` |

**两个允许根**（只能用虚拟路径）：

- `program/...`：BAB 程序根。开发态沿 exe 往上找含 `module betteraibridge` 的 `go.mod`（通常是仓库根 `BetterAIbridge-GO版/BetterAIBridge`）；安装态回退 exe 所在目录。
- `agent/...`：当前智能体目录 `<数据根>/agents/<slug>/`。

**边界：**

- 拒绝 `..`、绝对路径、盘符/UNC、空路径；解析后用 `EvalSymlinks` 再验仍在根内（软链接/junction 逃逸都拒）。
- 只读文本：UTF-8 且无 NUL；二进制、图片只可列名不可读；单文件 >4MB 不读；不执行命令、不联网、不写文件、不调模组/桥。
- 搜索与列目录跳过 `.git`、`node_modules`、`.cache`、`.venv`、`__pycache__` 等依赖/缓存目录，不跟随指向根外的链接。
- **密钥：** 整份拒读 `*token*.json`、`*secret*.json`、`*credential*.json`、`*.key`、`*.pem`、`.env` 等；`llm.json` 可读但 `api_key` 等字段显示 `[已隐藏]`。任何读出的文本还会把当前真实 API Key 原文替换成 `[已隐藏]`。模型请求正文不含 Key（只走 Authorization 头）。
- 工具结果有长度/条目上限，超限会明说并告诉模型如何续读或缩小范围。

## 5. 模型回路

- 入口：`AppService.NannyChatSend(text)`（`nanny_chat.go`）。`nannyCallModel` 是保姆专用多轮 chat-completions 调用，能带 assistant 的 `tool_calls` 与 `role=tool` 的结果（现有 `callChatCompletionWithTools*` 只吃 system+trigger，不能承载多轮工具消息）。
- 每次提问：SYSTEM（人设 + 时间 + 两个根）+ 会话历史（最近 40 轮）+ 用户消息 → 模型；有工具调用就在 Go 里执行只读工具、把结果作为 tool 消息追加 → 再请求，直到给出最终回答。
- 上限：最多 6 次模型请求（最后一轮不再给 tools，逼它用已读内容收尾）、最多 24 次工具调用、单次模型请求 90 秒、一次提问总超时 4 分钟；超限给中文提示，不落盘。
- 非流式。错误翻成中文：缺 Key、401/403、429、超时、网络错误、空回复、5xx。
- 兜底：若模型不支持工具调用（服务端 400/4xx/5xx 报错里出现 tool/function/unsupported 等），`nanny_fallback.go` 会重发一次不带 tools 的请求：旧版式只读扫描（两个根的目录 + 人格开头；话里带「看/查/找/读/目录/文件/代码」等意图时才按路径读、按关键词搜）。兜底仍只读、仍用同一模型与人设。

## 6. 会话落盘（保姆自有，不是记忆库）

- 路径：`<数据根>/nanny/<slug>/chat.json`。**不在当前智能体目录里**，不进 agent 记忆/history/hub/提示词，不跨智能体共用；不做检索、向量、长期记忆。
- 字段：`{version:1, updatedAt, messages:[{role,content,at}]}`；一条会话只保留最近 40 轮（80 条消息）。
- 打开窗口/重启 BAB：2 小时内重开接着上次；超过 2 小时不活跃视为过期，下次唤出只有开场白，下一次成功回答会用新对话覆盖旧会话。
- 只落成功的一问一答；失败的错误气泡不落盘。
- 旧 Python 版的 `entity/state/nanny_chat.json` 不迁移、不读取（新版是保姆自有目录里的新文件）。

## 7. 验证

- Go：`nanny_read_test.go`（列目录/读文本/搜索/脱敏/越界与二进制拒读/分段读/工具分发）、`nanny_chat_test.go`（工具回路落盘与续聊、不写智能体目录、缺 Key/500 不落盘、40 轮裁剪与 2 小时过期、无 tools 兜底、步数上限）。
- 前端：`frontend/test/nanny/chat-state.test.ts`（视图状态、开场白、发送守卫、窗口接线契约）。
- 手测：真实 exe + CDP + 本地模型桩（不花钱）走完 `输入指令 → 开窗 → 问一句 → 看见工具调用回填 → 关窗再唤 → 续聊`；记录与截图见 `_run-data/ledger-main-split.md` 与 `_run-data/ui/nanny-chat-20261226-*.png`。
