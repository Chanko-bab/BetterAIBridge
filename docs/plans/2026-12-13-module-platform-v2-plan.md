# 模组平台 v2 实施计划（W1–W6）

> **For agentic workers:** 按任务顺序执行；每个 W 完成后**停止并报告**，等指令再继续下一个 W。步骤用 `- [ ]` 跟踪。

**Goal:** 兑现模组清单里的依赖声明，补齐门冲突/设置/栏/观测四个可解释面，并给前端加一层回归网；全部为优化项，不改变四类框架与门 v1 语义。

**Architecture:** 六条互相独立的增量：deps 在安装流水线里插一段「计划→下载→校验→安全解包→落盘」；门冲突是只读扫描 + 文案；设置只加视图字段；栏协议把硬编码的 `page.ts` 改成注册表驱动 + 运行时 `page.json`；观测加导出与日文件；UI 自动化分纯函数与 CDP 两层。

**Tech Stack:** Go 1.x（`archive/zip`、`net/http`、`crypto/sha256`）、TypeScript、Wails v3 bindings、vitest、Playwright（devDependency）、PowerShell 门禁脚本。

**Spec:** `docs/plans/2026-12-13-module-platform-v2-design.md`（权威；本计划实现它）

## 进度

| W | 状态 | 完成时间 | 门禁 |
|---|---|---|---|
| W1 依赖 | **已完成**（T1–T6） | 2026-12-13 01:53 | `go test` 14.99s 全绿；`tsc` 0；vitest 33/33；产物 17,924,096 B |
| W2 门冲突/占位 | **已完成**（T1–T6） | 2026-12-13 01:58 | `go test` 15.3s 全绿；`tsc` 0；vitest 38/38；产物 17,924,096 B |
| W3-P1 成员与回合 | **已完成**（本停点） | 2026-12-13 02:11 | `go test` 15.478s 全绿；`tsc` 0；vitest 38/38；产物 17,956,352 B |
| W3-P2 投递面 | **已完成** | 2026-12-13 02:20 | `go test` 15.801s 全绿；`tsc` 0；vitest 38/38；产物 17,977,344 B |
| W3 设置反馈 | **已完成** | 2026-12-13 03:06 | `go test` 16.349s 全绿；`tsc` 0；vitest 48/48；产物 18,006,528 B |
| W4 栏协议 | **已完成** | 2026-12-13 02:51 | `go test` 16.166s 全绿；`tsc` 0；vitest 44/44；产物 18,001,920 B |
| W5-T1 testid + 设置回归 | **已完成**（本停点） | 2026-12-13 03:06 | `go test` 16.349s 全绿；`tsc` 0；vitest 48/48；产物 18,006,528 B |
| W5-T2 UI 冒烟 | **已完成**（UIA 版） | 2026-12-13 03:2x | `tools/ui-smoke.ps1` 真机 PASS（选智能体→PBAB→模组页→看板）；Playwright/CDP 骨架保留（Wails 不暴露 remote-debugging） |
| W6-T1 导出 | **已完成** | 2026-12-13 03:42 | `module_metrics_export.go`（CSV 首行口径注释 + 固定表头 + 一行一模块；JSON 带 exportedAt/rows）+ `ExportMetrics`；`module_metrics_export_test.go` 2 例 PASS |
| W6-T2 日文件与历史 | **已完成** | 2026-12-13 03:42 | `metrics-YYYY-MM-DD.json`（保留 14 天）+ `MetricsHistory(id, days)`；`module_metrics_history_test.go` 2 例 PASS |
| W6-T3 阈值与面板 | **已完成** | 2026-12-13 03:42 | `MetricsAlerts()` 三类阈值 + 10 分钟冷却；审计卡加「近 7 天」表与阈值 toast；`module_metrics_alerts_test.go` 2 例 + `panel-audit-history.test.ts` 4 例 PASS |
| W6-T4 文档与汇报 | **已完成** | 2026-12-13 03:42 | `module-protocol.md` §4.4 补导出/历史/阈值口径；门禁全绿；台账追加 W6 段 |
| W5-T3 文档与门禁 | **已完成** | 2026-12-13 03:32 | `gofmt` 干净（含补格式化 gate_conflicts/gate_store_test/module_members）；`go test` 16.868s 全绿；`tsc` 0；vitest 48/48；`ui-smoke.ps1` PASS；产物 18,006,528 B @03:32:07 |

