# 控制面板前端结构（frontend/src）

一份"找代码"用的地图：改了哪个页面、加页签、动立绘，先看这里。

## 入口与模式

- `frontend/index.html` + `src/main.ts`：单入口，按 URL 决定模式。
- 模式：`selector`（BAB主页）、`agent`（控制面板）、`create`（新建）、`detail`（详情）、
  `downloads`（下载）、`nanny`（保姆栏）。
- `initialPage` 白名单在 `src/selector/context.ts`（`main.ts` 启动分发用）：`chat/services/mods/settings/live2d/appearance/logs`；
  `?page=` 不合法时落回聊天。

## 面板：一个壳 + 七个页

`src/panel/` 下按"壳 → 路由 → 页"分层，`main.ts` 只调 `mountAgentPanel()`。

| 文件 | 职责 |
|---|---|
| `shell.ts` | 建侧栏/标题栏/主体，产出 `PanelCtx`（body、slug、name 等） |
| `router.ts` | `PAGES`（页签顺序，Alt+1..7 绑定）、`PAGE_LEAVE`（离页收摊）、异常兜底 |
| `types.ts` | `PageKey`、`AgentView`、`RuntimeInfo` 等共享类型 |
| `core.ts` | `esc` / `toast` / `errText` / `fmtBytes` / `pageErrorCard` |
| `chat.ts` | 兼容入口（3 行再导出）；实现见 `chat/` 下七个小概念 |
| `chat/page.ts` | 聊天页组装：骨架 DOM + 五处接线；window 监听挂 AbortController，切页由 `disposeChatPage` 统一解绑 |
| `chat/conversation.ts` | 消息流与回合状态机：一次 SendChat 的段落地、发声、打断、历史加载 |
| `chat/voice.ts` | 语音进出：朗读开关、合成取音、录音 → 转写、按住说话键 |
| `chat/nanny.ts` / `chat/presence.ts` | 保姆栏（空栏即正常）/ 在线·忙碌 |
| `chat/composer.ts` / `chat/proactive.ts` | 输入区（Enter / 打字中 / 工具键）/ 主动开口轮询（15s 进队列，回合结束后落下，不朗读） |
| `services.ts` | 服务：内核端口/状态、各服务开关 |
| `mods.ts` | 兼容入口（1 行再导出）；实现见 `mods/` |
| `mods/page.ts` | PBAB 页：只管装卸与绑定（安装 .pbab、绑定/解绑、卸载、刷新、列表） |
| `mods/sheet.ts` | 明细弹窗基座：遮罩、淡入淡出、点遮罩关闭（安装弹窗用） |
| `mods/install.ts` | 安装检查（先扫依赖与冲突，后装） |
| `module/page.ts` | 模组页（动态页）：信息区 + 启动/停止 + 配置区 + 日志区 + 功能区占位 |
| `module/settings.ts` | 模组配置：`settings.schema.json` → 表单 → 保存进该模组 `config.json` |
| `module/log.ts` | 模组日志区：只读 stdout/stderr（刷新/清空/打开目录） |
| `settings.ts` | 设置页外壳（1 行再导出）；实现见下两行 |
| `settings/page.ts` | 组装：页头动作 + 八个区 + 接线 |
| `settings/*.ts` | 分概念：`profile`（头像/资料）、`model`（LLM）、`voice`+`voice-edge`+`voice-tools`（语音）、`memory`（记忆）、`bridge`（桥权限）、`emotion`（情绪底色）、`detail`+`detail-debug`（查看详情与情绪调试）、`context`（SettingsCtx） |
| `appearance.ts` | 外观：主题、字体、背景图册 |
| `logs.ts` | 日志：面板日志 + 信息统筹事件 |
| `panel/live2d/page.ts` | 立绘页编排：挂舞台、动作轮询、导入/替换/移除、标定接线入口 |
| `panel/live2d/storage.ts` | 标定持久化（localStorage 键、按模型哈希存表） |
| `panel/live2d/calib.ts` | 自动探测的入口与编排（预提取草稿 → 深提取进度 → 结果页） |
| `panel/live2d/calib-saved.ts` | 已存标定的回显（清除 / 改一行 / 重新标定）；入口＝立绘页「查看标定」 |
| `panel/live2d/calib-result.ts` | 深提取结果页（判定、标定表、待确认行、复制） |
| `panel/live2d/calib-ai.ts` | AI 补全（保姆）：生成探测包 → 看图 → 合并回表 |
| `panel/live2d/calib-table.ts` | 标定表 HTML 片段（已存与结果共用） |
| `panel/live2d/calib-context.ts` | 标定弹窗的共享上下文类型 |
| `panel/live2d/wiring.ts` | 手动接线弹窗（线 → 参数映射表） |
| `panel/live2d/mount/background.ts` | 背景侧栏（图/视频、显隐、不透明度、适配） |
| `panel/live2d/mount/tether.ts` | 提线侧栏（24 行滑条 + 参数调试抽屉 + 双向同步） |
| `panel/live2d/mount/view.ts` | 显示侧栏（大小/左右/上下/表情强度/动作幅度） |
| `panel/shared/action-scheduler.ts` | 立绘页动作队列（顺序执行、可打断） |

