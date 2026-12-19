# 测试怎么跑

本文档只说「验证」这件事：每一层跑什么、哪些是必须绿的、哪些要真机。

## 1. Go 测试（必须绿）

```powershell
$env:PATH='E:\MyProgram\BetterAIbridge-GO版\toolchain\go\bin;' + $env:PATH
$env:GOCACHE='E:\MyProgram\_run-data\gocache'
$env:GOTMPDIR='E:\MyProgram\_run-data\gotmp'; $env:TMP=$env:GOTMPDIR; $env:TEMP=$env:GOTMPDIR
$env:BAB_ARCHIVE_DIR='E:\MyProgram\_run-data\bab-archive-test'
cd 'E:\MyProgram\BetterAIbridge-GO版\BetterAIBridge'
gofmt -l .
go vet .
go test -count=1 -ldflags "-X betteraibridge.appVersion=0.7.0" .
```

420+ 个测试，一组一组覆盖：gate（占用/换选/冲突/安装）、deps（清单校验/下载/解压/离线缓存/预检）、members（投递面/回合/内存态）、page（栏校验/默认顺序/视图读取/运行时加栏）、settings（字段校验/不丢输入/重启提示）、metrics/audit（P6 观测）。

注意：`-ldflags` 必须带，否则夹具里的 `0.7.0` 会跟 dev 版本对不上。

## 2. 前端（必须绿）

```powershell
cd frontend
npx tsc --noEmit
npx vitest run
```

`vitest` 里既有纯函数（栏解析、设置行渲染、消息板渲染、协议帧），也有路由器/请求层。退出码可能因 Wails 运行时警告变成 1，以 `Tests … passed` 为准。

## 3. 构建（门禁最后一步）

```powershell
powershell -ExecutionPolicy Bypass -File tools\build.ps1
```

产物：`bin\betteraibridge.exe`（版本资源 0.7.0）。构建脚本会跑 tsc、vite、syso、go build、go vet。

## 4. UI 冒烟（本机，可直接跑）

```powershell
powershell -ExecutionPolicy Bypass -File tools\ui-smoke.ps1 -SkipBuild
```

用 Windows UI Automation 驱动真窗口：选智能体「库容」→ 进 PBAB（断言「安装 .pbab」在）→ 进「视图演示」模组页（断言「看板」栏在），最后打印 `UI 冒烟 PASS`。
不带 `-SkipBuild` 会先构建；`-KeepOpen` 留着窗口给人看。

### 失败怎么看

- 失败时脚本会**自动截图**到 `_run-data\ui-e2e\fail-<时间>.png`，并把 `%LOCALAPPDATA%\BetterAIBridgeNext\debug.log` 尾 30 行打到控制台。
- 想留在现场看：加 `-KeepOpen`（脚本不杀进程）。
- 最常见三类：①窗口标题没对上（选智能体阶段是 `BetterAIBridge`，选完才是 `家`）；②某个模组页没开（中菜单栏没有入口，多半是绑定/选中没做）；③UIA 找不到元素（WebView 还没渲染完，脚本已有 10–20 秒轮询，仍失败就重跑）。

### 数据目录

默认用真实数据（`%LOCALAPPDATA%\BetterAIBridgeNext`），所以“库容 / 视图演示”必须已经存在。
要隔离就 `-DataDir D:\tmp\bab-smoke`：启动器带 `--data` 起干净库，但此时没有智能体与模组，只能覆盖到「选择智能体」这一步，之后要自己播种数据。

### 和构建的关系

`tools/build.ps1` 不跑 UI 冒烟（它需要桌面会话）。发布前手动顺序：构建 → `tools/ui-smoke.ps1 -SkipBuild` → 手测清单。

**为什么不是 Playwright**：Wails v3 创建 WebView2 时自己传 `AdditionalBrowserArguments`，设 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222` 也不生效（实测浏览器进程命令行里没有该参数），`connectOverCDP` 连不上。`frontend/e2e/` 与 `tools/ui-e2e.ps1` 保留作骨架，等 Wails 暴露调试入口或换成 Electron 时再用。

## 5. 真机手测清单（自动化替代不了的部分）

- 安装一个 .pbab：依赖勾选、下载进度、源级切换、离线缓存命中、取消后不留目录。
- 绑定的模组页：栏顺序、看板 HTML 注入、网页iframe 端口、隐藏栏、底栏「加一栏/移除」。
- 配置：空必填保存 → 字段红框 + 输入不丢；运行中改配置 → 重启提示条；点重启 → 进程号变化。
- 群聊：消息板渲染、@ 成员、回合占用时「正在回复」、投递面（无记忆/无情绪）。
- 门：装两个声明同一扇门的模组 → 第二个启用被拦；停用提供者 → 路由回落系统门。

## 6. 已知不稳

- `TestStartStopModule` 偶发失败（进程启动/退出的时序），重跑即可；其余绿。
- Windows PowerShell 5.1 写 JSON 可能带 BOM：一律走 `writeFileAtomic`/`trimBOM`，测试里不要用 `Set-Content` 造夹具。
