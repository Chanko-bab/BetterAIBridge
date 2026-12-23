# 整体变更计划 v1（分析稿）

状态：分析稿，2026-11-20。本轮不改代码。
依据：m00535（记忆与称谓）、m00563（只读、不覆盖、摘要当副本）、m00601/m00604（关系可由用户填、程序内部只有用户/智能体与占位符、owner→user）、m00629（下拉保留预设并加「自定义」；信息不全不生成；旧键读旧写新）。

---

## 0. 一句话

接下来这一整批改动，本质是三件事：**把词换对**（主人→用户、owner→user）、**把文字变成模板**（占位符 + 条件段，用户没填就不出现）、**把记忆变成只读的流水**（只追加，摘要另存副本）。提示词、事件流、记忆、向导、人格生成都挂在这三件事上。

## 1. 变更面总览（8 组）

| 组 | 内容 | 触及文件 | 依赖 |
|---|---|---|---|
| A 词表与改名 | `ActorUser`/`ActorAgent` 常量；`OwnerTitle`→`UserTitle`；`主人`→`用户`；读旧写新 | `store.go`、`prompt.go`、`nanny.go`、`kernel.go`、四个测试、`main.ts` | 无（最底层） |
| B 占位符引擎 | `{{key}}` / `{{?key}}…{{/key}}`；白名单校验；渲染后无残留 | 新 `placeholder.go`、`placeholder_test.go` | A |
| C 提示词层 | 七层改模板；`relation` 改条件段；第 5 层只放最新摘要；预算 6800 | `prompt.go`、`prompt_test.go` | A、B、D |
| D 记忆 | `Writer`（只 Append）/`Reader`（Recent/LatestDigest/Stats）；行模板；迁移源只读、默认 dry-run | 新 `memstore.go`、`memstore_test.go`、`kernel.go`、`main.go` | A、B |
| E Hub | 与记忆共用 `EventLineTemplate`；actor 用常量 | `hub.go`、`hub_test.go` | A、B |
| F 向导/UI | 关系下拉保留预设 + 「自定义」+ 可空；称呼可空；默认不预选 | `main.ts`、`create-placeholders.md` | A |
| G 人格生成 | 必填校验（缺则不生成）；关系/称呼缺失只省略小节，不编造 | `nanny.go`、`store.go`、`nanny_test.go` | A、B、C |
| H 文档样例 | 所有示例里的「主人」改「用户」或标注为用户填写 | `prompt-layers.md`、`prompt-preview.md`、`message-coordination-design.md`、`emotion-substrate-design.md`、`create-placeholders.md` | A–G |

## 2. 关键决策落点

| 决策 | 落点 |
|---|---|
| 内部只有用户/智能体/第三方 | 常量 `ActorUser="用户"`、`ActorAgent="智能体"`；`guest` 只在数据里出现，不写进提示词词表 |
| 关系有三种状态 | 下拉 = 「陌生」（默认）/ 预设（主人/朋友/家人/恋人/搭档/老师）/ 末位「自定义」；陌生 → 「还不认识」；预设与自定义 → 照搬 |
| 称呼可空 | `{{address}}` 条件段；向导不再强制 |
| 首次对话 | `lifecycle.json` 的 `met_at` 为空时：提示词临时加「今天，你开始认识你的「{{user}}」。」，并向记忆写一行相遇事件；只出现一次 |
| 信息不全不生成 | 生成人格前校验必填项；缺则明确报缺什么，不产出半人格 |
| 可选字段缺失 | 只省略对应小节（陌生时整节不写关系；称呼/年龄等同理），**不代填、不编造** |
| 记忆只读 | 原文 append-only；无 Update/Delete/Compact；摘要写新文件不覆盖 |
| 提示词只放摘要 | 第 5 层读 `_summary/` 最新一份 ≤1500 字；原文不进提示词 |
| 事件行与记忆行同模板 | `[{{time}}][{{project}}][{{function}}][{{actor}}]：{{text}}` |

生成门禁的必填集（已定，三项足够）：`name`（智能体名）、`userNickname`（用户称呼）、`style` 或 `customStyle`（性格来源）。其余全部可选。

## 3. 实施顺序（4 批，每批都能单独构建与测试）

### M1 词表与改名 + 占位符引擎
- 加常量、改名、兼容读旧 `ownerTitle`、清掉代码与测试里的「主人」、`hub` actor 改常量。
- 新 `placeholder.go`：`Render`、`Validate`、白名单、条件段、残留断言；单测覆盖空值/条件段/未登记键/嵌套拒绝。
- 验收：`go test .` 全绿；`--print-prompt` 对旧智能体输出与改前一致（关系为预设时仍出现关系句）；代码里不再有把用户叫「主人」的角色常量/字段/事件（关系预设里的「主人」是用户可选项，不算程序断言）。
- **状态：完成（2026-11-20）**——`vocab.go`、`placeholder.go`、`placeholder_test.go`、`store_title_test.go`；`go test .` 3.7s 全绿。

### M2 提示词模板化
- 七层改成模板常量；`relation` 按三态（陌生/预设/自定义）选模板、`address` 条件段；第 5 层改读最新摘要（现在没人写摘要，层自动跳过）；预算 6800。
- 验收：三态样例（陌生/预设/自定义）各生成一份 `prompt-preview`，再加一份有摘要的；字数断言；`go test .`。
- **状态：完成（2026-11-20）**——`prompt.go` 重写、`prompt_test.go` 覆盖三态与摘要取最新；`wails3 build` 成功，exe 14,137,344 B（10:53:03）。

### M3 记忆库与相遇
- `memstore.go`：Append（O_APPEND 整行、同日去重最后一行）、Recent、LatestDigest、Stats、Migrate（默认 dry-run，`--apply` 才写）。
- Kernel 每条消息追加（`用户`/`智能体`），失败不阻塞；`--migrate-memory <slug> --from <旧 entity>`，默认 dry-run，`--apply` 才写。
- 首次对话：`lifecycle.json` 记 `met_at`，提示词临时加相遇行，记忆写一行第一人称的「大脑」记忆 `[HH:MM][BAB][大脑][智能体]：今天，我开始认识「阿辰」。`。
- 验收：`memstore_test.go` ≥10 例（含「写完再读前缀字节不变」）；真实旧库 dry-run 报数 → apply → 抽 20 行核对；相遇行只出现一次；`go test .`。
- **状态：完成（2026-11-20）**——`memstore.go`、`memstore_test.go`（11 例）、`kernel_mem_test.go`（3 例）；真实旧库 14 文件 580 行，apply 写 580 行、重跑 written 0 / skipped 580；exe 14,166,016 B（11:13:37）。

### M4 向导与人格门禁 + 文档 + 回归
- `main.ts`：关系下拉 = 陌生（默认）/ 预设 / 自定义、称呼可空、去掉强制校验；`create-placeholders.md` 同步。
- `nanny.go`/`store.go`：生成前校验必填；关系为陌生时不生成关系小节，预设/自定义才生成。
- 文档样例清理；`go test .` + `wails3 build`；向导 3/4/5 步人工点测。
- 验收：新智能体默认陌生 → 提示词只有「还不认识」，人格里没有关系小节；预设关系 → 两边都出现；必填缺失 → 明确报错且不生成。
- **状态：代码完成（2026-11-20），待人工点测向导第 3/4/5 步**——`main.ts` 三态下拉 + 自定义 + 称呼可空 + 去强制勾选；`nanny.go` 三项必填与自定义 ≥30 字；`store.go`/`nanny.go` 陌生不写关系小节；`go test .` 3.696s、`wails3 build` 成功（exe 14,169,088 B，11:28:56）。前端 `tsc --noEmit` 因本机 TS 4.9 与 tsconfig（`moduleResolution: bundler`、`verbatimModuleSyntax`）不匹配而报 TS6046/TS5070/TS5023，属现有工具链问题，vite 构建通过。

### M5 小脑（SmallBrain）与 6 基质
- `brain.go`：六基质（ach/glu/gaba/da/5ht/oa）一阶回归、事件增量、G/H/B 三张矩阵、惰性推进、原子写、`--migrate-brain`。
- `emotion.go` 四处接线（sensitivity / halfLife / habitFactor / applyReasonLocked + 恢复速度），基质不进提示词、不进 UI。
- `smallbrain.go`：450 KB 起、之后每 +200 KB、整份日文件、>60k 字分块 map-reduce、摘要 ≤1500 字、`_summary/` 只新建不覆盖、`smallbrain.json` 记账、失败不推进 state。
- 验收：`brain_test.go` 13 例、`smallbrain_test.go` 10 例、`go test .` 全绿、`wails3 build` 成功；文档 `docs/brain-substrate-plan.md` 与 `docs/smallbrain-design.md`。
- **状态：完成（2026-11-20，构建见进度日志）**。

### M6 回忆（recall）
- `recall.go`：`DetectRecall` 识别回忆语气与时间段（明确日期 / 昨天 / 最近 N 天 / 上周 / 上个月 / 默认三天），闭区间 `RecallWindow`。
- `memstore.go`：`Range`（行）与 `RangeText`（按天分组的提示词形态），单次 ≤40 行 / 1200 字，超预算丢最早的。
- `prompt.go`：`BuildPromptWithRecall` 加第 6 层「我想起来了」，开头固定「我想起来了……」，明说不是查资料；没有回忆时整层消失。
- `kernel.go`：回忆窗口在本轮用户消息写进记忆之前读取；回答记成 `[BAB][回忆][智能体]`，用户那句仍是聊天。
- 验收：`recall_test.go` 12 例、`go test .` 全绿、`wails3 build` 成功；文档 `docs/recall-design.md`。
- **状态：完成（2026-11-20）**——exe 14,267,392 B（12:33:57），`go test .` 4.349s。

### M7 界面修订（G1/G2/G4 + 安装器命名）
- G1 选择界面生命周期（B 方案）：选完智能体后选择窗 500 ms 后自退，智能体窗自己留下。
  - `selector_single_windows.go`：选择窗启动写 `selector.pid`，退出删；`focusExistingSelector` 先按 PID 找窗，显式 `AllowSetForegroundWindow` + `BringWindowToTop` + 顶置往返 + `SetForegroundWindow`，失败再回落按标题找。
  - `appservice.go`：`LaunchAgent` 起子进程成功后调 `onLaunched`（只有BAB主页进程注册该回调）；智能体进程里回调为 nil，不会把自己关掉。
  - 验收：`appservice_launch_test.go` 两条（BAB主页触发、智能体不触发）。
- G2 聊天页：保姆栏标题行右侧固定「清空 + 收起」；收起后不是 `display:none`，而是保留 46 px 竖条，按钮原位变成「保」，再点原地展开；图片/语音移到输入框左侧、发送独立在右；删除写死的开场白；「清空」接上真实行为（无日志时提示）。
- G4 设置页：页头固定「查看详情」「检查更新」。详情面板（`.detail-overlay`）显示情绪 12 格、理智与档位、六基质、连接（模型/BaseURL/Key/内核端口）、记忆（文件/大小/条数/范围/摘要）、资料（名字/slug/关系/版本/数据根/Go）。
  - 新增只读接口：`AppService.BrainState()`、`AppService.MemoryStats()`、`Kernel.BrainState()`、`EmotionEngine.BrainState()`（内部 `brain.Advance` 后取值，不落盘）。
  - 「检查更新」复用 `CheckUpdate`/`InstallUpdate`，发现新版本时按钮变「安装更新」。
- G5 安装器命名：`installer.iss` 加 `MyShortcutName = BetterAIBridgeLauncher`，开始菜单与桌面快捷方式都用它；`[InstallDelete]` 删除旧名 `BetterAIBridge.lnk`（桌面项跟 `desktopicon` 任务走）。已装机的桌面 lnk 不自动改名，等确认。
- 未做：G3 整窗半透明（`.winbar` 与窗口底色仍不透明），待选材质路线。

### M8 整窗半透明 + 背景图 + 安装冲突
- 用户口径（m02430）：①「肯定看不到桌面啊」——只做圆角透出，不做透桌面；②冲突「一律取消安装」；③先做静态半透明 + 导入图片，动效不做。
- 窗口：`main.go` 四处窗口改 `BackgroundType: BackgroundTypeTransparent` + `NewRGBA(0,0,0,0)`（选择窗、创建窗、详情窗、智能体面板），走 `WS_EX_NOREDIRECTIONBITMAP` + WebView2 透明底。
- 背景层（`style.css`）：`body::before` 铺底色 + 两团柔光，`body::after` 叠 `var(--bg-image)`，两层都 `border-radius:14px` 裁圆角，所以窗口四角透出去的是桌面；`--bg-opacity` 只影响图那层，底色恒不透明。
- 面板半透明：`--card` 改 `rgba(255,255,255,.92)`、`.winbar` `.72`、`.panel-side` `.82`、`.chat-bubble` `.86`，暗色同步；`#app` 提 z-index，`.panel-shell` 裁圆角。
- 背景图：`appearance.go` 管 `entity/appearance/background.<ext>` + `entity/config/appearance.json`（image/opacity/updatedAt），上传 ≤24 MB、≈≥320×240、png/jpeg/gif；`Kernel.handleBackground` 提供 `GET /background`（no-store）；`AppService.Appearance/SaveBackground/ResetBackground/SetBackgroundOpacity` 四个绑定。
- 前端外观页：「背景」卡（预览、选择图片、恢复默认、浓淡 30–100），`applyBackdrop()` 在 `renderAgent` 时把图源指到 `/background?v=时间戳`。
- 验收：`appearance_test.go` 11 例；`go test .` 5.298s；`wails3 build` 成功（exe 14,455,808 B，17:52:52）；实机导入一张 90 KB JPEG 后 `entity/appearance/background.jpg` 落盘、`/background` 200 `image/jpeg` 90228 B `no-store`、聊天页背景立即换图、四角像素采样为桌面色。
- 未做：安装器 `[Code]` 冲突检测（读桌面 lnk 目标，与 `{app}\BetterAIBridge.exe` 比对，不一致弹说明 + `InitializeSetup` 返回 False）；动效（漂浮光斑/点击涟漪/视频）；未打包。

