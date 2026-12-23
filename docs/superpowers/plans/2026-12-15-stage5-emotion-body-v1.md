# 阶段 5 情绪→神态映射 v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有身体语义层与 Go↔前端桥之上，加入“12 情绪 + 理智 → 神态命令”的自动映射 v1，按当前 `2 神 / 2 形 / 2 脸 / 9 语义表情` 冻结行为；带迟滞、恢复、降级和优先级保护，并为后续 12 类神目录留出纯配置扩展点。

**Architecture:** 新增 Go 侧 `body_emotion.go`：纯函数 `SelectEmotionBody` 负责规则选择与迟滞，`Kernel.SyncEmotionBody` 负责与 `BodySnapshot`/`BodyVocabulary` 对齐后，通过现有 `DispatchBodyCommand`（`kind=god/face/expr`、`priority=2`、`source="emotion"`）下发语义命令，不直接写坐标系参数。前端只补一处 `setFace` 优先级保护；所有运动仍由 `BodyRuntime`/动态拟真层执行。v1 不自动下发 `form` 命令，避免当前 2 个形的单入口/退出改神语义与自动映射互相拉扯。

**Tech Stack:** Go 1.27.4、Wails v3、TypeScript + Vite、Vitest。沿用现有 `BodyRuntime`/`BodyBridge` 协议，不新增提线、DOF 或渲染执行器。

**Spec:** 本计划以以下文件为准：
- `docs/提线完整框架.md`
- `docs/神态-形态表.md`
- `tether/coordinate-system.json`
- `tether/body-catalog.json`
- `frontend/src/live2d/body/types.ts`
- `frontend/src/live2d/body/runtime.ts`
- `frontend/src/live2d/body/bridge.ts`
- `frontend/src/live2d/body/bridge.ts` 对应测试 `frontend/test/body-bridge.test.ts`
- `body_bridge.go`、`body_bridge_test.go`
- `docs/superpowers/specs/`（若后续补阶段 5 规格；本计划中的映射表即为 v1 行为契约）

**Global Constraints:**
- 不改 `coordinate-system.json` 的线/DOF 数量；所有语义目标最终仍是 `[-1,1]` 归一化值，实际参数由 `BodyRuntime` 合成。
- 神/形/脸不得写 `CaptureLine.x/y`（舞台平移）；`FaceRedLine` 是 `ParamCheek` 的唯一写者；语义表情禁写 15 个身体/头部参数。
- 自动情绪来源固定为 `source="emotion"`、`priority=2`；不得覆盖主动机 `priority=0`，不得改 `profile`。
- v1 不自动发送 `form` 命令；形仍可由主动命令或后续阶段使用。
- 不写记忆、归档或额外状态文件；不新增可执行程序；最终只构建/测试 `bin\betteraibridge.exe`。
- 映射只能下发当前渲染器 `bodyVocab` 中存在的 id；缺失时降级为 `neutral`/空脸部/空表情，不能静默发无效 id。
- 现有“信息统筹”新格式、神态-形态表与阶段 4 代码不回退；Go/前端既有测试须全绿。

**Review Focus:**
1. 12 条情绪规则的 id 全部是 `emotionKeys` 中的键，目标 id 全部属于当前身体目录/语义表情；`reason` 只做阻尼不成为第 13 个神态来源。
2. 迟滞边界：刚好到 20 分、从明显回落到 12 分、两个情绪分差 8 分、最小驻留 2 秒、首次激活立即生效。
3. 命令顺序固定为 `god → face → expr`；被拒绝/未连接时不推进已下发状态，下一轮按 `BodySnapshot` 重试。
4. `setFace` 的优先级保护不会破坏初始化、主动命令与既有身体测试。
5. 所有 `documented mapping` 与代码表一致；阶段 5 状态与 12 类神设计稿分开，不抢跑后续设计。

---

## 阶段 5 v1 行为契约（实现前冻结）

### 输入

