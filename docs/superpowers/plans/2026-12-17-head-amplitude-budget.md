# 头线最大幅度预算（Head Amplitude Budget）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按当前动态形 stay 路径的头线峰峰值 `R` 给自动头线建立幅度预算：情绪主值从 7000 起，头线摆动按 `30% → 40% → 60% → 80%` 的曲线收敛；基座偏置、动态形头线路径、MotionChain 头线项一起纳入同一预算，同时保留显式姿态、手动直调等人工权限。

**Architecture:** 新增纯模块 `head-budget.ts` 计算 `p(primaryValue)`、动态形头线峰峰值和围绕当前姿势力中心的允许带；`BodyRuntime` 在应用动态形前就把头线的基座/路径缩放切到 `p × profileGain`，并把允许带交给 `CoordRuntime`；`DynamicsLayer` 只负责两件通用能力：按 `motionHeadGain` 缩放 MotionChain 的头线项，以及把 `HeadLine.x/y` 的最终值约束在允许带内。预算不改变情绪神自动切换阈值（仍是 5500），不改 Go/bridge/快照，不改动态形数据。

**Tech Stack:** TypeScript 5、Vite、Vitest；主程序构建 `tools\build.ps1`，实机用 `bin\betteraibridge.exe` + CDP 验证。

**Spec:** 2026-12-17 讨论确认的口径（用户 m13925 的阈值说明、m14255 的“按当前动态形的头线最大摆幅”、m14402 的判断与 m14403 的“规划方案”）；关联设计 `docs/plans/2026-12-15-神动态化设计.md`。

## 已确认口径

1. **只作用于头线**：`HeadLine.x`、`HeadLine.y`。捕线、眼线、身体线、面部/口型线不套这个预算。
2. **7000/7500/8500 只改头线幅度曲线**：情绪神自动选择阈值继续由 `EmotionSelector` 的 `MIN_PRIMARY = 5500` 决定；不要把 7000 改成新的选神阈值。
3. **基准 `R`**：当前动态形 `stay.path` 中头线该轴的峰峰值，包含 `motion.pathScale` 和当前 profile 的 `profileGain`；不含 `enter/exit`、不含基座静态偏置、不含 MotionChain。X/Y 分轴。
4. **幅度曲线 `p(primaryValue)`**（`primaryValue` 是 `BehaviorProfile.primaryValue`，原始值域 `0..10000`）：
   - `0..5000`：保底 `0.12`
   - `5000 → 7000`：线性 `0.12 → 0.30`
   - `7000 → 7500`：`0.30 → 0.40`
   - `7500 → 8500`：`0.40 → 0.60`
   - `8500 → 10000`：`0.60 → 0.80`
   - `>=10000`：封顶 `0.80`
   - 关键点：`p(7000)=0.30`、`p(7500)=0.40`、`p(8500)=0.60`、`p(10000)=0.80`。
5. **预算定义（避免把基座静态偏置算成“摆动”而把头钉死）**：
   - `R_axis = rawSpan_axis × pathScale_axis × profileGain(profile)`，`rawSpan_axis` 是 stay 路径头线曲线峰峰值。
   - 令 `p = p(primaryValue)`、`rawBase_axis = 基座神 target 的 HeadLine.axis`（归一化值）、`rawMid_axis = (path min + path max)/2`。
   - 基座静态偏置和动态形头线中点一起按 `p × profileGain` 缩放后作为中心：
     `center_axis = p × profileGain × (rawBase_axis + rawMid_axis × pathScale_axis)`。
   - 允许带：
     `half_axis = p × R_axis / 2`，
     `band_axis = [center_axis - half_axis, center_axis + half_axis]`。
   - 这样自动头线相对中心的摆动峰峰值上限就是 `p × R_axis`；基座静态偏置本身也缩到 `p` 倍，保留“最远不再太远”，但不让静态偏置吃掉预算导致头线完全不动。
6. **缩放替代关系**：预算生效时，头线的基座目标和动态形头线路径用 `headScale = p × profileGain`，**替代**原来的 `ampGain × profileGain`；非头线仍用原来的 `scaleNow()`。MotionChain 只把写 `HeadLine.x/y` 的贡献再乘 `p`，不改变其他链输出和 `motion.chainGain`。
7. **豁免**：
   - 当前有显式 posture 下位神在生效（`activeCases` 中存在 `dimension === "posture"`）：不启用 head budget，恢复旧缩放/无允许带。默认态只有默认 expression，不应触发此豁免。
   - 动作形、无形、`dynamicForms:false`、没有 `BehaviorProfile`：不启用预算。
   - 手动参数调试/直写走 `DirectOutputLayer`，在动态层之后覆盖，天然不受 head band 限制。
