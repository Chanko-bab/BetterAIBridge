# live2d-stage 拆分实施计划（概念优先版）

> 本文件取代同日早些时候的"≤300 行硬切"版本（旧版在 git 5814334 可查）。
> 拆分边界与理由见 `docs/plans/2026-12-11-live2d-concept-map.md`，本文件只写执行步骤。

**目标：** 把 `frontend/src/live2d-stage.ts`（1177 行）按概念拆成 `frontend/src/live2d/` 下 12 个文件 + 1 个转出口，行为零变化，旧 import 路径继续可用。

**架构：** 契约先行；地基（boot→session）→ 表现（motion/expression/voice/micro）→ 空间与提线（space⇄tether，space 先建）→ 探测（probe）→ 每帧（frame）→ 外壳（stage）→ index。叶子模块只依赖 `types` 与构造参数，兄弟协作全部在 `stage.ts` 用回调连接。

**技术栈：** TypeScript（strict）、Vite、Vitest、Go+Wails3、PowerShell 5.1。

**验收基线：** `tsc` 0 错、`vitest` 31 项全绿、`build.ps1` 0（exe ≈17.4 MB）、实机BAB主页/面板/立绘页正常。

**每任务通用收尾：** `npx tsc --noEmit -p tsconfig.json` → `powershell -File tools\check-size.ps1 -Warn` → 单独提交（`refactor(live2d): …`）。

---

## 前置任务 0：口径同步（1 次提交，不动业务代码）

**文件：**
- 改：`文档\开发约定.md` §3
- 改：`BetterAIBridge\tools\check-size.ps1`

- [ ] **步骤 1：改 §3 判据**

  把"新文件 ≤300、冻结上限只减不增"整段替换为：概念是第一判据（docblock 首行一句话说清）；软阈值 200（超了先问是否两个概念，不是则写一句为什么）；硬阈值 400（超了必须拆或台账记例外）；`main.ts` 与拆分中的 `live2d-stage.ts` 保留例外；附概念分析文件路径。

- [ ] **步骤 2：改闸门口径**

  `check-size.ps1`：`$warnAt = 200`，`$failAt = 400`，超 400 才 `exit 1`；同时打印每个文件 docblock 的首行注释（无 docblock 打印 `(no docblock)`），让概念与行数并列显示；保留 `-Warn`。注意 .ps1 必须 UTF-8 **带 BOM** 写回。

- [ ] **步骤 3：验证**

  `powershell -File tools\check-size.ps1` 应报 4 个超过 200 的文件（main.ts、live2d-stage.ts、panel/settings/page.ts、tether/probe.ts 等），0 个超过 400，退出码 0。

- [ ] **步骤 4：提交**

  `git add -A; git commit -m "chore(conventions): 文件大小改为概念优先（200 警告 / 400 失败）"`

---

## 任务 1：契约与地基（types → boot → session）

**文件：**
- 新建：`frontend/src/live2d/stage/types.ts`（契约 ~150）
- 新建：`frontend/src/live2d/stage/boot.ts`（启动 ~110）
- 新建：`frontend/src/live2d/stage/session.ts`（会话 ~165）
- 改：`frontend/src/live2d-stage.ts`（删去对应段）

- [ ] **步骤 1：types.ts**

  搬 `StageAction`、`ExpressionSpec`、`ViewSettings`、`Live2DStageHandle`、`StageMountOptions` 及公共小类型（`DofKey`、`HeadRegion` 等）。对外类型全部 `export`。

- [ ] **步骤 2：boot.ts**

  导出 `bootStage(options)`，返回 `{app, model, canvas, supported, disposeApp}`：WebGL2 预检、`ensureRuntime`、两个动态 import、`MAX_DPR` 常量、Stage 构造、`loadModel`。错误路径统一 `throw new Error("…")`（与现状文案一致）。

- [ ] **步骤 3：session.ts**

  导出 `openSession(model, app)`：`(model as any).internalModel` 取法、杀 idle 组、`autoBreath=false`、参数访问器（`paramIndex/read/write/has`、掩码、写入门禁、`paramMeta`）、嘴型接线（`ensureMouthWiring`）与 `mouthWiring` 读取。**不建自己的每帧循环**。

- [ ] **步骤 4：让原文件改用新模块**

  `mountLive2DStage` 开头改为调用三者；其余未拆部分仍留原地。确认无重复声明。

- [ ] **步骤 5：验证**

  `npx tsc --noEmit -p tsconfig.json` 0 错；`npx vitest run` 31 项全绿；`check-size -Warn` 正常；实机冒烟：启动 → BAB主页 → 面板 → 立绘页能出现模型。

- [ ] **步骤 6：提交**

  `refactor(live2d): 抽出 types/boot/session（契约与地基）`