- 12 情绪显示值来自 `EmotionEngine.DisplaySnapshot()`（`braineval.go:402`）：`display = (raw - 5000) / 50`，范围约 `[-100,100]`；另取 `reason`（`[-100,100]`）。
- 仅当 `display >= 20`（即原始值 ≥ 6000，显示档位“有一点”）时该情绪才可成为候选；低于 20 的情绪不触发神态。
- 理智阻尼：`reasonFactor = clamp(1 - reason/250, 0.6, 1.4)`；有效强度 `score = display * reasonFactor`。`reason` 只参与排序与释放判断，不单独生成神态。

### 当前 2 神/2 脸/9 表情下的情绪规则（v1 冻结）

| 情绪 id | 中文 | god | face | 语义表情 | 备注 |
|---|---|---|---|---|---|
| joy | 快乐 | neutral | soft_smile | happy | |
| love | 爱意 | neutral | blush | happy | 脸红由 FaceRedLine 负责 |
| pride | 自豪 | confident | soft_smile | smug | |
| anger | 愤怒 | confident | 无 | angry | |
| anxiety | 焦虑 | neutral | 无 | thinking | 当前无语义“担忧”表情 |
| fear | 恐惧 | neutral | 无 | sad | 当前无语义“害怕”表情 |
| sadness | 悲伤 | neutral | 无 | sad | |
| shame | 内疚 | neutral | blush | shy | `shy` 语义表情不写 ParamCheek |
| disgust | 厌恶 | confident | 无 | angry | |
| envy | 嫉妒 | neutral | 无 | sad | v1 近似，待 12 神目录细化 |
| surprise | 惊讶 | neutral | 无 | surprised | |
| confusion | 困惑 | neutral | 无 | thinking | |

- 无候选且已释放：`god=neutral`、`face=无`、`expr=无`。
- `form` 列为未来扩展字段，v1 全部为空，`SyncEmotionBody` 不发 `kind="form"`。

### 选择、迟滞与恢复

- `candidate` = 当前 `display >= 20` 的情绪中 `score` 最大者；同分按 `emotionKeys` 顺序稳定取先。
- 当前已选 `current` 时：
  - `current` 的 `display >= 12` 视为仍有效；候选与当前不同，且候选 `score >= currentScore + 8` 才切换。
  - 候选持续领先不足 margin 时不切换；切换需满足最小驻留 `now - since >= 2s`，首次激活不受驻留限制。
  - 当前情绪 `display < 12` 且无候选达到 20 时，进入释放；释放确认需连续 `now - belowSince >= 10s`，之后回到 neutral 空态。
- 时间一律由调用方传入 `now time.Time`，测试不依赖真实时钟。

### 命令下发

- 顺序：`god` → `face`（需要清除时 `id="none"`）→ `expr`（需要清除时 `id="none"`），全部 `priority=2`、`source="emotion"`。
- 发命令前检查 `bodyVocab.Gods/Faces/Assets`：目标不在词表时降级（god 回退 `neutral`；face/expr 省略并在需要时清除），并记录一次明确拒绝原因。
- 以 `BodySnapshot` 为事实：期望的 `God/Face/ExpressionAsset` 与快照已一致则不重复发；不一致时按上述顺序补齐，同一目标两次重试间隔至少 2 秒。`DispatchBodyCommand` 返回失败（如“渲染器未连接”）时不推进控制器已下发状态。
- 不自动改 `profile`，不发送 `motion`/`profile`/`form`。

---

## Task 0：前置收尾（日期测试与过期文档）

**Files:**
- Modify: `relation_gateway_test.go:28-57`
- Modify: `docs/plans/2026-12-14-后续任务整理.md`
- Modify: `docs/plans/2026-12-14-提线接入设计.md`（只更新进度/状态表述，不改设计结论）
- Modify: `docs/README.md`（补 `提线完整框架.md` / `神态-形态表.md` / 本计划与子代理设计稿入口，若尚缺）

