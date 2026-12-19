# MotionChain v1（眼→头→捕线＋重心→头/捕线）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 引入一条共享的运动信号链（眼→头→捕线，重心→头/捕线），让头线/捕线的运动由眼动与身体重心因果驱动，并在 neutral 的默认动态形上用运动风格参数压低“各走各的”烘焙循环；不改其余 11 个动态形的关键帧数据。

**Architecture:** 在 `tether/dynamics` 中新增独立的 `MotionChain`（前馈 DAG，带延迟与逐级衰减），由 `DynamicsLayer` 在耦合求和后、预算/弹簧之前叠加输出；`BodyRuntime` 把当前动态形的 `FormMotionStyle` 传给 `CoordRuntime`（只传 `chainGain`），并在应用动态形曲线时按分组缩放 `pathScale`。常驻驱动仍只有 breath/blink/gaze/weight 四个，gaze 继续驱动眼线，weight 作为重心信号；不改 Go bridge、快照结构和 UI。

**Tech Stack:** TypeScript 5、Vite、Vitest；主程序构建 `tools\build.ps1`，实机用 `bin\betteraibridge.exe` + CDP 验证。

**Spec:** `docs/plans/2026-12-15-神动态化设计.md`（神动态化总设计；动态形第一批已落地）以及 2026-12-16 讨论确认的 MotionChain v1 方向（用户 m11684 的问题与 m11757 的“先写方案”）。

## Global Constraints

- 不改 `GazeChain` 旧实现与 `dynamics-advanced.test.ts` 中的旧断言；旧 `gazeChain` 配置如仍存在，与 `motionChain` 并行叠加，不删除兼容路径。
- 不修改 Go、bridge、调试面板 UI、`BodySnapshot` 字段；本计划只走前端 body/dynamics 层。
- 其余 11 个动态形的 keyframe、时长、参数全不改；只在 neutral 的 `natural_flow` 上新增 `motion` 风格元数据。
- `MotionChain` 只写 `HeadLine.x/y`、`CaptureLine.x/y`、`CaptureLine.depth`；不写 `CaptureLine.tilt`、`BodyLine.*`、`EyeLine.*`、面部/口型线。
- 链输出必须经过现有 `rawP → softLimit → authority → rateLimit → spring` 路径，不能直接写 coordState。
- 固定种子下结果可复现；`drivers:false` 时链应随驱动样本归零，不得残留历史输出。
- 每个文件尽量 ≤400 行；新逻辑放在新模块，`runtime.ts` 只做接线，避免继续膨胀。
- TDD：每个 Task 先写失败测试，看到红灯后再实现，最后跑目标测试、全量 vitest、`tsc --noEmit`。

## Review Focus

- 链的时序：眼先动，头延迟跟随，捕线再延迟；幅度逐级递减，且任何一级受独立 `cap` 与既有 `limits.budgets` 双重约束。
- 两个来源不能互相踩：gaze 的 `x` 驱动横向头/捕线，`y` 驱动纵向头/捕线与反向 depth；weight 只驱动横向头/捕线，且不覆盖动态形自身的 BodyLine 循环。
- 旧测试隔离：给默认 `dynamics.json` 启用 `motionChain` 后，如果某些只测纯耦合的旧测试被额外残差干扰，应在测试内删除 `cfg.motionChain` 保持隔离，而不是削弱产品默认行为。
- `pathScale` 只作用于动态形三段路径，不影响动作形的关键帧；切换到其他神/动作形/无形时 `chainGain` 必须恢复默认 1。
- 实机中链的幅度应低于既有 budgets，不出现抽搐、穿越或“整幅画布大幅追眼”的观感。

---

### Task 1: MotionChain 类型、配置校验与 FormMotionStyle

**Files:**
- Modify: `frontend/src/tether/dynamics/types.ts`
- Modify: `frontend/src/tether/dynamics/config.ts`
- Modify: `frontend/src/tether/dynamics/index.ts`
- Modify: `frontend/src/live2d/body/types.ts`
- Modify: `frontend/src/live2d/body/catalog.ts`
- Modify: `frontend/src/live2d/body/index.ts`
- Test: `frontend/test/motion-chain.test.ts`（配置校验部分）
- Test: `frontend/test/body-motion-style.test.ts`（目录/风格校验部分）

