# 信息统筹唯一上下文 + 通用房间回复等待机制（设计方案）

> 日期：2026-12-25。用户明确：**智能体的上下文只有信息统筹，没有其他任何地方。**  
> 本方案先修 MiniChat 的信息统筹入站，再把“等待 6–8 秒 / 被提及 1 秒 / 有人先说不说”做成独立的通用房间回复调度，不把它塞进信息统筹，也不新增停止/重试/清空等操作。

## 1. 事实与问题

真实数据根（`%LOCALAPPDATA%\BetterAIBridgeNext`，2026-12-25 21:03–21:10）：

- `module_state/minichat/data/room/room.json`：21 条消息、7 轮，其中 7 条用户消息。
- 两位智能体各自 `entity/state/message_hub.jsonl` 各 7 条 `[minichat][MiniChat][智能体]`；**0 条用户行、0 条其他成员行**，全是自己的回复。
- `info_context.json` 没有 `minichat` 专属规则，走模块窗口默认 `Include: true, Max: 20`；实际只有 7 条自己的回复，**没到上限**。
- `MiniChat` 走 `/v1/modules/agent-reply` 旁路：[kernel.go](../../kernel.go) 的 `handleModuleReply` 只把智能体回复写到 Hub；`body.Events` 里的用户原话与其他成员发言只进当次 system 的临时 `events` 块，**没有写进 Hub/InfoStore**。
- 因此：
  - 当次请求的 `events` 临时文本里有用户原话，但信息统筹/日志/活动集没有；按“上下文只有信息统筹”的口径，等于没有上下文。
  - 每个智能体的信息统筹里只有自己以前的回复，会自我强化；截图中的连续重复回复与此一致。
  - 模组指标 `事件 0 / 回复 0` 说明 MiniChat 绕过了通用模组事件路径。

结论：**不是 `Max=20` 卡住，而是入站从未入账。** 先补入账，再谈上限与等待。

## 2. 硬原则

1. 智能体房间对话上下文唯一来源 = 该智能体自己的 Hub → InfoStore 活动集 → `InfoStore.ContextText`。
2. `events` 只做触发、引用 ID、入站补录/去重元数据；**不再把 events 正文拼进 system**。
3. 功能说明/模组概览/`agentPrompt` 是规则与功能说明，不是另一份房间历史。
4. 等待是回复调度，不是信息统筹的职责；等待逻辑不得往模型 system 里额外写一份对话副本。
5. MiniChat 只保留纯共处聊天；不新增停止、重试、清空、语音、附件、SSE。

## 3. 设计 A：入站消息进信息统筹

### 3.1 入站事件形状

`moduleReplyEvent` 在 `id/actor/text` 基础上补充足以判别人与去重的字段（具体 JSON 名以实施时为准）：

- `kind`：`user` / `member`（旧调用缺省按 `actor == "用户"` 推断 user，其余按 member）。
- `slug`：member 的稳定 slug；`name`：显示名。
- `id`：房间消息稳定 ID（MiniChat 现有 `m1,m2,…`）。

MiniChat 的 `messages_for_round()` 输出这些字段；用户消息 `kind=user`，成员消息 `kind=member` 且带 `slug/name`。

### 3.2 内核入站：写一次，按位置、按人

在目标内核新增统一入站函数（`handleModuleReply` 在调模型前调用；`agent-reply` 与新 `room-round` 都走它）：

- 对每个 event：
  - **用户** → HubEvent：`Project=模组ID`、`Function=模组窗口`、`Actor=ActorUser`、`Text=原文`、`Format=2`、`Source=pbab:<模组ID>`、`Knowledge=Observed`、`Visibility=agent`；行显示 `[用户/用户昵称]`。
  - **其他成员** → HubEvent：`Project/Function` 同上、`Actor=成员显示名`（`slotLabel` 对非角色词原样显示，行显示 `[库容]`/`[枫]`，不能写成“我”）、正文、Format 2。
  - **本成员自己的历史回复**（`kind=member && slug == body.Member`）跳过：它生成时已通过 `recordAgentOutbound` 写入自己的 Hub；跳过避免重复。