8. **调试字段**：只在 `BodyRuntime.debugState()` 增加 `headBudget`，不改 `BodySnapshot`、Go bridge、动作/情绪 UI。

## Global Constraints

- 不改 `EmotionSelector.MIN_PRIMARY`、自动选神、情绪显示映射（另项工作）。
- 不改 `tether/dynamics.json` 的 MotionChain 参数、12 个动态形的关键帧/时长/`motion` 数据。
- 不把 `headBudget` 塞进 `BodySnapshot`，不修改 Go 结构；CDP 验收直接读 `debugState()` 与 `tether` 状态。
- 预算默认关闭语义：`DynamicsInput.motionHeadGain` 缺省 1、`headBand` 缺省不裁剪；调用方未传时所有旧测试/旧行为保持。
- 所有归一化值按 DOF 的 `[-1,1]` 空间处理；`band` 计算不改变 DOF 自身量程。
- 新数学逻辑全部放进 `head-budget.ts`；`runtime.ts` 只做接线，不继续堆公式。
- TDD：每个 Task 先写失败测试，看到红灯后再实现；每步跑目标测试、相关旧测试和 `npm exec tsc --noEmit`。

## Review Focus

- **不会钉死头线**：基座偏置（如自信 y=.18）大于 `R/2` 是常态，允许带必须以“基座 + 路径中点”为中心；若实现成 `[-pR/2, +pR/2]` 绝对带，所有头线会被压成常量，验收必须拦截这种回归。
- **不是改选神**：在 5600（>5500 且 <7000）情绪神已切换但 `headBudget.factor` 只略高于 0.12；到 7000 才到 0.30，这两个阈值必须分别验证。
- **显式姿态优先级**：选入 posture 下位神后，headBudget 必须立刻为 null，且下一次 `apply()` 不再传 band；取消后恢复。
- **无 behavior 兼容**：直接调用旧 API 或测试中未 `setEmotions` 时，完全走旧缩放；已有 `body.test.ts`、`behavior.test.ts`、`form-three-phase.test.ts` 的行为不能靠改断言“修掉”。
- **真实轨道边界**：约束要覆盖 `target + applied → rateLimit → spring` 的最终 `values`，不只 clamp 逻辑目标；否则弹簧过冲会突破预算。
- **手动直调**：`DirectOutputLayer` 在动态层之后应用；验收中要验证手动直调 HeadLine 可以超出允许带。

---

### Task 1: 头线预算纯函数与单元测试

**Files:**
- Create: `frontend/src/live2d/body/head-budget.ts`
- Modify: `frontend/src/live2d/body/index.ts`
- Test: `frontend/test/head-budget.test.ts`

**Interfaces:**
```ts
export const HEAD_FACTOR_FLOOR = 0.12;
export const HEAD_FACTOR_CEILING = 0.80;

export interface HeadBudget {
  /** 当前情绪主值的 p 值（0.12..0.80）。 */
  factor: number;
  /** 当前动态形 stay 头线 R（峰峰值），已含 pathScale 与 profileGain，不含 p。 */
  span: { x: number; y: number };
  /** 预算中心（基座偏置 + 动态形中点，已乘 p × profileGain）。 */
  center: { x: number; y: number };
  /** 相对中心的半宽（p × R / 2）。 */
  half: { x: number; y: number };
  /** HeadLine.x/y 允许带（归一化空间）。 */
  band: {
    x: { min: number; max: number };
    y: { min: number; max: number };
  };
}

export interface HeadBudgetInput {
  form: FormSpec | null | undefined;
  behavior: BehaviorProfile | null;
  profile: ProfileName;
  explicitPosture: boolean;
  /** 基座神的原始归一化头线目标，不包含动态形路径。 */
  baseHead: { x: number; y: number };
}

export function isHeadLineKey(key: string): boolean;
export function headAmplitudeFactor(primaryValue: number): number;
export function dynamicFormHeadSpan(
  form: FormSpec | null | undefined,
  profile: ProfileName,
): { x: number; y: number };
export function computeHeadBudget(input: HeadBudgetInput): HeadBudget | null;
```

