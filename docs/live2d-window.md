# 独立透明立绘窗口（O-09）实现说明

立绘页右栏底部 `[替换][移除][打开文件夹]` 下方新增「窗口设置」：打开/关闭独立小窗、调小窗尺寸（预设/自定义）、重置位置。独立窗无边框、整窗透明，默认不画任何背景；只有外观页选中了背景图时才画同一张图与同一浓淡。

## 文件地图

| 位置 | 作用 |
| --- | --- |
| `live2d_window.go` / `live2d_window_test.go` | 窗口大小/位置状态、尺寸夹制、屏幕工作区夹制、默认位；纯函数单测 |
| `main.go`（`runAgent`） | 建独立窗（无边框/透明/禁拖边缩放）、单实例、关闭钩子、`live2d:window` 事件、位置/尺寸持久化、镜像兜底所需浏览器参数 |
| `appservice.go` | `OpenLive2DWindow` / `CloseLive2DWindow` / `Live2DWindowState` / `SetLive2DWindowSize` / `SaveLive2DWindowRect` / `ResetLive2DWindowPosition` |
| `frontend/src/live2d/mirror/mirror-window.ts` | 独立窗页面（`?mode=live2d-mirror&slug=…`）：背景、收帧、Alt 拖动、×/Esc 关闭 |
| `frontend/src/live2d/mirror/mirror-render.ts` | 独立窗渲染端：载同一模型，只把参数帧写回并排布；没有运行时 |
| `frontend/src/live2d/mirror/mirror-protocol.ts` | `bab.live2d.mirror` 频道、帧/hello 协议校验、背景取源规则 |
| `frontend/src/live2d/stage/params-snapshot.ts` | 全参数按下标读/写（`get/setParameterValueByIndex`，缺省回退 byId） |
| `frontend/src/live2d/mirror/window-drag.ts` | Alt+左键判定、屏幕坐标位移、工作区夹制纯函数 |
| `frontend/src/panel/live2d/mirror-publisher.ts` | 主窗口侧发布端：挂舞台最终帧 sink，经 BroadcastChannel 广播；hello 补发最新帧 |
| `frontend/src/panel/live2d/mount/mirror-window.ts` | 主页面「窗口设置」UI 与 Go 状态同步 |
| `frontend/src/live2d-stage.ts`、`live2d/stage/types.ts` | 新增 `setDisplayFrameSink` / `currentView` / `pumpMirrorWhileStalled`；帧末采最终参数 |
| `frontend/src/panel/live2d/page.ts` | 独立窗状态、发布端/兜底定时器的启停、离开页面仍保持唯一运行时 |
| `frontend/index.html`、`frontend/public/style.css` | JS 启动前按 `mode=live2d-mirror` 给 `<html>` 加 `live2d-mirror-doc`，立即关掉 `body::before/::after` 默认背景（防开窗闪一下 bab-bg）；窗口设置、透明独立窗与拖动/关闭样式 |
| `frontend/test/live2d-mirror.test.ts` | 拖动/夹制、协议、背景、布局、参数快照、发布端（Node BroadcastChannel）、源码契约（14 项） |

## 唯一权威运行时：主页面算，独立窗只画

- **唯一运行时**是主立绘页里原有的 `Live2DStageHandle`（含 `BodyRuntime`、`CoordRuntime`、动态层、表情/提线/嘴型、`ActionScheduler`、情绪喂入与 `BodyBridge`）。独立窗**不创建** `BodyRuntime`/`CoordRuntime`/`DynamicsLayer`/`ActionScheduler`/`BodyBridge`，也不轮询 `EmotionState`、`TakePendingActions`，不持随机源、不跑自动机。源码契约测试锁定这一点。
- 主舞台在每帧 `internal.update` 返回后（即动作、表情、提线、嘴型、物理都算完）读取 `coreModel` 全部参数（约 30fps 节流），作为「最终显示帧」。只在独立窗打开时挂 sink；关闭后摘掉 sink，平时零开销。
- 传输用同源页面的 `BroadcastChannel("bab.live2d.mirror")`：帧含 `{slug, seq, params[], view}`。独立窗 `mirror-hello` 时发布端补发最新帧。Go 不参与逐帧转发，只负责开/关、窗口状态与持久化。
- 独立窗 `mirror-render.ts`：`bootRenderer` 载同一模型 → `openSession`（沿用引擎矫正：禁 idle 动作组/呼吸/累加式嘴型）→ 每帧在 `beforeModelUpdate`（物理之后、`coreModel.update` 之前）用 `setParameterValueByIndex` 把主窗口参数原样写回。独立窗自己的 ticker 只渲染，不推进任何剧情/情绪/随机。
- 首帧到达前画布 `opacity: 0`，整窗透明；收到首帧后才显形，不会闪一帧默认姿态。参数数量不符或别的 slug 的帧整帧忽略。
- 布局：按独立窗宽高做 `contain * 0.94` 适配（底边对齐、水平居中），再叠主页面「大小/左右/上下」的倍率与像素偏移（`view` 随帧同步）；这样不同窗口比例都不会裁掉模型。主页面自身仍是按宽固定拟合。
- 背景：只认 `Appearance()` 的 `hasImage`；有图用 `http://127.0.0.1:<kernelPort>/background?v=<version>` 与 `opacity`（深色主题同主窗口规则 ×0.35），无图时隐藏背景层、不画默认 `bab-bg`。外观变化由独立窗每 1.5s（及获得焦点时）拉取 `Appearance()`+`RuntimeInfo()` 跟随。开窗瞬间由 `index.html` 的早期脚本 + CSS 关掉默认背景，避免 JS 启动前闪默认 bab-bg。
- **未镜像**：部件透明度/绘制顺序等非参数表现（引擎表情/动作若只改 part 不会同步；参数类表情影响会同步）、主页面红框/接线遮罩/调试叠层/右栏所有控制面板、主页面滚动位置。独立窗不重做三档/归正/语音控制，这些只在主页面操作；语音嘴型与音量、动作、表情、待机、物理的**参数结果**随最终帧同步。