- 写入走现有 Hub/InfoStore 唯一通道，逐条 `recordRef`，不另建影子上下文。
- 返回并记录 `房间消息 id → Hub 事件 id` 映射；回复 Hub 行的 `References` 使用映射后的 Hub id。
- 入站只作为信息统筹上下文；默认不额外写记忆、不动情绪（保持 MiniChat 现在不写记忆的行为）；不改变 `[BAB]` 已有规则。

### 3.3 持久去重

MiniChat 每次可以把最近一段房间快照（含旧消息）送到目标成员；必须保证同一成员同一房间同一消息只入账一次：

- 去重键：`模组ID | 实例ID | 房间消息 id`。
- 去重集合按目标智能体持久化在 `entity/state/` 下的一个小 sidecar（有界，只留最近使用的键；恢复/重启后继续去重）。
- 快照可重复、可补未来消息；不同成员各自一份去重，互不串。
- 去重与入账在同一临界区，避免并发重复。

### 3.4 上下文收口

- `moduleReplySystemForBridge()` **移除 events 正文块**；system 只保留：人格、模组概览句、当前窗口、对象关系（如有）、`InfoStore.ContextText`、routing 等指令。
- 旧协议 `moduleReplySystem()` 同样不再把 events 正文拼进 system，避免留下第二个入口；旧协议若还有依赖，改成先入 Hub 再回复。
- `body.Events` 继续用于：触发标签、引用、入站补录、`refs` 统计；**不用于生成对话正文**。
- 依赖顺序：先保证所有入站都被写入 InfoStore，再撤 events 正文块；若某目标成员入站失败，不能调用其模型。

### 3.5 上限加强

- 模块窗口默认 `ContextRule{Include:true, Max:20}` 提高到 `Max:60`，与房间最近 60 条记录对齐。
- 用户已有的自定义上下文开关/Max 不被覆盖；`max_history` 保持 120。
- 60 是上下文可见条数，不是消息存储上限；更长历史按现有 overflow 规则转灰，仍可从日志查看。
- 实施时检查 token/上下文占用与现有测试，如有明显膨胀，用测试量化后再决定是否 60 或 40。

## 4. 设计 B：通用房间回复等待（先到点者发言）

### 4.1 语义（按用户原话）

- 一轮由用户的一条新消息开始；房间内所有选中且在线成员为候选。
- 每个候选一个随机等待窗口：`[6s, 8s]`；被 `@` 提及的候选为 `1s`。
- 到点时若还没有人发言、该成员仍选中且在线 → 获得本轮发言权，调用其内核生成回复。
- 一旦某成员产生**非空回复**并成为本轮发言者：本轮结束；其他候选计时取消；已在进行的模型调用结果迟到则丢弃。
- 到点者沉默或失败不算“有人发言”：释放发言权，下一位到点者补位；全部候选都沉默/失败后本轮结束，返回安静/失败结果。
- 等待期间用户发新消息：取消旧轮（旧结果丢弃），把新消息入信息统筹，并以新消息重新起一轮 6–8 秒等待。
- 只把同一房间的用户消息或其他成员实际回复当“发言”；`[BAB][身体]`、`[BAB][思考]`、提示、查询结果不算。
- 到点前重查选中/在线/内核可达；离线或被取消的成员不调用。

> 行为变化：MiniChat 一轮从“每个在线成员依次都回一次”变为“最先到点的一位回；前面的人沉默/失败时后面补位”。这是“若中途没有人发言，智能体才发言”的直接结果，需要作为验收口径。

### 4.2 新通用入口：`POST /v1/modules/room-round`

模块→宿主的房间消息入口，供 MiniChat 及未来多成员房间模组使用，走既有 gateway 鉴权（`X-Bab-Token` + `X-Bab-Module`）与“进入上下文”权限。

请求：

```json
{
  "instance": "chat:fixed",
  "messageId": "m21",
  "text": "？",
  "at": "2026-12-25T21:20:00+08:00",
  "mentions": ["库容的slug"],
  "history": [
    {"id": "m20", "kind": "user", "actor": "用户", "text": "...", "at": "..."},
    {"id": "m19", "kind": "member", "slug": "afeng", "name": "枫", "text": "...", "at": "..."}
  ]
}
```