**Implementation rules:**
- 锚点数组：`[[0,0.12],[5000,0.12],[7000,0.30],[7500,0.40],[8500,0.60],[10000,0.80]]`，非有限 `primaryValue` 按 0 处理；段内线性插值，结果 clamp 到 `0.12..0.80`。
- `dynamicFormHeadSpan`：
  - 仅接受 `isDynamicForm(form)`，否则返回 `{x:0,y:0}`。
  - 用 `stayDurationMs(form)` 取 stay 周期；只取 `[0,duration]` 内（含端点 0 和 duration）的头线曲线值，`sampleCurve`/关键帧求 min/max，`rawSpan = max - min`。
  - 每轴乘 `motionPathScale(form.motion, "HeadLine.x" | "HeadLine.y")` 和 `profileGain(profile)`。
- `computeHeadBudget` 的返回条件：`form` 非空、`isDynamicForm(form)`、`behavior ≠ null`、`explicitPosture === false`；否则 `null`。
- 对每轴：
  - `rawSpan`、`rawMid=(max+min)/2` 取自 stay 路径；路径/曲线缺失时两者按 0。
  - `pathScale = motionPathScale(form.motion, key)`；`gain = profileGain(profile)`；`p = factor`。
  - `center = p × gain × (baseHead[axis] + rawMid × pathScale)`。
  - `half = p × (rawSpan × pathScale × gain) / 2`。
  - `band = { min: center - half, max: center + half }`。
  - `span = rawSpan × pathScale × gain`。
- `head-budget.ts` 可以 import `sampleCurve`/`stayDurationMs`/`motionPathScale`/`isDynamicForm`/`profileGain`；不要让 `behavior.ts` 反向 import 它。

- [ ] **Step 1: 写失败测试**（`frontend/test/head-budget.test.ts`）
  - `headAmplitudeFactor` 逐点断言：`0`、`5000` 为 `.12`；`5600` 为 `.174`；`6000` 为 `.21`；`7000` 为 `.30`；`7500` 为 `.40`；`8500` 为 `.60`；`10000` 为 `.80`；`12000` 仍为 `.80`；`NaN`/`-1` 为 `.12`。
  - 自定义动态形（`kind:"dynamic"`）`HeadLine.x` 曲线 `0 → .2 → 0`、`HeadLine.y` 曲线 `0 → .1 → 0`、stay 1000ms、`motion.pathScale.head=.5`；再加很大的 `enter.path`/`exit.path` 头线值。断言 `dynamicFormHeadSpan(form,"anime")` 只算 stay，x=`0.2*.5*1.15`、y=`0.1*.5*1.15`；`realistic` 按 `.75` 缩小。
  - 同形、`baseHead={x:.1,y:-.2}`、behavior `primaryValue=7000`、`profile:"anime"`、`explicitPosture:false`：断言 `factor=.30`、`span.x=.115`、`half.x=.01725`、`center.x=.3*1.15*(.1+.1*.5)`、`center.y=.3*1.15*(-.2+.05*.5)`，并断言 `band.max-band.min≈factor*span`（每轴）。
  - 隔离条件：`explicitPosture:true`、`behavior:null`、非 dynamic form、`form:null` 均返回 `null`；动态形无 `HeadLine.x` 曲线时 `span.x=0`、`band.x.min===band.x.max`。
  - `isHeadLineKey` 只对 `HeadLine.x`/`HeadLine.y` 返回 true。

- [ ] **Step 2: 运行测试确认红灯**
  - `cd frontend; npm run test -- --run test/head-budget.test.ts`
  - 预期：因模块不存在/实现缺失而失败。

- [ ] **Step 3: 实现 `head-budget.ts` 并导出**
  - 在 `frontend/src/live2d/body/index.ts` 导出 `HeadBudget`、`headAmplitudeFactor`、`dynamicFormHeadSpan`、`computeHeadBudget`、`isHeadLineKey` 与两个常量。

- [ ] **Step 4: 运行目标测试与类型检查**
  - `cd frontend; npm run test -- --run test/head-budget.test.ts`
  - `cd frontend; npm exec tsc --noEmit`
  - 预期全部通过/退出码 0。