**Interfaces:**
- 新增（dynamics 类型）:
  ```ts
  export interface MotionChainStageConfig {
    gain: number;
    delayMs: number;
    cap: number;
  }
  export interface MotionChainAttentionConfig {
    driver: string;
    threshold: number;
    head: { x: MotionChainStageConfig; y: MotionChainStageConfig };
    capture: {
      x: MotionChainStageConfig;
      y: MotionChainStageConfig;
      depth: MotionChainStageConfig;
    };
  }
  export interface MotionChainSwayConfig {
    driver: string;
    head: { x: MotionChainStageConfig };
    capture: { x: MotionChainStageConfig };
  }
  export interface MotionChainConfig {
    attention: MotionChainAttentionConfig;
    sway: MotionChainSwayConfig;
  }
  export interface DynamicsConfig {
    // ...原有字段
    motionChain?: MotionChainConfig;
  }
  export interface DynamicsInput {
    // ...原有字段
    /** 运动链整体增益（0..2），缺省 1；来自当前动态形的 motion.chainGain。 */
    motionChainGain?: number;
  }
  ```
- 新增（body 类型）:
  ```ts
  export interface FormMotionPathScale {
    head?: number;
    capture?: number;
    body?: number;
  }
  export interface FormMotionStyle {
    /** 按 DOF 组缩放动态形烘焙路径；缺省 1。 */
    pathScale?: FormMotionPathScale;
    /** 缩放动态形激活时的共享运动链输出；缺省 1，允许 0..2。 */
    chainGain?: number;
  }
  export interface FormSpec {
    // ...原有字段
    motion?: FormMotionStyle;
  }
  ```
- `validateDynamicsConfig` 新增规则：
  - `motionChain.attention.driver` 必须是 `gaze` 驱动；`motionChain.sway.driver` 必须是 `weight` 驱动。
  - `attention.threshold` 在 `[0,1)`；所有 stage 的 `gain > 0`、`delayMs >= 0`、`cap > 0`。
  - 目标 DOF 必须存在：`HeadLine.x/y`、`CaptureLine.x/y`、`CaptureLine.depth`。
  - 缺失 `motionChain` 仍合法（旧配置兼容）。
- 目录校验新增规则（`catalog.ts` 的 forms 循环内调用）：
  - 只有 `kind === "dynamic"` 的形允许写 `motion`；非动态形出现 `motion` 报错。
  - `motion` 必须是对象；只允许键 `pathScale`、`chainGain`。
  - `chainGain` 为有限数且 `0..2`；`pathScale` 只允许键 `head/capture/body`，值均为有限数且 `0..2`。
- 导出：`dynamics/index.ts` 导出 `MotionChain` 及全部新类型；`body/index.ts` 导出 `FormMotionStyle`、`FormMotionPathScale`。

- [ ] **Step 1: 写失败测试**
  - `motion-chain.test.ts` describe("motionChain 配置校验")：
    - 默认 `dynamicsConfig` 校验通过（本 Task 阶段可先不启用 `motionChain`，但验证可失败）。
    - 构造 `cfg.motionChain` 合法对象 → `validateDynamicsConfig(cfg)` 返回 `[]`。
    - 把 `attention.driver` 指向 `weight` 或不存在 id → 报错包含 `motionChain.attention.driver`。
    - `threshold: 1`、`head.x.delayMs: -1`、`capture.depth.cap: 0` → 分别报错。
    - `sway.driver` 指向 `gaze` → 报错。
  - `body-motion-style.test.ts` describe("动态形 motion 风格校验")：
    - `structuredClone(bodyCatalog)` 给一个动态形加 `motion: { pathScale: { head: 0.5, capture: 0.5, body: 0.75 }, chainGain: 1 }` → 校验通过。
    - 给非动态形（如 `look_away`）加 `motion` → 报错。
    - `chainGain: 3`、`pathScale.head: -1`、`pathScale: { torso: 1 }` → 均报错。
    - `validateBodyCatalog(bodyCatalog)` 仍为 `[]`（默认目录此时还没有 motion）。
