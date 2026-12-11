# Live2D 舞台拆分实施计划（live2d-stage.ts 1177 → 组装器）

> 依据 `文档\开发约定.md`：修旧就地、新建文件、新文件 ≤300 行、段头分区、闸门 `tools\check-size.ps1` 收紧。
> 目标文件 `frontend/src/live2d-stage.ts`（1177 行），是当前唯一"没有按页拆过"的引擎文件。

**Goal:** 把 `live2d-stage.ts` 拆成 `live2d/stage/*` 七个叶子模块 + 一个组装器，单个文件 ≤300 行，行为零变化。

**Architecture:** 先拆纯叶子（boot / params / voice / layout / probe），再拆有状态层（expressions / micro / motion），组装器只保留"建 ctx → 调工厂 → 组装 handle"。
每个模块都是工厂函数，依赖显式传参，不读外部闭包；组装器负责所有跨模块的胶水。

**Tech Stack:** TypeScript 5、PIXI 8、untitled-pixi-live2d-engine、Vite；验证 = `tsc --noEmit` + `tools\build.ps1` + 真机冒烟。

---

## 现状（基线）

| 区块 | 行 | 内容 |
|---|---|---|
| 类型与常量 | 23-166 | `Live2DStageStatus/StageAction/ExpressionSpec/ViewSettings/Live2DStageHandle` 等 |
| 预检与预取 | 163-194 | 常量、`waitForCore`、`isLive2DSupported`、`prefetchLive2D` |
| 启动 | 195-241 | 动态 import PIXI/engine、注册插件、canvas、`app.init`、加载模型 |
| 引擎矫正 | 243-361 | 禁 idle 动作组、禁呼吸、嘴型连线 `MouthWiring` |
| 参数管线 | 316-429 | `idHandleName`、`paramIds`、`paramMask`、`verifiedParamIndex`、action 计数、语音 `readVoiceLevel` |
| 表情层 | 431-531 | `exprState`、`loadExpressionOps`、`beforeModelUpdate` 缓动、嘴型 tick |
| 视图/微动 | 533-586 | `view`、`micro` 状态、`writeIdx`、`headRegion` |
| 提线/调试 | 587-618 | `CoordRuntime`、`regionSpec`、`mountDebugOverlay`、`setRawParam` |
| 探测 | 619-766 | `probeDefaults/Handler/Reset/ParamInfo/ParamIds/Shot`、`capabilities` |
| 布局 | 767-827 | `baseWidth/baseX/baseY/tetherOffset*`、`fit/placeModel/applySize`、ResizeObserver |
| handle | 828-1160 | 20 多个方法的对象字面量 |
| 收尾 | 1161-1177 | WebGL lost 处理、return handle |

**拆分后目标分布**（都 ≤300）：

```
frontend/src/live2d/stage/
├─ boot.ts         ~110   预检、预取、建 PIXI app/canvas、加载模型、常量
├─ engine.ts       ~90    禁 idle/呼吸、嘴型连线、internal 类型
├─ params.ts       ~70    idHandleName、paramIds、paramMask、verifiedParamIndex
├─ voice.ts        ~90    analyser、readVoiceLevel、嘴型缓动 tick
├─ expressions.ts  ~130   表情表、加载、beforeModelUpdate 缓动
├─ micro.ts        ~90    眨眼/视线/漂移状态机、writeIdx
├─ layout.ts       ~90    fit/placeModel/applySize、base 与 tether 偏移
├─ probe.ts        ~170   probeHandler/Reset/ParamInfo/ParamIds/Shot、capabilities
└─ (组装器) live2d-stage.ts  ~330  ctx + handle 组装 + 类型再导出
```

> 组装器 330 行仍高于 300：第二批把 `handle` 的动作/表情/视图方法拆到 `stage/handle/*.ts` 再压到 ≤300（Task 8，可选）。

---

## 通用约定（每个任务都适用）