---

## 任务 2：表现三件（motion → voice → micro）

**文件：**
- 新建：`frontend/src/live2d/stage/motion.ts`（~100）
- 新建：`frontend/src/live2d/mouth/voice.ts`（~85）
- 新建：`frontend/src/live2d/stage/micro.ts`（~95）
- 改：`frontend/src/live2d-stage.ts`

- [ ] **步骤 1：motion.ts** — `createMotion({model, actionPlayingRef})`：`actionSeq/actionPlaying`、`model.motionManager` 忙判定、`play`/`stop`（含 `startRandomMotion` 失败吞错、`stopAllMotions` 重置参数）。
- [ ] **步骤 2：voice.ts** — `createVoice(session)`：analyser 状态、`readVoiceLevel()`、`tickMouth(dt)`（大小写两种口型 id、只写未占用的参数）。
- [ ] **步骤 3：micro.ts** — `createMicro({model, clock})`：眨眼/视线/漂移字段，`tick(dt, now)` 返回是否改变了参数；保留 `AUTO_BLINK=false` 时只跑漂移的行为。
- [ ] **步骤 4：接线** — 原文件里的这三个概念块替换为实例调用；`beforeModelUpdate` 中的微动与嘴型调用点暂不动（留到任务 6 交给 frame）。
- [ ] **步骤 5：验证** — tsc / vitest / check-size / 冒烟（立绘页动一下、说一句话看口型）。
- [ ] **步骤 6：提交** — `refactor(live2d): 抽出 motion/voice/micro（表现层）`

---

## 任务 3：表情（expression）

**文件：**
- 新建：`frontend/src/live2d/stage/expression.ts`（~130）
- 改：`frontend/src/live2d-stage.ts`

- [ ] **步骤 1：搬层** — `ExpressionLayer`：注册表、`exp3` 异步加载、`target/from/start/dur` 状态、`tick(dt)` 混合写参、`setExpression/expressions/debugExpr`。
- [ ] **步骤 2：接线** — 原段删除，改为 `const expressions = createExpression(session)`；`beforeModelUpdate` 里表达式 tick 保持调用（位置不变，任务 6 再收）。
- [ ] **步骤 3：验证** — tsc/vitest/check-size；实机在设置→详细设置里看情绪表情是否随数值变化。
- [ ] **步骤 4：提交** — `refactor(live2d): 抽出 expression`

---

## 任务 4：空间与提线（space → tether）

**文件：**
- 新建：`frontend/src/live2d/stage/space.ts`（~155）
- 新建：`frontend/src/live2d/stage/tether.ts`（~130）
- 改：`frontend/src/live2d-stage.ts`

- [ ] **步骤 1：space.ts** — `createSpace({app, model, canvas, options, onLayout})`：`baseX/baseY/scale/fit/placeModel/applySize/headRegion`、`attach/detach/resize`、`ResizeObserver`、`applyView`、`metrics`。`onLayout` 由 stage 接 tether 的 `refresh()`。
- [ ] **步骤 2：tether.ts** — `createTether({model, session, space, app})`：`CoordRuntime`、`runtime`、`overlay`（`mountDebugOverlay/setDebugVisible`）、`regionSpec`、`dofListener`、`setTetherDof/onTetherDof/debugTetherState/setCalib`。
- [ ] **步骤 3：接线** — 删除原段；`placeModel` 与 `applySize` 改为调用 space，`overlay.refresh` 通过 `onLayout` 回调。注意"先 space 后 tether"的初始化顺序。
- [ ] **步骤 4：验证** — tsc/vitest/check-size；实机立绘页：换背景、缩放/左右/上下滑块生效、参数调试抽屉可开、全部归正可用、手动接线弹窗能载入表格。
- [ ] **步骤 5：提交** — `refactor(live2d): 抽出 space/tether（空间与提线）`

---

## 任务 5：探测（probe）

**文件：**
- 新建：`frontend/src/live2d/stage/probe.ts`（~190，单概念，允许较长）
- 改：`frontend/src/live2d-stage.ts`

- [ ] **步骤 1：搬层** — `createProbe({app, model, session, space, pauseTicker, resumeTicker})`：`probeDefaults`、`snapshotShot`、`paramInfo`、`paramIds`、`capabilities`、`writes`、`reset`。probe 不直接触碰 `app.ticker`，用注入的 pause/resume。
- [ ] **步骤 2：接线** — 原段删除；handle 的 `probe` 对象改为委托。
- [ ] **步骤 3：验证** — tsc/vitest/check-size；实机：立绘页"自动探测"能跑完并写入接线（若耗时过长，至少确认弹窗/进度不报错），`probe.paramIds()` 返回非空。
- [ ] **步骤 4：提交** — `refactor(live2d): 抽出 probe（定帧快照与事实枚举）`