## Global Constraints

- 版本 `0.7.0`；`-ldflags "-X betteraibridge.appVersion=0.7.0"`。
- 零新增运行时依赖；仅 W5 加 `@playwright/test` devDependency。
- 含中文的 `.ps1`/`.cmd` 必须 UTF-8 带 BOM；Go/TS 不带 BOM。
- 本仓库无 git：每个任务的最后一步是「跑门禁 + 台账」，不是 commit。
- 门禁（每个 W 收尾、每个任务至少 gofmt/vet/定向测试）：
  `gofmt -l .`、`go vet .`、`go test -count=1 -ldflags "-X betteraibridge.appVersion=0.7.0" .`、`npx tsc --noEmit`、`npx vitest run`、`tools\build.ps1`。
- 环境变量：`GOCACHE`/`GOTMPDIR`/`TMP`/`TEMP` 指向 `E:\MyProgram\_run-data\{gocache,gotmp}`；`BAB_ARCHIVE_DIR=E:\MyProgram\_run-data\bab-archive-test`。
- 第 1 栏（identity）不可被声明/覆盖/隐藏；`binding` 栏内容由启动器渲染，作者只能排序/隐藏。
- `gates.json` 结构不变。
- 本轮不做真机 UI 验收；W 与 W 之间不停机测试。

## Review Focus

1. 依赖解包后目录层级错（`stripRoot`）→ 模组启动找不到文件，安装却显示成功。任务 W1-T3 的测试必须覆盖「zip 内单顶层目录」与「无顶层目录」两种包。
2. 依赖失败后模块目录残留半成品 → 列表出现打不开的「幽灵模组」。任务 W1-T4 必须断言失败路径下 `modules/<id>` 不存在。
3. 门冲突把**停用**的模块也算「声明者」→ 用户看到并不存在的冲突。任务 W2-T1 必须覆盖「声明但停用」。
4. 老包没有 `page` 时栏顺序变化或栏消失 → 用户找不到「配置/日志」。任务 W4-T1 必须覆盖「无 page → 默认全补且顺序固定」。
5. 设置保存失败仍清空输入或错误不落到字段 → 用户丢配置。任务 W3-T3 必须覆盖「失败后输入值保留 + 错误定位到字段」。

---

## W1 依赖安装

### Task W1-T1: 依赖清单解析与校验

**Files:**
- Create: `module_deps.go`
- Test: `module_deps_test.go`

**Interfaces:**
- Produces: `type ModuleDep struct{ ID, Kind string; Sources []string; SHA256 string; Size int64; Target string; StripRoot bool; Required *bool; License, Homepage, Note string }`
- Produces: `func parseDeps(m ModuleManifest) ([]ModuleDep, []BridgeIssue)`
- Produces: `func depRequired(d ModuleDep) bool`

- [ ] Step 1: 写 `TestParseDepsValidates`，表驱动覆盖：合法项；缺 `sha256`；`sha256` 非 64 hex；`size<=0`；`target` 为 `../x`/绝对路径/深度>3；`id` 非法（大写、空格）；重复 `id`；`kind` 非 zip/file/installer。
- [ ] Step 2: 运行 `go test -run TestParseDepsValidates .`，确认失败（未定义）。
- [ ] Step 3: 实现 `parseDeps`：逐项校验，返回 `BridgeIssue{Level:"error", Code:"dep_invalid", Message:"依赖 X：…"}`；`Required==nil` 视为 true。
- [ ] Step 4: 重跑定向测试至 PASS；`gofmt -w module_deps.go`。
- [ ] Step 5: 跑 `go vet .`，确认无输出。

### Task W1-T2: 缓存、下载与校验

**Files:**
- Create: `module_deps_fetch.go`
- Test: `module_deps_test.go`（追加）