---

### Task 2: DynamicsLayer 头线允许带与 MotionChain 头线增益

**Files:**
- Modify: `frontend/src/tether/dynamics/types.ts`
- Modify: `frontend/src/tether/dynamics/dynamics.ts`
- Modify: `frontend/src/tether/dynamics/index.ts`
- Test: `frontend/test/head-budget-dynamics.test.ts`

**Interfaces:**
```ts
export interface DynamicsHeadBandAxis {
  min: number;
  max: number;
}
export interface DynamicsHeadBand {
  x?: DynamicsHeadBandAxis;
  y?: DynamicsHeadBandAxis;
}

export interface DynamicsInput {
  // ...既有字段
  /** 仅缩放 MotionChain 写入 HeadLine.x/y 的 rawP；缺省 1，范围 0..1。 */
  motionHeadGain?: number;
  /** HeadLine.x/y 最终输出允许带；缺省不裁剪。 */
  headBand?: DynamicsHeadBand;
}

export interface DynamicsDebug {
  // ...既有字段
  motionHeadGain?: number;
  headBand?: DynamicsHeadBand | null;
}
```

**Implementation rules:**
- 在 MotionChain 输出累加的循环里：
  - `const chainGain = clamp(input.motionChainGain ?? 1, 0, 2)`（沿用旧逻辑）；
  - `const headGain = Number.isFinite(input.motionHeadGain) ? clamp(input.motionHeadGain!, 0, 1) : 1`；
  - 仅当 `key === "HeadLine.x" || key === "HeadLine.y"` 时乘 `headGain`；CaptureLine.* 保持不变。
- 在逐 DOF 循环里取本轴 band（仅 HeadLine.x 用 `headBand.x`，HeadLine.y 用 `headBand.y`）：
  - `combined = clamp(target + applied, -1, 1)`；有 band 时再 `clamp(combined, band.min, band.max)`。
  - `desired = rateLimit(prev, combined, rate, dtEff)`；有 band 时再把 `desired` clamp 到 band，并回写 `previousDesired`。
  - `springStep` 后 `out = clamp(state.x, -1, 1)`；有 band 时把 `out` clamp 到 band，若因此改变 `state.x`，将它写回并把指向带外的速度清零（`out>=max && v>0` 或 `out<=min && v<0` → `v=0`）。这保证 `values[key]` 严格不越带。
  - band 只作用于对应 key；其他键完全不裁剪。
- `snap(targets = {}, headBand?: DynamicsHeadBand): void`：新增可选 `headBand` 参数；`snap` 时对 HeadLine.x/y 同样 clamp 到带（`snapDof` 是人工钉值，**不**套 band）。
- `headBand` 的 min/max 非有限或 min>max 时按无 band 处理；`headGain` 被 clamp 到 0..1。
- 不改 `gazeChain` 旧路径，不新增配置校验项（这些是运行时输入，不是 JSON 配置）。

- [ ] **Step 1: 写失败测试**（`frontend/test/head-budget-dynamics.test.ts`）
  - 构造 `const cfg = structuredClone(dynamicsConfig); cfg.couplings = []; delete (cfg as any).gazeChain;`（保留 MotionChain），用固定 seed 的两个 `DynamicsLayer(cfg,{seed:7})` 跑 180 帧 `step(1/60, {targets:{}, drivers:true, motionChainGain:1, motionHeadGain: ...})`：
    - `A` 的 `motionHeadGain:0`、`B` 的 `motionHeadGain:1`：断言 A 的每帧 `residual["HeadLine.x"]` 与 `residual["HeadLine.y"]` 为 0，B 的 HeadLine.x 峰峰值 > 0；同时 A/B 的 `residual["CaptureLine.x"]` 序列相等（证明只影响头线）。
  - 目标带测试：`cfg.couplings=[]`、`drivers:false`，目标 `HeadLine.x=1, HeadLine.y=-1`，`headBand={x:{min:-.2,max:.2}, y:{min:-.3,max:-.1}}`，跑 180 帧：每一帧 `values["HeadLine.x"]` 落在 x 带内、`values["HeadLine.y"]` 落在 y 带内；`values["CaptureLine.x"]` 不在测试目标内且不受带影响；`desired` 也落在对应带内。
  - 带收缩回归：先无 band 跑 120 帧到较大头线值，再加窄 band 跑 1 帧，断言该帧 `values` 立即已在带内（验证最终 clamp，不只 clamp desired）。
  - 默认行为回归：不传 `motionHeadGain/headBand` 时，至少保留一个旧断言（例如 `step` 不抛错且 HeadLine.x 有限）。
  - `snap({ "HeadLine.x":1 }, {x:{min:-.1,max:.1}})` 后跑 `step(1/60,{drivers:false,targets:{},headBand:{x:{min:-.1,max:.1}}})`，最终值仍在带内；不做带时 snap 到 1 仍为 1。