## 4. 风险与对策

| 风险 | 对策 |
|---|---|
| 旧 `agent.json` 的 `ownerTitle` 丢失 | 读旧写新；兼容分支保留一个版本 |
| 旧 relation 值不在预设列表 | 下拉自动落到「自定义」并回填原值 |
| 只追加时崩溃留半行 | 启动检查文件末尾，不以换行结尾就补一个换行；坏行跳过并在诊断里计数 |
| 迁移误写 | 默认 dry-run，`--apply` 才写；源目录只读 |
| 提示词预算溢出 | 字符断言 + 层裁剪日志；摘要层最后裁剪 |
| 人格门禁误伤 | 只拦「生成」，不拦编辑/保存/聊天；旧人格不重写 |
| 测试断言「主人」 | 与 M1 同批改，避免中间态红灯 |
| 样例文档过期 | `prompt-preview.md` 由命令直出，不手写 |

## 5. 总验收清单

1. Go/TS 源码里没有把用户叫「主人」的角色词、字段或事件（`ownerTitle` 只允许出现在读旧文件的兼容分支与迁移映射里）。
2. `go test .` 全绿；`wails3 build` 成功，exe 时间戳更新。
3. `--print-prompt` 四种组合（陌生/预设关系/有称呼/有摘要）输出符合预期，总字数 ≤6800。
4. 记忆：新消息当天文件多两行；只追加（前缀不变）；dry-run 数字与 apply 后行数一致；首次对话只有一行「大脑」记忆。
5. 向导 3/4/5 步：默认陌生、可自定义、称呼可空、必填缺失有明确提示。

## 6. 还没定的（影响 M4，不挡 M1–M3）

1. 450k 一次喂不进模型时怎么切块（见 `memory-store-design.md` §6.1）；摘要文本的 token 预算。
2. 群聊这类第三方场景：程序里没有「群聊」这个东西，昵称由**模组事件**自带 `actor`；空则退化成「第三方」，不在 BAB 里预注册模组信息。

## 7. M9：Hub v2（已完成）

- 事件字段扩到 `seq/id/knowledge/importance/visibility/memory/cooldown/source`，旧行读出来补默认（`memory=skip`），不需要迁移。
- 记忆分三级：`write`（进当天记忆）/ `digest`（只给小脑与提示词）/ `skip`（只给人看）；硬规则见 `docs/hub-v2.md` §2。
- 写入点：聊天两条、回忆一条（总结，非原文）、相遇一条、情绪到提示线一条、理智越 ±70 一条、基质位移 debug、小脑整理系统一条。
- 冷却 10 分钟，`importance=3` 可绕过；`TakeNotices` 把情绪引擎的台词转成 hub 事件后清空。
- 日志页新增「事件流（只读）」卡与「只看写记忆的」开关；CLI `--hub-stats <slug> [--days N]`。
- 验收：`hub_v2_test.go` 12 例 + 旧测试改到「相遇事件恰好一条且 write」；`go test .` 全绿；exe 14,490,624 B / 2026-11-21 16:19:57。
## 8. M10：分段发送、类型门禁与安装器中文（已完成）

- `reply.go`：`splitReply` 42 字/段、最多 3 段、`〖…〗` 不劈开、句末优先、短尾并回；`ChatReply.Segments` 只影响显示，记忆与 hub 仍存整段原文。
- 前端按段渲染（段间 260ms），避免一屏一大段。
- `tsconfig.json` 改为 TS 4.9 可跑的配置；`npx tsc --noEmit` 作为门禁。修 `AboutInfo`、`RuntimeInfo`、`CreateDraft.personality` 三处类型缺口，并修正向导不填性格时人格存空的问题。
- `packaging/installer.iss`：冲突/WebView2/卸载提示全中文，一律取消安装；文件改 UTF-8 BOM。
- 验收：`go test .` 4.025s、`tsc --noEmit` 0、ISCC 3.344s；Setup 6,693,956 B / zip 6,089,014 B。
## 9. M11：深色可读性、详情刻度与退出回BAB主页（已完成）

- 深色主题补齐：`.btn/.btn.ghost/.mini-btn/.nanny-card/.detail-sheet/.mood-chip/.chip/.badge.*/.empty-state/.wizard-actions` 都改用深色底与 `--ink` 文字；保姆栏不再是亮块，详情遮罩也不再是「白底浅字」。
- 详情面板按旧版刻度显示：情绪 5000 以下映射 -10…0、以上映射 0…100；理智直接显示 -100…100；六个基质默认不展示（组件与样式保留）。
- 设置页去掉「检查更新」（关于弹窗里已有），避免两处入口重复。
- 退出控制面板时启动BAB主页：`svc.quit` 先 `launchSelectorProcess(st.Root)` 再 `app.Quit()`；若BAB主页已在运行，新进程会自己聚焦后退出。
- 验收：`tsc --noEmit` 0、`go vet .` 干净、`go test .` 6.158s、`wails3 build` 成功 exe 14,497,792 B / 19:45:15。
## 11. M13：信息统筹规则落地 + 桥壳（已完成）

- `hub.go`：新增 `intent`（call/reply/hint）与 `references`；意图按功能推导（聊天/回忆→reply，大脑/系统→hint）；记忆级别改为「按功能默认 + 调用方覆盖」；硬规则：debug 永不写记忆，纯 hint 未显式 write 时降 digest，显式 write 保留（相遇行）。
- 新增 `FunctionSpec` 与四个内置功能（聊天/回忆/大脑/系统）的能力/意图/记忆表；新增 `BuiltinFunctions()`。
- 新增 `bridge.go`：`bridge` 块 schema、`ModuleRegistration`、校验（project_id 唯一、功能 id 唯一、能力/意图/记忆枚举、批量与窗口范围）、`LoadBridgeRegistrations` 扫描 `modules/*/module.json`、`AppService.BridgeCatalog()`。
- 前端日志页：第二张卡重做「信息统筹（只读）」——按 项目→功能 分组、意图/记忆徽章、回复/提示/调用/写记忆 筛选、关键词搜索；新增第三张卡「功能与桥（壳）」展示内置功能与模块声明及校验问题。
- 测试：`hub_rules_test.go` 7 例；修 `recall_test.go` 的时间依赖与 `TestSelectorMutexIsExclusive` 被运行实例占用时跳过。
- 验收：`go vet .` 干净、`go test .` 3.876s、`wails3 build` 成功 exe 14,531,584 B / 23:26:36；实机截图确认分组与徽章。
- 文档：`docs/info-hub.md`。
## 12. M14：时间感与用户状态（P1，已完成）

- 新增 `entity/state/time_sense.json`：`{last_seen_at, last_shutdown_at, heartbeat_at}`（unix 秒）。`touchSeen` 只在真实用户消息时写；`touchHeartbeat` 每 60 秒由 BAB写；`writeShutdown` 在退出面板时写。
- 新增 `entity/state/presence.json`：`online / busy / away`。BAB写：进程启动与窗口显示 → online；关窗到托盘 → busy；退出 → away；右上角三个按钮改状态，朗读按钮提示「等 TTS 接入」。
- 提示词新增第 4 层 `presence`（"# 对方现在的状态" + 一句行为提示，≤200 字）；`time` 层追加间隔句：≥4.5 小时没说话 → "距离上一次说话已经 X。"；≥40 分钟前才关过 → 首轮一句 "距离上一次关闭BAB已经 X，这是重新打开后的第一句话。"（每次进程只出现一次）。
- 预算：总 6800 不变，presence 200。
- 测试：`timesense_test.go` 5 例、`presence_test.go` 4 例、`prompt_test.go` 增加状态层用例；`go test .` 3.649s 全绿。
- 验收：`--print-prompt xiaolan` 实机输出含「距离上一次说话已经 5 小时。」「距离上一次关闭BAB已经 2 小时，这是重新打开后的第一句话。」与「# 对方现在的状态 / 对方正忙。少说两句，别主动开口。」
- 未做（P2 起）：五维驱动与电池、drive.urge、面板五条进度。
## 13. M15：内驱五维与休息电池（P2，已完成）

- 新增 `drives.go`：五条驱动（reach/share/recognize/explore/rest）、冷却、三条闸门（fear≥0.85、忙碌/离开、电量<15）、力气（0–100，活跃 −10/h、每次来回 −0.06、空闲 +6/h、凌晨 +25/h）。
- `emotion.go` 新增 `DriveInputs`（12 情绪归一 + 六基质快照，只读不落盘）；`kernel.go` 每轮 `Turn` 扣电量并新增 `DrivesState()`；`appservice.go` 暴露 `DrivesState()`。
- 状态落 `<agent>/entity/drives/state.json`；详情面板「现在想干什么」改为五条进度条 + 力气条 + 当前念头。
- 测试：`drives_test.go` 11 例（爱与时间、求认可混合、电池起念、冷却、忙碌/恐惧闸门、消耗与恢复、上限、单次成本、状态往返）；`go test .` 4.080s 全绿；`go vet .` 干净；`tsc --noEmit` 0；`wails3 build` 成功 exe 14,571,520 B / 01:05:00。
- 文档：`docs/drives.md`（取值、公式、电池、文件、可见处、边界）。
- 未做：P3 把念头接进提示词与信息统筹；P4 主动消息。
## 14. M16：念头接线与主动开口（P3 + P4，已完成）

- 提示词新增 `drive` 层（≤80 字，紧跟 presence，仅在 u≥0.6 且 10 分钟未重复时出现）；`Drives.TakeHint` 负责十分钟时钟，`Snapshot` 保持纯读。
- 念头出现时写 hub 事件 `[BAB][小脑][智能体]`（intent=call，memory=skip；功能名统一为小脑）；「表达」改为回复真的说出去才满足。
- `proactive.go`：每 30 秒判定，8 分钟双向间隔、presence=online、u≥0.75、有 Key 四条门槛；system 末尾追加「现在没人在说话」段；句号视为放弃；否则写 chat.jsonl + hub 事件并入队。
- `AppService.TakeProactive()` 由聊天页每 15 秒拉取，追加气泡。
- 测试：`proactive_test.go` 2 例（门槛、队列），`drives_test.go` 增 2 例（十分钟去重、快照不消费）；`go test .` 4.171s 全绿；`tsc --noEmit` 0；`wails3 build` exe 14,587,904 B / 01:22:37。
## 15. M17：把「驱动」功能名并回「小脑」

- 理由：驱动是受限模型算出来的一个维度，不是独立功能；`[驱动][智能体]：事件` 读起来像另一个主体在说话。
- `vocab.go` 去掉 `FuncDrive`，新增 `FuncSmallBrain = "小脑"`；`hub.go` 内置功能表里「驱动」改成「小脑」（callable + hint_only，默认 hint，memory=skip）。
- 念头事件带 `Intent: IntentCall` 显式标成调用；小脑整理记忆的事件也从「系统」改成「小脑」。
- 旧数据里的 `[BAB][驱动]` 行原样保留、不改写，只在读的时候照旧显示。
- 测试：`hub_rules_test.go`、`hub_v2_test.go` 同步；`go test .` 4.041s 全绿。
## 16. L1-1：模组卸载 + 安装前校验

- 新增 `module_install.go`：
  - `checkModuleDir` 校验 id/name/version、声明的 entry 是否存在、bridge 块是否合规范；entry 缺失是**错误**（装了也起不来），name/version/桥问题只是**警告**（旧包也能装，问题会同时出现在「功能与桥」卡里）。
  - `CheckModuleSource` 在临时目录里解包检查，不落 `modules/`。
  - `InstallModule` 在改名到目标目录前先跑一次校验，失败不留残目录。
  - `UninstallModule`：停进程 → 备份 `module.json`/`config.json`/`settings.json` 到 `<data>/module_backups/<id>-<时间>/` → 删目录 → 清 `module_running` 与 `bindings.json`。
  - `ValidateInstalled` 供以后「修复/检查」用。
- `appservice.go` 暴露 `UninstallModule(id)`；前端模组卡新增「卸载」（`danger-text`，带确认框，成功 toast 里显示备份路径）。
- 测试 `module_install_test.go` 8 例：最小模块通过、声明入口缺失报错、无 entry 只警告、桥问题只警告、安装校验失败不落盘、卸载删目录并备份 config、不备份 data/、清理绑定、非法 id 报错、`CheckModuleSource` 不安装、`ValidateInstalled`。
- 验证：`go test .` 3.511s 全绿、`tsc --noEmit` 0、`wails3 build` 成功 exe 14,605,824 B / 2026-11-28 15:20:23；devdata5 实机跑通「安装的假模组 → 卸载 → 目录消失、备份生成」。
## 17. L1-2：模组设置（config_schema）