- [ ] **Step 2: 运行目标测试确认红**
  - 在 `frontend` 目录运行：`npm.cmd test -- motion-chain body-motion-style`
- [ ] **Step 3: 实现类型与校验**
  - 按上面 Interfaces 添加类型与导出。
  - `config.ts` 在 `gazeChain` 校验块附近添加 `validateMotionChain(config, kinds, errors)` 私有函数：检查驱动种类、threshold、各 stage 三元组、目标 DOF；使用现有 `positive()` 与 `isRange()` 等工具。
  - `catalog.ts` 增加 `checkFormMotionStyle(entry, where, errors)` 并在 form 校验循环中调用（放在 `checkDynamicForm` 之前或之后均可，但需在 `entry.kind` 判断后）。
- [ ] **Step 4: 运行目标测试确认绿，再跑 `npm.cmd exec tsc --noEmit`**

---

### Task 2: MotionChain 类（纯前馈链）

**Files:**
- Create: `frontend/src/tether/dynamics/motion-chain.ts`
- Modify: `frontend/src/tether/dynamics/index.ts`
- Test: `frontend/test/motion-chain.test.ts`（追加链行为部分）

**Interfaces:**
- Produces:
  ```ts
  export interface MotionChainInput {
    gazeX: number;
    gazeY: number;
    sway: number;
  }
  export class MotionChain {
    constructor(config: MotionChainConfig);
    reset(): void;
    step(timeMs: number, input: MotionChainInput): Record<string, number>;
  }
  ```
- 输出键固定为：`HeadLine.x`、`HeadLine.y`、`CaptureLine.x`、`CaptureLine.y`、`CaptureLine.depth`。
- 算法（与现有 `GazeChain` 同风格：`DelayBuffer` + 阈值超额）：
  1. `threshold = clamp(attention.threshold, 0, 0.999)`；`softExcess(gazeX, threshold)`、`softExcess(gazeY, threshold)`（复用/复制 `gaze-chain.ts` 的实现）。
  2. Raw head：`rawHeadX = clamp(excessX * head.x.gain, -head.x.cap, head.x.cap)`；`rawHeadY` 同理。推入 head 缓冲，延迟 `head.x.delayMs/head.y.delayMs` 后得到 `headX/headY`（延迟前返回 0）。
  3. Capture：把 `headX/headY` 推入各自 capture 缓冲，延迟该 stage 的 `delayMs` 后乘 `gain` 并按 `cap` 截断，得到 `capX/capY/depth`；`CaptureLine.depth = -depth`。
  4. Sway：`sway = clamp(input.sway, -1, 1)`；推入 sway-head 缓冲，延迟 `sway.head.x.delayMs` 后乘 gain 截断得 `swayHeadX`；再推入 sway-capture 缓冲延迟 `sway.capture.x.delayMs` 后乘 gain 截断得 `swayCapX`。
  5. 输出：`HeadLine.x = headX + swayHeadX`；`HeadLine.y = headY`；`CaptureLine.x = capX + swayCapX`；`CaptureLine.y = capY`；`CaptureLine.depth = -depth`。所有输出最终 `clamp(v, -1, 1)`。
- 约定：`reset()` 清空所有缓冲；不在输出中生成未列出的键。

