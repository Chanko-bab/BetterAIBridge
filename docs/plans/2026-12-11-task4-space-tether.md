# 任务 4 计划：空间（space）与提线（tether）

> 前置：概念优先版总计划 `docs/plans/2026-12-11-live2d-stage-split.md` 的任务 4。
> 本文件只解决这一对最难拆的概念，不改总计划其它任务。

## 为什么绕

`space`（缩放/摆位/活动区）与 `tether`（24 行几何 + 调试叠层）互相调用：

- `space.applySize()` 末尾要 `overlay.refresh()`（提线的叠层）；
- `tether` 的 `CoordRuntime` 要 `setOffset()` 写 `tetherOffsetX/Y`（空间的状态）；
- `tether` 的叠层要 `regionSpec()`（空间算出来的头部活动区）；
- 两者都在每帧/每次 resize 的高频路径上，任何顺序错都会表现为"红框不跟大小走""拖动方向反了"这类看起来随机的问题。

你花了一周，说明这里的难点不是行数，而是**行为和时序**。所以本任务的目标只有两条：概念归位，行为逐条等价。

## 现状（`live2d-stage.ts` 596 行，相关区间）

| 行 | 内容 |
|---|---|
| 84-95 | `eyeL/eyeR`、`writeIdx` |
| 110-123 | `headRegion()`（120 / 90 / 0.28 / 0.72 / 1.5） |
| 125-137 | `CoordRuntime`（含 `setOffset` 反号）、`regionSpec()`、`dofListener` |
| 139-145 | `mountDebugOverlay` |
| 266-298 | `baseWidth`、`baseX/baseY`、`tetherOffsetX/Y`、`fit()`、`placeModel()` |
| 299-323 | `applySize()`（含 `MAX_DRAWN_H = 6000` 反推与 baseX 重算） |
| 324-327 | `ResizeObserver` + window resize |
| 328-... | handle 的 `setTetherDof`/`mountDebugOverlay`/`setDebugVisible`/`attach`/`detach`/`resize`/`applyView`/`metrics`/`setCalib`/`calibrated`/`probe.headRegion`/`headBand`/`dispose` |

## 破环：三个注入点

方向一旦固定，循环就变成"两个回调"：

```
createSpace(deps)                →  space
createTether({... regionSpec, setOffset })   →  tether     // 依赖 space 的两个只读入口
space.setRefresh(() => tether.refresh())                    // 反向注入，晚绑定
```

1. `regionSpec`：space → tether（传函数，tether 不存 space 引用）；
2. `setOffset`：tether → space（传函数）；
3. `setRefresh`：space → tether（创建后注入一次）。

外部（外壳）只按 `createSpace → createTether → setRefresh` 三步走，模块之间没有 import 循环。

## 接口

### `frontend/src/live2d/stage/space.ts`

```ts
export const FIT_RATIO = 0.94;

export interface StageModelLike {
    width: number;
    height: number;
    scale: {x: number; set(x: number, y?: number): void};
    position: {x: number; y: number; set(x: number, y: number): void};
}

export interface SpaceDeps {
    app: {screen: {width: number; height: number}; renderer: {resize(w: number, h: number): void}};
    canvas: HTMLCanvasElement;
    model: StageModelLike;
    /** 每次调用都取最新的视图设置（缩放/偏移/微动开关） */
    view(): ViewSettings;
}

export interface Rect {x: number; y: number; w: number; h: number}

export interface Space {
    /** 只重算缩放与 baseX；applySize 内部第一步 */
    fit(): void;
    /** 外壳给宽度（host.clientWidth），完成 fit → 极端高反推 → renderer.resize → canvas 样式 → refresh */
    applySize(width: number): void;
    headRegion(): Rect;
    regionSpec(): RegionSpec;
    placeModel(): void;
    /** 提线位移兜底：入参是 0..1 归一化，内部按原公式反号存 tetherOffsetX/Y */
    setOffset(x: number, y: number): void;
    /** 晚绑定提线的 overlay.refresh；未注入时是空操作 */
    setRefresh(fn: () => void): void;
    baseX(): number;
    baseY(): number;
    metrics(): {w: number; h: number; sx: number; sy: number; cw: number; ch: number; baseX: number; baseY: number};
}

export function createSpace(deps: SpaceDeps): Space;
```

### `frontend/src/live2d/stage/tether.ts`

```ts
export interface TetherDeps {
    internal: InternalModel;
    paramIndex(id: string): number;
    write(idx: number, value: number): void;
    canvas: HTMLCanvasElement;
    /** setDebugVisible(true) 时叠层挂载的目标（外壳的原始 host） */
    host(): HTMLElement;
    regionSpec(): RegionSpec;
    setOffset(x: number, y: number): void;
}

export interface Tether {
    runtime: CoordRuntime;
    tick(): void;
    setDof(lineId: string, dofKey: string, value: number): void;
    debugState(): Record<string, number>;
    onDof(cb: (lineId: string, dofKey: string, value: number) => void): void;
    mountOverlay(popHost: HTMLElement): void;
    setVisible(visible: boolean): void;
    refresh(): void;
    setCalib(calib: Record<string, DofCalib>): void;
    readonly calibrated: boolean;
    dispose(): void;
}

export function createTether(deps: TetherDeps): Tether;
```

