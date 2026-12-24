# P6 硬化 + P7 实施计划

> 依据：`docs/PBAB-整体方案.md`、`docs/module-protocol.md`、`docs/plans/2026-12-11-pbab-p6.md`、`_run-data/ledger-main-split.md`。
> 顺序：先 P6 硬化（H1–H5），再 P7 三块（B1–B3）。B1 完成后停下汇报数字。

**目标**：把 P6 的指标从「只有本次进程」升级为「每日落盘、可按原因拆」，并让 `permissions.memory/emotion` 真正生效；之后再做主动 run 与会话类功能。

**架构**：指标仍由 `module_metrics.go` 的 `metricSet` 持有本次会话计数，按天把计数折进 `modules/<id>/metrics.json` 的 `totals`（每天最多写一次）；`ModuleMetricsView` = 历史 + 本次，响应里带 `scope` 说明。权限由网关读取 `bindings.json`，把 `allowMemory/allowEmotion` 传给内核；内核据此决定是否写记忆/推情绪，并把 `memory/emotion` 结果回传，网关据此记 `memWrite/memSkip/emotionBump/emotionSkip`。

**口径约束**（写进文档与 UI）：
- 对外只承诺 `hitRate`、`refCompleteRate`（显示名「引用覆盖」）、`rejectRate`、本分钟剩余额度；不写成 SLA/配额。
- `rejectByReason`、`memSkipByReason`、`emotionSkipByReason` 必须按原因可拆；没有原因就不计数。
- 指标只做观测，不参与限流/审批判定（限流仍看 `rateWindow`）。

**门禁（每个任务收尾都跑）**：
```
gofmt -l <改动的 .go>
go vet .
go test -count=1 -ldflags "-X betteraibridge.appVersion=0.7.0" .
cd frontend; node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json; npx vitest run
tools/build.ps1
```
`go test` 必须带 `-X betteraibridge.appVersion=0.7.0`（既有 fixture 固定 0.7.0）。

---

## H1 指标落盘（metrics.json，按天 roll）

**文件**
- 改：`module_metrics.go`（`metricSet` 加 `root`、`history`、`loaded`、`rolled`、`since`；`moduleMetric` 加 `MemWrites`、`EmotionBumps`、三个 `map[string]int64`；`ModuleMetricsView` 加 `Scope/Since/RejectByReason/MemSkipByReason/EmotionSkipByReason/MemWrites/MemSkips/EmotionBumps/EmotionSkips`）
- 新增：`module_metrics_persist.go`（读写 `modules/<id>/metrics.json`）
- 改：`store.go` 的 `metricBook()` 传 `s.Root`
- 测试：`module_metrics_persist_test.go`

**接口**
- `type metricsFile struct { Version int; Since, LastRoll string; Totals metricTotals }`
- `func (m *metricSet) rollLocked(id string, now time.Time)`：跨天把 session 折进 history 并写盘；`loaded` 只读一次盘，`rolled` 记最后 roll 日期。
- `func (s *Store) metricsPath(id string) string` → `<ModuleDir>/metrics.json`
- `snapshot` 返回历史+本次；`Scope`：history 有任何计数时 `"含历史（自 " + Since + "）"`，否则 `"本次会话"`。
- 读失败/写失败只记 `LastError` 级别的宽容处理，不影响事件链路。

**步骤**
1. 先写失败测试：
   - `TestMetricsLoadHistory`：手写 `modules/m1/metrics.json`（totals.events=10、rejectReasons={"权限未开":2}），`openStore` 后 `metricsSnapshot("m1","m1")` 得 events=10、RejectByReason 有 2、Scope 含「历史」。
   - `TestMetricsRollFoldsSession`：记录 3 个事件后把 `st.metricBook().rolled["m1"]="2000-01-01"`，再 snapshot 得 events=3、`modules/m1/metrics.json` 存在且 totals.events=3；再次记录 1 个事件后 snapshot events=4。
