# live2d-stage.ts 概念分析（拆分前置）

对象：`frontend/src/live2d-stage.ts`，1177 行（`Measure-Object` 计 1122 行非空）。
目的：按"概念 → 子概念"定文件边界与大小，替代此前"每个文件 ≤300 行"的硬切法。

---

## 1. 这个文件实际在说的是什么

一句话：**把"一台 Live2D 舞台"从启动到销毁的全过程，连同它的每帧装配，写在一个函数里。**

`mountLive2DStage(options)` 一个 900 行的函数体内，按出现顺序堆了九件事：

| # | 概念 | 行区间 | 行数 | 一句话 |
|---|---|---|---|---|
| 1 | 契约 | 23-162 | 140 | 对外类型：`StageAction`、`ExpressionSpec`、`ViewSettings`、`Live2DStageHandle` |
| 2 | 启动 | 163-241 | 79 | 预检 WebGL2 → 等运行时 → import 引擎 → 建 app/canvas → 装模型 |
| 3 | 会话 | 243-391 | 149 | 拿 `internalModel`，关 idle/呼吸/lipSync，建参数访问门禁 |
| 4 | 语音 | 392-429, 520-531 | 50 | analyser → dBFS → 嘴型目标值 → 缓动写入 |
| 5 | 表情 | 431-518 | 88 | 表情表 + 异步加载 exp3 → `beforeModelUpdate` 混合缓动 |
| 6 | 微动 | 533-568, 707-744 | 74 | 眨眼/视线/漂移状态机（`AUTO_BLINK=false` 时只跑漂移） |
| 7 | 提线 | 570-618, 834-865 | 81 | `CoordRuntime` + 调试叠层 + 几何回调 + 标定注入 |
| 8 | 探测 | 619-766, 1091-1129 | 187 | 定帧渲染 → 像素快照 → 参数元信息 → 能力表 |
| 9 | 空间 | 566-586, 766-827, 866-906 | 132 | 基准点/缩放/画布尺寸/头部活动区/ResizeObserver |
| 10 | 每帧装配 | 702-753 | 52 | 清掩码 → 微动 → runtime.tick → placeModel → 清掩码 |
| 11 | 外壳 | 828-1177 余下 | ~120 | handle 字面量、attach/detach、WebGL lost、dispose |

**关键发现（决定边界）**

1. **"每帧装配"是一个独立概念**，不是任何模块的内部细节。它的价值全在**次序**：先清掩码、再让微动声明、`runtime.tick()` 覆写、`placeModel()` 绝对定位、最后清掩码。写进任何一个叶子模块都会把次序藏起来，所以单独成文件 `frame.ts`（短，但是概念）。
2. **"会话"是两个子概念**：引擎矫正（怎么把第三方引擎调成我们要的样子）与参数访问（怎么安全地读写参数）。它们都被所有表现层依赖，天然是一个内聚单元；硬拆成两个文件只会让 6 个模块各多一行 import。
3. **"探测"是最大的单概念（187 行）**，内部有两个子概念：`定帧取像素`（shot/reset/writes）与 `事实枚举`（paramInfo/paramIds/capabilities）。**不必拆**——它们共用 `probeDefaults`，拆开就要把这张表提到外面，反而多一层。
4. **"外壳"不是概念，是胶水**：handle 的 30 个方法全是"转发给某个概念"。它的行数正比于功能数量，不随拆分下降；它必须留在最外层，且**允许它长**。
5. **"空间"与"提线"互相依赖**：提线的 `placeModel` 要 `headRegion()`（空间的输出）；空间的 `applySize` 要 `overlay.refresh()`（提线的输出）。这是一对**必须同层、单向初始化**的概念——先 space 后 tether，把 tether 的 refresh 作为回调注入 space。

## 2. 概念树

```
Live2D 舞台
├─ 契约（types）                    对外类型与 handle 形状
├─ 启动（boot）                     运行时/渲染器/模型
├─ 会话（session）                  引擎矫正 + 参数访问
│   ├─ 引擎矫正                     idle 组 / 呼吸 / lipSync
│   └─ 参数访问                     id 解析、掩码、写入门禁、元信息
├─ 表现（performance）
│   ├─ 动作（motion）               队列 / 打断 / 播放计数
│   ├─ 表情（expression）           表 / 加载 / 混合缓动
│   ├─ 语音嘴型（voice）            analyser / dBFS / 缓动
│   └─ 微动（micro）                眨眼 / 视线 / 漂移
├─ 空间（space）                    缩放 / 像素尺寸 / 活动区
├─ 提线（tether）                   runtime / 叠层 / 几何回调 / 标定
├─ 探测（probe）                    定帧快照 / 事实枚举
├─ 每帧（frame）                    装配次序
└─ 外壳（stage）                    handle / attach / lost / dispose
```

## 3. 落地：概念 → 文件（大小由概念决定）