**Interfaces:**
- Consumes: `ModuleDep`（W1-T1）
- Produces: `func (s *Store) depCacheDir(d ModuleDep) string`（`<root>/data/module_cache/<sha256>`）
- Produces: `func (s *Store) fetchDep(ctx context.Context, d ModuleDep) (cachedPath string, state string, err error)`，`state ∈ cached|download|failed`
- Produces: `func downloadTo(ctx context.Context, source string, dst string, max int64) (int64, string, error)`（返回字节数与 sha256）

- [ ] Step 1: `TestDepCacheHitSkipsDownload`：预置 `payload` + 正确 sha，起一个「请求即 fail」的 `httptest` 服务，断言不请求、state=cached。
- [ ] Step 2: `TestDepDownloadsFromSecondMirror`：第一个源 500，第二个源返回 zip 字节，断言成功且 payload 落地。
- [ ] Step 3: `TestDepSHA256MismatchFails` 与 `TestDepSizeMismatchFails`：字节被改/长度不符，断言 `dep_bad_sha` / `dep_size` 且临时文件被删。
- [ ] Step 4: 运行三个测试确认失败；实现 `fetchDep`（`http.Client{Timeout:60s}`、`io.MultiWriter(file, hasher)`、边下边限长、仅 https 或 `http://127.0.0.1|localhost`）；重跑至 PASS。
- [ ] Step 5: `TestDepOfflineManualCache`：无网络、手放 `payload`，断言成功；`go vet .`。

### Task W1-T3: 安全解包与落盘

**Files:**
- Create: `module_deps_unzip.go`
- Test: `module_deps_test.go`（追加）

**Interfaces:**
- Produces: `func unpackZipTo(src, dst string, stripRoot bool) error`
- Produces: `func safeRelPath(name string) (string, error)`

- [ ] Step 1: `TestDepZipSlipRejected`：构造含 `../evil.txt`、`/abs.txt`、`..\\win.txt` 的 zip，断言 `unpackZipTo` 返回错误且 `dst` 外无文件。
- [ ] Step 2: `TestDepZipBombLimits`：6000 个空条目 → 报 `dep_too_many_entries`；解压总量超 1GB 的可行性用伪造 header 断言（不真写 1GB）。
- [ ] Step 3: `TestDepStripRoot`：两种 zip（单顶层目录 / 多顶层）分别断言落盘结构。
- [ ] Step 4: 实现 `safeRelPath`（`filepath.Clean`、拒 `..`、拒绝对路径、拒盘符、拒符号链接条目）与 `unpackZipTo`；跑三个测试至 PASS。
- [ ] Step 5: `go vet .`。

### Task W1-T4: 接入安装流水线（含回滚）

**Files:**
- Modify: `module_install.go`（`InstallModuleWith` 落盘前）
- Modify: `module_install.go`（`ModuleCheck` 增加 `Deps []ModuleDepStatus`）
- Test: `module_deps_test.go`（追加）

**Interfaces:**
- Consumes: `parseDeps`、`fetchDep`、`unpackZipTo`
- Produces: `func (s *Store) applyDeps(staging, final string, deps []ModuleDep) ([]ModuleDepStatus, error)`
- Produces: `ModuleCheck.Deps []ModuleDepStatus`

- [ ] Step 1: `TestInstallWithDepsWritesDepsJSON`：本地 `httptest` 提供 2MB zip，安装含该依赖的包，断言 `modules/<id>/deps.json` 有记录且 `bin/x` 存在。
- [ ] Step 2: `TestInstallDepsFailureLeavesNoModuleDir`：sha 错，断言返回错误且 `modules/<id>` 不存在、缓存保留。
- [ ] Step 3: 实现：`InstallModuleWith` 在解包 pbab 成功后调 `applyDeps`；失败删 staging 与目标目录；`installer` 状态 `manual` 不阻断（`required` 也不阻断，只 warn）。
- [ ] Step 4: `CheckModuleSource` 调 `planDeps` 填 `Deps`（仅状态，不下载）；跑定向测试至 PASS。
- [ ] Step 5: `go vet .` + `go test -run 'TestInstall|TestDep' .`。

### Task W1-T5: 安装对话框依赖表