2. 实现持久化与合并，跑测试。
3. `go test` 全量。

## H2 拒绝计数唯一性（表驱动）

**文件**：改 `module_metrics_test.go`（新增 `TestRejectCountedOncePerBranch`）。

**步骤**
1. 表驱动覆盖 8 个分支：坏 JSON、空 text、权限关、actor 非法、visibility 非法、限流、内核 HTTP 500、内核不可达；每例新建 store + 假内核，断言 `Events==1 && Rejected==1` 且 `RejectByReason` 里有对应原因。
2. 再加一例「正常接收」：`Events==1 && Rejected==0`。
3. 先跑测试看红（RejectByReason 未实现），实现后转绿。

## H3 429 真机压测（真 socket）

**文件**：新增 `module_pressure_test.go`、`tools/p6-pressure.ps1`；改 `module_gateway.go`（抽出 `gatewayMux() *http.ServeMux` 供测试复用）。

**步骤**
1. 测试 `TestGateway429Pressure`：真 `httptest.NewServer(st.gatewayMux())`，8 个 goroutine 共发 200 条（同一实例），假内核 sleep 1ms；断言：OK 数 ≥120、OK+429=200、hub 行数==OK 数、并发期间 `GET /health` 两次都 200 且 <2s、总耗时 <30s。
2. 先跑，确认现有实现能满足（或暴露计数/健康检查问题）。
3. `tools/p6-pressure.ps1` 设 GOCACHE/GOTMPDIR 后跑该测试并打印结果，作为可复现脚本。

## H4 build.ps1：vite 按 exit code 判定

**文件**：改 `tools/build.ps1`。

**步骤**
1. vite 改为 `Start-Process -Wait -PassThru -RedirectStandardOutput/-RedirectStandardError`，stdout/stderr 落 `.cache/vite-*.log`，结束后按 `$p.ExitCode` 判定；stderr 只在失败时打印。
2. 跑 `tools/build.ps1` 确认退出码 0、chunk 警告仍可见但不影响。

## H5 补三个测试

**文件**：改 `module_metrics_test.go`（ratio 除零）、`module_limits_test.go`（跨分钟换桶表驱动）、`module_audit_test.go`（tail 分类计数表驱动）。

**步骤**
1. `TestRatioZeroDenominator`：`ratio(0,0)==0`、`ratio(5,0)==0`、`ratio(1,2)==0.5`。
2. `TestRateWindowCrossMinuteTable`：表驱动连续三分钟、每分钟额度 2，断言放行/拦截/`countAt`。
3. `TestAuditTailClassificationTable`：写 `ok`/`REJECT`/`失败`/`HTTP` 四行，断言 ok=1、reject=1、fails=2。

---

## B1 权限消费（P7 第 1 块）

**文件**
- 改：`module_events.go`（payload 加 `allowMemory/allowEmotion`；响应结构体 `{ok,id,memory,emotion}`；按权限/结果记 mem/emotion 指标；`instancePermissions` 辅助）
- 改：`module_metrics.go`（`memWrite/memSkip(reason)/emotionBump/emotionSkip(reason)` + 视图字段）
- 改：`kernel.go`（`moduleEventBody` 加字段；`Memory=MemoryWrite` 当允许；响应带 `memory/emotion`；允许时 `k.emotion.NoteMessage(text,false)`）
- 改：`frontend/src/panel/shell/types.ts`、`panel/module/audit.ts`（新增「记忆 / 情绪」格与按原因展开）
- 测试：`module_permissions_test.go`

**接口**
- `func (s *Store) instancePermissions(moduleID, instanceID string) FunctionPermission`（读 `bindings.json`）
- 内核响应：`{"ok":true,"id":"…","memory":true,"emotion":false}`
- 指标：`MemWrites`、`MemSkips`、`EmotionBumps`、`EmotionSkips`、`MemSkipByReason`、`EmotionSkipByReason`。