- [ ] **Step 1: 写失败测试**（同一测试文件追加 describe("MotionChain 行为")）
  - 测试用 tuning：
    ```ts
    const tuning: MotionChainConfig = {
      attention: {
        driver: "gaze",
        threshold: 0.2,
        head: { x: { gain: 1, delayMs: 100, cap: 0.2 }, y: { gain: 1, delayMs: 100, cap: 0.2 } },
        capture: {
          x: { gain: 0.5, delayMs: 150, cap: 0.05 },
          y: { gain: 0.5, delayMs: 150, cap: 0.05 },
          depth: { gain: 0.5, delayMs: 150, cap: 0.05 },
        },
      },
      sway: {
        driver: "weight",
        head: { x: { gain: 1, delayMs: 80, cap: 0.05 } },
        capture: { x: { gain: 0.5, delayMs: 120, cap: 0.03 } },
      },
    };
    ```
  - 用例：
    1. 阈值内（gazeX=0.1）推进若干帧 → 所有输出绝对值 < 1e-9；gazeX=1 后通过 head 延迟（例如 t=120）出现 `HeadLine.x > 0`，但 `CaptureLine.x === 0`。
    2. 再推进到 capture 延迟之后（t≥250）→ `CaptureLine.x > 0` 且 `|CaptureLine.x| < |HeadLine.x|`。
    3. 垂直输入 gazeY=1 → `HeadLine.y > 0`、`CaptureLine.y > 0`、`CaptureLine.depth < 0`。
    4. sway=1 且 gaze=0 → 在 t<80 时 `HeadLine.x === 0`；t≥80 出现正向 head；t≥200 出现正向 `CaptureLine.x`。
    5. 输出不含 `CaptureLine.tilt`、`BodyLine.x`、`EyeLine.x` 等键。
    6. `reset()` 后重新从零开始。
- [ ] **Step 2: 运行测试确认红**
  - `npm.cmd test -- motion-chain`
- [ ] **Step 3: 实现 MotionChain**
  - 仿照 `gaze-chain.ts` 使用 `DelayBuffer`；注意读取延迟值需要 `time < delayMs / 1000` 时返回 0 的保护（或先 push 再读取但检查时间）；`DelayBuffer.read(t - d)` 在 `t<d` 时会回落到第一样本，所以必须显式保护。
  - 不要修改 `gaze-chain.ts`；如需要 `softExcess`，在本文件内复制一份私有函数。
- [ ] **Step 4: 运行测试确认绿，再跑 `tsc --noEmit`**

---

### Task 3: DynamicsLayer / CoordRuntime 接线与默认链配置

**Files:**
- Modify: `frontend/src/tether/dynamics/dynamics.ts`
- Modify: `frontend/src/tether/runtime.ts`
- Modify: `tether/dynamics.json`
- Test: `frontend/test/motion-chain.test.ts`（DynamicsLayer 集成部分）
- Test: `frontend/test/runtime-dynamics.test.ts`（按需追加 gain 传递断言）

**Interfaces:**
- `DynamicsLayer` 新增私有字段 `motionChain: MotionChain | null`；constructor/snap/reset 中创建/重置。
- `DynamicsLayer.step` 在 `rawP` 累加耦合与旧 `gazeChain` 之后加入：
  ```ts
  if (this.motionChain && this.config.motionChain) {
    const att = driverSamples[this.config.motionChain.attention.driver] ?? {};
    const sw = driverSamples[this.config.motionChain.sway.driver] ?? {};
    const chain = this.motionChain.step(this.elapsed * 1000, {
      gazeX: att.x ?? 0,
      gazeY: att.y ?? 0,
      sway: sw.value ?? 0,
    });
    const gain = clamp(input.motionChainGain ?? 1, 0, 2);
    for (const [key, value] of Object.entries(chain)) rawP[key] += value * gain;
  }
  ```
  （`clamp` 已有导入；必须发生在 `rawP` 汇总之后、limits/authority/rateLimit/spring 之前。）
- `CoordRuntime` 新增：
  ```ts
  private dynamicsMotionGain = 1;
  setDynamicsMotionGain(gain: number): void {
    this.dynamicsMotionGain = Number.isFinite(gain) ? Math.min(2, Math.max(0, gain)) : 1;
  }
  ```
  `tick` 的 `layer.step(...)` input 增加 `motionChainGain: this.dynamicsMotionGain`。