- `module_settings.go`：读 `settings.schema.json` / `config_schema.json` / `schema.json`，渲染字段、遮蔽 secret、校验 required/select/number，落盘 `modules/<id>/config.json`（临时文件 + rename，0600）。
- `ModuleSettings(id)` / `SaveModuleSettings(id, values)` 经 `appservice.go` 暴露；密码空值保留旧值，未知键保留。
- 前端模组卡新增「设置」，`showModuleSettings` 按字段类型渲染，保存成功后关闭并刷新。
- 验收：`go test .` 全绿（新增 7 例）、`tsc` 0、`wails3 build` exe 14,631,424 B / 2026-11-28 15:28:49；devdata5 的 `bili-demo` 实机改值保存，`config.json` 落盘正确（cookie 保留、danmaku=false、mode=cookie、note=改过）。
## 18. L1-3：模组日志（module.log）

- `module_log.go`：尾部读取（≤96 KB / 400 行）、清空、2 MB 轮转、`validModuleID` 防穿越。
- `module_log_decode.go`：UTF-8 校验失败时用 `MultiByteToWideChar(936)` 解码，cmd 的 GBK 输出不再变方块。
- `StartModule` 把 `modules/<id>/logs/module.log` 的句柄交给子进程的 stdout/stderr。
- 前端模组卡加「日志」：路径/大小、尾部内容、刷新/清空/打开目录。
- 验收：`go test .` 全绿（新增 11 例）、`tsc` 0、`wails3 build` exe 14,646,784 B / 2026-11-28 15:56:21；devdata5 实机启动「日志演示」，日志页显示 `[tick] … 周六 …` 正常，清空后模组继续追加。
## 19. L1-4：安装前依赖检查（requires）

- `module_requires.go`：`requires` 块（python/node/executables/ports/files）、版本比较、入口解释器推断、端口试听。
- `ModuleCheck` 增加 `requirements`；阻塞项进 `issues`（安装被拦），端口/文件只进 `warnings`。
- 新增 `PickModuleFile` / `CheckModuleFile` / `InstallModuleFile`；安装改成「先扫描、后安装」两步，界面列出 ✓/✗/! 并禁用有阻塞的「安装」。
- `StartModule` 启动前复检，缺依赖直接报错，不拉起必崩进程。
- 验收：`go test .` 4.692s 全绿（新增 10 例）、`tsc` 0、`wails3 build` exe 14,671,360 B / 2026-11-28 16:08:02。
## 20. L2：设置页（语音 / 记忆与归档 / 桥权限 / 重载）

- `voice.go`：`voice.json`（enabled/read_aloud/engine/updatedAt），`engineReady` 恒 false 并给说明；「试听」只提示未接入。
- 记忆卡：`MemoryStats()` + `MemoryDigest()` + `DigestMemoryNow()` + `OpenMemoryDir()`；跳过的原因和失败的中文错误分开显示。
- 桥权限卡：复用 `BridgeCatalog()`，只读展示内置功能、已登记模组与校验问题。
- 模型卡加「重载配置」→ `ReloadKernel()`，重读 llm.json 与 persona.md，不重启进程。
- 验收：`go test .` 6.235s、`tsc` 0、exe 14,687,232 B / 2026-11-28 16:24:48。
## 21. L3：外观（图册 / 字体 / 字号 / 主题）

- 图册：`entity/appearance/` 平铺图片，旧 `background.*` 自动入册；导入不删旧图，支持切换/删除/回默认，上限 24 张。
- `/background?img=<name>` 供缩略图使用；非法名字 404。
- 字体白名单 6 项 + 字号 100/110/120（整页 zoom），落 `appearance.json`。
- 主题三态（浅/深/跟随系统），跟随系统监听 `prefers-color-scheme`。
- 验收：`go test .` 6.150s（appearance 12 例）、`tsc` 0、exe 14,704,640 B / 2026-11-28 17:00:39。
## 22. L4：保姆窗口

- `nanny_window.go`：`NannyReport()` 七项只读检查（内核/模型/记忆/模组/桥/语音/日志）+ `OpenNannyWindow()`；`humanBytes` 格式化。
- `main.go`：agent 窗口内按需创建 560×620 无边框「保姆 · <名字>」窗口，关闭即隐藏；托盘加「保姆」项；`svc.onNannyWindow` 回调。
- 前端：`?mode=nanny` 渲染保姆页（汇总 + 检查列表 + 15 秒自动刷新）；聊天页保姆栏加「窗口」按钮。
- 验收：`go test .` 5.981s（nanny 5 例）、exe 14,729,216 B / 2026-11-28 17:47:42。
## 23. L5a：托盘

- 托盘菜单重做：名字头 + 内核/模型信息头 + 打开控制面板 + 保姆 + 状态子菜单（在线/忙碌/离开单选）+ 打开数据目录 + 退出。
- 左键单击 = 显示面板并回「在线」；悬停提示随 presence 变化（在线/忙碌/离开）。
- 关窗收进托盘并置 busy；托盘改状态只写 presence 不动窗口；`svc.onPresenceChanged` 让面板按钮与托盘互相同步。
- 验收：`go test .` 5.884s、exe 14,739,456 B / 2026-11-28 18:03:05。
## M18：界面修订（W1–W15）+ 状态事件

- BAB主页：GitHub/关于合并为一个「关于」（点开跳仓库）；标题居中；卡片区滚轮横向滚动；底部版本号旁加「检查更新」；「刚刚用过」删除。
- 向导：导入头像时先收集当前步字段再重绘（修「已填信息回退」）；白块固定高度、内部滚动，五步不再跳动。
- 创建完成 → `svc.onFocusSelector` 把 BAB主页拉回前台。
- 聊天页：删「离开」按钮（托盘/面板只留在线、忙碌）；占位按性别选「她/他/它/祂/TA」；删聊天页「窗口」按钮与保姆窗整套。
- 设置页：详情改为原位展开（返回设置），不再开遮罩；删全部解释性小字。
- 模组页：删「绑定模式」整块；服务页改单列，一行一个部分。
- 外观页：缩略图改绝对地址（`KernelBaseURL()`），修裂图；删解释小字。
- 状态事件：`FuncPresence = 状态`（hint-only、skip），面板/托盘/最小化/关闭写状态；同状态 1 分钟内合并。
- 语义：最小化 → 忙碌，还原回最小化前状态；点 × → 忙碌 + 隐藏；托盘退出 → 离开并退出面板。
- 验收：`go test .` 6.749s、`tsc` 0、`wails3 build` exe 14,719,488 B / 2026-11-29 02:31:30。
## 22. M20：12 条界面复核（BAB主页 / 向导 / 聊天 / 模组 / 服务 / 详情 / 缩放 / 退出回BAB主页）

- BAB主页：删空态块；卡片按「最近打开 > 创建」排序、`justify-content: safe center`；标题居中；「关于」合并为一个入口（跳 GitHub）；版本号旁加「检查更新」。
- 向导：白块四边等距（`wizard-shell` padding 18px、`wizard-card` flex 撑满、进度点移入白块顶部）；导入头像前先回填当前步骤，修「已填信息回退」。
- 聊天：删「离开」；输入框单行、与图片/语音/发送同高；占位按性别（她/他/它/祂/TA）；删竖排「保」与「窗口」。
- 保姆：整套窗口与托盘入口删除，只留未来 `/wake up bab_nanny` 彩蛋的说明；聊天页保姆栏恢复 `.nanny-head` 基类，折叠后按钮 30×26 落在原「收起」位置。
- 模组：删副标题与两处解释；第一栏操作条（安装/刷新/打开目录），其后每个模组独栏。
- 服务：一栏一个部分，名称 96px、状态徽章右对齐。
- 详情：设置页原位切换，纵向四层（内核一行 → 情绪:念头 7:3 → 自我档案 → 记忆）。
- 外观：删字体小字；缩略图走 `KernelBaseURL()` 绝对地址，失败重试一次后显示「加载失败」。
- 缩放：`#app` 尺寸由 JS 按 `innerWidth/zoom` 计算（`syncZoomBox`），window resize 时同步；修 120% 下滚动失效。
- BAB主页不弹：去掉 `HideWindow`；退出面板时带 `--wait-pid <自己的 PID>` 启动BAB主页，等父进程退出后再建 WebView2（同 user-data 目录不能同时有两个控制器）。
- 拖拽卡顿：resize 期间 `body.is-resizing` 关掉全部过渡/动画；`#app` 不再靠 CSS `vh/zoom` 反复重算。
- 验收：`tsc` 0、`go test .` 8.006s、`wails3 build` exe 14,725,632 B / 04:57:49。
## 23. M21：装机后 5 个问题的修复

- 文字位置：450 KB 提示从「自我档案」移到「记忆」；自我档案只显示摘要或「还没有摘要。」。
- 缩放：删掉 JS 逐帧写 `#app` 像素，改用 CSS `calc(100vw / var(--ui-zoom))`；`html/body/#app` 统一 `height:100%; min-height:0`（原来 `#app{min-height:100vh}` 会在放大后顶出窗口）；`.panel-main` 给 8px 细滚动条。
- 拖拽：resize 期间加 `is-resizing`，关过渡/动画、暂时隐藏整窗背景层与卡片阴影。
- 模组目录：`explorer.exe` 不再带 `HideWindow`（SW_HIDE 会传给资源管理器新建窗口）；新增 `OpenModulesDir(slug)` 打开 `<agent>/modules`，模组页那颗按钮改用它。
- 托盘退出：加 `quitFromTray` 标记，托盘退出不再拉起BAB主页；面板退出仍拉起。
- WebView2 数据目录改到各数据根下的 `webview/`，避免两套安装抢同一 profile（0x8007139F）。
- 验收：`tsc` 0、`go test .` 7.544s、`wails3 build` exe 14,727,680 B / 2026-11-29 05:38:19；120% 下实测可滚、侧栏在窗口内、滚动条可见；模组页「打开目录」实测打开 `agents/xiaolan/modules`。
## 23. M22：固定窗口 + BAB主页常驻

- 四个窗口 `DisableResize: true`，尺寸固定；拖拽改变大小的卡顿从根上消失（不再有合成表面重建）。
- BAB主页启动智能体后只 `Hide()`，进程常驻；退出控制面板时 `focusExistingSelector` 直接把它显示回来，省掉进程冷启动 + WebView2 初始化。
- BAB主页与智能体各用一个 WebView2 用户目录，避免 profile 冲突（0x8007139F）。
- 退出路径：托盘退出 = 彻底退出、不弹BAB主页；面板退出 = 叫回常驻BAB主页。
## 23. M23：存档适配（v2 格式 + 旧版 v1 导入）

- 新增 `archive.go`、`archive_service.go`、`archive_windows.go`：v2 清单、流式导出（`.part` + rename）、默认剥 Key、聊天窗口 14 天/200/2000、磁盘与压缩比保护。
- 旧版 `bab-archive/1` 导入：persona/配置（丢 Key）/关系/性格/情绪/自我档案/头像，分门记忆按门映射合并成单线记忆，`sessions.json` 只取用户门并按窗口裁剪；写 `entity/import-report.json`。
- 前端：导出面板（含「包含 API Key」勾选）、导入预检面板（格式/大小/记忆/聊天/Key）、进度面板；导入会新建智能体，不覆盖现有的。
- 存档目录：`Documents\BetterAIBridge 存档`，`BAB_ARCHIVE_DIR` 仅测试用；扩展名 `.babpak`，文件选择器同时认 `.zip`。
- 验收：`go test .` 4.587s（archive 10 例 + 手工真库用例）；`go vet .` 干净；`tsc` 0；exe 14,848,512 B / 2026-11-29 16:04:24；真库 `bab-migrate-xiaochen` 导入 580 行记忆 / 8 天 / 98 条聊天 / 门映射 5 类，Key 已丢弃。
## 23. M23：存档适配与模组绑定

- 存档 v2（`bab-archive/2`）：整目录导出、默认剥 Key、`Documents/BetterAIBridge 存档`、`.babpak`、流式 + zip64 + 进度 + 磁盘/压缩比/成员数保护；导入 v2 往返。
- 旧档 v1：记忆全量按门合并成单行记忆、情绪/人格/头像/聊天（14 天/≥200/≤2000）迁移、`import-report.json`；真实旧库（580 行/8 天/98 条）实导通过。
- 聊天窗口只影响包内副本，源文件不动；聊天不是记忆。
- 模组不进存档（全局存储）；存档 `sections` 不再出现 `modules`。
- 模组绑定三态 UI：被绑定/未绑定/已被「名字」占用、全绑定（共享）、无绑定（服务），加解绑接口；绑定文件容忍 BOM。
- 旧档缺头像/摘要只提示、不补：`missing` 字段 + 预检面板一行。
- 验收：`go test .` 8.110s 全绿、`tsc` 0、exe 14,853,632 B / 2026-11-29 16:43:43。
## 24. E1：打断（两阶段写入 + 刚刚层）

- 段间停留 `clamp(500+45×字数, 700, 2400)ms`，最后一段不停；发送即打断。
- `ChatReply.messageId` + `AckReplySegment` + `FinishReply(sent, interrupted)`；只落盘已发段，落盘状态机保证一次。
- 生成阶段打断：取消请求、不落盘、`# 刚刚` 一条「我还没开口，对方就先说了。」
- Hub：`[BAB][大脑][智能体]`；情绪 cut_off（惊讶/羞愧/悲伤/爱意、理智 −1），基质 oa +0.05。
- 提示层 `# 刚刚` 位于 drive 与 mood 之间，最多 2 条、10 分钟、≤120 字。
- 验收：`go test .` 7.758s、`tsc` 0、exe 14,876,160 B。
## 25. 语音 V1/V2：朗读、按住说话、声音波动

