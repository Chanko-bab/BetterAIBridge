# 模组平台 v2 开发设计方案（W1–W6）

- 日期：2026-12-13
- 状态：**本文件是本轮的唯一权威设计**；实现以它为准，代码与文档冲突时以本文件为准并回写文档。
- 关联：`docs/module-protocol.md`（协议对外口径）、`docs/PBAB-整体方案.md`（产品口径）、`docs/模组概念规范.md`（概念）、`docs/plans/2026-12-12-pbab-four-frameworks.md`（四类与门）。
- 执行方式：按 W1→W2→W3→W4→W6→W5 顺序；**每个 W 完成即停，报告后等指令**；本轮**不做中途真机测试**，只在最终做一次整体验收（见 §9）。

---

## 1. 背景与定位

模组协议的核心链路（装/绑/选/启/注册/事件/会话/动作/指标/门）已经可用并做过真机验证。当前的问题不在「能不能跑」，而在「**声明了但没兑现**」与「**作者和用户缺少可解释的面**」：

1. `module.json` 可以写下载型依赖，但启动器完全忽略 → 作者以为能装，用户装完缺文件。
2. 门被占用时，安装阶段无提示、启用阶段报错生硬、无处总览「谁占了、还有谁想要」。
3. 设置保存后不生效没有提示；校验失败只给一句话，不定位字段。
4. `Page`/`Views` 的栏模型只存在于 manifest 与前端排序逻辑里；作者无法新增栏、无法放自己的内容。
5. 前端只有纯函数测试；指标只有本地文件，没有出口。

本设计把这些收敛为 6 个工作包（W1–W6），全部是**优化项**，不改变四类框架与门 v1 的语义。

---

## 2. 目标 / 非目标

**目标**

- W1：依赖（deps）可声明、可下载、可校验、可离线兜底；`installer` 只记录不执行。
- W2：门冲突「早告知、可解释」：安装预检、设置页总览、失败文案、multi 语义。
- W3：设置保存后「知道要不要重启」；校验错误定位到字段。
- W4：模组页除第 1 栏外全部可交作者：排序、隐藏、占位栏、静态 HTML、iframe、运行时加栏。
- W5：前端有 L1 组件级回归 + L2 三条 E2E 骨架（不污染真实数据）。
- W6：指标可导出、有 7 天聚合、有阈值提示。

**非目标（本轮明确不做，记录在案）**

- 门多实现（`adopters → implementation` 映射）与门抢占/排队——B 方案单独立项。
- 内置栏内容接管（`handover`）：只校验、只记录，不实现渲染替换（v2）。
- `deps.kind=installer` 的执行。
- 关系网、记事本、自我档案（启动器新功能，另立）。
- 观测外发到 Prometheus/OTLP、跨机汇总。
- 任何真机 UI 改动验收（最终统一验收）。

---

## 3. 全局约束

| 约束 | 值 |
|---|---|
| 版本 | `0.7.0`（`-ldflags "-X betteraibridge.appVersion=0.7.0"`） |
| 语言/工具 | Go（toolchain `E:\MyProgram\BetterAIbridge-GO版\toolchain\go\bin`）、TypeScript、Wails v3 |
| 新增运行时依赖 | **零**（zip 用 `archive/zip`，HTTP 用 `net/http`；前端不引 UI 库） |
| 新增开发依赖 | 仅 W5 的 `@playwright/test`（devDependency） |
| 平台 | Windows 10/11，WebView2 运行时已存在 |
| 编码 | 所有含中文的 `.ps1`/`.cmd` 必须 UTF-8 **带 BOM**；Go/TS 文件不带 BOM |
| 目录 | 仓库根 `E:\MyProgram\BetterAIbridge-GO版\BetterAIBridge`；数据根默认 `%LOCALAPPDATA%\BetterAIBridgeNext`，测试用 `-data <tmp>` |
| 提交 | 本仓库无 git；以「门禁通过 + 台账追加」替代 commit |

**每个 W 必跑的门禁**（缺一不可，全部在仓库根执行）：

