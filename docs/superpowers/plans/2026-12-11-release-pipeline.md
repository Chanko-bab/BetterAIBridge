# 发布链路与构建入口整顿 实施计划（批次 1）

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让构建与发布入口都进版本库、可复现：`tools/build.ps1` 成为唯一构建入口，`packaging` 两个脚本能出 portable zip 与安装包，且三处版本号一致。

**Architecture:** 仓库根 = `BetterAIBridge/`；工作区根 = 其父目录（`toolchain/`、`.cache/`、`工具/` 都在工作区根）。构建脚本放 `tools/`，用 `$PSScriptRoot` 推导 `$App`（仓库）与 `$Root`（工作区），不写死盘符。`工具/build.ps1` 退化为转发壳。版本只认仓库根 `VERSION`。

**Tech Stack:** PowerShell 5.1（必须 UTF-8 BOM）、Wails3、便携 Go/Node、Inno Setup 6（可选）。

**Spec:** 本计划自带验收标准；背景见 `E:\MyProgram\_run-data\ledger-main-split.md`。

## Global Constraints

- 所有 `.ps1` 含中文时必须 UTF-8 **BOM**。
- 版本号唯一来源：`BetterAIBridge/VERSION`；禁止在脚本/前端/资源里硬编码 "0.7.0"。
- 默认产物 `bin\betteraibridge.exe`；`-OutDir` 才另存。
- 不引入新依赖；不改 Go 侧 API。

## Review Focus

- 从新位置调用脚本时，`$App`/`$Root`/`$Out` 推导是否仍正确（移动后最容易错）。
- Node/wails3 路径解析：别的机器上没有 `D:\node`、`%USERPROFILE%\go\bin` 时是否给出可操作报错。
- packaging 脚本在 `dist\BetterAIBridge\` 已存在时是否幂等（先删再建）。
- 安装包版本是否等于 `VERSION`（Inno 的 `/DMyAppVersion`）。
- exe 版本资源与 `debug.log` 中的 `version=` 是否同源。

---

### Task 1: `tools/build.ps1` 入库，工具路径可发现

**Files:**
- Create: `tools/build.ps1`（从 `工具/build.ps1` 迁移并改造）
- Modify: `工具/build.ps1`（改为转发壳）
- Test: 无自动化测试，用构建产物验证（见步骤）

**Interfaces:**
- Consumes: `VERSION`、`build/windows/info.json`
- Produces: `bin/betteraibridge.exe`（`main.appVersion` 已注入）；参数 `-SkipFrontend`、`-OutDir`、`-NoInstall`

- [ ] **Step 1: 迁移并改路径推导**

`tools/build.ps1` 中：`$App = Split-Path -Parent $PSScriptRoot`；`$Root = Split-Path -Parent $App`；`$Out` 默认 `Join-Path $Root "工具\out"`；`$Cache = Join-Path $Root ".cache"`。

- [ ] **Step 2: Node / wails3 改为可发现**

`$Node`：依次取 `$env:BETTERAI_NODE`、`D:\node\node.exe`、`(Get-Command node.exe -ErrorAction SilentlyContinue).Source`，全空则报错并提示设环境变量。
`$Wails`：依次取 `$env:BETTERAI_WAILS`、`$env:USERPROFILE\go\bin\wails3.exe`、`(Get-Command wails3.exe -ErrorAction SilentlyContinue).Source`。

- [ ] **Step 3: `工具/build.ps1` 改为转发**

内容：`& (Join-Path (Split-Path -Parent $PSScriptRoot) "BetterAIBridge\tools\build.ps1") @args`。

- [ ] **Step 4: 从新位置构建验证**

Run: `powershell -NoProfile -ExecutionPolicy Bypass -File tools\build.ps1 -SkipFrontend`
Expected: 末行 `产物：...\bin\betteraibridge.exe ...`、`版本资源：BetterAIBridge / 0.7.0`，exit 0。

- [ ] **Step 5: 旧入口转发验证**

Run: `工具\build.ps1 -SkipFrontend`（在工作区根）
Expected: 同上，产物时间刷新。

- [ ] **Step 6: 提交**（含本计划文件）

```bash
git add tools/build.ps1 docs/superpowers/plans/2026-12-11-release-pipeline.md
git commit -m "build: 构建入口迁入 tools/，Node 与 wails3 路径可发现"
```

### Task 2: portable 打包冒烟

**Files:**
- Modify（仅当失败）：`packaging/build-portable.ps1`

- [ ] **Step 1: 用现有 bin 产物打包**

Run: `powershell -NoProfile -ExecutionPolicy Bypass -File packaging\build-portable.ps1 -SkipBuild`
Expected: `zip=...\dist\BetterAIBridge-0.7.0-win64.zip`、`payload=4 files`（exe + README/LICENSE/THIRD-PARTY 中存在的）。

- [ ] **Step 2: 校验包内 exe 版本资源**

解压到临时目录，`(Get-Item ...\BetterAIBridge.exe).VersionInfo` → `FileVersion 0.7.0`。

- [ ] **Step 3: 提交（如有脚本修改）**

### Task 3: 安装包冒烟

- [ ] **Step 1: 探测 ISCC**

`Test-Path "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"` 等三处；不存在则记录“本机缺 Inno Setup 6，安装包链路待补”，不阻塞 Task 1/2。

- [ ] **Step 2: 编译安装包**

Run: `powershell -NoProfile -ExecutionPolicy Bypass -File packaging\build-installer.ps1`
Expected: `setup=...\dist\BetterAIBridge-Setup-0.7.0.exe` 与 sha256。

- [ ] **Step 3: 校验安装包版本**

右键属性不可自动读；用 `Get-Item` 读 FileVersion，或解包 Inno 头部字符串；至少断言文件名含 0.7.0 且 ISCC 日志无 warning。

## Self-Review

- 覆盖：P0-2（Task 1）、P0-1（Task 2/3）、P0-3（Task 1 Step 4 的版本资源 + Task 2 Step 2）。
- 类型一致性：脚本参数名沿用 `-SkipFrontend/-OutDir/-NoInstall/-SkipBuild`；无新增公共接口。
- Review Focus 五条均落到步骤：路径推导（T1S1）、工具发现（T1S2）、幂等（T2 现有脚本先删再建）、安装包版本（T3S2）、三处版本同源（T1S4+T2S2）。