- `voice.json` 扩成 tts/asr/level/ptt_key 四块；Key 只进不出。
- TTS：system（SAPI）/ openai 兼容；edge 因微软 v2 令牌暂不可用、local 留槽位等下载器。
- ASR：system（Windows 听写）/ openai 兼容；按住说话（默认 Alt，可改），16 kHz WAV，0.5–90 s。
- 朗读按段播放，段间等音频结束 +150 ms；打断先停声再收尾。
- 声音波动用 AnalyserNode 本地画波形。
- 验收：tsc 0、go test 6.540s、exe 14,940,160 B / 2026-11-29 20:25:04。
## 26. 自定义性格的情绪底子

- 每智能体 `entity/emotion/profile.json`；保姆生成，BAB不提供手动调节、不修正手改值。
- 生成安全区：seeds −10…40、总和 ≤120、≥3 项 |seed|≥8、delta 0.6–1.4、half 0.8–1.25、reasonHome −45…55。
- 无 Key → 「未加载模型，无法生成！」，不写任何文件。
- 引擎按「自定义 + profile.json → 预设 → 温柔共情」加载。
- 向导第 5 步与设置页各一张只读卡（可重新生成）。
- 验收：`go test .` 6.850s、`tsc` 0、exe 14,962,688 B / 2026-11-29 21:42:38。
## 27. 情绪调参第一步：参数外置 + 离线模拟器

- `emotion_params.json`（go:embed）承载 12 个半衰期、bands、prompt 阈值、reason 斜率/夹紧、9 条抑制、17 条关键词规则、15 种刺激；数据根下的同名文件可覆盖，非法项忽略并给 warning，默认行为与旧代码逐项一致（对拍测试）。
- `--emotion-sim <风格> [--script 被骂] [--hours 6]`：固定基准时间与基质，一分钟一步回放剧本；输出峰值、回落分钟、跨提示线次数、提示占比、振荡、理智起止。
- 8 个剧本：被夸/被骂/被冷落/被吓/亲密/道歉/连续被骂/连续被夸。
- 首轮结论：提示线 7500 = 显示 +50，关键词单句只抬 +5…+10，连打 28 分钟最强风格也只到 +20.7，**「此刻」提示层在真实聊天中永不触发**；需要拍板 A 保持稀有 / B 抬关键词增量（推荐）/ C 降提示线。
- 文档：`docs/emotion-tuning.md`（参数结构、校验、指标口径、首轮数据、三选项）。
## 28. 情绪调试面板 + 16 套体检

- 详情页新增「情绪调试（开发）」：只读快照（提示阈值、理智上下线、规则/刺激数、半衰期列表）+ 最近 4 小时的分钟级曲线（红愤怒/绿开心/蓝难过/紫爱意，虚线 7000/7500/9500），带刷新。
- 后端：`EmotionEngine` 内存环形历史（240 点、每分钟一个）、`Debug()`；`Kernel/AppService.EmotionDebug()`；绑定 92 Methods / 35 Models。
- 16 套三句剧本体检：排序与描述一致，未改 delta / half_life；唯一待议是「直率火爆」一句重话 +51 会单句跨线（可降到 0.85 让它两句才跨）。
- 文档：`docs/emotion-tuning.md` §9 体检表。
## 29. 下载器（离线包）

- `packs.go`：内嵌目录、断点续传、sha256 校验、zip 解压（越界防护）、安装标记、取消与删除；`packs.json` 内置 Piper 中文包。
- 设置页新增「下载器」：一行一个包，下载/取消/删除/重试，600ms 轮询进度。
- `voice.go` 的 local 引擎改为检查 `piper-zh` 是否安装；`tts.go` 新增 `synthLocalTTS`（piper.exe + onnx）。
- 测试 4 例；本轮哈希未固定（开发版），正式发布前补。
## 30. 五点收尾：头像、下载器窗口、情绪值、信息统筹、BAB主页唤醒

- 头像：五个头像容器统一 1:1、`overflow:hidden`、14px 圆角的方形固定框，任何比例的图都不再撑破布局。
- 下载器：从设置页卡片改成独立窗口；设置页头部加「下载」按钮（有任务时显示 ●）；语音内「下载」按钮走 `EnsurePack` 并在开始后 toast。窗口只负责进度/取消/删除/重试，同一时间一个包。
- 情绪与念头：情绪值与念头都取整；数值紧贴进度条左对齐；理智显示 −100…100 且正值不带 `+`；念头删掉「力气」与「休息」，只留四条进度条 + 当前念头一句；数据层删电池（旧 state 兼容）。
- 信息统筹：停在日志页时每 2 秒自动拉一次；每行加「影响」列（进对话/进回忆/进提示词/改状态/进记忆/攒念头/只记录）。状态切换现在会即时出现在列表里。
- BAB主页：加可见性 watcher，隐藏超过 90 秒再次显示时先 `Reload()`，1.2 秒后探测 `.agent-card`，仍空再 `location.reload()`。
- 验收：`go vet` 干净、`go test .` 6.331s、`tsc` 0、`wails3 build` exe 15,071,744 B / 14:39:24。
## 29. 信息统筹改为日志

- 数据层不变（`Hub.Emit` 唯一写入口），只改呈现：单列、正序、双上限（3 天 / 1000 条）。
- 新增 `Hub.RecentSince(n, cutoff)` 与 `AppService.HubLog(limit, days)`；旧 `HubEvents` 保留。
- 前端去掉分组、五列表格、意图/记忆徽章与派生「影响」列；元数据只进悬停 `title`。
- 「功能与桥（壳）」卡保留但标注「临时保留，后期删除」。
- 验收：`tsc` 0、`go test .` 6.629s、exe 15,076,352 B / 2026-12-01 15:14:48。
## 30. 下载器改为传输列表

- 下载器只渲染 installed / downloading / failed 三类；not-installed 不出现。
- 设置页语音卡：引擎为「离线包」且未下载时显示提示与「下载」；点击后 EnsurePack + toast + 打开下载器。
- 空状态「还没有下载任务。」；失败行提供「重试 / 删除」。
- 验收：tsc 0、CDP 实测（空列表 → 点语音下载 → 5% / 46 KB/s → 取消回空）。
## 31. 下载器窗口按钮、BAB主页最小化常驻（v0.7.0 修订）

- 下载器窗口：`renderDownloads()` 渲染标题栏后补调 `bindWindowButtons()`——此前只有BAB主页/创建/详情/控制面板四处绑定，下载器的最小化与关闭是死按钮。
- BAB主页常驻：启动智能体后不再 `Hide()`，改为 `Minimise()`。WebView2 在隐藏窗上停止绘制，`ShowWindow` 回来的是透明空框；最小化保留合成表面，恢复即重绘。
- `focusExistingSelector` 恢复顺序改为 `SW_RESTORE` → `SW_SHOW`（反序对最小化窗不生效，只会把它“显示”成仍然最小化），随后 topmost 往返 + `SetForegroundWindow`。
- `watchSelectorVisibility` 去掉 90 秒门槛：每次 hidden→visible 都 `Reload()`，1.5 秒后再探测 `.agent-card` / `.selector-heading`，仍空则 `location.reload()` 兜底。
- 验收：`go vet` 干净、`go test .` 6.106s、`wails3 build` exe 15,076,352 B / 15:52:19；CDP 实测（退出控制面板后 selector iconic=False、visible=True，列表正常绘制；下载器 × 关窗、– 最小化）。
## 32. 提示词两层重构（暂缓，2026-12-01）

状态：设计已对齐，实现未动；用户拍板「先往下走」，本项排到后面。

目标形态（用户原话）：常驻 + 实时两套提示词。

- 常驻：人格、功能信息、最近记忆、摘要记忆。人格/模组变化才重建，作为稳定前缀。
- 实时：某功能刚刚调用的结果、某功能发来的提示、情绪/念头变化后小脑发来的「自我」形式提示。

现状偏差（已核实）：

- `prompt.go:88` 每轮把十层拼成一整块 system（`kernel.go:461` 每轮重建），常驻/实时没有拆分。
- 小脑在 `smallbrain.go:19` 只做记忆压缩；情绪的第一人称句在 `emotion.go:75 promptLines`、`:90 holdLines`、`:820 fallLine` 里由情绪引擎直接生成，念头提示 `drives.go` 是意图句——「自我」提示没走小脑。
- hub 只写不读：`presence.go:presenceBlock` 手写三句状态话术，与 hub 的 `[状态]` 事件是两套；「某功能刚刚调用的结果」只有回忆是特例。
- 常驻缺「最近记忆」：只有 `readMemoryDigest()` 的摘要，且 `prompt.go:271 memoryBlock` 把摘要标成「我记得的最近」。

待定：①「最近记忆」取 memory 文件最近 N 行还是最近 N 轮聊天；②小脑的自我提示是否同时覆盖念头。

## 33. 离线包加固（2026-12-01，全权交办）

范围（我按「分析里最重要的一段」自定）：哈希固定 + 手动导入已解压文件夹 + 下盘前空间检查 + 使用中禁删 + 多源镜像 + catalog 覆盖。

- `packs.json` v2：三文件 sha256 固定；每文件 `urls` 双源（GitHub → ghfast.top；hf-mirror → huggingface.co）；补 `homepage`、`license`（Piper MIT / huayan CC BY 4.0）、`unpackedBytes`、`required`。
- 目录覆盖：`<数据根>/packs/catalog.json` 优先，坏文件回落内嵌；注意 BOM 会让 JSON 解析失败。
- 多源：`downloadPackFile` 按 `urls` 顺序重试，记录最终成功来源到 `pack.json`；只放行 https（回环 http 例外）。
- 空间：`ensurePackSpace`（压缩 + 解压 + 10%）下盘前拦截。
- 导入：设置 → 语音 →「导入解压好的文件夹」→ `ImportPackDialog` → `ImportPackFolder`；按 `required` 找文件、按目录哈希核对、`.import` 暂存后原子改名。
- 删除保护：有智能体语音引擎停在 `local` 时拒绝删除离线包。
- 真 bug：`packsRT.root` 以前只在拉列表/开始下载时才赋值，新进程启动后 `packInstalledGlobal` 恒 false → 已装好却提示「还没下载 / 朗读未就绪」；现在 `runAgent`/`runSelector` 启动即 `packsSetRoot`。
- 测试：`packs_test.go` 新增目录覆盖/坏 JSON、文件夹导入成功/哈希不符/缺文件、使用中禁删、多源回落、运行时根。
- 验收：`go vet` 0、`go test .` 6.503s、`wails3 build` exe 15,107,072 B / 17:07:07；实机用回环目录完整装一遍（364 文件 / 102,052,998 B），piper 手工合成与「试听一句」均出声，删除被拒。
- 未做：zip 导入（用户先解压）、多线程下载、安装后完整性自检（`repair`）。

## 34. 保姆 P1：种族 / 身份字段（2026-12-01）

来源：用户 m12662「未定部分留白。开始吧。」，按设计稿的 P1 先做最小可验证的一步。

- 数据：`store.go` 的 `Agent` 在 `Gender` 后加 `Race`、`Identity`（`race,omitempty` / `identity,omitempty`）；`nanny.go` 的 `CreateDraft` 与 `CreateAgentFromDraft` 同步透传；`CompilePersona` 与 `AnalyzeCustomStyle` 的材料在「性别」后加「种族：」「身份：」。
- 向导：第 2 步（名字/性别那页）加「种族」下拉（正常人类 / 亚兽人 / 兽人 / 精灵 / 妖族 / 机器人 / 魔族 / 其他）与「身份」输入；选「其他」时出现「自定义种族」，落盘的 `race` 用自填值；身份标签随种族变（正常人类→职业、亚兽人→族属、其余→身份），placeholder 同步换。
- 文案：第 3 步副标题改为「这部分可跳过；生成后不能再改。」；「让保姆整理」在已生成过一次后显示「让其重新整理」。
- 展示：详情面板加「种族」「身份」两行（空值不显示）；`AgentView` 类型补字段。
- 验收：`wails3 generate bindings` 102 Methods、`npx tsc --noEmit` 0、`go vet` 0、`go test .`（含新增 `TestCompilePersonaCarriesRaceAndIdentity`）、`wails3 build` exe 15,116,800 B / 20:06:35；CDP 实机确认第 2 步渲染八个种族、切亚兽人显示「族属」、切其他显示自定义输入与「身份」。
- 未做（后续阶段）：设置页资料卡只读 + 摘 `AppService.UpdateProfile` 的内部暴露（P3）、`/wake up bab_nanny` 小窗（P4）、保姆栏（P5）、人格提示词定稿（P2，仍压在本文件 §32 之外的待定里）。

## 35. 保姆第 1 步：身份改名、删陌生、初见三小时（2026-12-01）

来源：m13026「开始吧！」；上一轮定稿的五步清单只做第 1 步。