```powershell
gofmt -l .            # 只应输出既有未格式化文件（build\ios、live2d_prompt_test.go 等），本 W 新增文件不得出现
go vet .
go test -count=1 -ldflags "-X betteraibridge.appVersion=0.7.0" .
npx tsc --noEmit      # frontend/
npx vitest run        # frontend/
powershell -NoProfile -ExecutionPolicy Bypass -File tools\build.ps1
```

环境变量（每条命令前设置）：

```powershell
$env:PATH='E:\MyProgram\BetterAIbridge-GO版\toolchain\go\bin;' + $env:PATH
$env:GOCACHE='E:\MyProgram\_run-data\gocache'; $env:GOTMPDIR='E:\MyProgram\_run-data\gotmp'
$env:TMP=$env:GOTMPDIR; $env:TEMP=$env:GOTMPDIR
$env:BAB_ARCHIVE_DIR='E:\MyProgram\_run-data\bab-archive-test'
```

---

## 4. 已确认的决策记录（不再讨论）

| # | 决策 | 说明 |
|---|---|---|
| D1 | 第 1 栏 = 动作条 + 「重要信息」卡 | 启用/启动/停止/测试 + 名称/描述/作者/版本/类/绑定方式/注册策略/目录/端口/PID。不可声明、不可覆盖、不可隐藏 |
| D2 | 「绑定/选中」不在第 1 栏 | 归内置栏 `binding`，**内容由启动器渲染**；作者只能排序/隐藏，不能接管（防止伪造绑定与在场事实） |
| D3 | 占位栏双通道 | `views/<key>.html` 静态片段 + `iframe`（仅 `http://127.0.0.1:<port>` / `http://localhost:<port>`） |
| D4 | 运行时加栏 | `addSlot`/`removeSlot` 持久化到 `modules/<id>/page.json`，重启恢复 |
| D5 | handover 只记录 | 校验通过即接受，渲染仍用默认；设计文档标 v2 |
| D6 | deps 只做 B | 下载 + sha256 + 安全解压 + 落盘；`installer` 只展示 |
| D7 | deps 离线兜底 | 允许用户把文件放到 `data/module_cache/<sha256>/payload`，安装时按 sha 校验后使用 |
| D8 | 门 v1 保持单占 | 先启用者赢；补安装预检 / 总览 / 文案；multi 门标注「单人独占、无采用者」 |
| D9 | 设置补 1 + 3 | 重启提示/按钮 + 字段级红框；多选/分组/联动/导入导出排后 |
| D10 | E2E 隔离用 `-data` | 不新增 `BAB_HOME`；`tools/ui-e2e.ps1` 起临时数据根 |
| D11 | 每 W 停 | 完成即报告并等待指令，避免上下文污染与连续改坏 |
| D12 | 不中途真机 | 只跑自动化门禁；最终一次性真机验收 |

---

## 5. 数据契约

### 5.1 `module.json` 增量

```jsonc
{
  "deps": [
    {
      "id": "ffmpeg",                 // ^[a-z0-9][a-z0-9._-]{0,63}$，包内唯一
      "kind": "zip",                  // zip | file | installer
      "sources": ["https://…/ffmpeg.zip"],   // 顺序尝试；https，或 loopback http
      "sha256": "64位小写hex",         // 必填
      "size": 73400320,               // 必填，字节；≤ 200MB
      "target": "bin/ffmpeg",         // 相对模组目录；禁止绝对/..；深度≤3
      "stripRoot": true,              // 去掉 zip 顶层单目录
      "required": true,               // 缺省 true
      "license": "LGPL-2.1",
      "homepage": "https://…",
      "note": "作者给用户的说明"
    }
  ],
  "page": [
    {"slot": "functions"},
    {"slot": "config"},
    {"slot": "view-board", "key": "board"},   // 作者栏
    {"slot": "placeholder", "key": "panel"},  // 占位栏
    {"slot": "log", "hidden": true}           // 隐藏但仍保留声明
  ],
  "views": [
    {"key": "board", "title": "看板", "kind": "html"},   // html | iframe | handover
    {"key": "panel", "title": "自绘面板", "kind": "iframe"}
  ]
}
```

规则：