**Files:**
- Modify: `frontend/src/panel/mods/install.ts`
- Modify: `frontend/src/bindings/betteraibridge/models.ts`（重新生成）
- Test: `frontend/src/panel/mods/__tests__/install_deps.test.ts`

**Interfaces:**
- Consumes: `ModuleCheck.deps: ModuleDepStatus[]`

- [ ] Step 1: 写失败测试：给定 2 个依赖（一个 `done`、一个 `failed`），断言表格行数与状态文案、`install` 按钮 `disabled===true`。
- [ ] Step 2: 运行 `npx vitest run install_deps` 确认失败。
- [ ] Step 3: 在检查结果区渲染依赖表（`data-testid="install-deps-row-<id>"`），失败项红字；`installer` 显示「需手动安装，见 homepage」。
- [ ] Step 4: `npx tsc --noEmit` 通过；vitest 通过。
- [ ] Step 5: 重新生成 bindings（`wails3 generate bindings -ts`）后再跑一次 tsc。

### Task W1-T6: 文档与台账

- [ ] Step 1: `docs/module-protocol.md` 增加「依赖（deps）」一节：清单字段表、缓存布局、离线兜底、失败语义、`installer` 只展示。
- [ ] Step 2: `docs/module-requires.md` 顶部加一句区分：「requires = 机器上已有什么；deps = 启动器下载什么」。
- [ ] Step 3: 本 W 门禁全绿后，在 `E:\MyProgram\_run-data\ledger-main-split.md` 追加「## W1 依赖安装（日期）」段，记改了什么、测试数、产物大小。
- [ ] Step 4: 汇报并停止。

---

## W2 门的三件小事

### Task W2-T1: 冲突扫描与「其他声明者」

**Files:**
- Create: `gate_conflict.go`
- Modify: `gate_view.go`（`GateView.Declared`）
- Modify: `module_install.go`（`ModuleCheck.GateConflicts`）
- Test: `gate_conflict_test.go`

**Interfaces:**
- Produces: `type GateConflict struct{ Gate, Owner string; OwnerVer, MineVer int; Declared []string; Blocking bool }`
- Produces: `func (s *Store) GateConflicts(m ModuleManifest) ([]GateConflict, error)`
- Consumes: `s.store.GateOccupant(name) (gateOccupant, bool)`（已有，gate_book.go）、`s.store.ListModules()`（已有）

- [ ] Step 1: 测试：未被占 → 空；被 A 占 → `Owner=A`；B 已安装且**启用**并声明同名 → `Declared` 含 B；B 停用 → 不含。
- [ ] Step 2: 运行确认失败；实现扫描：遍历 `modules/`，跳过未启用、跳过自己，取 `m.Gates` 名字合集。
- [ ] Step 3: `CheckModuleSource` 填 `GateConflicts`（`Blocking` 恒 false），`InstallModuleWith` 同样填；测试至 PASS。
- [ ] Step 4: `AppService.Gates()` 为每行填 `Declared`；`go vet .`。

### Task W2-T2: 安装页冲突黄条

**Files:**
- Modify: `frontend/src/panel/mods/install.ts`
- Test: `frontend/src/panel/mods/__tests__/install_gate_conflict.test.ts`

- [ ] Step 1: 失败测试：`gateConflicts=[{gate:"tts",owner:"gate-tts-demo",ownerVer:1,mineVer:1}]` → 渲染 `data-testid="gate-conflict"` 文案含「已被」与「停用」。
- [ ] Step 2: 实现渲染（依赖表上方），无冲突不渲染；`npx vitest run` 通过。
- [ ] Step 3: `npx tsc --noEmit`。

### Task W2-T3: 设置页门总览

**Files:**
- Create: `frontend/src/panel/settings/gates.ts`
- Modify: `frontend/src/panel/settings/page.ts`（挂载）
- Modify: `frontend/src/bindings/betteraibridge/*`（重生成）
- Test: `frontend/src/panel/settings/__tests__/gates.test.ts`

**Interfaces:**
- Consumes: `AppService.Gates() -> GateView[]`；现有字段 `Name,Kind,Slot,Version,Verb,Implemented,Description,Occupied,Owner,OwnerRunning,Adopted,AdoptersText`；本 W 新增 `Declared []string`