- [ ] **Step 2: 运行测试确认红灯**
  - `cd frontend; npm run test -- --run test/head-budget-dynamics.test.ts`

- [ ] **Step 3: 实现类型与 DynamicsLayer 修改**
  - `types.ts` 增加 `DynamicsHeadBandAxis`、`DynamicsHeadBand`、`DynamicsInput` 新字段与 `DynamicsDebug` 可选字段。
  - `dynamics/index.ts` 导出新类型。
  - `dynamics.ts` 按上面规则改 `step` 与 `snap`；在 `DynamicsFrame` 不新增结构（values/desired 已有）。如果需要在 `debugDynamics` 展示，由 Task 3 传入字段即可。

- [ ] **Step 4: 运行目标测试 + 旧动态测试**
  - `cd frontend; npm run test -- --run test/head-budget-dynamics.test.ts test/dynamics.test.ts test/dynamics-advanced.test.ts test/motion-chain.test.ts`
  - `cd frontend; npm exec tsc --noEmit`

---

### Task 3: CoordRuntime 接线与调试快照

**Files:**
- Modify: `frontend/src/tether/runtime.ts`
- Test: `frontend/test/runtime-dynamics.test.ts`

**Interfaces:**
```ts
setDynamicsMotionHeadGain(gain: number): void; // finite -> clamp(0,1)，否则 1
setDynamicsHeadBand(band: DynamicsHeadBand | null): void; // null 清除；非有限/空轴丢弃
```

- [ ] **Step 1: 写失败测试**（扩展 `frontend/test/runtime-dynamics.test.ts`）
  - 沿用现有 `vi.spyOn(layer,"step")` 模式：
    - 默认 `motionHeadGain` 应为 1、`headBand` 不传（undefined）。
    - `setDynamicsMotionHeadGain(0.25)` 后 tick，`step` 最后一次输入 `motionHeadGain===0.25`；传 `9` 得到 `1`、`-1` 得到 `0`、`NaN` 得到 `1`。
    - `setDynamicsHeadBand({x:{min:-.1,max:.1},y:{min:-.2,max:.2}})` 后 tick，`step` 输入 `headBand` 深度相等；`setDynamicsHeadBand(null)` 后 `step` 输入固定为 `undefined`（`CoordRuntime` 传 `this.dynamicsHeadBand ?? undefined`）。
  - reset/snap：`rt.setMany({HeadLine:{x:12}})`，`rt.setDynamicsHeadBand({x:{min:-.1,max:.1}})`，`rt.resetDynamics()` 后断言 `rt.state().HeadLine.x` 在归一化带内（几何值约 3° 而不是 12°；或通过 `rt.debugDynamics()?.values` 断言 ≤ .1，注意 `resetDynamics` 后 `lastDynamics` 可能为空，直接检查 `state()` 几何值换算）。
  - 直写绕过：设置 band + `rt.setDirectNorms({"HeadLine.x":0.9})` 后 tick，断言 `rt.debugDynamics()!.values["HeadLine.x"]` 接近 .9、超出 band；证明直写层在动态层后。

- [ ] **Step 2: 运行测试确认红灯**
  - `cd frontend; npm run test -- --run test/runtime-dynamics.test.ts`

- [ ] **Step 3: 实现接线**
  - `CoordRuntime` 保存 `private dynamicsMotionHeadGain = 1` 与 `private dynamicsHeadBand: DynamicsHeadBand | null = null`。
  - `tick` 的 `layer.step` 入参加上 `motionHeadGain: this.dynamicsMotionHeadGain, headBand: this.dynamicsHeadBand ?? undefined`。
  - `snapDynamics()` 调用 `layer.snap(this.targetNorms(), this.dynamicsHeadBand ?? undefined)`。
  - `debugDynamics()` 返回对象加上 `motionHeadGain`、`headBand`（无动态层分支也带上当前值或 null/1；`lastDynamics` 也要在 tick 生成时同步这两个字段，类型允许可选）。
  - `DynamicsDebug` 已在 Task 2 增加可选字段；本任务补填。