- 只移动代码 + 补导出/导入，**不改逻辑**；移动后逐段 `diff` 确认函数体字节级一致（注释缩进除外）。
- 新文件头部写 docblock（职责/边界/依赖/被调用方），段头 `// ── 区块 ──`。
- 每个任务结束都要：`npm run typecheck` → `tools\build.ps1` → 真机冒烟 → 收紧 `tools\check-size.ps1` 的 `$caps`（把旧文件和新增文件都写进去）→ 提交。
- 冒烟脚本：`_run-data` 的 `smoke3.mjs`（CDP 打开立绘页截图），失败即回滚该任务。

---

### Task 1: boot.ts（预检 / 预取 / 建 app / 加载模型）

**Files:**
- Create: `frontend/src/live2d/stage/boot.ts`
- Modify: `frontend/src/live2d-stage.ts`（删 163-241 的对应实现，改为调用 `createStageBoot()`）
- Modify: `frontend/src/live2d-stage.ts` 末尾 `export {isLive2DSupported, prefetchLive2D}` 保持对外签名
- Modify: `tools/check-size.ps1`（caps）

**Step 1: 记录基线**

Run: `powershell -c "(Get-Content 'frontend\src\live2d-stage.ts' | Measure-Object -Line).Lines"` → 记下 1177。

**Step 2: 建模块**

`boot.ts` 导出：

```ts
export const FIT_RATIO = 0.94;
export const MAX_DPR = 2;
export function isLive2DSupported(): boolean;
export const prefetchLive2D: () => void;
export interface StageBoot { app: PIXI.Application; canvas: HTMLCanvasElement; model: Live2DModel; engine: typeof import("untitled-pixi-live2d-engine/cubism"); }
export async function createStageBoot(options: Live2DStageOptions): Promise<StageBoot>;
```

`createStageBoot` 内部按原顺序：`onStatus("loading")` → `isLive2DSupported` 抛错 → `waitForCore` → 动态 import → `pluginRegistered` 注册 → `configureCubismSDK` → canvas/app.init → `Live2DModel.from` → `anchor` + `addChild`。

**Step 3: 改组装器**

`mountLive2DStage` 开头替换为：

```ts
const boot = await createStageBoot(options);
const { app, canvas, model, engine } = boot;
```

删掉原 196-241 的实现与 `pluginRegistered`、`waitForCore`、`CORE_TIMEOUT_MS`、`MEMORY_MB`。

**Step 4: 验证**

Run: `cd frontend && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`
Run: `powershell -File ..\tools\build.ps1`
冒烟：启动 exe → 库蓉 → 立绘页出现模型，无控制台报错。

**Step 5: 收紧闸门并提交**

`$caps['live2d-stage.ts'] = <新行数>`；`$caps['live2d/stage/boot.ts'] = <行数>`。

```bash
git add -A && git commit -m "refactor(live2d): 抽出 stage/boot（预检/预取/建 app/加载模型）"
```

---

### Task 2: engine.ts + params.ts（引擎矫正与参数管线）

**Files:**
- Create: `frontend/src/live2d/stage/engine.ts`
- Create: `frontend/src/live2d/stage/params.ts`
- Modify: `frontend/src/live2d-stage.ts`（删 243-391）

**Step 1: engine.ts**

```ts
export interface EngineInternal { /* 原 298-314 的 internal 类型，原样搬 */ }
export function tuneEngine(model: Live2DModel): { internal: EngineInternal; allowAutoMotion: boolean };
export function createMouthWiring(internal: EngineInternal): MouthWiring | null;
```

`tuneEngine` 依次执行原三段：禁 idle 动作组（243-274）、禁呼吸（276-288）、取 `internal`；返回值替代原来的 `internal` 变量与 `allowAutoMotion`。

**Step 2: params.ts**

```ts
export const PARAM_IDS = { angleX: "ParamAngleX", ... } as const;
export function idHandleName(h: unknown): string;
export function createParamAccess(internal: EngineInternal): {
  mask: Set<number>;
  verifiedParamIndex(id: string): number;
  writeIdx(idx: number, value: number): void;
  setRawParam(name: string, value: number): void;
};
```

