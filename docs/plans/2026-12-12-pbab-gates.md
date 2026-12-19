# PBAB 门：实现计划（2026-12-12）

> 模型定稿见 `docs/plans/2026-12-12-pbab-four-frameworks.md` §10（10.1–10.8）。
> 本文件只排施工顺序、文件与验收，不再讨论概念。

## 0. 一句话目标

让「换选」真正改变某个智能体走哪扇门：默认槽位（system/placeholder）+ 占有人 + 采用者三层路由，先打通 `tts`（system）与 `tools.web`（placeholder）两扇门，其余门只声明、不接口化。

## 1. 施工顺序（四步，按轮次）

| 步 | 内容 | 产物 | 验收 |
|---|---|---|---|
| G0 | 声明 + 存储 + 路由纯函数 | `gate_registry.go`、`gate_store.go`、`gate_book.go`、`gate_route.go` + 单测 | 路由打表全绿；`gates.json` 读写幂等；空采用者=默认槽位 |
| G1 | 调用通道 + 两扇门 | `gate_api.go`、`gate_system.go`、AppService 包装 + 单测 | `POST /v1/gates/tts` 走系统实现；`tools.web` 无占有人时返回明确失败；审计行/限流桶生成 |
| G2 | 框架接线 + UI | 启用占用/停用释放、清单校验、PBAB 门行 badge 与换选、设置页门栏 | 两个门模组不能同时占 `tts`；换选只对 single+system 出现；占位门显示「全员」 |
| G3 | 端到端 + 文档 | 测试包 `framework-gate-demo`、手工验收记录、协议文档 §4.9、台账 | 换选后 `tts` 路由改变（日志可证）；卸载回落；全量门禁绿 |

每步结束都跑：`gofmt`、`go vet .`、`go test -ldflags "-X betteraibridge.appVersion=0.7.0" .`、`tsc --noEmit`、`vitest`、`tools/build.ps1`，并追加台账。

## 2. G0：声明、存储、路由

### 2.1 静态门清单 `gate_registry.go`

```go
type GateKind string // single | multi
type GateSlot string // system | placeholder

type GateSpec struct {
    Name       string   // tts
    Kind       GateKind
    Slot       GateSlot
    Version    int      // 系统契约版本；placeholder 允许 0
    Verb       string   // speak / recognize / search ...
    Description string
}

var gateSpecs = []GateSpec{ ... } // §10.3 九扇门
func GateSpecByName(name string) (GateSpec, bool)
func KnownGates() []string
```

- 九扇门一次声明完；只有 `tts` 与 `tools.web` 标 `Implemented: true`，其余标“只声明”。
- `version`：system 门从 1 起；placeholder 门 `0`（未冻结）。

### 2.2 存储 `gate_store.go`

```go
type gateState struct {
    Adopters []string `json:"adopters,omitempty"`
}
type gatesFile struct {
    Version int                  `json:"version"`
    Gates   map[string]gateState `json:"gates"`
}
func (s *Store) gateStates() gatesFile            // 读 + 默认
func (s *Store) saveGateStates(f gatesFile) error // 原子写
func (s *Store) SetGateAdopters(name string, slugs []string) error
```

- 文件：`<root>/gates.json`，权限 0600。
- 只存采用者；不存占有人（重启由已启用模组重新占）。
- 写前校验：门存在、kind=single、slot=system、slug 都在 `agents.json` 里。

### 2.3 运行时 `gate_book.go`

```go
type gateOccupant struct {
    Module string
    Version int
}
type gateBook struct {
    mu sync.Mutex
    occupants map[string]gateOccupant // 门 → 模组
}
func (s *Store) occupyGate(name, module string, version int) error // 冲突/版本
func (s *Store) releaseGate(name, module string)                    // 只释放自己的
func (s *Store) gateOccupantOf(name string) (gateOccupant, bool)
```

- 冲突文案：`tts 已被 framework-gate-a 占用`。
- 版本不符：`tts 契约 v2，模组声明 v1`（`GateSpec.Version` vs 模组 `gates.version`）。