- [ ] **Step 4: 运行目标测试 + 类型检查**
  - `cd frontend; npm run test -- --run test/runtime-dynamics.test.ts`
  - `cd frontend; npm exec tsc --noEmit`

---

### Task 4: BodyRuntime 预算主逻辑与回归测试

**Files:**
- Modify: `frontend/src/live2d/body/form-plan.ts`
- Modify: `frontend/src/live2d/body/legacy-plan.ts`
- Modify: `frontend/src/live2d/body/runtime.ts`
- Modify: `frontend/src/live2d/body/index.ts`（如需导出 `applyFormPath` 新参数类型不涉及导出）
- Test: `frontend/test/head-budget-runtime.test.ts`
- Test: `frontend/test/body-motion-style.test.ts`（新增 headScale 缩放断言）

**Interfaces / 接线:**
- `applyFormPath` 增加可选第 8 参数：
  ```ts
  export function applyFormPath(
    norms: Map<string, number>,
    managed: ManagedDof[],
    path: FormPath | undefined,
    mode: "offset" | "absolute" | undefined,
    scale: number,
    elapsedMs: number,
    keyScale?: (key: string) => number,
    scaleForKey?: (key: string) => number,
  ): void;
  ```
  实现：`const valueScale = scaleForKey ? scaleForKey(key) : scale;`，`scaledValue = value * valueScale * (keyScale?.(key) ?? 1)`。不传 `scaleForKey` 时与原公式完全等价。
- `buildGodBaseNorms({managed, god, face, faceGod, scale, headScale?})`：增加可选 `headScale?: number`；对每个基座 target，若 `headScale !== undefined && isHeadLineKey(key)` 用 `headScale`，否则用 `scale`；face 目标仍用 `scale`。
- `BodyRuntime` 新增字段 `private headBudget: HeadBudget | null = null;`。
- `apply()` 开始处把原 `syncMotionChainGain()` 替换为 `syncMotionBudget()`（名可保留）：
  ```ts
  const active = this.activeForm;
  const dynamic = active && isDynamicForm(active.form) ? active.form : null;
  const god = this.gods.get(this.godId);
  const budget = computeHeadBudget({
    form: dynamic,
    behavior: this.behavior,
    profile: this.profile,
    explicitPosture: this.activeCases.some((c) => c.dimension === "posture"),
    baseHead: {
      x: god?.targets?.["HeadLine.x"] ?? 0,
      y: god?.targets?.["HeadLine.y"] ?? 0,
    },
  });
  this.headBudget = budget;
  this.runtime.setDynamicsMotionGain(dynamic?.motion?.chainGain ?? 1);
  this.runtime.setDynamicsMotionHeadGain(budget?.factor ?? 1);
  this.runtime.setDynamicsHeadBand(budget?.band ?? null);
  ```
  - 注意 `apply()` 的所有分支前都必须先调用它，以便动作形/无形/legacy 清掉上一形态的 band 与 headGain。
- `applyThreePhaseForm()`：
  - `const s = this.scaleNow();`
  - `const headScale = this.headBudget ? this.headBudget.factor * profileGain(this.profile) : s;`
  - `buildGodBaseNorms({ managed, god, face, faceGod, scale: s, headScale })`。
  - `applyFormPath(..., s, local, keyScale, (key) => isHeadLineKey(key) ? headScale : s)`。
  - case targets 覆盖仍用 `caseScale(c)`（自动 expression 不含 head；显式 posture 时 headBudget=null，`headScale=s`，不改人工指定）。
- `debugState()` 增加 `headBudget: this.headBudget`；不要在 `BodySnapshot`/bridge 改动。
- `scaleNow()/caseScale()` 本身不变（表单外/无 behavior 继续旧逻辑）。