- `identity` 不允许出现在 `page`；`placeholder` 必须带 `key`；`view-<key>` 必须能在 `views` 找到。
- `page` 上限 20 栏；key 重复 → 安装校验失败（`BridgeIssue{level:"error"}`）。
- `hidden:true` 只影响渲染，不影响校验。
- `views.kind=iframe` 时，页面 URL 由启动器拼：`http://127.0.0.1:<module port>/<key>`；模组未运行显示「模组未运行」占位，不给 iframe。
- `views.kind=handover` 本轮只接受、不渲染差异。

### 5.2 新增文件

| 文件 | 位置 | 内容 |
|---|---|---|
| `deps.json` | `modules/<id>/deps.json` | `{"version":1,"deps":[{"id","sha256","size","installedAt","source"}]}` |
| `page.json` | `modules/<id>/page.json` | `{"version":1,"slots":[{"id":"slot-1","title":"备注"}]}`（运行时加栏，最多 20） |
| `metrics-YYYY-MM-DD.json` | `modules/<id>/metrics-YYYY-MM-DD.json` | 当日 roll 的完整快照（与 `metrics.json` 同构），保留 14 天 |
| `metrics_alerts.json` | `data/metrics_alerts.json` | `{"hitRateMin":0.5,"rejectRateMax":0.3,"rpc429PerMin":5}`，可选 |
| 视图片段 | `modules/<id>/views/<key>.html` | UTF-8；≤ 512KB；只允许 `views/` 下一层 |
| 依赖缓存 | `data/module_cache/<sha256>/payload` + `meta.json` | 内容寻址；`payload` 即下载文件 |

`gates.json` **不改结构**（B 方案才动）。

### 5.3 目录布局（只读事实）

```
%LOCALAPPDATA%\BetterAIBridgeNext\
  data\module_cache\        # 新增
  modules\<id>\deps.json    # 新增
  modules\<id>\page.json    # 新增
  modules\<id>\views\*.html # 新增
  modules\<id>\metrics*.json
  exports\                  # 新增：指标导出默认目录
```

---

## 6. API 契约（Go 侧，Wails 自动生成 bindings）

> 只列新增/变更；未列出的方法签名保持原样。

```go
// ---------- W1 deps ----------
type ModuleDep struct {
    ID        string   `json:"id"`
    Kind      string   `json:"kind"`      // zip|file|installer
    Sources   []string `json:"sources"`
    SHA256    string   `json:"sha256"`
    Size      int64    `json:"size"`
    Target    string   `json:"target,omitempty"`
    StripRoot bool     `json:"stripRoot,omitempty"`
    Required  *bool    `json:"required,omitempty"`
    License   string   `json:"license,omitempty"`
    Homepage  string   `json:"homepage,omitempty"`
    Note      string   `json:"note,omitempty"`
}

type ModuleDepStatus struct {
    ID       string `json:"id"`
    Kind     string `json:"kind"`
    State    string `json:"state"`   // cached|download|verify|unpack|done|failed|manual
    Detail   string `json:"detail,omitempty"`
    Required bool   `json:"required"`
    Size     int64  `json:"size,omitempty"`
}

// ModuleCheck 增加：
Deps          []ModuleDepStatus `json:"deps,omitempty"`
GateConflicts []GateConflict    `json:"gateConflicts,omitempty"`

// ---------- W2 门 ----------
type GateConflict struct {
    Gate      string   `json:"gate"`
    Owner     string   `json:"owner,omitempty"`      // 当前占有人（空 = 未被占）
    OwnerVer  int      `json:"ownerVer,omitempty"`
    MineVer   int      `json:"mineVer,omitempty"`
    Declared  []string `json:"declared,omitempty"`   // 其他声明者
    Blocking  bool     `json:"blocking"`             // 恒 false（v1 只警告）
}

// GateView 增加：
Declared []string `json:"declared,omitempty"`

// ---------- W3 设置 ----------
// ModuleSettingsView 增加：
FieldErrors     map[string]string `json:"fieldErrors,omitempty"`
RestartRequired bool              `json:"restartRequired,omitempty"`
Running         bool              `json:"running,omitempty"`
// AppService.SaveModuleSettings(id string, values map[string]any) (ModuleSettingsView, error)  // 签名不变

// ---------- W4 栏 ----------
// PageSlot 增加：Hidden bool `json:"hidden,omitempty"`
// 新增 AppService 方法：
func (s *AppService) ModuleViewHTML(id, key string) (string, error)
func (s *AppService) ModulePageSlots(id string) ([]ModuleSlotView, error)
func (s *AppService) AddModulePageSlot(id, title string) (ModuleSlotView, error)
func (s *AppService) RemoveModulePageSlot(id, slotID string) error

type ModuleSlotView struct {
    ID    string `json:"id"`
    Title string `json:"title"`
}

// ---------- W6 观测 ----------
func (s *AppService) ExportMetrics(dir, format string) (string, error) // format: csv|json
func (s *AppService) MetricsHistory(id string, days int) ([]ModuleMetricsView, error)
// ModuleMetricsView 增加：Alerts []string `json:"alerts,omitempty"`
```