---

## 任务 6：每帧装配（frame）

**文件：**
- 新建：`frontend/src/live2d/stage/frame.ts`（~60）
- 改：`frontend/src/live2d-stage.ts`

- [ ] **步骤 1：搬层** — `createFrame({micro, voice, expression, space, tether, session})`，实现唯一的 `beforeModelUpdate`：清掩码 → `micro.tick` → `voice.tickMouth` → `expression.tick` → `runtime.tick(now)` → `placeModel()` → 清掩码。
- [ ] **步骤 2：接线** — 原 `beforeModelUpdate` 整段删除，改为 `model.on("beforeModelUpdate", frame.tick)`；`probe` 的 pause/resume 仍在这里暴露给 stage。
- [ ] **步骤 3：验证** — tsc/vitest/check-size；实机观察：模型待机有微动/呼吸、说话有口型、表情能变、参数调试里的几何框随缩放移动。
- [ ] **步骤 4：提交** — `refactor(live2d): 抽出 frame（每帧装配次序）`

---

## 任务 7：外壳收口（stage → index → 删原文件）

**文件：**
- 新建：`frontend/src/live2d/stage.ts`（~150）
- 新建：`frontend/src/live2d/index.ts`（~15）
- 改：`frontend/src/live2d-stage.ts` → 改为 3 行 re-export
- 改：`文档\开发约定.md`（§3 待拆清单里删掉 live2d-stage.ts）

- [ ] **步骤 1：stage.ts** — 组装顺序：boot → session → motion → expression → voice → micro → space → tether → probe → frame；`buildHandle()` 暴露 30 个方法（纯委托）；`attach/detach`、`webglcontextlost/restored`、`dispose`。
- [ ] **步骤 2：index.ts** — 导出 `mountLive2DStage`、`isLive2DSupported`、`prefetchLive2D` 与公共类型。
- [ ] **步骤 3：旧路径收口** — `live2d-stage.ts` 改成 `export * from "./live2d/index";`（3 行，保留 docblock 一句话）。确认全仓库 import 不改也能编译。
- [ ] **步骤 4：全量验证** — `npx tsc`、`npx vitest run`、`powershell -File tools\check-size.ps1`（应全部 ≤400，且无 `(no docblock)`）、`powershell -File tools\build.ps1`（0 错，exe 大小与 17.4 MB 同量级）。
- [ ] **步骤 5：实机全流程冒烟** — BAB主页 → 库蓉 → 聊天发一句 → 立绘页（模型、换背景、参数调试、手动接线、自动探测、全部归正）→ 设置详细设置 → 日志页。逐条截图确认。
- [ ] **步骤 6：收尾文档** — `docs/plans/2026-12-11-live2d-concept-map.md` 末尾追加"落地结果"小节（实际行数表）；`docs/panel-frontend.md` 的模块清单补一行 `live2d/` 十二文件。
- [ ] **步骤 7：提交** — `refactor(live2d): 完成按概念拆分，stage 收口`

---

## 风险与回滚

- 每个任务一次提交，任一任务失败 `git reset --hard HEAD` 即可退回上一可运行点。
- 最常见失败是"闭包引用漏改"：tsc 会直接报未定义标识符，按报错逐个改；不要用 `any` 掩盖。
- 若某任务后实机立绘页空白，先查 `beforeModelUpdate` 是否被注册两次（旧段未删净）。

## 任务 6：帧与外壳（任务 0-6 收口）

| 新文件 | 职责 |
|---|---|
| `live2d/stage/frame.ts` | 每帧调用顺序（表情 → 嘴型 → 整帧），探测期整帧让出；不持数据 |
| `live2d/stage/shell.ts` | 宿主壳：attach/detach、暂停翻转、ResizeObserver、disposed |

**接口**：`createFrame({onUpdate, probing, tickExpression, tickVoice, tickMicro, clearMask, tickTether, placeModel}) → {stop}`；`createShell({canvas, onResize, onPause, onDetach}) → {attach, detach, resize, setPaused, paused, isDisposed, host, dispose}`。

**验收**：`live2d-stage.ts` 不再持有 `paused/disposed/host/observer/resizeNow`，也不再直接注册任何 `beforeModelUpdate`；帧顺序只有 frame.ts 一处。tsc 0、vitest 31/31、check-size 0、build 0；实机：模型加载、微动眨眼、参数调试叠层、聊天↔立绘切换重挂、窗口 1700×980 重排。

**实测行数**：`live2d-stage.ts` 412 → 387（frame 70、shell 84）。目标 200 未达成：剩下的是 handle 表面（约 150 行公开 API）与装配本身；再压只能把 handle 搬走，属于为行数而搬，不做。