`writeIdx`/`setRawParam` 从 560-568、609-615 搬入，闭包只依赖 `internal` 与 `mask`。

**Step 3: 接线**：组装器里 `const {internal} = tuneEngine(model); const mouth = createMouthWiring(internal); const {mask: paramMask, verifiedParamIndex, writeIdx, setRawParam} = createParamAccess(internal);`

**Step 4: 验证**（同 Task 1 Step 4）+ 冒烟看立绘页与「参数调试」抽屉都正常。

**Step 5: 提交**

```bash
git commit -m "refactor(live2d): 抽出 stage/engine 与 stage/params（引擎矫正、参数写入门禁）"
```

---

### Task 3: voice.ts + expressions.ts（语音嘴型与表情层）

**Files:**
- Create: `frontend/src/live2d/stage/voice.ts`
- Create: `frontend/src/live2d/stage/expressions.ts`
- Modify: `frontend/src/live2d-stage.ts`（删 392-531）

**Step 1: voice.ts**

```ts
export interface VoiceReader { read(): number; debug(): { rms: number; db: number; target: number; level: number }; }
export function createVoiceReader(): VoiceReader;                     // 原 readVoiceLevel + lastDebug
export function attachMouthTicker(internal: EngineInternal, mouth: MouthWiring, voice: VoiceReader): void;  // 原 520-531
export function bindAnalyser(node: AnalyserNode | null): void;        // 原 handle 里的语音绑定
```

**Step 2: expressions.ts**

```ts
export interface ExpressionLayer {
  attach(): void;                       // 原 480-518 的 beforeModelUpdate
  setWeight(id: string, weight: number, ms: number): void;
  current(): string;
  list(): ExpressionInfo[];
  apply(spec: ExpressionSpec): void;    // 原 handle.setExpression
}
export function createExpressionLayer(opts: {
  internal: EngineInternal; specs: ExpressionSpec[]; modelURL: string;
  paramAccess: ReturnType<typeof createParamAccess>;
}): ExpressionLayer;
```

**Step 3: 验证**：tsc/build/冒烟；另测「表情」是否仍能切换（详情页选表情或 `debugTetherState` 看权重变化）。

**Step 4: 提交** `refactor(live2d): 抽出 stage/voice 与 stage/expressions`

---

### Task 4: layout.ts（尺寸/摆放/ResizeObserver）

**Files:**
- Create: `frontend/src/live2d/stage/layout.ts`
- Modify: `frontend/src/live2d-stage.ts`（删 767-827；`headRegion` 迁到 layout）

**Step 1: 模块**

```ts
export interface Layout {
  base(): { x: number; y: number };
  setTetherOffset(x: number, y: number): void;
  fit(): void; placeModel(): void; applySize(): void;
  headRegion(): { x: number; y: number; w: number; h: number };
  attach(host: HTMLElement): void;   // ResizeObserver + window resize
  dispose(): void;
}
export function createLayout(args: { app: PIXI.Application; canvas: HTMLCanvasElement; model: Live2DModel; view: () => ViewSettings; fitRatio?: number }): Layout;
```

**Step 2: 验证**：拖动窗口大小、改「大小/左右/上下」滑杆，模型跟随不漂；「提线框架」红框与模型同步。

**Step 3: 提交** `refactor(live2d): 抽出 stage/layout（尺寸适配与舞台摆放）`

---

### Task 5: probe.ts（探测与能力）

**Files:**
- Create: `frontend/src/live2d/stage/probe.ts`
- Modify: `frontend/src/live2d-stage.ts`（删 619-766）

**Step 1: 模块**