- 删陌生（界面层）：向导第 4 步预设改为 `搭档 / 主人 / 朋友 / 家人 / 恋人 / 老师`（去掉「陌生」），草稿默认 `relation: "搭档"`；标题下副标题改「身份只是预设；第一次见面 TA 会重新认识您。」；自定义输入标签改「自定义身份」。旧数据里 `relation=陌生` 仍按「还不认识」处理（`relationBlock` 的 stranger 分支保留），不动存档。
- 身份措辞：生成人格与情绪底子的材料行由「和用户的关系：」改为「TA 把您当作：」，把方向写死（问的是「TA 把您当作什么」，答案才是主人/搭档/老师）。
- 初见层：`prompt.go` 新增 `firstMeetWindow = 3h`、`firstMeetBlock(a, metAt, now)`，层 id `firstmeet`、标题「初见」，插在「我和对方」之后；3 小时内写「认识还不到三个小时 + 身份是预设 + 会观察试探、不会自来熟、不把没发生的事当回忆」，无身份时改写「还没给对方定下身份，只知道该怎么称呼」。
- 起算点：`lifecycle.json` 的 `metAt`（第一条用户消息写入），不是创建时间；`kernel.go` 新增 `metAtTime()` 读取，`Chat` 与 `PromptPreview` 都改走 `BuildPromptWithFirstMeet`，所以 `--print-prompt` 与实际发送一致。
- 测试：`TestBuildPromptFirstMeetWindow`（2 小时内出现、4 小时后消失、没聊过不出现）、`TestBuildPromptFirstMeetWithoutRelation`。
- 验收：`go vet` 0、`go test .` 5.585s、`npx tsc --noEmit` 0、`wails3 build` exe 15,120,896 B / 21:06:09；`--print-prompt` 实机确认「## 初见 · 70 字」出现，把 metAt 改到 4 小时前后该层消失；向导第 4 步实机确认七项预设无「陌生」、副标题与新标签生效。

## 36. 保姆第 2 步：换生成提示词 v2（2026-12-01）

- `nanny.go` 顶部新增 `nannyPersonaSystem` 常量，内容与桌面 `人格提示词-定稿.txt` 一致（红队后修订版）：五个 `#` 一级标题、每节字数上限、300–900 字只算正文、具体细节只能取自材料、材料没位置时写「不知道怎么定义对方」、十一条失败判据（含对读者下指令/威胁、跟踪监控、自伤换回应、形容词结论、种族堆砌、列表人物卡）。
- `CompilePersona` 改为直接使用该常量；删掉 `sections` / `knowsRelation` 与旧的「陌生时不写关系小节」分支——关系段现在是固定结构，由提示词里的「材料没给位置时」兜底。材料行仍只在 `relation` 非空且不是「陌生」时写「TA 把您当作：」。
- 测试：`TestCompilePersonaFromMock` 改断言「材料里没有 TA 把您当作」+ 提示词含五段结构与 300–900 字；`TestCompilePersonaPresetRelationAsksForSection` 改断言材料含「TA 把您当作：搭档」且提示词含 `# 我和对方的关系`。
- 验收：`go vet` 0、`go test .` 5.714s、`wails3 build` exe 15,122,944 B / 21:09:42；用 httptest 抓到的请求体已确认是 v2 全文。
- 未做：真人真 Key 抽测（红队建议的 4 个用例：急诊医生 / 精灵图书管理员 / 机械司机 / 犬人学徒），留给用户自己跑。

## 37. 保姆第 3 步：资料锁死（2026-12-01）

- 设置页「资料」卡从六个输入框 + 「保存资料」改成只读清单：名字 / 种族 / 身份 / 性格 / 关系 / 年龄 / 身高 / 体重（空值显示「—」），上方一句「人格与身份在创建时固定下来，之后不能再改；不满意只能删掉重新创建。」，只保留「打开数据目录」。
- 后端删掉 `AppService.UpdateProfile`（绑定方法 102 → 101），WebView 不再有改资料的入口；`Store.UpdateProfile` 保留，仍供 `CreateAgent` 内部把第 3 步填的性格/身份写进新档案。
- 创建向导第 3 步点「完成」时加原生确认：「创建后，人格与身份就固定了，BAB 里不能再改。不满意只能删掉这个智能体、重新创建。」取消则留在当前步。
- 仍可改的部分不变：头像、模型与 Key、语音、外观、模组。
- 验收：`wails3 generate bindings` 101 Methods；`npx tsc --noEmit` 0；`go vet` 0；`go test .` 5.708s；CDP 实机确认设置页 8 行只读、`#profile-save` 不存在。
- 出包 0.7.0 见进度日志。

## 38. 保姆第 4 步：保姆栏事实流（2026-12-01）

- 标题从「保姆程序」改成「保姆栏」，去掉「还没有提醒。」这句杂字。
- 新增 `nanny_feed.go`：`AppService.NannyFacts() []NannyFact`，八条事实（内核/模型/记忆/语音/模组/桥/离线包/更新），全部由 Go 侧读现有状态得到，不调用模型、不拼情绪句子。
- 更新检查走 30 分钟缓存 + 后台协程，`NannyFacts` 不阻塞；没有缓存时先显示「在查新版本」。
- 每条事实变化时追加到 `<数据根>/state/nanny_feed.jsonl`（`{at,id,level,text}`，UTF-8）；面板每 5 秒轮询不会刷屏。
- 「清空」只清视图：记住每条事实的签名，状态变了才重新出现，不删日志。
- 前端：`NannyFact` 类型、`.nanny-item/.nanny-dot/.nanny-text` 样式，`level` 决定圆点颜色。
- 测试：`TestNannyFactsReportsCoreAndDedupes`（8 条、无内核时第一条为 bad、首次写 8 行、不变不写、变化追加 1 行）。
- 验收：`wails3 generate bindings` 102 Methods；`npx tsc --noEmit` 0；`go vet` 0；`go test .` 5.937s；CDP 实机确认八条、清空后只剩「都清掉了」、日志文件带 UTF-8 中文。
- 文档：新增 `docs/nanny-bar.md`。

## 39. 保姆第 5 步：入口窗口（2026-12-01）

- 聊天输入框整行 `/wake up bab_nanny` 打开保姆本体窗口：这一行不进聊天记录、不写记忆、不发给模型；多一个字就按普通消息处理。
- 窗口挂在智能体进程里（`runAgent`），因为事实要读内核与数据根：560×620、无边框、不可缩放、透明底、标题「保姆」，关闭即销毁，再输一次命令重开。
- 窗口内容只读：说明一句「现在只能看BAB 的事实；接上模型后，这里才聊得起来。」+ 与保姆栏同源的八条事实 + 页脚「保姆不改任何东西：不改代码、不改文件、不改智能体的资料。」；每 5 秒刷新。
- 绑定：`AppService.OpenNannyWindow()`（102 → 103 Methods），BAB主页进程里没有这个窗口的宿主，调用会报「当前窗口不能打开保姆」。
- 验收：`go build .` 0；`npx tsc --noEmit` 0；`go vet` 0；`go test .` 5.915s；CDP 实测发送命令后出现 `?mode=nanny` 目标、窗口内八条事实齐全；截图 `docs/shot-step5-nanny-window.png`。
- 本轮不含模型回合；下一步再给保姆接提示词与会话（同 Key、同 Base、同模型），读聊天与日志、只读不改。
## 40. 日志第四格改渲染名字（2026-12-01）

- 数据层不动：`message_hub.jsonl` 与记忆日文件继续写角色词 `用户/智能体/第三方`，老数据零迁移。
- 新增 `actor.go`：`actorName(Agent, actor)` 把角色词换成名字（智能体→档案名，用户→昵称，昵称空时用称呼，`您/你` 这类代词跳过，拿不到就退回角色词）；`localizeEventText/localizeEventLines` 只改行里「][角色]：」这一格，正文不动。
- `AppService.HubLog` 返回的 `actor` 已是名字，另加 `role` 保留原始角色词（悬停 JSON 可见）。
- 回忆路径同样处理：`kernel.go` 里 `RangeText` 的结果先过 `localizeEventText` 再进提示词。
- 状态事件（上线/忙碌/离开）改为写 `用户`，显示仍是昵称；此前它直接写昵称，数据层不一致。
- 测试：`actor_test.go` 覆盖名字映射、SelfName 兜底、代词不当地名、只改角色槽不改正文、批量保持顺序。
- 验收：`go vet` 0、`go test .` 5.782s、`npx tsc --noEmit` 0；实机日志显示 `[22:48][BAB][聊天][阿辰]` / `[22:48][BAB][聊天][小兰]`，而落盘仍是 `[用户]` / `[智能体]`。## 41. 信息统筹接进提示词，回复带引用（2026-12-01）

- 按最初方案（`模组安装方案.txt`）把事件树当成智能体的信息面：提示词新增「信息统筹」层，正文就是时间线原文 `[HH:MM][项目][功能][对象]：事件`，时间正序，从旧到新按预算截断，且只截整行（`prompt.go:tailLines`）。
- 预算：`hubBudgetRunes = 900`；取样窗口 `hubPromptWindow = 24h`、`hubPromptEvents = 40`（`kernel.go`）；不做筛选、摘要、折叠——方案怎么写就怎么给。
- 行渲染统一走 `HubEvent.Line()`（`hub.go`），与日志页同一格式；名字走 `localizeEventText`，所以盘上仍是角色词，模型看到的是「阿辰 / 小兰」。
- 回复仍是「功能层」：`[BAB][聊天][小兰]：…`，并带 `references` 指向被回应的用户事件 id；`memory` 沿用三级 write/digest/skip。
- 为此把 `Hub.Emit` 拆成 `Emit`（拷贝）与 `EmitRef(*HubEvent)`（回填 `Seq`/`ID`），`Kernel.record` 加 `recordRef` 返回事件 id，`lastUserEvent` 记住本轮用户事件。
- 验收：`--print-prompt` 从 716 → 1532 字，其中信息统筹 917 字；聊天事件 id `20261201T225922-119`，回复事件的 `references` 正好指向它。
- 已知现象：一天里反复重启BAB会堆出一串「上线了」，当前占满整层；方案里状态属于 hint 事件，不做折叠，等后续再议。

## 42. 信息统筹规则定稿：调试通道与「大脑」只放想法（2026-12-01）

- 用户指出 `[BAB][大脑][小兰]：体内 ach -0.10 …` 不该出现在智能体面前：人无法感知自己的递质浓度；「大脑」应当是想法来源，不是仪表盘。据此定下六条规则（已写入 `docs/info-hub.md` §6.3）：
  - R1 只有 `visibility=agent` 进提示词；`debug` 只进日志、永不进提示词与记忆；
  - R2 功能名名副其实：大脑=想法、小脑=后台动作、系统=BAB/网络、调试=数值；
  - R3 一条事件必须是一句人话；R4 数值只进详情页/调试面板；
  - R5 对象栏写名字、项目栏只写 BAB 或模组 id；R6 同一件事只挂一个功能、只出现一次。
- 代码落点：
  - `kernel.go:hubPromptText` 跳过 `VisibilityDebug` 行（真 bug：此前 40 条里混进了基质读数，靠这条堵住）；
  - 新增 `FuncDebug = "调试"`（`vocab.go`）并登记进 `builtinFunctions`（7 个功能），`defaultIntent` 归 `hint`；
  - `drainNotices` 改用 `noticeFunction(n)`：debug 通知挂「调试」，其余挂「大脑」，不再一律 `FuncBrain`；
  - 小脑摘要事件正文从「读了 %d 字节，分成 %d 块…」改成「我把最近这段记忆整理成了一段摘要。」（字节数留在小脑账本里）；
  - 打断事件加 `Cooldown: "interrupt"` + `Cool: 1 分钟`；`HubEvent` 新增 `Cool time.Duration`（`json:"-"`），`emit` 用它覆盖默认 10 分钟冷却；
  - 日志页 debug 行加 `.hub-debug`（opacity .55），照旧可见、不和想法一样醒目。
- 测试：`info_rules_test.go` 三例——`noticeFunction` 分流、`hubPromptText` 不含 `ach`/「调试」、连续三次打断只落一条。
- 验收：`gofmt` 干净、`go vet` 0、`go test .` 5.595s、`tsc` 0、`wails3 build` exe 15,156,736 B / 23:19:07；`--print-prompt` 里 `has_ach=False`、`has_chat=True`、`has_hub=True`；CDP 实测日志里 2 条旧 debug 行 opacity 0.55，新增行显示 `[BAB][调试][小兰]：…`；截图 `docs/shot-debug-grey.png`。
- 旧数据不迁移：历史行仍写「大脑」，新行才叫「调试」（日志只追加，不回头改）。

## 43. 保姆栏改成「只报要动手的事」：过滤、落盘、推送（2026-12-02）

- 用户看图指出：保姆栏把内核在线、模型已配置、记忆行数、版本号全写进去，等于体检表；「清空」之后 5 秒又自己回来。定下四条：只收 warn/bad、不常驻正常项、文案去掉端口/行数/版本号、清空落盘、状态变化才推。
- `nanny_feed.go` 重写：
  - `NannyFacts()` 先组装八类事实，再只留 `warn`/`bad`；`ok` 一律丢弃，空列表就是「一切正常」。
  - 文案去数字：内核不再报端口，模型不再报 Base URL 长度，记忆不再报天数/行数/字节，更新不再报版本号。
  - 新增 `nannyFactSig = level|title`（备注不参与签名）；`<数据根>/state/nanny_dismissed.json` 记 `id → 签名`；`DismissNannyFacts()` 写盘并推空列表。
  - 新增 `emitNanny` 钩子：状态变化时 `app.Event.Emit("nanny:facts", facts)`；`NotifyNanny()` 供模组启停、保存模型/语音、下载完成/失败/删除/导入、更新检查调用。
  - `writeNannyFeed` 只记真正显示过的 warn/bad。