### 2.4 路由纯函数 `gate_route.go`

```go
type GateRoute struct {
    Slot   string // system | module | missing
    Module string // slot=module 时
    Reason string // owner-down / no-owner / placeholder-missing
}
func ResolveGate(spec GateSpec, occupant gateOccupant, hasOccupant bool, agent string, adopters []string) GateRoute
```

- 实现 §10.2 的七行表；**不读文件、不持锁**，便于打表测试。
- 调用方负责取 occupant/adopters 再传入。

### 2.5 单测

- `gate_route_test.go`：七行 × 有/无 system；采用者为空；multi。
- `gate_store_test.go`：读写幂等、未知门、非 single 门拒绝、非法 slug 拒绝、agents.json 删人后剪采用者。
- `gate_book_test.go`：占用/冲突/释放/版本不符。

## 3. G1：调用通道与两扇门

### 3.1 通道 `gate_api.go`

- 路由：`POST /v1/gates/<name>`，body `{"agent":"slug","verb":"speak","args":{...}}`。
- 鉴权：v1 **只接受启动器内部 token**（引擎 token），不发给模组；模组要调门，后续单独开 mTLS 或门专用 token。
- 流程：取 spec → 取 occupant/adopters → `ResolveGate` → 执行（system 适配器或转发占有人 HTTP）→ 审计 → 限流。
- 审计：`gate <name> agent=<slug> route=system|module|missing`。
- 限流：桶 `gate|<name>`，与模组 RPC 桶分开；system 路径同样计数。
- 失败：`placeholder` 无占有人 → 503 + `tools.web 未开放（占位门，还没有模组提供）`；`system` 门占有人没在跑 → 回落 system + 审计。

### 3.2 系统适配器 `gate_system.go`

- 先只做 `tts`：`speakGate(agent, text, voice)` 调 `AppService.synthesize`（`tts.go:91`），返回 `{ok, file|url, ms}`。
- `tools.web` 不做系统实现（占位）：只负责“有占有人就转发、没有就失败”。
- 其余门只登记 spec，调用时返回 `not implemented`，避免假实现。

### 3.3 转发占有人

- single：`POST http://127.0.0.1:<port>/v1/gates/<name>`，带 `X-Bab-Module` + 模组 token（复用模块 RPC 的鉴权头），超时 15s（tts 30s）。
- 失败映射：连接失败 → `owner-unreachable`，返回 503；不自动改路由，下一次调用重新查表（回落逻辑只按“不在跑”判定）。

### 3.4 单测

- `gate_api_test.go`：stub 模组 httptest 占 `tts`，`/v1/gates/tts` 转发成功；停掉 stub 后回落 system；`tools.web` 无占有人 503 文案；`gate|tts` 桶超限 429。

## 4. G2：框架接线与 UI

### 4.1 启用/停用

- `SetModuleEnabled`：启用且 `framework.gates.provides` 非空 → 逐个 `occupyGate`；任一冲突 → 启用失败并回滚已占的门。
- 停用/崩溃清理：`releaseGate`。
- 卸载：`releaseGate` + 清空该门采用者 + 审计。
- 安装：`provides` 必须在 `KnownGates()` 里，否则安装失败并列出可用门；`gates.version` 与 spec 比对，不符则拒绝（占位门允许 0）。

### 4.2 UI

- `frontend/src/panel/mods/page.ts` 门模组行 badge：
  - 替换型：`门：tts（系统门）· 2/4 个智能体`
  - 填充型：`门：tools.web（占位门，未开放）· 全员`
- `frontend/src/panel/mods/gate_select.ts`：复用 `select.ts` 的弹层，选项旁标「系统 / 新门」；只对 single+system 门出现；multi/placeholder 按钮 disabled + title 说明。
- `AppService.Gates()` 返回 `[{name, kind, slot, version, occupant, adopters, agents}]`；`AppService.SetGateAdopters(name, slugs)`。
- 设置页新增「门」只读栏：门 / 默认槽位 / 占有人 / 采用者。