- `tether/dynamics.json` 新增 `motionChain` 初始配置（放在 `couplings` 后、`spring` 前）：
  ```json
  "motionChain": {
    "attention": {
      "driver": "gaze",
      "threshold": 0.02,
      "head": {
        "x": { "gain": 1.2, "delayMs": 120, "cap": 0.12 },
        "y": { "gain": 1.0, "delayMs": 140, "cap": 0.10 }
      },
      "capture": {
        "x": { "gain": 0.32, "delayMs": 260, "cap": 0.04 },
        "y": { "gain": 0.28, "delayMs": 300, "cap": 0.03 },
        "depth": { "gain": 0.45, "delayMs": 350, "cap": 0.06 }
      }
    },
    "sway": {
      "driver": "weight",
      "head": { "x": { "gain": 0.8, "delayMs": 160, "cap": 0.05 } },
      "capture": { "x": { "gain": 0.7, "delayMs": 420, "cap": 0.04 } }
    }
  }
  ```
  初始参数用于验证“有可测量的延迟联动”；实机验收后允许微调，但需保持 cap 不超过相关 `limits.budgets`（HeadLine 0.2，Capture 默认 0.25）。

- [ ] **Step 1: 写失败测试**
  - 在 `motion-chain.test.ts` 追加：
    - `dynamicsConfig` 校验通过，且 `dynamicsConfig.motionChain` 存在；用 `freshConfig()` + 自定义 motionChain 装配 `DynamicsLayer`。
    - 固定种子、固定 dt（1/60），跑约 3 秒；统计 `HeadLine.x` 残差峰峰：gaze 驱动开启且有 motionChain 时应 >0；以相同种子用 `motionChainGain: 0` 跑 → HeadLine.x 残差峰峰接近 0（允许极小浮点）。
    - 对比 `motionChainGain: 1` 与 `motionChainGain: 0.5` 的残差峰峰，后者约为前者一半（±10%）。
    - 关闭驱动 `drivers:false` 跑几帧后 HeadLine.x 残差在合理时间内回落到 0（验证无残留历史输出）。
  - 在 `runtime-dynamics.test.ts` 追加（如果现有测试构造允许）：调用 `runtime.setDynamicsMotionGain(0)` 后 `debugDynamics()` 中 HeadLine 残差被链贡献部分消失；调用 `(0.5)` 可通过不同配置/固定种子对比。若现有测试难以复现 gaze 驱动，至少测 setter clamp 与默认 1。
- [ ] **Step 2: 运行测试确认红**
  - `npm.cmd test -- motion-chain runtime-dynamics`
- [ ] **Step 3: 实现接线并更新 `dynamics.json`**
  - `dynamics.ts`：`motionChain` 字段、constructor/snap/reset、step 中叠加（位置见 Interfaces）。
  - `runtime.ts`：字段/setter/input 透传；保持 `CoordRuntime` ≤400 行，若逼近可把新字段放进已有 `dynamicsMods` 邻近区域，不新增额外抽象。
  - `dynamics.json`：加 `motionChain`；确认原 `gazeChain` 未写回，原 4 驱动/7 耦合不动。
- [ ] **Step 4: 运行 `npm.cmd test -- motion-chain runtime-dynamics dynamics` 确认绿；若旧测试因默认链产生额外残差，在这些测试的 `freshConfig()` 中删除 `motionChain` 保持隔离，不要改默认配置**
- [ ] **Step 5: 跑 `npm.cmd exec tsc --noEmit`**

---

### Task 4: BodyRuntime 风格接线与 neutral 动态形覆写

**Files:**
- Modify: `frontend/src/live2d/body/form-plan.ts`
- Modify: `frontend/src/live2d/body/runtime.ts`
- Modify: `tether/body-catalog.json`（仅 `natural_flow` 的 `motion` 字段）
- Test: `frontend/test/body-motion-style.test.ts`（追加）

**Interfaces:**
- `form-plan.ts` 新增：
  ```ts
  export function motionPathScale(style: FormMotionStyle | undefined, key: string): number {
    if (!style?.pathScale) return 1;
    if (key.startsWith("HeadLine.")) return style.pathScale.head ?? 1;
    if (key.startsWith("CaptureLine.")) return style.pathScale.capture ?? 1;
    if (key.startsWith("BodyLine.")) return style.pathScale.body ?? 1;
    return 1;
  }
  ```
  `applyFormPath` 增加可选最后参数 `keyScale?: (key: string) => number`；采样值改为 `value * scale * (keyScale?.(key) ?? 1)`（absolute 与 offset 两条分支都乘）。