**Interfaces:**
- `TestAppServiceRelationAndDiaryReadOnly(t *testing.T)` 不再依赖固定日期 `2026-12-13`。
- 文档状态：阶段 4 已完成，阶段 5 计划中；情绪数量统一为“12 情绪 + 理智”，不再写“13 情绪”；构建命令统一指向实际脚本 `tools\build.ps1`。

- [ ] **Step 1: 写当前会失败的日期断言测试**

把 `relation_gateway_test.go:28-57` 的固定日期改为从 `now := time.Now()` 生成，例如：
```go
now := time.Now()
day := now.Format("2006-01-02")
// LastSeenAt: now.Format(time.RFC3339)
// DiaryEntry.At: now.Format(time.RFC3339)
// 断言 days 包含 day，并用 days[0] 调 DiaryEntries(days[0])
```
注意：不要只把 `2026-12-13` 换成另一个硬编码日期；测试必须随运行日成立。

- [ ] **Step 2: 运行旧行为对照并确认目标**

Run: `toolchain\go\bin\go.exe test -run TestAppServiceRelationAndDiaryReadOnly . -count=1`
Expected: 修改前在当前日期（非 2026-12-13）失败于 `DiaryDays`；修改后的 Step 3 通过。

- [ ] **Step 3: 更新过期文档（只改事实状态）**

至少更新：
- `docs/plans/2026-12-14-后续任务整理.md`：阶段 4 状态从“未开始”改“已完成（见阶段 4 记录）”；阶段 5 改“计划中（见本计划）”；“13 情绪值”改“12 情绪 + 理智”；构建命令改 `tools\build.ps1`；已知失败项若已修复则注明。
- `docs/plans/2026-12-14-提线接入设计.md` 的阶段状态表按实际进度更新，不改 27 DOF/神形结论。
- `docs/README.md` 补框架与神态表链接；子代理设计稿完成后补其链接。

- [ ] **Step 4: 验证文档与日期测试**

Run: `toolchain\go\bin\go.exe test -run TestAppServiceRelationAndDiaryReadOnly . -count=1`
Expected: PASS。再执行 `git diff --name-only` 自查无代码外意外文件改动。

---

## Task 1：Go 情绪→神态规则与纯BAB主页（含单元测试）

**Files:**
- Create: `body_emotion.go`
- Create: `body_emotion_test.go`

**Interfaces:**
```go
type BodyEmotionTarget struct {
    Emotion         string
    God             string
    Face            string
    ExpressionAsset string
}

type bodyEmotionRule struct {
    God    string
    Face   string
    Expr   string
}

// bodyEmotionRules 必须覆盖 emotionKeys 的全部 12 项。
var bodyEmotionRules = map[string]bodyEmotionRule{ ... }

// SelectEmotionBody 只做纯计算：不访问 Kernel、不写状态。
// seen=true 表示输入可参与自动映射；运行期由调用方传入当前时刻与渲染器词表。
func SelectEmotionBody(display map[string]float64, reason float64, now time.Time) (BodyEmotionTarget, bool)
```
实际实现可把迟滞状态放在 `bodyEmotionController`（见 Task 2），但纯选择/阈值函数必须可单测，不依赖全局时钟。

- [ ] **Step 1: 写失败测试**（`body_emotion_test.go`）

覆盖：
1. `bodyEmotionRules` 的键集合与 `emotionKeys` 完全一致；每条规则的 god/face/expr 属于 v1 约定集合。
2. 阈值：display 19.9 不选；20 选；空表返回 false。
3. 主导选择：joy=30、fear=80 时选 fear；`DisplaySnapshot` 的负值/低于 5000 的情绪不参与正向选择。
4. 理智阻尼：同一情绪在 reason=+100 的 `score` 低于 reason=0，低于 reason=-100；公式符合 `clamp(1-reason/250,0.6,1.4)`（+100→0.6，-100→1.4）。
5. 同分稳定顺序按 `emotionKeys`。

- [ ] **Step 2: 运行测试确认失败**

Run: `toolchain\go\bin\go.exe test -run 'TestBodyEmotion' . -count=1`
Expected: 编译失败/断言失败（新实现尚不存在）。