前端只经 bindings 调用，不直接读磁盘。

---

## 7. 各工作包详细设计

### W1 依赖安装（deps）

**新增文件** `module_deps.go`（解析/校验/计划）、`module_deps_fetch.go`（下载/校验/缓存）、`module_deps_unzip.go`（安全解包）。

**流程**（`InstallModuleWith` 内，解包 pbab 之后、落到 `modules/` 之前）：

1. `parseDeps(manifest) ([]ModuleDep, []BridgeIssue)`：逐项校验（§5.1 规则 + sha/size 必填）。
2. `planDeps(root, deps) []ModuleDepStatus`：逐个查缓存；命中即 `cached`。
3. 对未命中且 `kind != installer`：`resolveDep` → 依次尝试 `sources`（`https` 或 `http://127.0.0.1`/`localhost`），`http.Client{Timeout:60s}`，写临时文件，边下边算 sha256，`size` 上限 200MB。
4. 校验失败 → `dep_bad_sha`，删临时文件；全部来源失败 → `dep_net`。
5. 成功后写缓存 `<root>/data/module_cache/<sha>/payload` + `meta.json`。
6. `unpackDep`：`zip` → 安全解包到 `modules/<id>/<target>`（`stripRoot` 去顶层单目录）；`file` → 直接复制到 `target`；`installer` → 跳过，状态 `manual`。
7. 全部 `required` 成功 → 写 `deps.json`；任一失败 → 回滚模块目录、保留缓存、返回错误（`ModuleCheck.OK=false`，`Deps` 带每项状态）。

**离线兜底**：缓存命中即用；若用户手工放 `payload`，仍按 sha256+size 校验，通过即视为命中。

**安全**：拒绝绝对路径、`..`、符号链接条目、条目数 > 5000、解压总量 > 1GB；target 只允许在模组目录内。

**错误文案**（用户可见）：`依赖 ffmpeg 校验失败（sha256 不匹配），可能镜像不完整或被篡改`；`依赖 ffmpeg 下载失败：已尝试 2 个来源；可手动把文件放到 <cache>/payload 后重试`。

**UI**（`frontend/src/panel/mods/install.ts`）：安装对话框在「检查」下面新增依赖表：`名称 / 大小 / 状态 / 说明`；`installer` 行显示「需手动安装，见 homepage」；勾选「安装」按钮在存在失败项时禁用。

**测试**（`module_deps_test.go`，全部用 `httptest` 本地服务，不联网）：
1. `TestParseDepsValidates`（合法/缺 sha/sha 长度错/size≤0/target 穿越/id 非法/重复）。
2. `TestDepCacheHitSkipsDownload`。
3. `TestDepSHA256MismatchFails`。
4. `TestDepSizeMismatchFails`。
5. `TestDepDownloadsFromSecondMirror`。
6. `TestDepOfflineManualCache`。
7. `TestDepZipSlipRejected`（条目 `../evil`）。
8. `TestDepZipBombLimits`（条目数/总量）。
9. `TestDepInstallerRecordedButNotRun`。
10. `TestInstallWithDepsWritesDepsJSON`。

**验收**：造 2MB zip 依赖 demo 包；正常装成功且 `deps.json` 有记录；改 sha 一位 → 安装失败并回滚；断网 + 手放缓存 → 成功。