- 前端 `frontend/src/main.ts`：删掉 5 秒 `setInterval`、删掉内存里的 `nannyHidden`；改为 `Events.On("nanny:facts")` 收推送 + 启动时拉一次；空栏渲染为空字符串（不再写「都清掉了」）。
- 测试 `nanny_feed_test.go` 重写：无内核+无 Key 只出两条、且不含 `:`（端口）；feed 只写两行；重复调用不追加；清空后返回空且文件存在；**同一 ID 从 warn 变 bad 会重新冒出来**；推送只在内容变化时发一次、清空再发一次空列表。
- 验收：`go vet` 0、`go test .` 11.460s（含并发用例）、bindings 105 Methods / 37 Models、`tsc` 0、`wails3 build` exe 15,161,856 B / 23:38:03 sha `e39e96a32dcff7341c1aacc2e13ebe661111478ddcc3f646a83dbd530dd7b89e`。
- 实机：`devdata5` 面板只剩一条「模型还没 Key」；点清空 → 0 条，`nanny_dismissed.json` 写入 `{"model":"warn|模型还没 Key"}`，刷新页面仍为 0；删掉该文件再刷新 → 那条重新出现。截图 `docs/shot-nanny-warn.png`。
- 已知边界：模组掉线（`Running=true` 但端口不通）在 `ModuleView` 里还没有字段，暂时进不了保姆栏，等模组桥补。

## 44. 时间感改成「开面板 40 分钟补一条事件」（2026-12-02）

- 旧行为两套：`timeAdditional`（4.5 小时才在「现在」层写一句「距离上一次说话已经…」）和 `bootNotice`（关面板满 40 分钟，在第一条聊天里插「距离上一次关闭BAB已经…」）。用户定：以「打开面板」为触发，40 分钟起算，补进信息统筹，不再塞进聊天回合。
- `timesense.go`：删 `timeSenseIdle`/`timeSenseBootQuiet`/`bootNotice`/`timeExtraLines`；新增 `timeSensePanelOpen = 40 * time.Minute`、`panelOpenGap(dir, now) (gap, bool)`、`markPanelOpenNoticed(dir, now)`；`TimeSense` 加 `gap_noticed_seen`（本次沉默已报过的那次 `last_seen_at`，用户再说话后自动失效）。
- `kernel.go`：删 `bootNotice`/`bootNoticeUsed` 字段与两处消费；新增 `NotePanelOpen(now) bool`——拿 `panelOpenGap`，写 `[时间][BAB][大脑][智能体]：距离上一次和对方说话已经 X。`（`knowledge=observed`、`memory=skip`、`visibility=agent`、`source=time`），再 `markPanelOpenNoticed`；「现在」层只留墙钟。
- `main.go`：`showPanel`、`restoreWindow` 两分支、启动 350ms 那条 goroutine 后都调用 `kernel.NotePanelOpen(time.Now())`。
- 测试 `timesense_test.go` 重写：`formatGapCN` 六例；39 分钟不触发 / 40 分钟触发；同一次沉默只触发一次；用户再说话后重新计时；`NotePanelOpen` 落盘一条、第二条不写、正文含「上一次和对方说话」「3 小时」且不含人称代词。
- 验收：`go vet` 0、`go test .` 10.969s；实机把 `time_sense.json` 的 `last_seen_at` 改到 3 小时前并启动，`message_hub.jsonl` 新行 `{"function":"大脑","actor":"智能体","text":"距离上一次和对方说话已经 3 小时。","memory":"skip","visibility":"agent","source":"time"}`，`gap_noticed_seen` 同步写入；`--print-prompt` 的「信息统筹」层出现 `[23:50][BAB][大脑][小兰]：距离上一次和对方说话已经 3 小时。`。
- 说明：时间感只报「沉默」，不写记忆、不进小脑；重复打开面板不再重复报，用户说完话后重新计时。

## 45. 反思：说完话两分钟没回音，小脑留一句内心话（2026-12-02）

- 用户定：「在线 + 刚说完 + 2 分钟无回 + 本段未报 + 5 分钟冷却」，话术不固定，事件走小脑、不进聊天。
- 新增 `reflect.go`：
  - `reflectDelay = 2m`、`reflectCooldown = 5m`、`reflectTick = 20s`、`reflectBudget = 40` 字。
  - `reflectCandidate(events)` 只看 `function=聊天 && source=chat`：取最新一条**智能体**发言；若其后有用户聊天事件则不算沉默。
  - `reflectDue(events, presence, state, now)` 纯函数：必须 `presence=online`、该回复未反思过（`last_reply_seq`）、沉默 ≥2 分钟、距上次反思 ≥5 分钟。
  - `reflectionSystem(agent)`：写给**小脑**的指令——一句、≤30 字、第一人称、「我/对方」，禁用「你/您/她/他/TA」，不解释、不提问。
  - `sanitizeReflection`：去引号、折叠换行（汉字之间不留空格）、截 40 字、命中禁用代词整句丢弃。
  - `StartReflection(stopped)`：20 秒 ticker；`reflectOnce` 里再查一次（模型思考期间用户回话就放弃），成功后写 `[时间][BAB][小脑][智能体]：…`（`knowledge=interoception`、`memory=skip`、`source=reflect`），并记 `entity/state/reflect.json` 的 `last_reply_seq/last_at`。
  - 没有 Key 时只记 `last_reply_seq`，不生成；生成失败也记，避免每 20 秒重试烧额度。
- `main.go`：`runAgent` 里 `kernel.StartReflection(func() bool { return quitting.Load() })`，随进程退出。
- 测试 `reflect_test.go` 五例：due 八种情形（刚说完/对方回话/忙碌/已反思/冷却中）、只认聊天事件、清洗（引号、换行、代词、截断）、状态读写。
- 验收：`go vet` 0、`go test .` 10.139s；实机用假模型（127.0.0.1:8731，返回「对方没回，我把刚才那句话又想了想。」）跑通——hub 新行 `{"function":"小脑","actor":"智能体","text":"对方没回，我把刚才那句话又想了想。","source":"reflect","memory":"skip"}`，`reflect.json` 写入 `{"last_reply_seq":128,"last_at":…}`；再过 25 秒没有第二条；`--print-prompt` 的「信息统筹」层能看到这一行。
- 说明：devdata5 的 `message_hub.jsonl` 里留了 127/128/131 三条测试用合成行（两条模拟聊天 + 一条反思），`llm.json` 已还原成空 Key。

## 46. 待做：[我的记忆] 分层（只记录，未实现，2026-12-03）

- 用户设想：把「记忆模块」换成一个新部分 **[我的记忆]**；信息统筹日志仍按现规则保存。
- 智能体能看见的只有两块：**[在读信息统筹日志]** + **[我的记忆]**。
- [我的记忆] 的来源：**小脑**对「前信息统筹日志（非在读）」的简化；不是原文，也不是现在的 `_summary` 摘要文件。
- 分级：**[很久以前] / [好久以前] / [前段时间] / [不久前]**；智能体只读后两级（前段时间、不久前），越早的事忘得越干净。
- 本轮只记录，不做；与「两段式生成」「人称与 [我] 渲染」不冲突，排在它们之后。
- 待定：分级的时间边界与每级字数；遗忘是「不注入」还是「物理删除」；是否保留 `memory/*.txt` 原文与 `_summary`；与小脑 450 KB 触发阈值的关系；二次摘要的漂移如何校验。

## 47. 人格两段式生成 + 对象栏写「我」（2026-12-03）

### 两段式（`nanny.go`）
- 第 1 段 `nannyVoiceSystem`：只写 `# 说话方式`（200–400 字）+ 三句「我会说的话」。不约束口癖、语气词、种族腔；只约束结构与元词。
- 第 2 段 `nannySectionsSystem`：把第 1 段原文放进 `{{VOICE}}`，写其余四节；明确「不得复述、不得再输出说话方式」、冲突时以说话方式为准。
- `assemblePersona` 在 Go 里拼装：四节在前、说话方式最后且只有一份；校验「我是谁/我的性格/我和对方的关系」顺序、总字数 200–1800。
- 回退：第 1 段失败或 <120 字、第 2 段失败、拼装不合法 → 走原来的单次 v2（`compilePersonaOnce`），创建不会因一次生成卡住。
- 测试：`TestCompilePersonaTwoStageOrder`（两次调用、顺序、唯一说话方式、原话保留）、`TestCompilePersonaFallsBackWhenVoiceIsThin`。

### 对象栏（`actor.go`）
- `slotLabel`：智能体 → `我`；用户 → 昵称（空/代词/与智能体同名时退回 `用户`）；第三方 → 自己。
- 写入路径跟着换：`MemStore.Append` 由调用方传标签（`kernel.go` 三处）；`HubEvent.LineWith` 渲染标签，`Line()` 保留为无名字兜底；`HubLog` 的 `actor` 返回标签，`role` 仍存角色词。
- 旧行读取时映射（`localizeEventText`）；旧档不重写，符合「记忆只读、只追加」。
- 测试改写：`actor_test.go` 全部按新语义；`hub_v2_test`、`recall_test`、`replysession_test`、`kernel_mem_test` 的断言从角色词改成标签。
- 「对方」只存在于模型写的正文里（小脑/反思/内心话），不进对象栏。

## 48. 小脑情绪裁判（阴影模式，2026-12-03）

### 为什么
- 正则关键词只看字面：单一辱骂 5000+2200×0.97≈7200，进不了 7500 提示词线；反讽、语境、累积都读不出来。
- `inhibitLocked` 至今没有调用点，九条抑制规则是死代码；`ApplyStimulus` 生产只用了 `cut_off`。

### 契约（`braineval.go`）
- 输入：人格前 600 字、12 个情绪的显示点、理智、最近 ≤12 条信息统筹（跳过 debug）、上一句内心话、要判断的那句话与说话人。
- 输出 JSON：`{"changes":{key:±1..5},"reason":-3..3,"why":"<=20字","line":"<=40字"}`；未知键丢弃，单轮总档位 ≤8，line 走 `sanitizeReflection`。
- 档位→内部单位：150/400/800/1500/2500；理智档→显示点：0.5/1/2/3/5。
- 生效时：`PreviewBands` 乘 sensitivity 与 reasonGainFactor，**不乘 habit**，不写 state；一句 `[调试][我]：小脑判断：…` 进信息统筹的灰色行。
- 触发：用户消息后、回复后各一次；15 秒超时；带 `seq`，`beLatest` 丢弃过期结果；无 Key 或未启用直接跳过。

### 阴影
- `NewBraEval` 默认关闭，`main.go` 的 `runAgent` 在 `NewKernel` 后 `EnableBrainEval(true)`；这样测试里的假模型不会被后台判断打扰。
- 阴影期间只写 `entity/state/braineval.json`（calls/failures/last）与 `braineval.jsonl`（逐条 seq/shadow/effects），情绪状态一个字节都不改。
- 实测：两条记录（user seq 143、assistant seq 145）、`anger=5850.99` 前后一致、`emotion/events.jsonl` 无 braineval 记录。

### 下一步
- 观察阴影：按天统计 calls、失败、空判断率、平均档位，再决定是否接线生效。
- 生效版还要处理：一句话多次判断的合并、与摘要共用一次调用、line 去重。
## 49. 情绪刻度、五档权重与按轮批次（2026-12-03）

### 刻度
- 显示轴改成对称的 **−100 … 0 … 100**：内部仍是 0…5000…10000，1 显示点 = 50 单位，正向负向一样（旧的负向 ÷500 会让悲伤、内疚看不见）。
- `emotionState` 加 `display_version`，旧的数值不迁移；同一份内部值换刻度后读数会变，这是刻意的。
- 五档（`braEvalBandUnits`）：**2 / 10 / 18 / 36 / 54** 显示点；理智五档（`braEvalReasonPoints`）：**2 / 4 / 6 / 8 / 10**，都再乘人格的「变化强度」。

### 每轮上限（`PreviewBands`）
- 灵敏度与理智增益的乘积封顶 **2.5**；
- 同一情绪一轮只取一档，后写的覆盖先写的；
- 一轮所有情绪合计不超过 **80 点**，超了就按剩余额度截断；
- 理智一轮不超过 **20 点**，单轮档位仍限制在 ±3。

### 按轮批次
- 用户消息先入 `Kernel.round`；智能体回完（多段时是最后一段）把「用户这几句 + 我的回复」一起交给裁判，一次算完。
- 用户说完但 90 秒没有回复，就只判用户那几句（`braEvalRoundWindow`）。
- 阴影期仍只写 `braineval.json/jsonl` 与灰色调试行，不动情绪。

### 理智
- `applyReasonLocked` 的系数从 `100` 降到 `5`：被道歉 `0.44` 现在是 **+2.2 点**，不再是 +44。
- `owner_msg` / `idle` / `other_msg` / `group_msg` 不再给理智加分；只有被道歉、被冷落、被威胁、被羞辱、被背叛这类强事件才动。
- `reasonGainFactor` 改成分段：≥60 → 0.45；30…60 → 1.00→0.45；−30…30 → 1.00；−60…−30 → 1.00→1.60；≤−60 → 1.60。对应「高理智变平、低理智放大甚至突变」。
- 自定义人格新增 `deltaReason`（0.6–1.4，缺省 1），和 12 情绪的 `delta` 一样只影响幅度。

### 反思
- `reflectionSystem` 与第二次请求都删掉「两分钟」的措辞，改成「对方还没有回」「（对方没有再说话。）」，免得模型把这句时间说明写进内心话。

### 验收
- `go vet` 0、`go test .` 6.455s；`TestPreviewBandsCapsRoundPoints` 断言一轮合计 ≤80。
- 实机（假模型）：一次往返只产生一条 `kind=round` 记录，`anger 17.0→24.3`、`reason 11.0→7.0`，`shadow: true`，情绪状态未写。
- 出包：exe 15,235,584 B / 22:04:54。
## §50 情绪提示：三档常驻 + 按变化值提示

用户定的规则（2026-12-03）：