- [ ] **Step 3: 最小实现 `body_emotion.go`**

实现规则表、归一化显示值读取、`reasonFactor`、候选选择与导出的纯选择函数；不得在纯函数里调用 `time.Now()` 或发命令。

- [ ] **Step 4: 运行测试通过并格式化**

Run: `toolchain\go\bin\gofmt -w body_emotion.go body_emotion_test.go && toolchain\go\bin\go.exe test -run 'TestBodyEmotion' . -count=1`
Expected: PASS。

---

## Task 2：Kernel 情绪驱动、迟滞、命令下发与定时同步

**Files:**
- Modify: `body_emotion.go`（控制器与 `Kernel.SyncEmotionBody`）
- Modify: `kernel.go`（Kernel 新增 `bodyEmotion *bodyEmotionController` 字段并在 `NewKernel` 初始化）
- Modify: `main.go`（在现有 300ms/心跳 goroutine 附近增加可退出的 1 秒情绪同步 ticker；退出条件沿用 `quitting.Load()`）
- Modify: `body_bridge_test.go` 或新建 `body_emotion_integration_test.go`

**Interfaces:**
```go
type bodyEmotionController struct { ... } // 仅存迟滞与重试状态，锁由 Kernel.bodyMu 或独立 mutex 保护

// SyncEmotionBody 读取当前情绪显示值与 Renderer 词表/快照，
// 必要时按 god -> face -> expr 下发命令。返回是否发生了新的下发与拒绝原因。
func (k *Kernel) SyncEmotionBody(now time.Time) (changed bool, reason string)
```
- 在 `main.go` 的 goroutine 中每秒调用 `kernel.SyncEmotionBody(time.Now())`；在 `SendChat` 完成记录/回复后也主动调用一次，让情绪刺激后状态不必等到下一次 tick。
- 控制器逻辑：
  - 选择当前情绪、维护 `current/candidate/since/belowSince`；
  - 计算目标 `God/Face/ExpressionAsset`，做词表降级；
  - 与 `k.bodySnapshot` 比对，按顺序发 `BodyCommand`；同一目标重试间隔 ≥2s；
  - 若 `DispatchBodyCommand` 返回 false，不更新已下发状态并保留可重试原因；
  - 不发送 `form/motion/profile`。
- 初始化/加载：`NewKernel` 创建控制器；`SyncEmotionBody` 在 `k.emotion == nil` 或 `!k.bodyLoaded` 时安全返回，不 panic。
- 前端若尚未上报 vocabulary（`k.bodyLoaded=false`），不发任何命令，等待首次 `/body/report`。

- [ ] **Step 1: 写失败测试**

至少覆盖：
1. 迟滞：当前 joy score 50，fear score 55（差 <8）不切换；fear score 60 且驻留≥2s 才切换；首次激活立即生效。
2. 释放：当前情绪从 20 掉到 11，10 秒内保持；≥10s 后回到 neutral/none/none。
3. 降级：vocabulary 只有 gods=`neutral,confident`、faces=`soft_smile,blush`、assets=`happy,sad` 时，fear 目标 expr=`sad` 正常；目标 expr 缺失时只发 god/face，并清除旧 expr。
4. 命令顺序与字段：god→face→expr，`priority=2`、`source="emotion"`。
5. 未连接：`SetBodyEmitter(nil)` 时 `SyncEmotionBody` 不推进状态，返回原因含“渲染器未连接”；随后设置 emitter 可重试成功。
6. 快照对齐：`BodySnapshot{God:"neutral",Face:"",ExpressionAsset:""}` 已匹配 neutral 空态时不重复发送；snapshot 变化后按需补齐。

- [ ] **Step 2: 运行测试确认失败**

Run: `toolchain\go\bin\go.exe test -run 'TestBodyEmotion|TestSyncEmotionBody' . -count=1`
Expected: FAIL（控制器/方法尚不存在）。