**验收（测试锁定）**
- 权限关：事件仍进 hub（可见），`metrics.json` 的 totals 里 `memWrites=0`，`memSkipByReason["权限未开"]==1`，`emotionSkipByReason["权限未开"]==1`，情绪 `StateView()` 前后相等，`MemStore.Recent(1)` 不含该文本。
- 权限开：`memWrites==1`、`emotionBumps==1`，`Recent(1)` 含该文本，情绪值有变化。
- 对外描述：UI 角标「引用覆盖」，页面说明「仅本次进程/含历史，不承诺 SLA」。

**步骤**
1. 先写失败测试（内核层 + 网关层各一），跑红。
2. 实现内核字段与响应，再实现网关指标记录与权限读取。
3. 前端：audit 卡加一格 + 原因行；types.ts 同步。
4. 全部门禁 + 用 `go test -run 'TestPermission' -v` 记录数字。

## B2 非回复时机主动 run（P7 第 2 块，B1 确认后做）

- 新限流键 `instance+action`（`actionRates`，每分钟上限与 `rpcLimitPerMin` 同量级，先按 60 次/实例/动作）。
- 指标 `actionCalls/actionFails`；失败回给智能体一句话（写回 hub 的 `system` 行，不写正文）。
- 触发点：内核回复内已有的 `<<call:…>>` 之外，增加「思考中显式动作」（模型输出 `<<act:名 {参数}>>`）与计划任务触发（`proactive` 路径）。
- 测试：解析、限流、失败话术、指标。

## B3 会话类功能 conversation（P7 第 3 块，B1 确认后做）

- 功能类型 `conversation`：`list/open/reply` 三个动作映射到内核会话（`replysession.go`），审计加 `read` 事件行（现在只记写）。
- 测试：列表、打开、回复映射、审计 read 行。

---

## 记录

- 2026-12-12：计划建立。H1 起按 TDD 推进。
- 2026-12-12 P6 硬化完成：
  - H1 `module_metrics.go` + `module_metrics_persist.go`（`metrics.json`，每天最多一次 roll；视图 `Scope` = 含历史/本次会话）；测试 `module_metrics_persist_test.go` 3 例绿。偏差：roll 改为「每模组读盘一次、每天写一次」，不逐条落盘。
  - H2 `module_reject_once_test.go` 表驱动 8 条拒绝分支，各只 +1 且只归一个原因，全绿。
  - H3 `module_gateway.go` 抽出 `gatewayMux()`；`module_pressure_test.go` 实测 8 并发 200 条 → `ok=120 429=80 用时=287ms hub=120 health 27 次（最慢 2ms）单条最慢 39ms`；真机脚本 `tools/p6-pressure.ps1`。
  - H4 `tools/build.ps1` 的 vite 改成 `Start-Process ... -PassThru -RedirectStandardOutput/Error`，只按进程 exit code 判定；打印 chunk 警告但构建退出码 0。修复时发现 edit 工具会丢 UTF-8 BOM，用 PowerShell 以 `UTF8Encoding($true)` 重写恢复。
  - H5 `module_hardening_extra_test.go`：`ratio` 除零、`rateWindow` 跨分钟换桶（5 个 offset 表）、审计尾部 ok/REJECT/失败分类（含 200 行截断）全绿。
  - 门禁：`gofmt -l .` 无本次文件；`go vet .` 干净；`go test` 全套 10.7s 绿；`tsc --noEmit`、`vitest`（33 例）、`tools/build.ps1` 均过（产物 17,655,296 B，0.7.0）。