```ts
export interface ProbeKit {
  handler(): void; reset(): void;
  paramInfo(id: string): ParamInfo | null;
  paramIds(): string[];
  shot(writes: Record<string, number>): Shot;
  capabilities(): CapabilityView;
}
export function createProbe(args: {
  internal: EngineInternal; model: Live2DModel;
  paramAccess: ReturnType<typeof createParamAccess>;
  mouth: MouthWiring | null; layout: Layout; view: () => ViewSettings;
}): ProbeKit;
```

注意：`probeShot` 依赖 `PROBE_CLOCK`、`probeDefaults`、`ticker 停摆`（`app.ticker.stop/start` 由组装器传入 `pauseTicker/resumeTicker` 回调，别在模块里摸 `app`）。

**Step 2: 验证**：立绘页「自动探测」能跑完并出结果页；`debugTetherState()` 返回结构不变。

**Step 3: 提交** `refactor(live2d): 抽出 stage/probe（参数探测与能力表）`

---

### Task 6: micro.ts + motion.ts（微动与动作队列）

**Files:**
- Create: `frontend/src/live2d/stage/micro.ts`
- Create: `frontend/src/live2d/stage/motion.ts`
- Modify: `frontend/src/live2d-stage.ts`（删 533-586 与 handle 里的动作方法）

**Step 1: motion.ts**：`playAction/stopAction` 队列、`actionSeq/actionPlaying`、`motionBusy`。

```ts
export interface MotionQueue { play(action: StageAction): Promise<boolean>; stop(): void; busy(): boolean; playing(): number; }
export function createMotionQueue(model: Live2DModel): MotionQueue;
```

**Step 2: micro.ts**：`createMicro({internal, paramAccess, view, motionBusy})` → `{ tick(dt), state(), setEnabled(bool) }`。

**Step 3: 验证**：立绘页点「动作」能播，播完回归；静止时无异常抖动（AUTO_BLINK 仍为 false）。

**Step 4: 提交** `refactor(live2d): 抽出 stage/motion 与 stage/micro`

---

### Task 7: 组装器收口

**Files:**
- Modify: `frontend/src/live2d-stage.ts`（只剩类型、ctx 组装、handle、WebGL lost）

**Step 1: 目标结构**

```ts
// ── 类型（从 types 再导出，保持外部 import 不变） ──
// ── 组装：boot → engine → params → voice/expr → layout → probe → motion/micro ──
// ── handle：每个方法一行委托 ──
// ── WebGL lost → onStatus("error") ──
```

**Step 2: 验证**：`tsc` 0、build 0、冒烟全页走一遍（聊天/服务/模组/设置/立绘/外观/日志 + 参数调试 + 自动探测 + 手动接线）。

**Step 3: 收紧闸门**：`$caps['live2d-stage.ts']` 设为实际行数（目标 ≤400），并确认所有新文件 ≤300、`check-size` 全绿。

**Step 4: 提交** `refactor(live2d): 组装器收口，舞台拆分为 8 个 stage 模块`

---

### Task 8（可选）: handle 再拆

若组装器仍 >300：把 handle 拆 `stage/handle/{motion,expression,view,tether,probe}.ts`，每个返回方法对象，组装器 `Object.assign`。此任务独立提交，可延后。

---

## 风险与回滚

| 风险 | 处置 |
|---|---|
| 移动后闭包变量名不一致导致 `undefined` | 每任务只搬一个区块，tsc 立即可见；冒烟必须真机 |
| `beforeModelUpdate` 多注册一次（表情/嘴型） | 每个任务后检查注册次数（`internal.on` 计数日志），确认仍各 1 次 |
| `app.ticker` 停摆与探测互相干扰 | probe 模块只收 `pauseTicker/resumeTicker` 回调 |
| 单任务过大 | 8 个任务各自可回滚；任一冒烟失败 `git revert` 该提交 |

**验收：** `live2d-stage.ts` 减到 ≤400 行（Task 8 后 ≤300）、`check-size` 全绿、立绘页全功能手测通过、`文档\开发约定.md` §3 的待拆清单删掉 live2d-stage 一行。