- [ ] **Step 3: 实现控制器与 kernel/main 接线**

实现 `body_emotion.go` 控制器及 `SyncEmotionBody`；在 `kernel.go` 中新增字段/初始化；在 `main.go` 现有 goroutine 区域加入 1 秒 ticker（`if quitting.Load() { return }`）。确认 `SendChat` 在合适位置调用一次同步，且不改变 prompt 文本或记忆写入逻辑。

- [ ] **Step 4: 运行测试与 vet**

Run: `toolchain\go\bin\gofmt -w body_emotion.go kernel.go main.go`，然后
`toolchain\go\bin\go.exe test -run 'TestBodyEmotion|TestSyncEmotionBody|TestBody|TestParseReplyBody|TestBodyVocabulary|TestBuildPrompt' . -count=1`
以及 `toolchain\go\bin\go.exe vet ./...`
Expected: 全部 PASS，无 vet 输出。

---

## Task 3：前端 `setFace` 优先级保护（防止低优先级自动情绪覆盖主动脸）

**Files:**
- Modify: `frontend/src/live2d/body/runtime.ts:275-287`（`setFace`）
- Modify: `frontend/src/live2d/body/bridge.ts`（face 分支传 `{ priority: cmd.priority }`）
- Modify: `frontend/test/body.test.ts` / `frontend/test/body-bridge.test.ts`（按实际测试分组放置）

**Interfaces:**
```ts
setFace(idOrAlias: string | null, options: BodyRequestOptions = {}): boolean
```
- BodyRuntime 增加脸部优先级状态（例如 `private facePriority = 2`）；`setFace` 默认 `options.priority` 按现有 `clampPriority` 取默认 2。若 `priority > this.effectivePriority()` 返回 `false`；清除（`null`）同样受优先级保护。
- 保持 `setFace` 清除 `assetLayer.manualExpression` 的既有行为；命令顺序已保证之后紧跟 `expr` 恢复语义表情。
- `setGod`/`enterForm` 不因脸部优先级造成不可恢复状态：切换神后仍保持既有脸部语义；若需要重置 `facePriority`，仅在新 god 优先级高于/等于时按现有 `effectivePriority` 逻辑处理，不改变手动机既有测试预期。
- bridge 的 `face` 分支调用 `body.setFace(id, { priority })`；`id` 为空时传 `null`。

- [ ] **Step 1: 写失败测试**
  - 主动机（priority 0）先设 god，再设 face（priority 0）；随后低优先级 emotion face（priority 2）应被拒绝，且 `snapshot().face` 不变。
  - 低优先级设置的脸被高优先级（0）清除可成功；反向（高优先级脸被低优先级清除）拒绝。
  - bridge 应用 `face` 命令时确实传入命令 priority（用现有 fake stage/事件断言实现或 spy）。
  - 现有 `body` / `body-assets` 测试中所有无 priority 参数的 `setFace` 调用保持 PASS。

- [ ] **Step 2: 运行前端测试确认失败**

在 `frontend` 目录使用项目既有 Node 工具运行：
`npx tsc --noEmit` 与 `npx vitest run test/body.test.ts test/body-bridge.test.ts`
Expected: 新用例断言失败（`setFace` 忽略 priority）。

- [ ] **Step 3: 实现并重跑**

修改 `runtime.ts` 与 `bridge.ts` 后运行：
`npx tsc --noEmit && npx vitest run`
Expected: 全部前端测试 PASS（当前基线 102 项，新增用例后应更多）。

---

## Task 4：文档同步（阶段 5 契约与状态）

**Files:**
- Create: `docs/plans/2026-12-15-阶段5-情绪到神态映射-v1.md`（或等价命名；记录映射表、公式、迟滞、命令顺序、降级、非目标）
- Modify: `docs/提线完整框架.md`（在“后续设计约束/状态”中注明阶段 5 v1 已按本计划进入实现，仍只下发语义命令）
- Modify: `docs/神态-形态表.md`（补“阶段 5 v1 自动映射建议采用当前 2 神基线；12 类神设计稿落地后替换规则表”的链接/说明，不改原有设计数据）
- Modify: `docs/plans/2026-12-14-后续任务整理.md`（阶段 5 状态更新，并链接本计划/映射文档）
- Modify: `docs/README.md`（补本计划与映射文档入口）

