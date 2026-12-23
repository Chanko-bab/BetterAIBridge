# 会话连续性与门（P6 下一轮）

- 日期：2026-12-13 00:35–01:00
- 目标：P0-1 状态文件 BOM 容错、P1-2 门自调用拒绝、P1-1 真门模组端到端与门模组启用入口。

## P0-1 状态文件 BOM 容错

- `trimBOM` 统一应用到 action_schedule/gates/metrics/conversations/module.json/module_running/module_functions/module_presence 的读入。
- 新增 `bom_tolerant_test.go`：三个状态文件带 BOM 都能读；只剥行首 BOM。
- 真机：旧二进制最后一次 `action schedule: 读 … 失败：invalid character '\ufeff'` 在 00:40:28；新二进制 00:41 起不再出现，而 `action_schedule.json` 本身仍是 `EF BB BF`。

## P1-2 门自调用拒绝

- `CallGateFrom(caller, name, args)`；`handleGateCall` 从 `X-Bab-Module` 取调用方；`main.go` 接 `svc.CallGateFrom`。
- 门模组调自己声明的门 → 400「不能调用自己声明的门…」，审计 `route=rejected reason=self-call`。
- `gate_selfcall_test.go`：本模块被拒、别的模块不被误伤。

## P1-1 真门模组与启用入口

- 新模组 `E:\MyProgram\_run-data\gate-tts-demo`：清单声明 `gates:[{"name":"tts","version":1}]`，`framework.type=unbound`；`run.ps1` 用 TcpListener 监听 `BAB_MODULE_PORT`，校验 `X-Bab-Token`，`/health` 与 `POST /v1/gates/tts`（回 stub 音频路径并打印调用方）；打包 `gate-tts-demo.pbab` 2,113 B。
- 安装：PBAB 页「安装 .pbab」→ 检查通过 → 安装成功，列表变「共 6 个 PBAB」。
- 启用入口：门/非绑定类没有模组页，行内在「换选」左边加「启用/停用」；启用占门并顺带起进程（失败只记日志不回滚），停用先停进程再释放门。
- 修正：`StartModule` 允许「非绑定类 + 声明了门」起进程（纯登记类仍拒绝），否则门模组没人接调用；补 `TestGateModuleCanStart`。
- badge：占有人在跑时显示「门：tts（系统门） 由「gate-tts-demo」提供 · 全员默认 / 已选 N 个」。

## 真机 E2E（2026-12-13 00:56–00:59）

1. 安装 gate-tts-demo → 6 个 PBAB。
2. 点「启用」：行内出现绿点，badge 变「由「gate-tts-demo」提供」；进程 pid 58532 / port 63160。
3. 点「换选」：浮层显示「系统门（BAB自带实现）· 已被「gate-tts-demo」占用」，勾「库容」保存 → `gates.json` `adopters:["agent-1796882681470420400"]`，badge「已选 1 个」。
4. 带 token 调 `POST /v1/gates/tts`（`X-Bab-Module: pbab-http-demo`）→ 200 `{"ok":true,"gate":"tts","engine":"gate-tts-demo","path":"stub://…wav","route":"module"}`；审计 `gate tts agent=… route=module module=gate-tts-demo`。
5. 自调用（`X-Bab-Module: gate-tts-demo`）→ 400；审计 `route=rejected reason=self-call`。
6. 点「停用」→ 再调 → 审计 `route=system reason=error:语音还没打开…`，说明回落系统门；adopters 保留。

## 门模组回连补测（2026-12-13 01:06）

- 核实：`BAB_LAUNCHER_URL` 本来就在启动环境里（`module.go` 注入，文档 §4.1 已列），不是缺口；真正的缺口是**没人验证模组真的能用到它**。
- `gate-tts-demo/run.ps1` 启动时自检：`POST {BAB_LAUNCHER_URL}/v1/gates/tts`（`X-Bab-Module: gate-tts-demo`）应得 400；日志 `gateway self-check ok: launcher=http://127.0.0.1:50063 self-call rejected(400)`。
- 新增 `TestModuleStartInjectsLauncherURL`：模组进程把 `%BAB_LAUNCHER_URL%` 写文件，断言以 `http://127.0.0.1:` 开头。
- 真机：重新启用 gate-tts-demo 后自检通过；随后带 token 调 tts 得 200 `route=module engine=gate-tts-demo`，审计 `gate tts … route=module`。
- 门禁：全量 `go test` ok 15.069s（新增两测），二进制未变（17,871,360 B）。

## 门禁

- `go vet .` 通过；全量 `go test` ok 14.919s（含新增 bom/selfcall/gate-start 用例）。
- `tools/build.ps1`：tsc 0 / vite / syso / go build 全过，产物 17,871,360 B（2026-12-13 01:00:01）。
- 截图：`_run-data/ui/p1-gate-provided.png`、`p1-gate-adopted.png`。