- `runtime.ts`：
  - 新增私有方法：
    ```ts
    private syncMotionChainGain(): void {
      const active = this.activeForm;
      const style = active && isDynamicForm(active.form) ? active.form.motion : undefined;
      this.runtime.setDynamicsMotionGain(style?.chainGain ?? 1);
    }
    ```
  - 在 `apply()` 的最前面（`if (this.paused) return;` 之后、`formless` 分支之前）调用 `this.syncMotionChainGain();`，确保神/形/无形切换后每次都同步。
  - 在 `applyThreePhaseForm` 调用 `applyFormPath` 时传入 keyScale：
    ```ts
    const keyScale = isDynamicForm(form) && form.motion?.pathScale
      ? (key: string) => motionPathScale(form.motion, key)
      : undefined;
    applyFormPath(norms, this.managed, path, form.mode, s, local, keyScale);
    ```
  - 只有动态形使用 `motion`；动作形/旧形不传 keyScale。
- `tether/body-catalog.json`：找到 `id: "natural_flow"` 的形对象，只新增：
  ```json
  "motion": {
    "pathScale": { "head": 0.35, "capture": 0.5, "body": 0.75 },
    "chainGain": 1
  }
  ```
  不改其 enter/stay/exit 路径、时长或任何关键帧；不修改其余 11 个动态形。

- [ ] **Step 1: 写失败测试**
  - `body-motion-style.test.ts` 追加：
    - `motionPathScale(undefined, "HeadLine.x") === 1`。
    - 传入 `{ pathScale: { head: 0.35, capture: 0.5, body: 0.75 } }`：`HeadLine.x`→0.35、`CaptureLine.y`→0.5、`BodyLine.x`→0.75、`EyeLine.x`→1、`MouthLine.open`→1。
    - `applyFormPath` 用 offset 与 absolute 两种模式分别验证 keyScale 生效、未列出的 DOF 保持 1。
    - 目录加载后 `natural_flow.motion` 等值正确，其余动态形 `motion === undefined`。
    - BodyRuntime 风格同步：`structuredClone(bodyCatalog)` 把 neutral 动态形的 `motion.chainGain` 设成 0.5；用 `vi.spyOn(runtime, "setDynamicsMotionGain")`（或等价 fake）构造 BodyRuntime，断言初始调用 0.5；`body.requestGod("confident", {priority:0})` 并 tick 走完无形过渡后，最终调用 1（confident 的动态形无 motion）。再用 `enterForm("look_away")` 动作形进入后仍为 1。
    - BodyRuntime 路径缩放集成：若 fake runtime 能直接观察到目标值，验证 neutral 动态形 `HeadLine.x` 烘焙路径缩小为 0.35 倍；否则用 `applyFormPath` 单测 + 目录数据测试覆盖，避免依赖真实弹簧。
- [ ] **Step 2: 运行测试确认红**
  - `npm.cmd test -- body-motion-style`
- [ ] **Step 3: 实现 form-plan / runtime / catalog 数据**
  - 按 Interfaces 修改；`form-plan.ts` 可能需要重复 import `FormMotionStyle` 类型（已有 FormSpec 导入处补上）。
  - 在 JSON 中确认修改位置在 `natural_flow` 的 `enter/stay/exit` 字段外，不放错到 `stay` 内。
- [ ] **Step 4: 运行目标测试与全量前端测试**
  - `npm.cmd test -- body-motion-style body-dynamic-form`
  - `npm.cmd test`（预期不少于现有 197 项；新增测试全绿）
  - `npm.cmd exec tsc --noEmit`

---

### Task 5: 构建、实机验证与参数校准

**Files:**
- 运行/生成：`E:\MyProgram\_run-data\verify-motion-chain.mjs`（测试脚本，不提交或只留 `_run-data`）
- 截图：`E:\MyProgram\_run-data\ui\motion-chain\*.png`
- 仅当测量不达标时微调：`tether/dynamics.json` 的 `motionChain` cap/gain/delay；`tether/body-catalog.json` 中 `natural_flow.motion.pathScale`