- 宿主校验模组/实例/功能 `replyable`/上下文权限；`history` 是用于入站补录与去重的最近房间快照（可含本条），不直接进模型。
- 宿主把 `history` 逐目标入 InfoStore，再按候选设计时；返回：

```json
{"ok": true, "roundId": "room-<n>", "candidates": ["slug1", "slug2"]}
```

- 同一 `(模组,实例)` 收到新的 `room-round` 即取消上一轮未完成计时与发言权，旧轮所有迟到结果丢弃。
- 没有选中/在线成员时立即结束并返回明确结果（不调用任何模型）。

### 4.3 宿主调度状态机

新增独立组件（建议 `module_room_reply.go` + 测试），不放在 InfoStore 里：

- 内存按 `(模组, 实例)` 保存当前轮：`roundId/messageId/candidates/deadlines/timers/inFlight/spoken/attempted/errors`。
- 计时器到期：
  1. 轮次已被取消/已有发言者 → 忽略。
  2. 重查成员仍选中且在线；不在则记 skipped，继续等其他人。
  3. 已有模型调用在途 → 标记此成员 ready，等当前调用结束再决定；不并发多调。
  4. 否则调用该成员内核 `/v1/modules/reply`（复用 agent-reply 已有的归属覆写/内核调用与超时；入站已在前面完成）。
- `/v1/modules/reply` 返回：
  - 非空回复：声明本轮发言者 → 取消其余计时 → 把该回复作为“其他成员发言”写入其他候选的 InfoStore（去重）→ 回调模块结果；之后到达的模型结果不再写/不再回调。
  - 空回复（沉默）或错误：记 `silent/failed`；清 inFlight；若有已到期/待尝试候选则继续尝试下一位；没有则本轮结束并回调 `outcome`。
- 一轮结束回调到模块 `run`（复用 `forwardReply` 式的模块调用）：
  - 进度：`action=room_round_progress`，`stage=waiting|thinking`、`roundId`、`messageId`、`member{slug,name}`（可选，只用于 UI“正在回应”显示）。
  - 结果：`action=room_round_result`，`roundId`、`messageId`、`reply{slug,name,text}|null`、`errors[]`、`outcome`（replied/silent/failed/no_online/cancelled）。
- 模块被停用/停止/卸载或成员变化时：调用 `cancelRoomRounds(moduleID/instance)`，停计时并丢弃结果；确保不会回写到已停的模组。
- 进程重启：内存计时不持久化，旧轮作废；模块下次消息重新开始。与现有聚合窗口一致，不写持久队列。
- 计时使用可注入的 min/max/mention 时长与 RNG，生产默认 `6s/8s/1s`，测试可缩到毫秒，避免真实等待 8 秒。

### 4.4 提及

- `room-round` 的 `mentions` 是**成员 slug 列表**，由模块提供；宿主只接受当前选中/在线成员，未知忽略。
- MiniChat 在用户发言入房时解析文本：`@显示名` 或 `@slug`，按当前选中成员最长匹配，要求边界（空白/标点/行尾/中文标点）；命中后作为 `mentions` 提交。其他模块可以直接传结构化 mentions。
- 被提及成员的窗口 = 1 秒，其余 = 随机 6–8 秒；多个成员被提及则都 1 秒，仍由先到点者发言。
- “被提到”不是旧的 `moduleEventRequest.Mentions`（那里只是事件引用，不表示成员提及）；新字段在 `room-round` 单独定义，避免语义混淆。

### 4.5 与旧路径关系

- `/v1/modules/agent-reply` 保留兼容，但同样必须先做入站入 InfoStore，再用信息统筹作为上下文；MiniChat 主路径迁到 `room-round`。
- `/v1/modules/event` + 自动聚合是旧的单内核事件路径：本轮**保留其原 5 秒聚合/急件行为**，只去掉 events 正文拼上下文（上下文已由该路径先写 Hub，因此仍从信息统筹读取）；它只服务单内核实时批次，不能跨进程取消其他成员。需要“先到点者独占”的多成员房间（MiniChat 及未来房间模组）统一走 `room-round`。旧聚合的等待/提及迁移留作后续，不在本轮验收中。

## 5. MiniChat 改动