注意：`panel/live2d/` 是**页面侧**（弹窗与侧栏），`src/live2d/` 是**舞台侧**（概念模块）。两者同名只是历史，改页面 UI 看前者，改渲染/几何看后者。

## BAB主页：BAB四页（src/selector/）

BAB主页不是面板的一部分：它是独立窗口，模式 `selector/create/detail/downloads` 由 `src/main.ts` 分发。

| 文件 | 职责 |
|---|---|
| `selector/context.ts` | URL query 解析（`mode`/`slug`/`name`/`page`）与共享常量（`RACES`） |
| `selector/home/cards.ts` | 卡片网格（1.4s 轮询刷新）、打开/右键菜单（详情/存档/删除）、卸载整个 BAB |
| `selector/create/create.ts` | 创建表单：第 1 步大脑、第 2 步人设、第 3 步外观、第 4 步语音；身份字段随种族变化 |
| `selector/home/detail.ts` | 只读详情窗（状态/性格/关系/创建日期/数据目录） |
| `selector/archive/archive.ts` | 存档导出（问是否带 Key）/导入/打包进度轮询 |

`src/main.ts` 只保留 `boot()` 分发、保姆栏、下载器、面板窗口四件事（189 行）。

## 舞台：一个装配 + 概念模块（src/live2d/）

`live2d-stage.ts` 只装配与对外 `Live2DStageHandle`；概念都在 `live2d/` 下，一个文件一个概念：

| 文件 | 概念 |
|---|---|
| `live2d/stage/types.ts` | 舞台契约（动作、视图、句柄接口） |
| `live2d/stage/boot.ts` | 渲染器启动、嘴型参数探测、按需预取 |
| `live2d/stage/session.ts` | 会话：模型加载、参数表、语义 id |
| `live2d/stage/expression.ts` | 表达式层：语义表情 id、标准参数、权重缓动 |
| `live2d/stage/motion.ts` / `voice.ts` / `micro.ts` | 动作播放 / 语音电平 / 微动（眨眼、漂移） |
| `live2d/stage/space.ts` | 舞台空间：缩放、摆位、头部活动区、尺寸变化 |
| `live2d/stage/tether.ts` | 提线运行时外壳：24 行几何、校准、调试叠层 |
| `live2d/stage/probe.ts` | 探测渲染侧：定帧、写值快照、取像素 |
| `live2d/stage/frame.ts` | 帧管线：每帧调用顺序与探测期整帧让出 |
| `live2d/stage/shell.ts` | 宿主壳：生命周期、暂停、ResizeObserver |

## 接线（tether/wiring/）

一个文件一个概念：清单、提示词、拍图、合并。UI 只经 `calib-ai.ts` 用到后三者。

| 文件 | 概念 |
|---|---|
| `tether/wiring/manifest.ts` | 探测包清单：参数表 + 每行候选/量程/低高点 + 模型短哈希 |
| `tether/wiring/prompt.ts` | `prompt.md` 全文（设计文档 §5.5 原文，唯一真相） |
| `tether/wiring/capture.ts` | 拍图：逐行低/高点两帧 → 差分峰值裁剪 → 左右拼图 |
| `tether/wiring/merge.ts` | 分析落库：抠 JSON、校验、按置信度/实测优先后并回表 |

## 约定

- **页面模块只暴露 `render(ctx)`**；需要"离页清理"的，在 `router.ts` 的 `PAGE_LEAVE` 登记。
- **单页异常不白屏**：`router.ts` 把同步抛出和异步 reject 都兜到 `core.pageErrorCard`，带重试按钮。
- **不再直读闭包**：立绘侧栏三块通过 `getStage()` / `isCurrent(token)` 注入舞台与页龄，
  新加侧栏模块照此办理。
- **旧的立绘动作/表情/概率性 UI 已下线**，实现备份在 `docs/legacy/live2d-offline-ui-2026-12-10.ts`（不参与构建）。
- **旧的像素能力自检已废弃**：`capability.ts`（12 条 L0–L11 的能力表）归档在 `docs/legacy/capability-2026-12-11.ts`；现行探测在 `tether/probe.ts` + `live2d/stage/probe.ts`。

## 构建与测试

```powershell
cd BetterAIBridge
.\tools\build.ps1                 # typecheck → vite → syso → go build → vet，产物 bin\betteraibridge.exe
.\tools\build.ps1 -SkipFrontend   # 只重编 Go
cd frontend; npm test             # vitest（coordinate / probe / wiring / panel-router）
```

版本号唯一来源是仓库根的 `VERSION`，由 `tools/build.ps1` 注入 `-X main.appVersion`，
安装包由 `packaging\build-installer.ps1` 读同值生成。
