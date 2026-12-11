# 控制面板前端结构（frontend/src）

一份"找代码"用的地图：改了哪个页面、加页签、动立绘，先看这里。

## 入口与模式

- `frontend/index.html` + `src/main.ts`：单入口，按 URL 决定模式。
- 模式：`selector`（选择器）、`agent`（控制面板）、`create`（新建）、`detail`（详情）、
  `downloads`（下载）、`nanny`（保姆栏）。
- `initialPage` 白名单在 `src/main.ts`：`chat/services/mods/settings/live2d/appearance/logs`；
  `?page=` 不合法时落回聊天。

## 面板：一个壳 + 七个页

`src/panel/` 下按"壳 → 路由 → 页"分层，`main.ts` 只调 `mountAgentPanel()`。

| 文件 | 职责 |
|---|---|
| `shell.ts` | 建侧栏/标题栏/主体，产出 `PanelCtx`（body、slug、name 等） |
| `router.ts` | `PAGES`（页签顺序，Alt+1..7 绑定）、`PAGE_LEAVE`（离页收摊）、异常兜底 |
| `types.ts` | `PageKey`、`AgentView`、`RuntimeInfo` 等共享类型 |
| `core.ts` | `esc` / `toast` / `errText` / `fmtBytes` / `pageErrorCard` |
| `chat.ts` | 聊天：历史、发送、朗读、保姆栏、主动消息轮询 |
| `services.ts` | 服务：内核端口/状态、各服务开关 |
| `mods.ts` | 模组：安装 .pbab、绑定/解绑、依赖检查、日志 |
| `settings.ts` | 设置：资料、模型配置、详细设置弹窗、情绪调试 |
| `appearance.ts` | 外观：主题、字体、背景图册 |
| `logs.ts` | 日志：面板日志 + 信息统筹事件 |
| `live2d.ts` | 立绘页编排：挂舞台、动作轮询、导入/替换/移除、标定接线入口 |
| `live2d/storage.ts` | 标定持久化（localStorage 键、按模型哈希存表） |
| `live2d/calib.ts` | 自动探测弹窗（预提取 + 深度提取 + AI 建议） |
| `live2d/wiring.ts` | 手动接线弹窗（线 → 参数映射表） |
| `live2d/expression.ts` | 表达式层：语义表情 id、标准参数、权重缓动 |
| `live2d/motion.ts` / `voice.ts` / `micro.ts` | 动作播放 / 语音电平 / 微动（眨眼、漂移） |
| `live2d/space.ts` | 舞台空间：缩放、摆位、头部活动区、尺寸变化 |
| `live2d/tether.ts` | 提线运行时外壳：24 行几何、校准、调试叠层 |
| `live2d/probe.ts` | 探测渲染侧：定帧、写值快照、取像素 |
| `live2d/frame.ts` | 帧管线：每帧调用顺序与探测期整帧让出 |
| `live2d/shell.ts` | 宿主壳：生命周期、暂停、ResizeObserver |
| `live2d/mount/background.ts` | 背景侧栏（图/视频、显隐、不透明度、适配） |
| `live2d/mount/tether.ts` | 提线侧栏（24 行滑条 + 参数调试抽屉 + 双向同步） |
| `live2d/mount/view.ts` | 显示侧栏（大小/左右/上下/表情强度/动作幅度） |
| `live2d-stage.ts` | 立绘舞台：装配各概念 + 对外 handle（不再承载领域逻辑） |
| `live2d/types.ts` / `boot.ts` / `session.ts` | 舞台契约 / 渲染器与嘴型探测 / 会话与模型参数 |

## 约定

- **页面模块只暴露 `render(ctx)`**；需要"离页清理"的，在 `router.ts` 的 `PAGE_LEAVE` 登记。
- **单页异常不白屏**：`router.ts` 把同步抛出和异步 reject 都兜到 `core.pageErrorCard`，带重试按钮。
- **不再直读闭包**：立绘侧栏三块通过 `getStage()` / `isCurrent(token)` 注入舞台与页龄，
  新加侧栏模块照此办理。
- **旧的立绘动作/表情/概率性 UI 已下线**，实现备份在 `docs/legacy/live2d-offline-ui-2026-12-10.ts`（不参与构建）。

## 构建与测试

```powershell
cd BetterAIBridge
.\tools\build.ps1                 # typecheck → vite → syso → go build → vet，产物 bin\betteraibridge.exe
.\tools\build.ps1 -SkipFrontend   # 只重编 Go
cd frontend; npm test             # vitest（coordinate / probe / wiring / panel-router）
```

版本号唯一来源是仓库根的 `VERSION`，由 `tools/build.ps1` 注入 `-X main.appVersion`，
安装包由 `packaging\build-installer.ps1` 读同值生成。