- 移除本地单 worker 顺序调用 `/agent-reply` 的循环；`/api/send` 先把用户消息写 `room.json`，解析 mentions，然后调用宿主 `room-round`（可放后台线程/异步回调，避免长等阻塞 HTTP）。
- 宿主只回调 `room_round_result`（未实现 progress）：非空 reply 追加到 `room.json`，更新 `notice`/`errors`，清 busy；`outcome=silent` 用现有“这一轮没有成员发言…”提示，failed 记成员错误。等待/回应中 UI 以 `busy` 显示“正在等待成员回应…”（无当前成员名进度）。
- 模块不再自己写 Agent 回复到 kernel hub；宿主/Kernel 在发言者被调用时写入。用户/成员 InfoStore 入账由宿主负责。
- `room_store.py`：取消“每轮每个在线成员依次写回复”的假设；回复仍按房间顺序追加。用户连续发言时新 `room-round` 取消旧轮，旧回调按 messageId 忽略。
- `views/chat.html`：文案保持朴素，只把等待阶段显示为“正在等待回应…”/“成员正在回应…”；不新增按钮，不加节日文案。
- 设置（`room_name` 默认 MiniChat、`snow_enabled`、`max_history`）不变；README 更新行为：一轮由最先到点的成员发言。

## 6. 落点

- Go：新增 `module_inbound.go`（入站 Hub/InfoStore、去重、映射）、`module_room_reply.go`（room-round 调度）、`module_inbound_test.go`、`module_room_reply_test.go`；`kernel.go`（InboundEvents 兼容、context 收口）、`module_roster.go`（agent-reply 先入站）、`module_gateway.go`（路由）、`module.go`（Stop 取消轮次）、`info.go`（模块窗口默认 Max 60）。`module_aggregate.go` 仅移除 events 正文块（去重已在既有 events 路径中）。
- Python：`MiniChat-源码/server.py`、`bridge.py`、`room_store.py`、`views/chat.html`、`README.md`、`tests/test_minichat.py`、`build_pbab.py`。
- 文档：`docs/module-protocol.md`（新端点和语义）、`docs/module-bridge.md`（信息统筹唯一上下文）、本方案追加实施记录、台账。

## 7. 验收

1. **入站与唯一上下文**
   - 真实安装 MiniChat 后，两位智能体的 `message_hub.jsonl` 出现用户行、其他成员行、自己的回复；InfoStore 活动上下文与日志一致。
   - system 中 `moduleReplySystemForBridge` 不再有 events 正文块；房间消息只通过 `InfoStore.ContextText` 出现；概览/规则仍在但不含房间历史。
   - 重复推送同一历史快照不重复入账；自己的旧回复不重复写；引用使用 Hub id。
   - 模块窗口默认 Max 60；实际会话行数增长后不被 20 提前截断；显式用户规则仍覆盖默认。
2. **等待/提及**
   - 可注入时钟/随机数的 Go 单测：窗口落在 6–8s；提及 1s；先到点者在无人发言时发言；其他候选取消；A 沉默/失败后 B 补位；新用户消息取消旧轮并重开；迟到回复不计；离线/取消成员不调用；无候选时无调用。
   - 两假内核的 MiniChat e2e：默认等待下首位到点者回应；提及者 1s 先答；后者不重复；事件（用户/成员）已先入两位 InfoStore；日志/活动集有对应行。
   - 旧 aggregate 测试按新口径更新（窗口重置/提及/重要度不再绕过）；实际等待时长通过注入缩短。
3. **回归与门禁**
   - MiniChat Python 测试更新并覆盖 send/回调/mentions/取消/持久化；新建 `MiniChat.pbab` 过 `pbab check`；README 行为更新。
   - 全量 Go、Python 工具箱、前端、`go vet`、`tools/build.ps1` 通过；旧归档与无关文件不动。

## 8. 实施顺序

1. 信息统筹入站 + 去重 + 去掉 events 正文块 + 默认 Max 60；先补“真实 Hub 行/InfoStore 上下文/system 无 events 块”测试。
2. 通用 `room-round` 调度器（可注入时钟）与单元测试。
3. MiniChat 迁到 `room-round`（mentions、回调、等待状态、重启/停用清理），重建 `.pbab`。
4. 旧 `/agent-reply` 和 aggregate 兼容收口；更新文档、台账；全量门禁与构建。