## 5. G3：端到端与文档

- 测试包 `framework-gate-demo`：`framework.type=unbound`，`gates.provides=["tts"]`，起一个 stub HTTP 服务返回假音频；装两个同门模组 → 第二个启用失败。
- 手工：给「枫」换选到门模组 → 触发一次 `Speak`（或 `/v1/gates/tts`）→ 审计 `route=module`；停模组 → 再调 `route=system reason=owner-down`。
- 文档：`docs/module-protocol.md` 新增 §4.9「门（gates）」状态表与调用契约；设计文档 §10 标“已实现”；台账追加。
- 全量门禁 + build。

## 6. 风险与取舍

| 风险 | 处理 |
|---|---|
| 门调用递归（模组占 tts 又调 tts） | 占有人不参与自己的门路由：转发时不带 agent 或直接拒绝，审计 `reason=self-call` |
| system 门拿不到“当前智能体” | 门调用必须带 agent；内核侧调用时统一从当前会话取 slug，取不到则拒绝（不猜） |
| 多播门顺序不确定 | 按启用顺序记录 `occupiedAt`，显式排序；文档写明 |
| 采用者指向已删智能体 | 读 `gates.json` 时与 `agents.json` 求交，写回清理 |
| placeholder 门被“假实现” | 未标 `Implemented` 的门，调用直接 501，不做半成品 |
| 引擎 token 外泄 | `/v1/gates` 只监听 127.0.0.1，只接受内部 token；模组不持有 |

## 7. 需要你确认的三点

1. `/v1/gates/<name>` v1 只给启动器内部用（模组暂时不能调门），可以吗？
2. 先只接口化 `tts` 一扇 system 门 + `tools.web` 一扇 placeholder 门，其余只声明——够不够验证“换选”？
3. 设置页的「门」栏放“设置 → 门”独立一栏，还是并入“设置 → 服务”？我倾向独立一栏（只读）。

## 8. 排期与停点

- G0+G1 一轮（先让路由/调用可测，不碰 UI）；
- G2 一轮（接启用与 PBAB）；
- G3 半轮（E2E + 文档 + 构建）。
- 每步结束把数字发你，再进下一步；门禁不过不上报“完成”。

## 9. 实施记录（2026-12-12 ~ 13）

- **G0 已实现**：`gate_registry.go`（9 扇门登记）、`gate_store.go`（`gates.json` 采用者，删智能体剪枝）、`gate_book.go`（运行时占有人/幂等/冲突/契约版本）、`gate_route.go`（七行路由表）。测试 `gate_route_test.go`、`gate_book_test.go`、`gate_store_test.go`。
- **G1 已实现**：`CallGate`（限流 `gate|名` 240/分钟、审计 `gate …`）、模块转发 `POST /v1/gates/<name>`（`X-Bab-Module`+token）、系统门只落 `tts → synthesize`；其余 `Implemented=false` 报「还没有系统实现」。测试 `gate_system_test.go`、`gate_wiring_test.go`。
- **G2 已实现**：清单 `gates` 声明校验（非绑定类、已声明、不重复）、启用/启动占门（失败回滚）、停用/卸载释放、`ModuleGates` 视图与 `SetGateAdopters`、PBAB 门行 badge + 换选浮层（`mods/gate_select.ts`）。
- **与计划的差异**：
  1. `framework.type` 不新增 `gate`，门模组就是 `unbound`（`gate` 只是读入别名，校验只认四类）。
  2. 采用者只对 `single+system` 门存；`multi` 门不存采用者（全员可占），PBAB 只对单播门出「换选」。
  3. 自调用（门模组转发又调同名门）v1 未做拦截，记入未决：`/v1/gates` 不支持嵌套转发，门模组调用同名门时按「占有人优先」会递归，G3 再补 `self-call` 拒绝。
- **门禁（2026-12-13 00:04）**：`go test` 全量 ok 15.5s；tsc 0；vitest 33 passed；`tools/build.ps1` 产物 17,867,264 B（2026-12-13 00:04:20）。