- [ ] **Step 1: 写失败测试（缩放单测）**
  - 在 `body-motion-style.test.ts`：
    - `applyFormPath` 传 `scale=.8`、`scaleForKey=(k)=>k==="HeadLine.x"?.2:.8`、`keyScale` 头线 `.5`，断言头线值按 `.8?` 改为 `.2*.5` 路径尺度、非头线仍 `.8`；不传 `scaleForKey` 的旧调用结果不变。
    - `buildGodBaseNorms` 传 `scale=.8, headScale=.2`：god 的 `HeadLine.x` 目标按 `.2`，`BodyLine.x` 仍 `.8`，face 目标仍 `.8`。

- [ ] **Step 2: 写失败测试（运行时集成）**（`head-budget-runtime.test.ts`）
  - 用 `fakeHost()` + `CoordRuntime(..., new DynamicsLayer())` + `new BodyRuntime(rt, { profile:"anime", dynamicForms:true, formlessMs:50 })`；用 `createDebugEmotionValues()` 构造情绪值。
  - **阈值分离**：全 5000 → `setEmotions(values)`、tick 后 `debugState().headBudget.factor≈.12`；把 joy 设 5600（高于选神阈值 5500、低于 7000）→ `factor≈.174`；设 joy 7000 → `factor≈.30`；设 7500/8500/10000 → `.40/.60/.80`。每档断言 `headBudget.band.max-band.min≈factor*span`（轴差 `<1e-6`）。
  - **自动选神不依赖 7000**：通过 `EmotionSelector`/现有 `behavior.test.ts` 或 tick 到 5600 检查 `godId/emotionGod` 已切换；不要在 7000 才切换。
  - **带内运行**：joy 7000（`setEmotionGod("joy")` 保证进 joy 的 `bouncy_sway` 动态形），等默认形进入 stay 后连续跑 240 帧；每帧读 `rt.debugDynamics()!.values["HeadLine.x"/"HeadLine.y"]`，断言在 `headBudget.band` 内（允许容差 1e-6）。同时断言至少一轴存在非零运动或至少带非零（避免预算=0被误认为通过）。
  - **无 behavior 兼容**：不调用 `setEmotions` 时 `debugState().headBudget===null`，旧形态输出仍按原值。
  - **显式姿态豁免**：joy 态下 `body.setLowerGod("joy_pose_N_NW")`（若签名是请求选项，用其公开方法），tick 后 `debugState().headBudget===null`，`rt.debugDynamics()!.headBand==null`；`body.clearLowerGod("posture")` 后再 tick，`headBudget` 非 null、band 恢复。
  - **动作形/无形豁免**：`enterForm("chin_raise")` 后 `headBudget===null`；`requestEmotionGod("joy")` 进入 formless 时 `headBudget===null`，待 formless 结束并挂回动态形后非 null（用小 `formlessMs` 或足够 tick）。
  - **直写不受限**：预算生效时 `rt.setDirectNorms({"HeadLine.x":0.9})`，tick 后 debug value 接近 .9 且超出 band。
  - **profile 基准**：同一 emotion 下切 `realistic`/`anime`/`streamer`，`headBudget.span` 的比例接近 `.75/1.15/.95`（允许浮点误差），band 宽度随之变化。
  - **无动态形/关闭 dynamicForms**：`newBody({dynamicForms:false})` + 有 behavior 时 `headBudget===null`。

- [ ] **Step 3: 运行测试确认红灯**
  - `cd frontend; npm run test -- --run test/head-budget-runtime.test.ts test/body-motion-style.test.ts`

- [ ] **Step 4: 实现 Task 4 修改**
  - 先改 `form-plan.ts` 的 `applyFormPath` 参数与公式，再改 `legacy-plan.ts` 的 `buildGodBaseNorms` 签名/循环。
  - 再改 `runtime.ts` 的 `syncMotionBudget`、`applyThreePhaseForm`、`debugState`、import。
  - `runtime.ts` 中 `isHeadLineKey`/`HeadBudget` 从 `head-budget.ts` import，避免重复字符串约定。

- [ ] **Step 5: 跑目标测试、全量前端测试、类型检查**
  - `cd frontend; npm run test -- --run test/head-budget-runtime.test.ts test/body-motion-style.test.ts`
  - `cd frontend; npm run test -- --run`
  - `cd frontend; npm exec tsc --noEmit`
  - 若旧测试因 headScale/新字段失败：只更新确实断言旧 `ampGain` 公式的测试（改为按预算公式预期，或在该测试内使用显式 posture/关闭动态形来隔离其原本目的）；**不要**改回 `ampGain` 来让旧断言通过。