- 2026-12-12 B1 权限消费完成：
  - `module_functions.go` 新增 `Store.instancePermissions(moduleID, instanceID) FunctionPermission`（读 `bindings.json`，缺省全关）。
  - `module_events.go`：`kernelEventPayload` 带 `memory/emotion` 布尔；网关按实例权限填，成功后按内核回报记 `memWrite/memSkip(reason)`、`emotionBump/emotionSkip(reason)`。
  - `kernel.go`：`moduleEventBody` 收 `memory/emotion`；`memory=false` 写 `Memory: skip`，`recordRef` 改为「skip 直接不写，其余仍由 `MemoryWorthy` 判定」；`emotion=true` 才调 `NoteMessage(text, actor==用户)`；响应加 `memory/memoryReason/emotion/emotionReason`。
  - `module_permission_test.go` 两段验收：权限关 → hub+1、记忆不含、情绪值不变、`memWrites=0`、`memSkipByReason["权限未开"]=1`、`emotionSkips=1`；权限开 → `memWrites=1`、`emotionBumps=1`、记忆含文本、情绪值变化。实测通过（0.16s）。
  - 前端：`types.ts` 补 `scope/since/rejectByReason/memWrites/memSkips/memSkipByReason/emotionBumps/emotionSkips/emotionSkipByReason`；`audit.ts` 增「记忆」「情绪」两格与三行原因拆解，标题改「引用覆盖」，hint 写「只承诺命中率/引用覆盖/拒绝率/本分钟额度，不构成 SLA 或配额」；`style.css` 加 `.audit-reasons`。
  - 门禁：`go vet .` 干净；`go test` 全套 11.043s 绿；bindings 重生成 148 methods / 65 models；`tsc --noEmit` 0；vitest 33/33；`tools/build.ps1` 0 → `bin\betteraibridge.exe 17,664,000 B`（2026-12-12 00:23:28）。
- 2026-12-12 B2 主动 run 完成：
  - `module_limits.go` 加 `actionLimitPerMin=60`、`actionRateKey(moduleID,instanceID,action)`、`rateBook.usedForPrefix`；`store.go` 加 `actionRates`。
  - `module_actions.go` 新增 `actTokenRE`/`extractActTokens`（坏 JSON 只丢参数）、`actionReason`/`actionFailLine`（单句，原因分 6 类）、`Store.runAction`（限流→run→记 `actionCall/actionFail`→审计 `action <名> (<source>)`）、`AppService.RunProactiveAction` + `ProactiveActionResult`。
  - `module_aggregate.go`：`<<call:…>>` 改走 `runAction(source=reply)`；正文里 `<<act:…>>` 剥掉后按 `source=thinking` 执行。
  - 指标：`ActionCalls/ActionFails/ActionReasons` 落盘字段与迁移、`actionCalls/actionFails/actionFailReason/actionThisMinute/actionLimit` 进视图；`addInto` 同步。
  - `module_proactive_test.go` 5 例：解析、限流+指标+另一动作不受牵连、失败话术、跨分钟重开。
- 2026-12-12 B3 会话完成：
  - 内核没有独立会话存储（`replysession.go` 是回复分段状态机），所以会话 = 模组实例的聚合视图：`module_conversation.go` 的 `conversationBook`，网关 accepted 后 `noteConversation`，保留最近 30 条。
  - `ConversationList`（按 `time.Time` 排序、标题取首条）、`ConversationOpen(instance,limit)`（回最近 N 条并 `rpcLog(module,"read "+instance)`）、`ConversationReply` 交回 `kernel.Chat`（不直接写 hub，避免绕过权限/指标）。
  - `module_conversation_test.go` 2 例：列表/上限/open 限额 + read 审计、无内核时 reply 报错。
  - 偏差：原计划「映射到内核会话（replysession.go）」不成立——内核无会话对象；按上述聚合视图实现，并在 `module-protocol.md` §4.6 写明。