1. 图表里的三个值不变，作为常驻提示：7000–7500「我有点」、7500–8500「我非常」、8500–10000「我极度」。
2. 除上升外还要有下降。
3. 某个情绪在一段时间内增长超过某个数值时，来一句「我现在 XX」，例如「我现在生气了」。
4. 某情绪落在三档任意一处时，该情绪的“按变化值提示”不再提醒。

### 实现

- 分段常量 `emotionBandLowEnter/MidEnter/HighEnter`（7000/7500/8500）与三个退出线（6850/7350/8350，3 点滞回），`bandFor(v, prev)` 负责判断。
- `bandLines` 十二情绪三档文案；`bandAdjectives` 供变化句；`bandFallLine` 给掉档句。
- 变化通道：`emotionState.Deltas` 记每次 `applyLocked` 的实际增量（`eff`，内部单位），`pruneDeltasLocked` 保留 10 分钟；`deltaSumLocked` 求和；阈值 `emotionDeltaRise = 600`（12 显示点）；同情绪 `DeltaAt` 冷却 10 分钟。
- `PromptBlock` 先出分段（每轮），再出变化句（仅 `<7000` 且未进段），跨段补句只认 `prev == 0 && band >= 2`。
- `PromptPreview` 同步成按分段预览，不再改状态。

### 参数选择

| 项 | 值 | 理由 |
| --- | --- | --- |
| 分段线 | 7000 / 7500 / 8500 | 即 +40 / +50 / +70，和用户给的显示区间对齐 |
| 滞回 | 150 内部单位（3 点） | 小于一条弱规则，大于一轮衰减抖动 |
| 变化窗口 | 10 分钟 | 愤怒半衰期 8 分钟，再长会把衰减误当变化 |
| 变化阈值 | 600 内部单位（12 点） | 一句重话约 2200，一句轻话约 300，取中间 |
| 变化冷却 | 10 分钟 | 防止连续追打时每句都报 |
| 常驻条数 | 最多 2 条 | 主情绪 + 次强，再多会淹没人格 |

### 验收

- `go vet` 0、`go test .` 7.064s（新增 `emotion_bands_test.go` 七例）。
- `--print-prompt` 实测 7100 / 7600 / 8800 → 我有点 / 我非常 / 我极度。
- 图表标签改为 7000 我有点 / 7500 我非常 / 8500 我极度。
## 51. 时间感修正与输出节奏

### 40 分钟误报

- 旧实现用 `LastSeenAt`（最后一次真实聊天）算间隔，把「聊天间隔」当成了「离开时长」。
- 实测：22:16 最后一句、23:04 退面板、23:10 再开，只离开 6 分钟却报 54 分钟。
- 现在 `timesense.go` 用 `absenceBase(ts)` = `max(LastSeenAt, LastShutdownAt, HeartbeatAt)`——真正的「上次还在一起」。
- 文案改成「已经 X 没和对方说上话了。」，不再暗示她刚离开多久。
- 新增两例测试：聊过 54 分钟但心跳 6 分钟前 → 不报；干净退出 45 分钟 → 报且只报一次。

### 输出节奏

| 项 | 之前 | 现在 |
| --- | --- | --- |
| 打字提示 | 正在想… | 正在写… |
| 出字 | 整段一次出现（或 600ms 一句） | 每 100ms 一批，最多 3 秒打完，6 字以内直接出 |
| 段间停顿 | `pause = clamp(500+45×字数,700,2400)` | 固定 1.5 秒 |
| 朗读 | 出完再念 | 边播边写：语音一起播就按音频时长摊字（取不到时长退化为 10 字/秒）；不开朗读按打字节奏走 |
| 空段 | 不建气泡 | 先建空气泡再回执，段间有真实停顿 |

- `speak()` 循环前先 `loadVoiceCfg()`，避免读到上一次的开关。
- 分段仍由 `reply.go` 的 `splitReply` 决定（句末 ≥12 字、最多 3 段）。

### 验收

- `go vet` 0、`go test .` 6.352s、`tsc` 0。
- 本机假模型实测：47 字三句 → 三个气泡，间隔约 1.5 秒，逐字出现（23→24→25）。
### 补充：朗读改为边播边写

- 之前是「整段先在气泡里出现，再开始念」，用户指出应该是「出来就念、边出边念」。
- 现在 `speakAndType` 先请求 `/tts`，音频一开始播放就按 `音频时长 / 字数` 摊字；1.2 秒内拿不到音频则退化为 10 字/秒。
- 实测（假模型 47 字三句、本地 Piper）：第一段文字 0→3→8→13→15 字逐步出现，同时生成缓存 `4d8c42a27be4ec44daf6a1f42e8ac89daaa4c397.wav`（127,136 B）；最终三个气泡 16/16/15 字，间隔 1.5 秒。
- 朗读失败仍然只 toast，不阻塞文字（退化为打字机）。
## 52. edge 在线语音接入（2026-12-04）

- 引擎从「不可用」改为可选：`voice.json` 的 `tts.engine=edge`，音色写 edge 的 Neural 名（默认 `zh-CN-XiaoxiaoNeural`）。
- 不改现有播放链路：仍按段调用 `AppService.Speak`，返回 mp3 base64，缓存按 sha1。
- 未做：预取、长文本切分优化、失败自动回退到 system。
## 53. 输出改为「先合成、再一次性显示」（2026-12-04）

- 旧实现 `speakAndType` 有两个显示时钟（音频钟 + 1.2 秒后的兜底钟）：Edge 合成慢时兜底钟先出字，音频一到切回从 0 算，文字看起来「退回去再跟着语音长」。旧代码已删除。
- 新流程：
  - 每段先建气泡，显示「正在输入…」三点占位；`AppService.Speak(text)` 在后台请求。
  - 下一段的合成与当前段并行（`prefetch` Map），第一段之后通常无等待。
  - 合成成功：一次性写入全文 + 160ms 淡入上浮（`.chat-bubble.enter`），同时 `playVoiceBase64` 播放；播放结束再等 `SEG_GAP_MS`（1.5 秒）发下一段。
  - 单段 5 秒超时（`SPEECH_TIMEOUT_MS`）。
  - 失败/超时：整轮 `voiceOff`，本段及后续段走 10 字/秒文字输出，只 toast 一次「朗读失败，本轮改为文字输出」。
  - `AckReplySegment` 从「显示前」挪到「文字出现/音频就绪」之后，后端不会提前以为这段说完了。
- 顺带修一个真 bug：GUI 进程没有控制台，`synthLocalTTS` 不接 `cmd.Stdout` 时子进程继承无效句柄，piper 写日志会以 `0xc0000409` 崩溃。现在显式 `cmd.Stdout = io.Discard`。
- 验收：`go vet` 0、`go test .` 12.079s、`tsc` 0；本机假模型（3 句）+ 本地 Piper 实测：0.3–1.7 秒「正在输入…」→ 第 1 段 30 字一次性出现（带 enter 动画）→ 约 6.3 秒音频播完 + 1.5 秒停顿 → 第 2 段 21 字出现；缓存新增 `8019f185….wav` 278,292 B 与 `3589136c….wav` 191,648 B。
- 已知：Edge 没有预取取消（超时后结果丢弃）；多段时第二段起若合成先完成，不会提前显示，仍等当前音频结束。

## 54. 一个思考者：`小脑`/`调试` 并入 `大脑`，人格预算 3000（2026-12-04）

- 功能名合并：写事件一律 `FuncBrain`（大脑）。`noticeFunction()` 不再按可见性分流；驱动提示、摘要、反思、裁判全部改挂「大脑」。`FuncSmallBrain`/`FuncDebug` 只留给历史数据。
- 念头格式：裁判与反思写成括号里的第一人称句子，例如 `（我被追问自我本质，一时答不上来）`；数字不进正文。新增 `braEvalThought()` 负责剥前缀、去换行、截断与加括号。
- 读数的去处：`braineval.jsonl`（诊断）+ 一条 `visibility=debug` 的压暗日志行；`hubPromptText()` 继续跳过 debug，测试 `TestHubPromptSkipsDebugLines` 守着。
- 前端 `hubLine()` 把旧的 `小脑`/`调试` 显示成 `大脑`，并去掉旧行里的「小脑判断：」前缀；不迁移数据。
- 人格预算 4000 → 3000（总预算仍 6800），文档 `docs/prompt-layers.md` 同步。
- 人格第 1 段不再要求「我会说的话：」三句示例台词——写死的句子会变成人格的一部分；台词应由语气与概率产生，留到「特殊对话」再做。
- 测试：`TestNoticeFunctionKeepsOneThinker`、`TestBrainEvalThoughtIsFirstPerson`、`TestCompilePersonaTwoStageOrder`（改为断言不再出现「我会说的话」）。

## §55 主动说话与沉默

- 旧的 `proactive.go` 只有「驱动强 + 在线 + 八分钟」三条，且只认驱动。重写为三源：情绪跨档、未解决（困惑/羞愧/内疚）、驱动；取最高。
- 门槛：在线 0.55、离开 0.75、忙碌不说；回合结束触发要求 ≥0.75，切回在线十分钟，空闲二十五分钟；全局 8 分钟；打断后 30 分钟；同源冷却沿用驱动自身的冷却。
- 沉默：确定性闸门（输入中、录音、失焦、回复中、朗读中、三次咽回）+ 概率 `0.55 − urge×0.5 + (胆小−1)×0.4`（0.15–0.75）；沉默不退烧，`pending_urge` 每次 +0.03。
- 连发：用户不回应时连开 2–4 条随机上限就停；无日上限；离开时开口会在保姆栏留「对方主动找您」十五分钟。
- 配置 `entity/config/proactive.json`（默认 `enabled=false, dry_run=true`），状态 `entity/state/proactive.json`；干跑只写 `visibility=debug` 的「本来想说点什么」，不调模型、不推送。
- 前端：`TakeProactive` 轮询 5 秒；新增 `SetChatActivity/SetReplying/NoteInterrupted`，输入、录音、失焦、朗读、回复中都会成为硬闸门；主动句子复用同一套 `speak()`（pending 气泡、分段、TTS、打断）。
- 测试：`proactive_test.go` 覆盖默认关闭、硬闸门、门槛、三种触发窗口、概率、来源优先级、状态往返、干跑日志；E2E 用 `devdata5` 把 joy 抬到 9200，实机落到 `[大脑][visibility=debug]（本来想说点什么：share，强度 0.76，原因 disabled）`。
- 文档 `docs/proactive.md`；未做的事：真实开口的端到端（需要真 Key），以及「特殊对话」的台词概率。

## §56 记忆三层（M1 已落地）

- 锁定的六条决策（m17119）：大脑念头保留、压成「我当时想…」；窗口按 16 轮不按条数，功能表定义谁进轮，状态/时间先独立；[我的记忆] 只增不删、不断压缩；摘要用流水行、不再套信息统筹格式；先纯规则；预算先试用。
- 读路径（本次落地）：`memlayers.go` 的 `LiveWindow`（16 轮 / 4500 字 / 轮边界）、`SummaryBlock`（前天→昨天→今天，900 字）、`MineSearch`（本地二字切词，最多 3 条，600 字，只在线索词命中时调用）。
- 提示词：`BuildPromptWithMemoryLayers` 新增 `# 信息统筹日志摘要`、`# 我的记忆` 两层；`信息统筹` 预算 900→2000；旧的「我记得的最近」不再由内核填（`memory` 传空），摘要文件保留为历史。
- 功能表：`聊天/回忆/大脑/小脑/系统` 进轮，`状态/时间/调试` 不进；旧 `小脑/调试` 渲染成 `大脑`（`displayFunction`）。
- 存储：`daily/YYYY.MM.DD.md`、`mine.jsonl`（at/date/fuzzy/importance/text/from/tags）、`migration.json`；原始 `message_hub.jsonl` 不动。
- 迁移：首次启动纯规则导入旧日文件（今天/昨天→daily，更早→mine，跳过状态/调试/时间，最多 6 行 / 300 字），幂等。
- 测试：`memlayers_test.go` 七例（窗口去状态与轮上限、字数上限、摘要顺序、mine 检索与重要度、线索词、迁移幂等、三层进提示词）。
- 未做：M2 压缩管线与 00:00 滚动/补跑/模型压缩；M3 检索打磨与导出。预算 2000/900/600 先按试用值。

## §57 M2：记忆压缩管线

- 新增 `memory_pipeline.go`：`MemoryConfig` / `memoryState` / 10 分钟 Tick / 跨天滚动 / 启动补跑 / 模型压缩 + 规则兜底 / `Stats` / `FoldNow`。
- 接线：`Kernel.StartMemory()`（`main.go` 启动后调用）、`MemoryLayers()`、`FoldMemoryNow()`；`MemoryStats` 返回 `layers`；`DigestMemoryNow` 改为「压一次 + 折旧」。
- 前端：设置页四行统计（在读日志/日志摘要/我的记忆/上次整理），整理按钮文案改「这次没整理：<原因>」。
- 修复：首次 Tick 不能把当天流水折进昨天（`LastRotationDay` 为空时先置今天）；`saveLocked` 实际叫 `save`；测试的 `emitChat` 参数顺序与阈值。
- 验证：`go test -count=1 .` 11.338s、`tsc` 0、CDP 实机四行统计正确。

## §58 记忆 M3：检索排序、导出与回忆写回