- [ ] **Step 1: 写契约文档**，逐字核对映射表与 `bodyEmotionRules`、阈值 20/12、margin 8、驻留 2s、释放 10s、reasonFactor 公式、命令顺序、v1 不自动 form 的决策与理由。
- [ ] **Step 2: 与 12 类神设计稿解耦**：若子代理交付稿已存在，仅在文档中写清“设计稿用于阶段 6 扩充目录；阶段 5 v1 规则仍是当前 2 神基线”，不修改设计稿。
- [ ] **Step 3: 文档 diff 自查**（无自相矛盾日期/数量/命令路径；链接为相对路径）。

---

## Task 5：全量验证与主程序实机验收

**Files:**
- 不新增程序；验证产物仅为 `bin\betteraibridge.exe`
- 检查/清理旧的临时文件 `bin\betteraibridge-stage4.exe`（若仍存在，确认后删除，保留主程序）

- [ ] **Step 1: Go 全量测试与静态检查**

Run:
`toolchain\go\bin\go.exe test ./... -count=1 -ldflags '-X betteraibridge.appVersion=0.7.0'`
`toolchain\go\bin\go.exe vet ./...`
`toolchain\go\bin\gofmt -l .`
Expected: 全部 PASS；`gofmt -l` 无业务 Go 文件输出。若仍有与阶段 5 无关的既有失败，记录精确测试名与原因，不得静默忽略。

- [ ] **Step 2: 前端类型检查、单测、构建**

在 `frontend` 目录运行项目现有脚本（`npx tsc --noEmit`、`npx vitest run`、`npx vite build`；Node 使用项目已有 `D:\node\node.exe` 环境配置）。
Expected: 全部 PASS，Vite 仅允许既有 chunk 大小警告。

- [ ] **Step 3: 重建主程序**

运行 `powershell -File tools\build.ps1`（脚本会关闭正在运行的 `betteraibridge` 实例；先确认无未保存状态）。确认产出 `bin\betteraibridge.exe` 版本 0.7.0、带图标/清单资源，且没有额外测试 exe 留在 `bin`。

- [ ] **Step 4: 实机验收清单**

启动 `bin\betteraibridge.exe`，确认：
1. 打开面板/身体视图，前端上报 `/body/report`，`bodyLoaded` 为真后自动同步不报错；
2. 通过对话或现有情绪调试方式制造至少两组高情绪（如 joy 与 fear），观察神/脸/语义表情随迟滞切换、回落后恢复 neutral；
3. 主动机 `<<body:...>>` 与 P0 命令期间自动情绪不抢占主动脸/神；
4. 关闭窗口后进程退出正常，不写额外文件、无 panic/重复日志。
5. 测试结束关闭测试进程；若用户正在使用实例，保留其状态并在交付说明中注明构建脚本曾关闭的实例。

---

## 执行与交接

计划完成并经用户审阅后再实现；执行方式二选一（推荐子代理驱动）：
1. **Subagent-Driven（推荐）**：每个 Task 派新的子代理实现、审查后再进入下一个 Task。
2. **Inline Execution**：在当前会话按 Task 顺序执行，并在检查点复核。

`god-form-designer` 子代理已交付 `docs/plans/2026-12-15-12类神与形设计稿.md`（12 神 / 20 形 / 2 脸，附录 A 为可落盘 JSON），不属于本计划实现范围；该稿由用户审阅后，再另立阶段 6 计划扩充 `tether/body-catalog.json` 并替换 `bodyEmotionRules` 的目标 id。设计稿 §4.9 指出的优先级/口型/语义表情重叠与 `cancelForm` 等待确认项，在阶段 6 规划时逐项裁决。