| 文件 | 概念 | 预估行 | 依据 |
|---|---|---|---|
| `live2d/stage/types.ts` | 契约 | ~150 | 原 23-162 原样搬，只加导出 |
| `live2d/stage/boot.ts` | 启动 | ~110 | 含常量与 `StageBoot` 返回值 |
| `live2d/stage/session.ts` | 会话 | ~165 | 矫正 72 + 参数 76 + 嘴型连线 17（嘴型连线属"引擎改造"） |
| `live2d/stage/motion.ts` | 动作 | ~100 | 队列 + handle 两个方法 |
| `live2d/stage/expression.ts` | 表情 | ~130 | 层 + handle 三个方法 |
| `live2d/mouth/voice.ts` | 语音 | ~85 | 读数 + 缓动 + handle 三个方法 |
| `live2d/stage/micro.ts` | 微动 | ~95 | 状态 + 帧内分支 + `debugIdle` |
| `live2d/stage/space.ts` | 空间 | ~155 | fit/place/applySize/attach/detach/resize/applyView/metrics + headRegion |
| `live2d/stage/tether.ts` | 提线 | ~130 | runtime/overlay/dof/calib + handle 五个方法 |
| `live2d/stage/probe.ts` | 探测 | ~190 | 单概念允许长（见 §5） |
| `live2d/stage/frame.ts` | 每帧 | ~60 | 装配次序 + 掩码 |
| `live2d/stage.ts` | 外壳 | ~150 | 组装、handle 委托、WebGL lost、dispose |
| `live2d/index.ts` | 出口 | ~15 | `mountLive2DStage` / `isLive2DSupported` / `prefetchLive2D` / 类型 |

`live2d-stage.ts` 降为 3 行 re-export（保留旧 import 路径不断）。

**合计 ≈ 1340 行**，比原始 1177 多约 14%——全部是 import 与文件头 docblock，属预期开销。

**最大 190，最小 60，中位 ~110。** 没有为凑整而拆出的"半个概念"。

## 4. 依赖方向（决定初始化顺序）

```
types ← 全部
boot → session → {motion, expression, voice, micro, probe}
                  space ⇄ tether（space 先建，tether.refresh 注入 space）
{micro, space, tether} → frame
frame + 全部 → stage（handle 装配）
stage → index
```

- 叶子模块只依赖 `types` 与构造参数，**不 import 兄弟模块**；兄弟协作全在 `stage.ts` 里用回调连接。
- `probe.ts` 需要"停 ticker / 手动推进一帧"：由 stage 传 `pauseTicker/resumeTicker` 回调，probe 不认识 `app`。
- `space.ts` 需要 `overlay.refresh()`：构造时传 `onLayout?: () => void`，stage 里接 tether。

## 5. 关于"允许一个概念长"

`probe.ts`（190）与 `space.ts`（155）超过 150，但它们都**没有第二个可命名的子概念**：

- probe 的 `shot` 与 `paramInfo/paramIds` 共用 `probeDefaults`，拆开就要把这张表外提，属于为指标而拆；
- space 的 `fit/placeModel/applySize` 共用 `baseX/baseY/scale`，`attach/detach/resize` 是同一状态的生命周期。

因此规则应是：**先问"这里有没有两个概念"，再问"它多长"**。一个概念 190 行可以接受；两个概念混在 120 行里也必须拆。

## 6. 对现有约定的修订建议

`文档\开发约定.md` §3 现为"新文件 ≤300、冻结上限只减不增"。建议改为：

1. **第一判据是概念**：每个文件头 docblock 的第一行必须能用一句话说清"这个文件是哪个概念"；说不清就不该存在。
2. **软阈值 200**：超过时自问"是否装了两个概念"；是则拆，否则在 docblock 写一句为什么它是一个概念。
3. **硬阈值 400**：超过 400 必须拆，或在台账记一条例外（谁批的、为什么）。
4. **`check-size.ps1` 改口径**：不再冻结行数，改为 200 警告、400 失败，并打印每个文件的 docblock 首行，让"概念"和"行数"一起呈现。
5. 已存在的 `main.ts`（1033，组装器）与 `live2d-stage.ts`（拆分中）保留例外，拆分完成后 `main.ts` 例外继续、`live2d-stage.ts` 归零。

## 7. 与前一版计划的差异

| 前一版（8 任务，≤300） | 本版（概念优先） |
|---|---|
| 按"行数够不够小"切，probe 硬塞进 170 | probe 190 不拆，因为只有一个概念 |
| 把"每帧装配"藏在 micro/layout 里 | 单独 `frame.ts`，把次序显性化 |
| session 被拆成 engine + params 两个文件 | 合并为 session（同一内聚单元） |
| 组装器压到 ≤400，Task 8 再压 ≤300 | 组装器保留 ~150，无"再拆"任务；handle 是胶水，允许随功能增长 |
| 任务 8 个 | 任务 7 个（见修订后的计划） |