- 2026-12-12 顺手修：`selector_single_windows.go` 的单实例互斥量改为直接 `CreateMutexW`（`LazyProc.Call` 当场拿 errno），并显式处理 `ERROR_ACCESS_DENIED`（已有实例持受限 DACL 时按「已在跑」处理）；原先靠 `GetLastError` 判定会被其它 goroutine 压掉，`TestSelectorMutexIsExclusive` 在有实例运行时随机失败。
- 2026-12-12 门禁（B2+B3）：`gofmt` 干净、`go vet .` 干净、`go test -ldflags "-X betteraibridge.appVersion=0.7.0"` 全套 11.843s 绿；bindings 152 methods / 68 models；`tsc --noEmit` 0；vitest 33/33；`tools/build.ps1` 0 → `bin\betteraibridge.exe 17,689,600 B`（2026-12-12 00:45:07）。

- 2026-12-12 P1 会话 UI 完成：
  - 新增 `frontend/src/panel/module/conversations.ts`：「会话」卡列出本模组的实例（标题 / 实例 / 最近时间 / 条数 / 最后一句），点开走 `ConversationOpen(instance, 20)`，内联 textarea +「发送」走 `ConversationReply`；回车发送、Shift+回车换行；错误原样显示在卡片里。
  - `frontend/src/panel/module/page.ts` 在日志卡与审计卡之间挂 `#mod-conversations`；`frontend/src/panel/shell/types.ts` 加 `ModuleConversation / ModuleConversationLine / ModuleChatReply` 与 `actionCalls/actionFails/actionFailReason/actionThisMinute/actionLimit`；`frontend/public/style.css` 追加 `.conv-*` 样式。
  - `frontend/src/panel/module/audit.ts` 加「动作」格（调用/失败）与「动作 x/60」额度行，`actionFailReason` 按原因展示。
  - Go：`module_conversation.go` 的 `ConversationReply` 成功后把「用户这句 + 内核回复」`noteConversation` 回 `convBook`（否则面板看不到这一来一回）；`module_conversation_test.go` 加 `TestConversationReplyRecordsBothSides`（假 LLM + 真内核）。
  - 真机：BAB主页 → 库容 → HTTP 参考实现 → 重启进程推 3 条事件 → 会话卡出现 `msg:demo-1`（3 条），点开看到 3 行；发送「收到，今晚一起把会话卡调完。」→ 内核回「好，今晚陪你调。不许调一半又跑了。」，会话变 5 条、结果行「已回复：…」，审计多一行 `read msg:demo-1`（截图 `E:\MyProgram\_run-data\ui\p1-conversation-reply.png`）。
  - 门禁：`gofmt` / `go vet .` 干净；`go test -count=1 -ldflags "-X betteraibridge.appVersion=0.7.0" .` 11.878s 绿；`tsc --noEmit` 0；vitest 33/33；`tools/build.ps1` 0 → `bin\betteraibridge.exe 17,699,840 B @ 2026-12-12 01:23:39`。
  - 边界：会话列表仍只在内存（重启后要等新事件才会重新出现）；「动作」格目前只展示计数，面板还没有触发主动动作的入口（P3 再做）。