**验收步骤：**
- [ ] **Step 1: 构建主 exe**
  - 根目录运行 `powershell -ExecutionPolicy Bypass -File .\tools\build.ps1`；确认生成 `bin\betteraibridge.exe` 且无构建错误（只允许既有 check-size 警告）。
  - 记录新 exe 字节数与时间。
- [ ] **Step 2: 启动并检查 CDP**
  - 用默认数据目录启动新 exe（不要用 `--data E:\MyProgram\_run-data`，agent 索引不在此目录）；确认 9225 端口由新 WebView 进程监听、`/json` 可达。
- [ ] **Step 3: 写并运行 CDP 验证脚本**
  - 连接 `http://127.0.0.1:9225`，打开调试抽屉并保持页面可见（WebGL/rAF 需要前台）。
  - 采样至少 20 秒（间隔约 50–100ms）读取 `window.__babLive2DStage` 的 tether 实际输出（或 `body` 调试状态）：`HeadLine.x/y`、`CaptureLine.x/y/depth`、`EyeLine.x/y`、`BodyLine.x`。
  - 计算并断言（允许因随机 seed/档位有范围浮动）：
    1. `EyeLine` 与 `HeadLine` 存在正相关且最佳时差为正（头滞后眼约 100–250ms）；
    2. `HeadLine` 与 `CaptureLine` 存在正相关且最佳时差为正（捕线滞后头约 250–400ms）；
    3. `HeadLine` 峰峰幅度 > 0 且小于 `EyeLine` 峰峰；`CaptureLine` 峰峰幅度 < `HeadLine` 峰峰（幅度逐级递减，capture 不产生“大幅整幅位移”）；
    4. `BodyLine.x` 仍存在由动态形驱动的缓慢摆动（链不写 BodyLine），无异常跳变；
    5. 切换 realistic / anime 时同一脚本仍满足上述时序关系；统计两档峰峰差值，确保 anime 更大（或至少不卡死）。
  - 检查无 `pageerror` / console error；保存 neutral 与 confident（或 playful）的代表帧截图到 `_run-data/ui/motion-chain/`。
- [ ] **Step 4: 如参数不达标，仅做数据微调并重跑**
  - 若可见性太弱：先提高 head.x/head.y 的 gain/cap（不超过 budgets）或降低阈值；若捕线太强：降低 capture.x/y/depth 的 gain/cap；若头延迟不明显：增加 head delay 或减少 capture delay。不要修改代码算法方向。
  - 每次改参数后重跑 `npm.cmd test -- motion-chain body-motion-style`、`npm.cmd test`、`npm.cmd exec tsc --noEmit`、重建 exe、重跑 CDP 脚本；保留最终参数与测量表。
- [ ] **Step 5: 最终回归与记录**
  - 全量 `npm.cmd test`、`npm.cmd exec tsc --noEmit` 通过；记录通过文件/用例数。
  - 确认未改 Go/bridge/UI、未改其余 20+ 形数据（`git diff --stat` 与 `git diff` 检查）。
  - 记录实机测量数字、脚本路径、截图路径；更新（如项目习惯要求）`docs/plans/2026-12-15-神动态化设计.md` 的实现记录一行；不要写新的大设计文档。

---

**Self-review checklist（写完计划后自检）:**
- [ ] 每个 Task 都有明确的 Files、Interfaces、红灯/绿灯步骤。
- [ ] 类型签名与现有 `DynamicsConfig`/`DynamicsInput`/`FormSpec` 兼容，`motionChain`/`motion` 可选。
- [ ] 所有全局约束都能从任务中验证：不改 Go/UI、仅 neutral 数据、链输出不进 Body/Eye/Tilt、预算路径不被绕过。
- [ ] 参数初始值与验收阈值明确，允许根据实机数据只调数据不改方向。
- [ ] 测试命令、构建命令、实机启动/采样流程可执行，包含旧测试隔离策略。