## 生命周期（谁停、谁关、谁保持）

| 场景 | 行为 |
| --- | --- |
| 主窗口在立绘页、独立窗开 | 正常：主舞台运行 → 发布端广播 → 独立窗渲染；页面「窗口设置」可开关/调尺寸/重置位置 |
| 主窗口**离开立绘页**、独立窗仍开 | `parkLive2D` 只撤页面级 UI（窗口设置监听/接线遮罩等），**不** `detach` 舞台、**不**停动作轮询/情绪喂入/发布端；唯一运行时继续在后台推进（canvas 随旧 DOM 脱离文档，Pixi ticker 仍跑）。回到立绘页时 `attachLive2D` 重新挂回新舞台，不新建运行时 |
| 离开立绘页时独立窗已关 | 原行为：停轮询、重置调度器、`detach` 舞台 |
| 关闭独立窗（主页面按钮 / 右上角 × / Esc / Alt+F4） | Go 保存窗口位置、清引用、广播 `live2d:window{open:false}`；**不退出**主程序/控制面板/立绘页。主页面摘 sink、停兜底定时器；若主页面已离开且此时才关独立窗，则这时才停轮询/`detach`。独立窗关闭后再打开从保存的大小/位置恢复 |
| 独立窗开着时主页面移除/替换模型、加载失败或进入空态 | 自动 `CloseLive2DWindow()`，避免挂着旧/坏模型；导入/替换成功会先关小窗再重载页面 |
| 主窗口隐藏到托盘 / 最小化 / 被完全遮挡 | 独立窗**保持打开**。Chromium 会停 rAF：`AdditionalBrowserArgs` 关闭后台定时器/遮挡节流；主页面约 33ms 的镜像定时器发现真实帧 >80ms 没来，就用**同一个** `internal.update` 手动推进一帧（物理/动作/嘴型/镜像快照走完全相同的帧管线），情绪喂入在独立窗开着时也不再因 `hidden` 停掉。真实 ticker 正常时该兜底是空操作，不会一帧推进两次。**真机 WebView2 的隐藏窗口行为未验证**：即使被系统限流，独立窗也只会停在最后一帧，恢复主窗口后继续，不会崩溃/丢状态 |
| 退出主程序（托盘退出 / 「退出控制面板」） | 原有 `app.Quit()` 统一收窗：独立窗随主程序一起关闭；`quitting` 为真时关闭钩子不广播、不再读窗口尺寸；BAB主页进程逻辑不变 |
| 主页面 F5 / 整页重载、独立窗仍开 | 独立窗保留并停在最后一帧；进入立绘页重新建运行时后，发布端 attach、hello 补发最新帧，独立窗继续（模型的最终姿态/情绪以新运行时为准，不保证跨重载无缝） |
| 多个独立窗 | 不允许：`live2dWin` 单实例；再次打开只会 `Show().Focus()` 现有窗口 |

## 窗口、拖动与持久化