---

### W2 门的三件小事

**新增** `gate_conflict.go`：

```go
func (s *Store) GateConflicts(m ModuleManifest) ([]GateConflict, error)
// 对 m.Gates 每一项：查 registry + gates.json 占有人 + 扫描已装模块的 Gates 得 Declared（排除自己）
```
`Declared` 只统计**已安装且启用**的模块（停用的不提示“未生效”，避免噪音）。

**接线**：
- `CheckModuleSource` 结果 `ModuleCheck.GateConflicts` 填充（安装预览与 `InstallModuleWith` 都带）。
- `AppService.Gates()` 的 `GateView.Declared`（同扫描）。
- `gate_book.go` 冲突文案改为：
  `门 %s 已被「%s」占用：先到它的模组页点「停用」，或等它结束运行后重试`。
- multi：`GateView.Kind=="multi"` 时前端标注 `多播门：单人独占、无采用者，停用后回落系统`。

**前端**：
- `frontend/src/panel/mods/install.ts`：冲突黄条（`data-testid="gate-conflict"`）。
- 新 `frontend/src/panel/settings/gates.ts`：设置页「门」只读表（名称/类型/槽位/占有人/版本/采用者数/其他声明者/状态），数据 `AppService.Gates()`，5s 自刷新可关。
- 设置页 `frontend/src/panel/settings/page.ts` 挂载。

**测试**：`gate_conflict_test.go`
1. 未被占 → 无冲突；
2. 被占 + 同名版本 → Owner/Declared 正确；
3. 其他模块声明同名但停用 → Declared 不含；
4. 启用第二个 → 错误文案含「已被」与「停用」；
5. multi 文案常量。

**验收**：装第二个声明 tts 的包 → 安装页黄条；启用报新文案；设置页门表 9 行、含「其他声明者」。

---

### W3 设置：重启提示 + 字段级红框

**后端**（`module_settings.go`）：
- `validateSettings(fields, values) map[string]string`：必填、select 值在 options、number 范围（`min/max`）、secret 必填但为空。
- `SaveModuleSettings`：有错 → 返回 `ModuleSettingsView{FieldErrors: errs}` + `error`（错误仍返回，保持旧调用方语义）；无错 → 写入，`Running = s.running(id)`，`RestartRequired = running && !schema.hotReload`（新增 schema 可选字段 `hotReload:bool`，缺省 false）。

**前端**（`frontend/src/panel/module/settings.ts`）：
- 渲染时给每行 `data-key`；错误行加 `ms-invalid`，行尾 `<span class="ms-err">`；`requestAnimationFrame` 后 `scrollIntoView({block:"center"})` 到首个错误。
- 保存成功且 `restartRequired` → 在配置卡顶部渲染 `.ms-restart`：「已保存，重启模组后生效」+ 按钮 `#ms-restart`（`await AppService.RestartModule(id)` 后 `reload()`）。
- 保存失败 → 保留输入值，不清空。

**测试**：Go `module_settings_fields_test.go`
1. 必填空 → `fieldErrors["apiKey"]`；
2. select 非法值 → 报错；
3. number 超范围 → 报错；
4. 合法保存 → 无 `fieldErrors`、`restartRequired=true`（运行中）；
5. 未运行 → `restartRequired=false`。
前端 vitest：`settings_errors.test.ts` 断言 `ms-invalid` 与 `.ms-err` 文案、重启条存在。

**验收**：清空必填保存 → 红框定位；改值保存 → 出现重启条与按钮。

---

### W4 栏协议

**后端**：
- `module.go`：`PageSlot.Hidden`；`validateModulePage(m) []BridgeIssue`；`resolvedSlots(m) []string`（声明顺序 + 隐藏 + 补默认）。
- 默认顺序：`binding, functions, config, log, conversations, actions, audit, rpc`；未列出的补末尾。
- `AppService.ModuleViewHTML(id,key)`：`views/<key>.html`，key 需 `^[a-z0-9][a-z0-9_-]{0,31}$`，读前 `filepath.Clean` + `strings.HasPrefix` 校验，≤512KB。
- `page.json`：`ModulePageSlots/Add/Remove`；Add 生成 `slot-<n>`（n 递增，找空位）；上限 20；Remove 幂等。
- `ModuleView`（已内嵌 Manifest）不改结构，前端直接用 `page`/`views`。