`tether.ts` 只做"运行时 + 叠层的装配与生命周期"，24 行几何表、坐标换算、叠层绘制仍留在 `frontend/src/tether/*`（本任务不碰）。

## 实施步骤（每步都要能编译）

1. **只建 space**：新文件 `live2d/stage/space.ts`；stage 改用 `createSpace`，`applySize` 由外壳先算宽度再调用；`refresh` 暂用空函数。`tsc` 必须 0。
2. **只建 tether**：新文件 `live2d/stage/tether.ts`；stage 改用 `createTether`，注入 `regionSpec` 与 `setOffset`（暂未接 space，先指向原变量）。`tsc` 必须 0。
3. **接线**：`createSpace → createTether → space.setRefresh(tether.refresh)`，删掉 stage 里重复的 offset/headRegion 定义。
4. **外壳收口**：`attach/detach/resize/applyView` 改调 `space.applySize(width)`；`ResizeObserver`/window resize 留在外壳（它们依赖宿主 DOM）。
5. **删除旧段**：`fit/placeModel/headRegion/regionSpec/applySize/CoordRuntime/overlay` 全部移出 stage，`stage` 预计 596 → ~380 行。
6. **可选的小额外**（不影响等价性，单独提交）：把 `fit` 里的纯计算抽成 `fitScale(width, baseWidth, viewScale)` 并补 3 条单测。

## 等价性清单（改完逐条自检）

1. `FIT_RATIO = 0.94`，缩放下限 `0.05`，`byWidth = width / model.width * FIT_RATIO`。
2. `fit()` 里 `baseX = width/2 + view.offsetX`；`applySize` 极端高分支里重算一次同样的 `baseX`。
3. `baseY = drawnH + view.offsetY`，`drawnH` 下限 240；`MAX_DRAWN_H = 6000` 超过时按 `k` 反推缩放。
4. `renderer.resize(width, drawnH)` 与 `canvas.style.width/height` 同值；`overlay.refresh()` 在最后。
5. `placeModel()` 每帧 `position.set(baseX + ox, baseY + oy)`，`ox = tetherOffsetX * region.w / 2`，`oy = tetherOffsetY * region.h / 2`。
6. `setOffset(x, y)`：`tetherOffsetX = (x - 0.5) * 2`，`tetherOffsetY = (0.5 - y) * 2`（屏幕 y 向下）。
7. `headRegion`：`drawnH = max(120, model.height || screen.height)`，`h = max(90, min(drawnH * 0.28, screen.height * 0.72))`，`w = h * 1.5`，`top = (baseY || screen.height) - drawnH`，`x = baseX || width/2`，`y = top + h/2`。
8. `regionSpec = {cx, cy, halfW: w/2, halfH: h/2}`。
9. `mountOverlay(popHost)`：`attach(popHost)` + `setVisible(false)`；`setVisible(true)` 时 `attach(options.host)` 再 `refresh()`。
10. `dispose`：先 `overlay.dispose()`，再停 ticker/销毁模型/移除 canvas（顺序不变）。

## 验证

- `tsc` 0 错；`vitest` 31/31；`check-size` 无新增超限；`build.ps1` 0 错。
- 实机清单：
  1. 立绘页模型出现、位置正确；
  2. 「大小」0.2 / 1.0 / 1.6 三档，红框与模型同步缩放（第 7 条最容易漏）；
  3. 「左右 / 上下」±100，模型跟随、不越界异常；
  4. 「参数调试」抽屉打开：红框出现、拖线能动、滑条与几何双向同步；
  5. 「手动接线」弹窗：预提取读数正常（走 `regionSpec`）；
  6. 切到聊天再回立绘：重新挂载、红框默认隐藏；
  7. 拉伸窗口宽度：画布重算、模型不抖、红框跟随。

## 风险与回滚

- 最大风险是 **refresh 时序**：`overlay.refresh()` 依赖 canvas 尺寸已更新，必须留在 `applySize` 末尾；若 space 拆分后把 refresh 移到 resize 之前，红框会画在旧尺寸上。
- 第二风险是 **setOffset 反号**：`CoordRuntime` 的兜底位移方向和屏幕坐标相反，签名不变、公式不改。
- 每步单独 `tsc` + 每 3 步一次 `build + 冒烟`；出问题回滚到上一个提交即可（本任务建议 2 个提交：space、tether+接线）。