- 创建：`Frameless: true`、`DisableResize: true`（只通过「窗口设置」调尺寸）、`BackgroundTypeTransparent` + 全透明 `BackgroundColour`；单实例、无原生拖拽区域（否则普通左键也会拖窗）。
- 拖动纯逻辑在 `window-drag.ts`：**只有 `Alt + 鼠标左键`** 才起拖（普通左键/中/右/滚轮都不移动窗口，留给模型交互）；用 `PointerEvent.screenX/screenY` 求位移（窗口跟着移动时 `clientX` 会失真）；每次移动都夹进「重叠最多的工作区」，拖到屏幕外或窗口比屏幕大时也至少保证可抓回；松手调用 `SaveLive2DWindowRect`，Go 再用自己的屏幕列表夹一次并落盘，并 `SetPosition` 纠正。
- 尺寸/位置按智能体存 `entity/config/live2d_window.json`（`{width,height,x,y}`），与主面板 `window.json`、模型 `view.json` 分开，互不覆盖。
- 默认 360×520；允许 220–900 × 280–1400；默认位置为主屏工作区右下角留 24px；`x=y=0` 视为没记过位置 → 用默认位。读不到/坏 JSON → 默认尺寸；记住的位置若已出屏（拔副屏/改分辨率）→ 打开时夹回可见工作区。移动/尺寸事件 600ms 防抖补存，关闭时再存一次。移动/调整后广播 `live2d:window`，主页面窗口设置据此更新。
- 尺寸语义：只是独立窗的像素尺寸，不是模型「大小/左右/上下」；模型缩放仍由主页面三行滑杆控制，并作为倍率/偏移叠加到独立窗布局。

## 验证

- 单元测试：`frontend/test/live2d-mirror.test.ts`（14 项：Alt+左键门槛、屏幕坐标位移、单/多屏夹制、过大窗口、协议校验、背景来源与深色压暗、镜像 contain 布局、全参数读写、发布端 BroadcastChannel + hello、唯一运行时源码契约、窗口选项/关闭不退出/持久化/入口位置/三档提线未动）。
- Go：`go test -run 'TestLive2DWindow' .`（7 项：默认值、roundtrip+夹制、坏 JSON/缺字段、工作区夹制、默认位与出屏恢复、多屏、状态 map）。全量 `go test .` 仍为既有 28 项环境类失败（门模组/函数权限/安装/更新/指标等），与本项无关。
- 浏览器闭环（mock-Wails + mock-boot/session 假渲染，不依赖真模型/WebGL，Playwright/Chromium）：
  - 独立窗页面：14/14 —— 无外观图时整窗透明且 `body::before/::after` 关掉、首帧前画布透明、收帧原样写参数（`beforeModelUpdate`）、布局 scale/位置、坏帧/异 slug 忽略、有外观图显示同源 `/background` 与浓淡/深色压暗、普通左键不动窗、Alt+左键按 screen 位移、拖出屏夹回 (0,0)、松手保存、×/Esc 各调一次 `Window.Close`、无页面错误。
  - 主页面：17/17 —— 三按钮不变且窗口设置紧跟其下、三档/提线入口仍在、打开→Go 广播→设置展开/挂 sink、参数帧经 BroadcastChannel 到达接收端并带 view、预设/自定义/夹制/重置位置、主页面关闭只调 Close 且未 dispose 舞台、独立窗自身关闭同步主页面、park 时独立窗仍开则保持舞台与广播并在关窗后才 detach、回页面恢复状态并重新挂舞台/重新挂 sink、兜底定时器随开关启停。
  - 旧 O-05 回归：13/13（立绘背景同源、旧字段忽略、显示三行、保存字段等）。
- 前端：`tsc --noEmit` 0；全量 `vitest run` 81 文件 / 603 项全过（含其他同事新增）；`vite build` 0；`go vet .` 0；`go vet ./...` 0；`tools/build.ps1` 成功（`bin/betteraibridge.exe` 13:00:11 构建）。
- **真机未验**：Wails 真窗口（无边框/透明/托盘/任务栏/DPI 多屏坐标）、真实 WebView2 里 `BroadcastChannel` 跨窗、`SetPosition/Position/Size`、隐藏/最小化时 rAF 停摆与兜底推进、Alt+拖动实际手感/指针捕获；本环境无法启动真实 GUI。验证均基于 mock-Wails + 假渲染/假舞台；真实模型下「参数快照镜像」的还原度（动作/表情/物理/嘴型/部件）也需真机目视确认。

## 已知取舍

1. 镜像的是**最终参数帧**，不是整帧画面：不保证部件透明度/绘制顺序、模型之外的自定义绘制与主窗口逐像素一致；以参数驱动的动作/表情/嘴型/待机/物理/表情层结果一致。
2. 独立窗布局用 contain 适配（主页面是按宽拟合），所以同一 `view` 下模型在独立窗里可能显得更小/更完整；缩放/左右/上下倍率与偏移同样生效。
3. 隐藏到托盘/最小化时的保活依赖「浏览器不节流 + 定时器兜底 + 同一 `internal.update`」；属 best-effort、真机未验证。若 WebView2 仍冻结主窗口 JS，则独立窗停在最后一帧，恢复主窗口后继续；没有在独立窗另起运行时来绕过。
4. 主页面整页重载时独立窗保留但停最后一帧，直到再次进入立绘页重建运行时并恢复广播；不会伪造第二运行时。