**前端**（`frontend/src/panel/module/page.ts` + 新 `page_layout.ts`）：
- `buildModulePageHtml(m, runtimeSlots): {sections: Array<{id, html}>, order: string[]}` 纯函数（W5 复用）。
- 渲染顺序：`identity`（第 1 栏，固定）→ `order` 中各栏 → 运行时加栏 → 底部「+ 加一栏」按钮（`prompt` 标题，调 `AddModulePageSlot`）。
- 内置栏：`binding`（只读 chips）、`functions/config/log/conversations/actions/audit/rpc`（挂现有 mount 函数）。
- `view-<key>`：`kind=html` → `ModuleViewHTML` 注入；`kind=iframe` → `<iframe sandbox="allow-scripts allow-same-origin allow-forms" src="http://127.0.0.1:<port>/<key>">`，模组未运行显示占位文案；`kind=handover` → 走默认渲染并标注（本轮）。
- `placeholder`：空卡 + 标题 + 「此栏由模组填充（views/<key>.html）」。
- 第 1 栏动作条逻辑不变。

**测试**：Go `module_page_test.go`
1. 合法 page 解析顺序；
2. 隐藏栏不渲染但保留；
3. 未声明 → 默认全补；
4. 重复 key / 非法 slot / 超 20 / identity 出现 → 校验错误；
5. `ModuleViewHTML` 穿越与超限拒绝；
6. `page.json` 增删持久化。
前端 `page_layout.test.ts`：section id 顺序、placeholder/iframe/hidden。

**验收**：给 `framework-shared-common` 加 3 栏（占位 + iframe + 隐藏一栏），顺序正确；加栏后重启仍在。

---

### W5 UI 自动化

**L1（组件级，必做）**：`page_layout.ts` 纯函数 + vitest（W4 一并落地，W5 补断言与 `data-testid`）。
- `data-testid` 约定：`module-card-<id>`、`slot-<key>`、`gate-adopt-open`、`gate-adopt-save`、`install-deps-row-<id>`、`settings-field-<key>`、`ms-restart`。

**L2（E2E 骨架）**：`test/ui/`（独立 `package.json`，devDependency `@playwright/test`）+ `tools/ui-e2e.ps1`：
- 起 app：`$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"`；`bin\betteraibridge.exe -data <tmp>`；等 `http://127.0.0.1:9222/json/version`。
- `chromium.connectOverCDP("http://127.0.0.1:9222")` 取页面。
- 三条流程：① 安装 `_run-data\gate-tts-demo\gate-tts-demo.pbab` → 列表出现「门 tts 演示」；② 启用/停用 → 行内按钮文案切换；③ 换选浮层勾选 → `gates.json` adopters 含当前 agent。
- 失败：截图到 `_run-data\ui-e2e\`，输出 `debug.log` 尾 50 行。

**不做**：release 构建自动化、全量视觉回归。

**验收**：`tools/ui-e2e.ps1` 一条命令跑绿；临时数据根删除后不影响真实 profile。

---

### W6 观测外发

**导出**：`ExportMetrics(dir, format)`：
- `csv`：一行一模块，列固定：`module,scope,since,events,rejected,eligible,batches,replies,rpcCalls,rpcFails,hitRate,refCoverage,rejectRate,avgReplyMs,avgRpcMs,memWrites,memSkips,emotionBumps,emotionSkips2,actionCalls,actionFails,lastAt,lastError`；原因拆分写 `rejectReasons` 等列，格式 `k=v;k=v`；首行注释 `# 统计口径：…不构成 SLA 或配额`。
- `json`：`[]ModuleMetricsView` 原样。
- 默认目录 `<root>/exports/`，文件名 `metrics-YYYYMMDD-HHMMSS.csv`。