## 9. 非目标 / 待确认

- 不加停止本轮、重试未回应、清空房间；不做 SSE、语音、附件、编辑/撤回。
- 本方案按“先到点者发言、其他人取消”写；若实际要求是“安静后仍每个在线成员依次回一次”，只需替换调度策略（第 4.1 节），信息统筹部分不变。
- 是否把模块窗口默认上限直接设为 60，还是先设 40 再按 token 评估，实施时用真实上下文长度量化后汇报。

## 10. 实施结果（2026-12-25）

- **信息统筹唯一上下文**：新增 `POST /v1/modules/ingest`；`moduleReplyEvent` 增 `kind/slug/name/at`；用户/其他成员写目标内核 InfoStore，自己的旧回复跳过；`(模组|实例|房间消息id)` 持久去重（`entity/state/module_ingest.json`）并返回 Hub id；`moduleReply` 入站后回复 References 用 Hub id。`moduleReplySystem` 与 `moduleReplySystemForBridge` 的 events 正文块已删除；`/agent-reply` 由宿主置 `ingestEvents:true`，room-round 调度前先对每个候选调用 ingest。模块窗口默认 `Max` 20→60。
- **通用 room-round**：新增路由/调度状态机（`module_room_reply.go`）：新消息取消旧轮 → 入站全部在线候选 → 随机 6–8 秒（提及 1 秒）→ 先到点者获得发言权 → 非空回复取消其他候选并回调模块；沉默/失败不占发言权、到点候选补位；新用户消息取消旧轮、迟到结果丢弃；停止模组时取消未完成轮。无 online 立刻返回 `no_online`。
- **MiniChat**：移除本地 worker 循环；`/api/send` 写 `room.json` 后异步提交 `room-round`（含最近 60 条房间快照、解析的 `@显示名/@slug` 提及）；`room_round_result` 回调按 messageId 只接收当前轮结果，落回复/错误/提示；UI 等待时显示“正在等待成员回应…”。设置/圣诞画面不变。
- **偏差/边界**：未实现 progress 回调（UI 不显示当前成员名）；旧 `/v1/modules/event` 聚合保留 5 秒/急件原行为，不享受 room-round 等待/提及/跨成员抢占；`/v1/modules/respond` 原本已写 Hub，未改。当前 MiniChat 一轮只由最先到点的一位发言，其他成员取消。
- **验证**：Go 全量 **54.735s 通过**（含新增 `module_inbound_test.go` 2 项、`module_room_reply_test.go` 7 项、更新后的 `TestMiniChatPackageEndToEnd`：两假内核均收到入站用户原话、仅先到点者被调用、概览/身份/稳定数据根正确）；MiniChat Python **10 项通过**（0.757s）；Python 工具箱 **31 项通过**（70.852s）；前端 **113 文件 / 879 项通过**；`go vet .`、`tools/build.ps1` 通过。新包 `MiniChat.pbab` 84,883 B / SHA256 `E16E787F…DF08B45`，`pbab check` 通过；exe **29,284,864 B / 2026-12-25 22:02:28 / SHA256 5143F5C6…EB0058D**。

## 11. 追加：通用对象登记进关系网（2026-12-26，用户登记部分已由 §12 修正）

- 用户确认：不是给 MiniChat 特判，任何模组的信息统筹入站都要能登记对象；小模型/关系内容缺失时**只记录对象位置片**，不因没内容而不建卡。
- 通用实现：`moduleReplyEvent` 增可选 `object/objectDisplay/hostRef`（已有 `kind/slug/name`）；`ingestModuleEvents` 对新入账事件（去重只对新事件）调用 `observeIngestObjects`，通用解析：
  - `kind=user` → `user:owner`（显示目标智能体的用户昵称）；
  - `kind=member + slug` → 若目标是宿主智能体则 `agent:<slug>`，否则按 `third:pbab:<模组>:<对象>`；自己的对象由 `moduleObjectRelationID` 自动跳过；
  - `object` → 从该功能实例声明的 `objects` 解析（含 hostRef 映射）；未声明也可用 `objectDisplay/hostRef` 落 `third:pbab:`。
  - 写 `[模组ID][功能]` 位置片走既有 `observeModuleObject`，不需要小模型；重复历史快照不刷新 Revision，新事件再次遇到才推进。