- [ ] Step 1: 失败测试：3 行数据（system 无人占、module 有占有人、multi）→ 断言表头 8 列（名称/类型/槽位/版本/占有人/是否在跑/采用者/其他声明者）与 multi 文案「单人独占」。
- [ ] Step 2: 实现只读表（`data-testid="gate-row-<name>"`），点行跳 `#/pbab/<owner>`（无 owner 不跳）。
- [ ] Step 3: 挂到设置页（`settings/page.ts`），`npx vitest run` + `npx tsc --noEmit`。

### Task W2-T4: 文案与 multi 标注

**Files:**
- Modify: `gate_book.go:37`
- Modify: `gate_view.go`（若需 `Kind` 透出）
- Test: `gate_conflict_test.go`（追加）

- [ ] Step 1: 测试断言启用第二个时报错含「已被「gate-tts-demo」占用」与「停用」。
- [ ] Step 2: 改文案为 `门 %s 已被「%s」占用：先到它的模组页点「停用」，或等它结束运行后重试`；跑 `go test -run Gate .`。
- [ ] Step 3: 前端换选浮层对 `kind==="multi"` 显示「多播门：单人独占、无采用者，停用后回落系统」。

### Task W2-T5: 文档与汇报

- [ ] Step 1: `module-protocol.md` §4.8 补「安装预检 / 门总览 / 多播门语义 / 失败文案」。
- [ ] Step 2: 门禁全绿；台账追加「## W2 门冲突与总览」；汇报并停止。

---

## W3 设置：重启提示 + 字段级红框

### Task W3-T1: 字段级校验

**Files:**
- Modify: `module_settings.go`
- Test: `module_settings_fields_test.go`

**Interfaces:**
- Produces: `func validateSettings(fields []ModuleField, values map[string]any) map[string]string`
- Produces: `ModuleSettingsView.FieldErrors map[string]string`

- [ ] Step 1: 测试：必填空→`["apiKey"]`；select 非法值→报错；number 超 `min/max`→报错；合法→空 map。
- [ ] Step 2: 实现 `validateSettings`，`SaveModuleSettings` 有错时返回 `FieldErrors` + `error`；测试至 PASS。
- [ ] Step 3: `go vet .`。

### Task W3-T2: 重启提示字段

**Files:**
- Modify: `module_settings.go`
- Modify: `module.go`（schema 可选 `hotReload`）
- Test: `module_settings_fields_test.go`（追加）

**Interfaces:**
- Produces: `ModuleSettingsView.RestartRequired bool`、`.Running bool`

- [ ] Step 1: 测试：模块运行中 + 无 `hotReload` → `restartRequired=true`；未运行 → false；`hotReload:true` → false。
- [ ] Step 2: 实现（`s.running(id)` 已有）；测试至 PASS。

### Task W3-T3: 前端红框与重启条

**Files:**
- Modify: `frontend/src/panel/module/settings.ts`
- Modify: `frontend/public/style.css`（`.ms-invalid`/`.ms-err`/`.ms-restart`）
- Test: `frontend/src/panel/module/__tests__/settings_errors.test.ts`

- [ ] Step 1: 失败测试：`fieldErrors={apiKey:"必填"}` → 行有 `ms-invalid`、`.ms-err` 文案「必填」；`restartRequired` → `#ms-restart` 存在。
- [ ] Step 2: 实现渲染与 `scrollIntoView`；保存失败保留输入值；重启按钮调 `AppService.RestartModule` 后 `reload()`。
- [ ] Step 3: `npx vitest run` + `npx tsc --noEmit`；重生成 bindings。

### Task W3-T4: 文档与汇报

- [ ] Step 1: `module-protocol.md` §4.3 补「保存语义 / 错误定位 / 重启提示」。
- [ ] Step 2: 门禁全绿；台账追加「## W3 设置反馈」；汇报并停止。

---

## W4 栏协议

### Task W4-T1: 栏校验与默认顺序

**Files:**
- Modify: `module.go`（`PageSlot.Hidden`；`validateModulePage`）
- Modify: `module_install.go`（校验接线）
- Test: `module_page_test.go`