- 2026-12-12 P2 会话持久化 + 读审计完成：
  - `module_conversation.go`：`conversationBook` 加 `root/loaded/dirty`；视图落盘 `modules/<id>/conversations.json`（`version: 1`，entries = instance → 标题/最近一句/最近 30 条）；`loadConversationsLocked` 每个模组读一次盘，`loadAllConversationsLocked` 扫 `modules/*`；`flushConversation` 深拷贝后 `writeFileAtomic`，`flushDirtyConversations` + `conversationFlusher`（2 秒 ticker，`openStore` 里启动）；`noteConversation` 标脏，`ConversationOpen`/回复成功后同步冲刷。
  - `appservice.go` 的 `ChatHistory`：主聊天面板每次拉历史往 `debug.log` 写 `audit chat-read slug=<slug> turns=<n>`（读也留痕；模组会话的 `read` 仍落 `module_rpc.log`）。
  - `module_conversation_persist_test.go` 3 例：重启后读回标题/条数/最近几条、盘上 30 条封顶、坏文件不 panic。
  - 真机：模组重启推 3 条事件 → 写盘 870 B；只杀 app 保留模组 → 重开 → 会话卡仍显示 `msg:demo-1`（3 条），无需新事件；`debug.log` 出现 `01:34:53 audit chat-read slug=agent-… turns=80`（点「聊天」又记一条 01:36:08）。截图 `E:\MyProgram\_run-data\ui\p2-conversation-persisted.png`。
  - 门禁：`gofmt`（仅 build/ios 预存文件）/ `go vet .` 干净；`go test -count=1 -ldflags "-X betteraibridge.appVersion=0.7.0" .` 11.288s 绿；`tsc --noEmit` 0；vitest 33/33；`tools/build.ps1` 0 → `bin\betteraibridge.exe 17,707,520 B @ 2026-12-12 01:33:05`。
  - 边界：事件写入最多延迟 2 秒（打开/回复会立刻冲）；坏会话文件静默跳过，不影响启动。
- 2026-12-12 P3 主动动作入口完成：
  - 出口一个、入口两个：面板「动作」卡与计划任务都走 `AppService.RunProactiveAction` → `Store.runAction`（先按「实例|动作」限流 60 次/分，再 `run`，最后记 `actionCalls/actionFails` 与审计；失败只回一句「动作「X」没成功：原因。」）。
  - `action_schedule.go`（新）：计划任务读 `<agentDir>/entity/config/action_schedule.json`，`tasks[{id,module,instance,action,params,everySec,enabled,lastRun}]`；`actionScheduleLoop` 每 30 秒一轮，`runDueScheduledActions(agentDir,now)` 判断到期（`everySec` 缺省 60），到期才跑，成功失败都把 `lastRun` 写回（坏任务不 30 秒重打）；`main.go` 在 agent 模式启动 `go svc.actionScheduleLoop()`。
  - `action_schedule_test.go`：到点跑/未到点不跑/停用不算/失败仍推进 lastRun；`testActionModule` 补一份最小 `module.json`（`RunProactiveAction` 会先校验模组存在）。
  - 前端 `frontend/src/panel/module/actions.ts`（新）：实例下拉（只列 active 实例）、动作名（默认 `run`）、JSON 参数、执行按钮；成功显示模组响应、失败显示一句话；`page.ts` 在会话卡与审计卡之间挂 `#mod-actions`；`types.ts` 加 `ProactiveActionResult`；样式追加到 `frontend/public/style.css`（真正的样式表是 public/style.css，index.html 直接引用；`src/style.css` 是误建空文件已删）。
  - 真机：计划任务 60 秒一轮跑通（`debug.log` `action schedule: ran 1 task(s)`，模组审计 `OK action detail (proactive)`）；面板执行成功（「已执行「run」（msg:demo-1）」+ `{"ok":true,"sent":1,"to":"演示群 demo-1"}`，审计 `OK action run (proactive)` 02:11:58）；模组停着时显示单句失败「动作「run」没成功：模组没运行。」并计入「动作 失败」。截图 `E:\MyProgram\_run-data\ui\p3-action-card.png`。
  - 门禁：`gofmt` / `go vet .` 干净；`go test -count=1 -ldflags "-X betteraibridge.appVersion=0.7.0" .` 11.606s 绿；`tsc --noEmit` 0；vitest 33/33；`tools/build.ps1` 0 → `bin\betteraibridge.exe 17,716,736 B @ 2026-12-12 02:04:10`。
  - 边界：计划任务文件默认不存在=不跑；任务失败也算「跑过一次」，不会每 30 秒重试；面板执行成功不写会话/hub，只回模组响应。
  - 收尾重建：`tools/build.ps1` 0 → `bin\betteraibridge.exe 17,716,736 B @ 2026-12-12 02:20:28`（本轮无 Go 改动，只是记录产物）。