- 这适用于任何模块：`/v1/modules/ingest`（room-round 调度前）、`/agent-reply`（`ingestEvents`）、MiniChat/未来房间模组均经同一内核入站函数；不再需要在 MiniChat 写关系网逻辑。
- 未变：`/v1/modules/event` 的既有 `object` 分支继续使用；小模型语义关系观察（`observeModuleRelationTurn`）仍需配置小模型，缺失时关系卡只带 `[模组][功能]` 与“最近一次”。普通 `[对话]` 的 `user:owner` 卡仍依赖小模型观察器，本轮未加主模型回退。
- 新增测试 `module_inbound_relation_test.go`（与 MiniChat 无关的 `objdemo` 模组）：用户、其他成员、模组声明 third 对象建卡；self 不建；位置片正确；重复快照不推进 Revision；新事件推进 Revision。
- 验证：Go 全量 **49.634s 通过**；`go vet .`、`tools/build.ps1` 通过；MiniChat 包仍 `E16E787F…DF08B45`（本轮无 Python 改动）；exe **29,292,032 B / 2026-12-26 00:07:38 / SHA256 9643400E…ADC0C13**。

## 12. 纠偏：聊天测试修复、自然点名/多人回应、用户不进关系网、对象提示词与关系网新视图（2026-12-26 01:xx）

> 2026-12-26 重头分析后的最终设计与实施见 [2026-12-26-relation-content-as-prompt.md](2026-12-26-relation-content-as-prompt.md)。本节及 §13 中关系网内容（多位置合并/按位置摘要、聊天事件流水、Hub 回填聊天记录、facts 当事件、旧提示词格式、用户观察器保留）的旧结论均以新方案为准；聊天规则、InfoStore/room-round 基础仍有效。

### 12.1 聊天测试实况与修复

- 实况：r14 用户“枫？”→ 枫 00:25:31 的回复被写成 `[MiniChat][共处聊天]`（不是 `[minichat][MiniChat]`），房间只追加了库容 00:25:33 的回复；模块日志同一轮有 00:25:31 与 00:25:33 两次 `run`。r15“你们都开口说话呀！”只回了库容。
- 根因 1（bug）：模块回复回合里，旧 `window_*` 工具指向当前模块窗口时走了 `sendModuleWindowMessage`（写 `[模块名][窗口]` 并直接 `/v1/run`），没有进入 `out.ModuleReplies`；`handleModuleReply` 返回空，调度器把枫当沉默，到点后由库容补位。已修：`runWindowTool` 在当前 `turn.CurrentTargetID` 等于目标窗口时把正文放进 `out.ModuleReplies`，由外层统一写 Hub/返回 room-round；新增 `TestLegacyWindowToolInModuleReplyDefersToCurrentRoom`。
- 根因 2（旧文案）：MiniChat `module.json`/安装后的 `functions.json` 仍写“按成员顺序依次回应”“本轮已经出现的其他成员回应”。已同步为：普通消息最先到点者一位回应；点名/群体称呼时被点名者先回应，点名多位时每位各回一次。
- 根因 3（自然语言没识别）：`_parse_mentions` 原来只认 `@`。已改为识别 `@显示名`、直接出现的显示名/slug（最长优先、英文 slug 按词边界、邮箱遮掉），以及群体称呼“你们都/你们俩/你俩/你两/大家”视为点到全部选中成员。`枫？`→只点枫；`库容怎么不说话？`→只点库容；`你们都开口说话呀！`→点全部。
- 调度规则：无 `mentions` 的普通消息保持“先到点者唯一发言”；有 `mentions` 时只让被点名的在线成员回应（1 秒起答），点名多位则 `multi` 轮，每位各回一次、互不取消；被点名者不在线返回 `mention_offline`，不改由别人代答。结果回调新增 `final` 与 `replies[]`（单回复仍带 `reply`）；MiniChat 逐条追加，一个用户轮可落入多个成员回复。

### 12.2 用户不进关系网、不拉取用户对象