**Interfaces:**
- Produces: `var defaultPageSlots = []string{"binding","functions","config","log","conversations","actions","audit","rpc"}`
- Produces: `func resolvedPageSlots(m ModuleManifest) []string`（声明顺序去重 + 补默认 + 去 `identity`）
- Produces: `func validateModulePage(m ModuleManifest) []BridgeIssue`

- [ ] Step 1: 测试：无 `page` → 无错误且默认顺序补全；合法 3 栏 → 保持顺序；`hidden` 保留；重复 key / 非法 slot / `identity` / 21 栏 → 错误。
- [ ] Step 2: 实现校验（错误进 `BridgeIssue`，安装时进 `Issues`）；测试至 PASS。
- [ ] Step 3: `CheckModuleSource` 接入；`go vet .`。

### Task W4-T2: 视图片段读取（带路径防护）

**Files:**
- Modify: `module.go` 或新建 `module_views.go`
- Modify: `appservice.go`（`ModuleViewHTML`）
- Test: `module_views_test.go`

**Interfaces:**
- Produces: `func (s *Store) ModuleViewHTML(id, key string) (string, error)`

- [ ] Step 1: 测试：正常 `views/board.html` 读到内容；`key="../../x"`、`key="a/b"`、文件 >512KB、不存在 → 各自错误。
- [ ] Step 2: 实现（key 正则、`filepath.Join`、`Clean` 后前缀校验、`Stat` 限长）；测试至 PASS。

### Task W4-T3: 运行时加栏（page.json）

**Files:**
- Create: `module_page_slots.go`
- Modify: `appservice.go`（`ModulePageSlots/AddModulePageSlot/RemoveModulePageSlot`）
- Test: `module_page_slots_test.go`

**Interfaces:**
- Produces: `type ModuleSlotView struct{ ID, Title string }`
- Produces: `func (s *Store) ModulePageSlots(id string) ([]ModuleSlotView, error)`、`AddModulePageSlot(id, title string) (ModuleSlotView, error)`、`RemoveModulePageSlot(id, slotID string) error`

- [ ] Step 1: 测试：空 → 空列表；Add 两次 → `slot-1`,`slot-2`；删中间再 Add 复用空位或递增；上限 20 报错；重启（重新 open）后仍读到。
- [ ] Step 2: 实现 `page.json` 读写（`trimBOM`、原子写）；测试至 PASS。

### Task W4-T4: 前端注册表渲染

**Files:**
- Create: `frontend/src/panel/module/page_layout.ts`
- Modify: `frontend/src/panel/module/page.ts`
- Modify: `frontend/public/style.css`
- Test: `frontend/src/panel/module/__tests__/page_layout.test.ts`

**Interfaces:**
- Produces: `func buildModulePageHtml(m: ModuleView, runtime: ModuleSlotView[]): {identity: string; sections: {id: string; html: string}[]}`

- [ ] Step 1: 失败测试：无 `page` → 8 个默认栏顺序固定；`page` 声明 3 栏 → 顺序即声明序；`hidden` 不出现；`placeholder` 有标题与提示；`view-board` kind=html → 注入内容；kind=iframe → `src` 为 `http://127.0.0.1:<port>/board`；未运行 → 占位文案。
- [ ] Step 2: 实现纯函数与挂载；第 1 栏动作条逻辑保持不动。
- [ ] Step 3: 底部「+ 加一栏」按钮调 `AddModulePageSlot` 并 `reload()`。
- [ ] Step 4: `npx vitest run` + `npx tsc --noEmit`；重生成 bindings。

### Task W4-T5: 文档与汇报

- [ ] Step 1: `module-protocol.md` 新增「模组页与栏」：第 1 栏固定、内置栏表、views/placeholder、iframe 约束、page.json、addSlot。
- [ ] Step 2: 设计文档标 handover v2。
- [ ] Step 3: 门禁全绿；台账追加「## W4 栏协议」；汇报并停止。

---

## W5 UI 自动化

### Task W5-T1: 纯函数与 data-testid