- 检索：停用词、时间新鲜度、取用惩罚；`MineSearch` 返回（文本, 命中条目），供调用方记账与写日志。
- 统计：`mine_used.json` 的 `attempts/hits/used`；设置页新增「回忆命中」一行。
- 导出：`ExportMineMarkdown` → `Documents\BetterAIBridge 存档\我的记忆-<时间>.md`。
- 日志：命中旧事时写一条 `[回忆][智能体]`，`memory=skip`、`source=recall`，正文本地化并剥掉旧前缀。
- 验证：`go test -count=1 .` 11.395s 全绿；`tsc` 0；CDP 实机导出与回忆行均通过。

### 59. 回忆闸门（2026-12-04）

- 新增 `recallgate.go`：`PlanRecall` 四态（skip/clarify/direct/maybe）、时间与实体抽取、12 句澄清台词（最近四句冷却）、小脑闸门 `parseRecallGate`、256 条缓存。
- `kernel.go`：Chat 先过闸门；`clarify` 本地回、不调模型；`maybe` 才请小脑；`direct` 走时间窗 + 我的记忆；只有命中才写 `[回忆]`。
- `memlayers.go`：`mine_used.json` 分 `rule/model/clarify` 计数；设置页显示明细。
- 验收：`go test .` 12.209s；实机「回忆」→ 随机澄清句（0.4 秒内出现）、「上周我们去的那家店叫什么」→ 模型判 direct、搜索无命中→不落回忆事件；LLM 配置已还原。

### 60. 历史大块拆分（2026-12-04）

- 新增 `memsplit.go`：规则切分（引号保护、时间前缀、噪声、80 字、12 条上限）、墓碑式替换、启动回填（≤200 块）、折旧后即时拆。
- `memlayers.go`：`MineEntry` 加 `parent/splitter/superseded/supersededBy`；`mineVisible` 同时隐藏墓碑与原文大块；检索同日最多 2 条；导出跳过墓碑并加脚注；统计按可见条数。
- 验收：`go test .` 12.325s（`memsplit_test.go` 五例）；devdata5 实机 4 块 → 23 行、回顾命中派生条目。
- 取舍：不做模型拆分，留 `splitter` 字段；`Used` 计数不迁移。

## 61. 24 条小修复（第一轮）

2026-12-04。安装器中文、BAB主页方块头像/去空白/隐藏滚动条、创建页按钮贴右与第 2/4 步分行、edge 音色语速下拉、全局禁选、大脑事件去括号、服务页横排并去「未接入」、记忆四块并排、聊天宽度与气泡、日志去筛选条与对齐。

打包脚本两处修正：`build-portable.ps1` 不再写死旧目录（按 `BetterAIbridge-GO*` 通配取 GOROOT），新增 `-SkipBuild`；`build-installer.ps1` 优先用 pwsh。原因是 Windows PowerShell 里 wails3 的 Task 环境取不到 go/npm。

## 62. 心智 P0：两交换一轮

2026-12-05。一轮 = 两次「收到 → 智能体回」；第二次回复落盘才调一次评估，半轮 30 分钟等不到就整段丢弃（`braEvalRoundGap`、`roundExchanges`、`armRoundTimerLocked`、`dropHalfRound`）。

- 日志改成档位：`[HH:MM][BAB][大脑][我]：小脑：愤怒 +2、理智 -1（内心话）`；前后绝对值只进 `braineval.jsonl`。`braEvalDebugLine` 换成 `braEvalBandLine`。
- 内心话优先用 JSON 的 `line`（没有才用 `why`），仍以 `visibility=agent` 的「大脑」事件进统筹，智能体可见；档位行是 `visibility=debug`，只给用户看。
- 单写者不变：评估仍是唯一有权改情绪的通道；阴影期只预览，不写 state。
- 测试：`braineval_round_test.go` 三例（两次才结轮、半轮丢弃、档位格式无箭头/无小数）。
- 实机：两次交换只产生一条 `[00:04][BAB][大脑][我]：小脑：愤怒 +2、理智 -1（对方这么说，我心里有点堵。）`；单次交换不结轮、不再新增；`calls` 一次一轮。

## 63. 心智 P1：反思由评估触发

2026-12-05。反思不再自己计时，改由评估结果里的 `reflect` 字段触发：

- 评估 JSON 加 `reflect` 布尔；prompt 明确「只有本轮最后一次是智能体说、且 2 分钟没人回才写 true」。
- `evaluateRound` 拿到 true 才 `go k.reflectOnEval(now)`；候选仍要求最后一条聊天事件来自智能体、其后没有用户发言。
- `reflectOnEval` 三道闸：同一条回复只反思一次（`last_reply_seq`）、两次反思间隔 ≥10 分钟（`reflectCooldown`）、模型思考期间对方回话则放弃。
- 形态是问句：`reflectionSystem` 要求「自己心里的问句、以？结尾、不是向对方提问、不要祈使」；`ensureQuestion` 兜底补「？」。
- 仍只写一条 `[BAB][大脑][我]：…？`（`visibility=agent`、`memory=skip`、`source=reflect`），不进聊天、不问用户、不写记忆。
- `StartReflection` 的 20 秒轮询不再启动（`main.go` 去掉调用），只保留给旧测试。
- 验证：假模型返回 `reflect=true` 与「对方是不是不想理我了」→ 日志 `[00:14][BAB][大脑][我]：对方是不是不想理我了？`；`go test -count=1 .` 8.875s；新增 `reflect_question_test.go`（reflect 解析、ensureQuestion 五种收尾）。

## 64. 心智 P2：自激与暂停

2026-12-05。评估之外多一条「自激」通道：只写一句心里的嘟囔，不写情绪。

- 触发：结轮、评估完成、`reflect=false`、未暂停、距上次自激 ≥90 秒，掷一次 0.5 概率。
- 输入同评估（人格、情绪显示值、最近统筹、上一句内心话）；prompt 要求「陈述或自问、不对对方说话、无数字」。
- 落库：`[BAB][大脑][我]：…`（`visibility=agent`、`memory=skip`、`source=self`），不显示档位。
- 暂停（`mind.go`）：最近三轮 |档位| 合计 ≥12；任一情绪显示点 ≥80；连续两轮都 ≥4 档——满足任一条即暂停，并写一句「心里太满了，先停一停。」
- 恢复：暂停后连续 3 轮「<4 档且峰值 <70 且三轮合计 <6」，才写「好像缓过来一点了。」
- 状态 `entity/state/mind.json`：`paused/low/at/selfAt/selfCount`；`braineval.json` 新增 `recent`（最近 6 轮的 total/peak）。
- 测试：`mind_test.go` 六例（三档合计、连续两轮、峰值、三轮恢复、恢复计数清零、暂停/反思不自激）。
- 实机：连续两轮判 `anger +4` → `mind.json` 变 `paused:true`，日志出现 `[00:23][BAB][大脑][我]：心里太满了，先停一停。`；自激句本轮未掷中（0.5 概率），由单测与闸门覆盖。

## 65. 心智 P3：评估可以真的写情绪了

2026-12-05。P0–P2 只算不写；P3 加了「开写」的开关与写入路径。

- `entity/config/mind.json`：`{"enabled":false,"shadow":true}`，缺失会自动生成。
  - `enabled=false`：照旧跑评估（日志、内心话、反思、自激都不受影响），但不写情绪。
  - `enabled=true, shadow=true`：同样只算不写（保住阴影观察）。
  - `enabled=true, shadow=false`：评估结果写进 `entity/emotion/state.json`。
- 写入走 `EmotionEngine.ApplyBands`：换算与上限和 `PreviewBands` 完全一致（系数封顶 2.5、单情绪一档、合计 ≤80 点、理智 ≤20），乘灵敏度与理智增益、**不乘习惯衰减**，写完立刻落盘。
- `braineval.json` 的顶层 `shadow` 现在跟着配置走，避免旧值误导。
- 配置读取会剥 UTF-8 BOM（PowerShell/记事本常带），坏 JSON 退回默认。
- 测试：`mindconfig_test.go` 五例（默认与往返、坏 JSON、写入与落盘、单轮 80 点上限、`Writing()` 三态）。
- 实机：`{"enabled":true,"shadow":false}` 下假模型判 `anger +4` → `state.json` 的 anger 从 `29.2` 升到 `46.5`（显示点），`braineval.json` 记 `lastShadow:false`；改回默认配置后不再写。

## 66. 人格生成：改用「说话方式 + 四节配额」的 prompt

2026-12-05。用户给了一份一次成功的模拟（猫娘），拍板为最终形态，据此改 prompt。

- 第 1 步（`nannyVoiceSystem`）：生成这个智能体的「说话方式」，不是让它说，是让它解释 TA 怎么说话；40–60 字，只输出 `# 说话方式`。
- 第 2 步（`nannySectionsSystem`）：带着第 1 步原文，以「我」的视角生成 `#我是谁 60-80字`、`#我的性格 90-120字`、`#我和对方的关系 30-50字`、`#我的资料 0-40字（没有不写）`，**字数硬上线 350 字**（不含说话方式）。
- 说话方式阈值从 120 字降到 30 字（40–60 的规格不该再被 120 卡住）。
- 组装仍是「四节在前、说话方式在最后」，总长校验 200–1800 字。
- 单次回退（`nannyPersonaSystem`）暂时还是旧版五节 300–900 字，与新版不一致，待下一步统一。

## 66. 清除「陌生」与两段式生成的定稿（2026-12-05）

- 关系不再有「陌生」这个状态：空关系就是没填。`RelationStranger` 删除，`relationBlock` 在关系为空时只写「对方是{昵称}。」，不写「我把对方当作…」；存档里的未知旧关系读成空，不做迁移。
- 初见层保留三小时，但只谈熟悉度：关系为空写「身份还没定下来」，有身份写「身份是你一开始就认下的（X）」。
- 认识事件改在**第一次打开面板**时写：`我认识了我的{关系}，{称呼}`（关系为空写「我认识了对方，{称呼}」），`visibility=agent`、`memory=write`、`source=meet`，`lifecycle.metAt` 兼作已发标记。
- 人格生成改为两段式、无长驻系统提示词：第 1 段只写「# 说话方式」（40–60 字），第 2 段拿它写四节（60–80 / 90–120 / 30–50 / 0–40），硬上限 350 字；说话方式只用于第二段，**不进入 persona.md**；单次回退也按四节 350 字。
- 材料固定 11 行（名字/自称/种族/身份/性别/我的性格/我的资料/对方叫/对方是我的/我叫对方/我对待除对方外的人）；第 1 段只看到「种族·身份」。
- 测试：`TestCompilePersonaTwoStage`、`TestCompilePersonaEmptyRelationLeavesNoClaim`、`TestCompilePersonaThinVoiceStillWorks`、`TestRelationEmptyMakesNoClaim`、`TestGeneratedPersonaOmitsEmptyRelation`、`TestKernelMeeting*`。


## §67 P1 生成诊断、字段同步与操作栏归位（2026-12-05）

**目标**：生成失败能说清原因、填写不丢、按钮不悬空。

- 错误分层：`personaError{stage,code,message,snippet}`；stage = voice / sections / assemble / draft；code = network / timeout / invalid_key(401,403) / quota(402) / rate(429) / server(5xx) / http_other / empty / short / structure / no_key。`modelError` 只保留状态码与 200 字片段，不再把 2MB body 塞进错误。
- 失败原文：`<数据根>/logs/persona_gen/<timestamp>.json`，保留最近 10 份；只写 stage/code/model/base_host/chars/snippet（≤2000 字），不含 Key 与完整 Base URL；只有失败才写。
- UI：错误框 = 一句结论 + 「查看详情」（`<details>` 展开原始片段，限高 180px，深色适配）。
- 字段同步：`collectAll()` + `bindDraftSync()`；input/select/textarea 变化即写 draft，paint 后重新绑定；testKey/next/back/generate/regenerateStyle/create/跳过 全部先 collectAll，不再依赖步骤收集。
- 操作栏：去掉 `.wizard-card .wizard-actions` 的 sticky 与 `.create-shell .wizard-actions` 的 `margin-top:auto`，改为 16px 跟随内容。
- 测试：`personaerr_test.go` 五例（状态码映射、片段截断、文案带详情、11 种 code 均有可读文案、日志保留 10 份且无 Key）。
- 已知边界：日志按数据根共享、不按智能体分目录；「查看详情」直接展示模型原文（用户已确认要给自己看）。

## §68 P2 人称清洗与「重生成一次」（2026-12-05）

现象：人格里混用「你/您」；`tplAddress` 写成「我称呼对方「您」」像转述；`assemblePersona` 只认「我和对方的关系」，写成「我和您的关系」会整节丢失；生成器没有代词校验。

规则（三层）：
- 内容层（人格、记忆、事件、内心话）：只用「我」「对方」，禁 你/您/用户/她/他。
- 台词层（说出口的话）：用 你/您/称呼，禁「对方」。
- 指令层：你=智能体，对方=用户。

实现：
- `nanny.go` 生成规则加标题固定、只用「我/对方」、称呼只放引号、「对方没有第二个人」。
- `compileSections(cfg, materials, voice, hint)`：hint 只用于重生成。
- `CompilePersona`：首版 `personaIssues` 非空 → 只重跑第 2 段一次（带提示）；第二版仍不合格就接受，不阻塞创建。
- `assemblePersona` 把「我和您/你/TA 的关系」归一成「我和对方的关系」。
- `personapronoun.go`：引号豁免（「」“”‘’""）、`personaIssues`、`personaRetryHint`。
- `prompt.go`：`tplAddress` 改「说出口的时候，我叫对方「{{address}}」。」；`rulesBlock` 加「说出口用 你/称呼，『对方』只出现在心里」。
- `personaerr.go`：日志文件名加序号（`personaLogSeq`），修同秒同名只留 9 份的测试。