- `moduleObjectRelationID` 对 `user:*` 返回 `usable=false`；`moduleEventRelationObjects` 跳过 `kind=user` 与 `hostRef:user:*`；入站登记、`/v1/modules/event` 对象分支、功能对象提示词统一不登记/不拉取用户。
- `AppService.RelationCards` 与前端视图都过滤 `user:*` 卡；旧模块入站生成的琛柯卡不再显示。
- 迁移兜底：读取关系文件时丢弃“只有模组位置片、无本地 [BAB][对话] 片、无任何关系内容”的 `user:*` 空壳卡（保留真正的本地用户关系卡）；旧 `objects.json` 不主动改写，读取即不再暴露这些空壳。
- 模块回复不再注入 `residentUserRelationLayer`（`user:owner` 的关系网位置片）；用户身份/关系继续来自创建时的系统/人格/关系提示词与模组概览。普通 `[对话]`/`PromptPreview` 原有 user:owner 关系层保持不动（不在模组行为路径）。
- 通用对象登记仍覆盖所有模组：非宿主 `kind=member`/显式第三方 `object` 落 `third:pbab:<模组>:<对象>`，其他宿主成员落 `agent:<slug>`，自己的对象跳过。

### 12.3 回复对象时提为提示词

- 新增 `moduleObjectRelationForEvents`（`module_relation.go`）：从房间历史/事件解析非用户、非自己对象，按当前 `[模组][功能]` 读取目标智能体关系片并拼成 `objectRelation`。
- `room-round` 调度请求把该 `objectRelation` 传给内核；`/agent-reply` 同样由宿主生成，统一走 `moduleReplySystemForBridge` 的“功能对象提示词”段；无对象/首次无内容不注入。
- 现有 `moduleObjectRelationLayer` 仍按既有门槛（revision≥2 或已形成内容才注入）；当前关系片只有位置/最近日期时会带位置与最近日期；小模型写出的 relation/feel/facts 会自动进入提示词。用户不进提示词对象层。

### 12.4 关系网新视图与标准栏距

- 按图 3 重写 `frontend/src/panel/relations/page.ts` 与 `relations-v2.css`：每个对象一块；去掉类型徽章（其他智能体/用户/第三方）、`N 个位置` 计数、逐位置小卡、位置胶囊、最近见到。
- 每块显示：对象名；`结识于 YYYY-MM-DD，来自 [模组][功能]`（多位置续写“与 [模组n][功能n] 是同一个人”）；`与关系是：`；`对其的感觉是：`；`有关的事件有：`（使用现有 facts；缺失显示“暂无”，不编造、不隐藏对象）。关系/感觉/事件按对象跨位置去重合并。
- `RelationSlice`/`RelationCard` 增 `firstSeenAt`；第一次登记时写入，后续合并保留最早；旧数据缺省按最早可见 `lastSeenAt` 兜底。`lastSeenAt` 继续表示最近日期。
- 统一栏距：设置页及全站的标准栏距是 `--gap-rail: 24px`（`.card + .card { margin-top: var(--gap-rail) }`）；关系页 `.rel2-page` 改用 `gap: var(--gap-rail, 24px)`，对象块 padding 与 `.card` 对齐为 20px。不再用 18px / 14px。
- 栏距的落地修正：`#rel2-body` 自己就是 `.rel2-page`（对象块直接作为它的子元素），不再在 gap 容器与实际对象块之间多套一层 wrapper；否则 `gap` 只作用在空 wrapper 上，对象块之间仍为 0。测试已断言 `relBody.className === "rel2-page"` 与加载 DOM 结构。
- 用户卡：视图与 `AppService.RelationCards` 双重过滤；空态仍保留。

### 12.5 验证与产物

- Go 全量 **49.501s 通过**（新增/更新：旧 window 工具回流、自然点名只让被点名者回、多人各自回、提及离线不代答、非用户对象提示词、用户不登记、firstSeenAt、不同品类对象登记）；MiniChat Python **11 项通过**（0.785s）；Python 工具箱 **31 项通过**（66.848s）；前端 **113 文件 / 880 项通过**；`go vet .`、`tools/build.ps1` 通过。
- `MiniChat.pbab` **85,527 B / SHA256 2428A26A…BCC7CF**，`pbab check` 通过；`betteraibridge.exe` **29,304,832 B / 2026-12-26 01:24:47 / SHA256 F395025E…232E85**（栏距落地修正后重建）。