- [ ] Step 1: 复用 W4 `buildModulePageHtml`，补 `data-testid`：`slot-<key>`、`module-card-<id>`、`gate-adopt-open/save`、`settings-field-<key>`、`ms-restart`。
- [ ] Step 2: vitest 断言 testid 存在与转义（`<script>` 不注入）。
- [ ] Step 3: `npx tsc --noEmit`。

### Task W5-T2: E2E 骨架

**Files:**
- Create: `test/ui/package.json`、`test/ui/playwright.config.ts`、`test/ui/flows.spec.ts`
- Create: `tools/ui-e2e.ps1`

- [ ] Step 1: `package.json` 加 `@playwright/test`（devDependency，不入主 package）。
- [ ] Step 2: `ui-e2e.ps1`：建临时 `-data` 目录；设 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`；启动 exe；轮询 `http://127.0.0.1:9222/json/version`。
- [ ] Step 3: `flows.spec.ts` 三条：安装 `gate-tts-demo.pbab` 后列表出现；启用/停用按钮文案；换选勾选后 `gates.json` 含 agent。
- [ ] Step 4: 失败时截图到 `_run-data/ui-e2e/`、输出 `debug.log` 尾 50 行。

### Task W5-T3: 文档与汇报

- [ ] Step 1: `docs/testing.md` 写「怎么跑 E2E / 为什么用 -data / 失败怎么看」。
- [ ] Step 2: 门禁全绿；台账追加「## W5 UI 自动化」；汇报并停止。

---

## W6 观测外发

### Task W6-T1: 导出

**Files:**
- Create: `module_metrics_export.go`
- Modify: `appservice.go`（`ExportMetrics`）
- Test: `module_metrics_export_test.go`

- [ ] Step 1: 测试：CSV 首行口径注释、表头列名固定、一行一模块；JSON 往返等值。
- [ ] Step 2: 实现 `ExportMetrics(dir, format)`（默认 `<root>/exports`，文件名带时间戳）；测试至 PASS。

### Task W6-T2: 日文件与历史

**Files:**
- Modify: `module_metrics_persist.go`（`rollLocked`）
- Modify: `appservice.go`（`MetricsHistory`）
- Test: `module_metrics_history_test.go`

- [ ] Step 1: 测试：注入时钟跨天 roll → 生成 `metrics-2026-12-13.json`；14 天前文件被删；`MetricsHistory(id, 3)` 顺序正确、缺日跳过。
- [ ] Step 2: 实现；测试至 PASS。

### Task W6-T3: 阈值与面板

**Files:**
- Modify: `module_metrics.go`（`Alerts`）
- Modify: `frontend/src/panel/module/audit.ts`（7 天表 + toast）
- Test: `module_metrics_alerts_test.go`、`frontend/src/panel/module/__tests__/audit_history.test.ts`

- [ ] Step 1: Go 测试：阈值命中一次、10 分钟内不重复；未命中无 Alerts。
- [ ] Step 2: 前端测试：`MetricsHistory` 3 天 → 表 3 行；`alerts` 非空 → toast 一次。
- [ ] Step 3: 实现；`npx vitest run` + `npx tsc --noEmit`。

### Task W6-T4: 文档与汇报

- [ ] Step 1: `module-protocol.md` §4.4 补导出/历史/阈值口径。
- [ ] Step 2: 门禁全绿；台账追加「## W6 观测外发」；汇报并停止（本轮结束，进入最终真机验收）。

---

## 执行纪律

- 一个 W 内的任务连续做；**W 与 W 之间必须停**，汇报模板：
  `W<N> 完成：改动 N 文件 / 新增测试 N 个 / go test X.Xs / build 大小 B / 未做项`。
- 任一任务卡住超过两次尝试，停下汇报，不硬改。
- 每个 W 收尾检查 `gofmt -l` 只含既有文件；新增文件不得出现。
- 设计变更必须回写 `docs/plans/2026-12-13-module-platform-v2-design.md`，并在汇报里说明。

| W4-T1~T4 栏协议 | **已完成**（本停点） | 2026-12-13 02:53 | `go test` 全绿；`tsc` 0；vitest 44/44；产物见下轮 | 真机已验栏顺序/视图/hidden；加栏按钮点击在底部窗口边缘未稳定命中，留待手测 |