**历史**：`rollLocked` 在写 `metrics.json` 时，同日首次 roll 额外写 `metrics-YYYY-MM-DD.json`（完整快照），并清理 >14 天文件。
`MetricsHistory(id, days)`：读最近 N 个日文件，反序列化为 `ModuleMetricsView`（`Scope` 标 `day:YYYY-MM-DD`）。

**阈值**：读 `data/metrics_alerts.json`；`ModuleMetricsView.Alerts []string`：`hitRate` 低于阈值、`rejectRate` 高于阈值、本分钟 RPC 429 次数超阈值；同模块同类型 10 分钟内只报一次（内存 map + 时间）。

**面板**：`frontend/src/panel/module/audit.ts` 增加「最近 7 天」表（列：日期/事件/回复/命中/拒绝）；`Alerts` 非空时 toast 一次。

**测试**：`module_metrics_export_test.go`
1. CSV 表头与口径行；
2. JSON 往返；
3. 日文件写入与 14 天清理（注入时钟）；
4. `MetricsHistory` 排序与缺失日跳过；
5. 阈值触发一次、10 分钟内不重复。

**验收**：导出 CSV 可打开且口径头存在；面板 7 天表有数据；阈值设 0.5 触发一次 toast。

---

## 8. 兼容与迁移

| 旧数据 | 行为 |
|---|---|
| 老包无 `deps` | 视为空，不校验 |
| 老包无 `page`/`views` | 用默认顺序（§7 W4） |
| 老包 `page` 含未知槽位 | 安装警告、渲染时忽略该栏（不阻断安装，仅 `Warnings`） |
| `gates.json` | 结构不变；`Declared` 是派生数据，不落盘 |
| `metrics.json` | 结构不变；日文件为新增，不读旧文件也能工作 |
| `page.json` 缺失 | 视为无运行时栏 |
| `deps.json` 缺失 | 视为无依赖记录（不触发重装） |

**BOM**：所有新增状态文件读取走 `trimBOM`（已有）。

---

## 9. 测试与验收策略（本轮）

- **每 W**：只跑 §3 的六条门禁；不启动 app、不点 UI。
- **W 间**：完成即停，报告「改了什么 / 测试数 / 产物大小 / 未做项」。
- **最终验收（全部 W 完成后单独一轮）**：
  1. 真机安装带依赖 demo 包 → 依赖表全绿；
  2. 第二个 tts 门包 → 安装黄条、启用文案；
  3. 设置改值 → 重启条；必填空 → 红框；
  4. demo 模组 3 栏 + 占位 + iframe + 运行时加栏；
  5. `tools/ui-e2e.ps1` 三条流程；
  6. 导出一份 CSV、看 7 天表；
  7. 截图 + `debug.log` 证据，写进台账。

---

## 10. 风险与对策

| 风险 | 概率 | 对策 |
|---|---|---|
| 依赖下载在用户网络下失败 | 中 | 多镜像 + 缓存 + 离线手放；错误文案给缓存路径 |
| zip 解包穿越/炸弹 | 低 | 路径与配额校验 + 测试覆盖 |
| 栏协议改动破坏现有模组页 | 中 | 缺省补默认 + 未知槽位只警告；vitest 快照锁顺序 |
| `SaveModuleSettings` 视图变更导致前端读错 | 低 | 只加字段不改名；tsc 兜底 |
| Playwright 连不上 WebView2 | 中 | 先验证 `9222/json/version`；失败降级为 L1 |
| 门冲突扫描遍历所有模块变慢 | 低 | 模块数 < 100，读缓存目录；不做轮询 |
| 指标日文件写放大 | 低 | 每模块每日 1 个 ≤ 几 KB；14 天清理 |

---

## 11. 术语

- **第 1 栏（identity）**：动作条 + 重要信息卡，启动器独占。
- **内置栏**：`binding/functions/config/log/conversations/actions/audit/rpc`，启动器渲染，可排序/隐藏。
- **作者栏（view）**：`views` 声明，内容由作者提供（html/iframe）。
- **占位栏（placeholder）**：空容器，作者后续用 `views/<key>.html` 或运行时加栏填充。
- **接管（handover）**：作者替换内置栏内容，本轮只记录。
- **采用者（adopter）**：选择走某门模组实现的智能体；其余走系统门。