---

### Task 5: 全量验证、视觉验收与文档

**Files:**
- Create: `E:\MyProgram\_run-data\verify-head-budget.mjs`（验证脚本，不提交产品代码）
- Modify: `docs/plans/2026-12-15-神动态化设计.md`（补“头线最大幅度预算”小节与公式口径）

- [ ] **Step 1: 代码回归与构建**
  - `cd frontend; npm run test -- --run`
  - `cd frontend; npm exec tsc --noEmit`
  - 在仓库根用既有 `tools\build.ps1` 构建；确认构建成功且输出 `bin\betteraibridge.exe`（注意本机 Go/Node 不在默认 PATH 时按既有环境设置）。

- [ ] **Step 2: 实机 CDP 验证**
  - 用已经验证过的 CDP 启动方式（`BAB_CDP_PORT=9225` 或现有脚本约定）启动主程序，进入 枫 → 立绘 → 参数调试。
  - 脚本通过舞台 body 的 `debugState()` 读取 `headBudget`，通过 tether 的 `debugDynamics().values` 读归一化头线值；保存截图到 `_run-data/ui/head-budget/`。
  - 验收矩阵：
    1. 全情绪 5000（calm/neutral，`natural_flow`）：`headBudget.factor≈.12`，`band` 宽度≈`factor*span`。
    2. joy 7000/7500/8500/10000：`factor≈.30/.40/.60/.80`；每档在 stay 期间采样 120+ 帧，所有 `HeadLine.x/y` 归一化值均在 band 内，且采样峰峰值不超过 `factor*span`（再加 1 帧浮点容差）。
    3. joy 5600：自动神已到 joy（>5500），但 `factor≈.174`，不是 `.30`。
    4. 选一个显式 posture 下位神（例如 `joy_pose_N_NW`）：`debugState().headBudget===null`、band 被清除，头线可超出刚才的带；取消该下位神后 band 恢复。
    5. 手动参数调试直写 `HeadLine.x`：可超过 band。
    6. 切 `chin_raise`（动作形）与 formless 过程：`headBudget===null`，动作结束回到动态形后恢复。
    7. 切 `realistic`/`anime`/`streamer`：`span` 按 profileGain 比例变化。
  - 确认无页面控制台异常、真实头线幅度比改动前收敛（保存 7000 与 10000 的截图作为视觉证据）。

- [ ] **Step 3: 更新文档**
  - 在 `docs/plans/2026-12-15-神动态化设计.md` 增加“头线最大幅度预算”小节：记录 `R` 定义、p 锚点、预算带公式、5500 选神阈值不变、posture/action/formless/direct 豁免、验收数据。
  - 记录本次改动没有改 Go bridge/BodySnapshot/UI。

- [ ] **Step 4: 最终复查**
  - `cd frontend; npm run test -- --run` 与 `tsc --noEmit` 再次确认全绿。
  - 检查 `git diff --stat` 只包含 Task 1-4 预期的前端源码/测试与文档，无意外 JSON/Go 修改。
  - 将实机截图与最终数值填回本计划或交付说明。

## Self-Review 检查表

- [ ] 每个用户口径（7000→30%、7000-7500→30-40%、7500-8500→40-60%、8500+→60-80%）都有对应的纯函数断言和实机断言。
- [ ] `R` 只用 stay 路径，包含 `pathScale` 与 `profileGain`，不含 enter/exit/base/chain；并有专门测试证明 enter/exit 的大值不影响 R。
- [ ] 允许带相对“基座+路径中点”中心而不是绝对零；测试明确断言 band 宽度为 `p*R`，并避免静态偏置导致头线恒为常量。
- [ ] 选神阈值 5500 与原逻辑保持不变；7000 只影响 `headBudget.factor`。
- [ ] 显式 posture、action form、formless、无 behavior、`dynamicForms:false`、manual direct 的豁免/兼容都覆盖。
- [ ] `DynamicsInput` 缺省行为不变；`DynamicsLayer` 旧测试、`MotionChain` 测试、`form-three-phase`/`behavior`/`body` 测试全绿。
- [ ] 没有改动 Go、bridge、`BodySnapshot`、动态形 JSON 数据或其他未要求功能。
