# 下载器（离线包）

## 1. 它管什么

BAB 里所有需要下载的东西都走这一条通道：语音离线包、识别包、以后模组的依赖包。
包目录内嵌在 `packs.json`（go:embed），也可以在数据根放 `packs/catalog.json` 覆盖（方便热更新或断网手动放）。

每个包 = 一组文件：
- `name` 落盘相对路径；`extract: true` 表示是 zip，解压到包目录；
- `url`、`bytes`、`sha256`；哈希为空表示「开发版未固定」，安装会跳过校验并在 `pack.json` 里记 `unpinned`。

## 2. 文件布局

```
<数据根>/packs/
  state.json                  安装记录（id → version/at/bytes）
  <id>/pack.json              安装标记（含 unpinned 列表）
  <id>/...                    解压后的引擎、voices/*.onnx 等
  .tmp/<id>/*.part            断点续传的临时文件
```

## 3. 状态与界面

设置页「下载器」一节，一行一个包；四种状态：
未下载（名称/大小/说明 + 「下载」）、下载中（进度条/百分比/速度 + 「取消」）、已安装（「删除」）、失败（错误原因 + 重试）。
同一时间只允许一个包；下载中每 600ms 刷新一次。

## 4. 实现要点

- 下载：`http.Client` 跟随系统代理，Range 续传；服务器不支持 Range 就从零下；`.part` 保留。
- 校验：sha256 匹配才继续；不匹配删文件并报错。哈希为空时跳过（开发版）。
- 解压：先落 `.tmp`，逐条拒绝 `..`／绝对路径／盘符；单文件 ≤2GB、总量 ≤6GB。
- 安装：解压/落盘完成后写 `pack.json` 与 `state.json`；失败不留半装状态。
- 取消：context 取消，进度回到 idle，`.part` 留着下次续传。
- 删除：删整个包目录并从 state 里移除。

## 5. 与语音的接线

- `ttsAvailable` 在 `local` 引擎上检查 `packs/piper-zh/pack.json`；没有就明确提示「离线包还没下载：到设置 → 下载器里下载一次」。
- 合成时用 `findPackFile` 找 `piper.exe` 与 `voices/zh_CN-huayan-medium.onnx`，`piper.exe --model … --output_file …`，文本走 stdin；产物 WAV 进同一个 TTS 缓存。
- 识别（sherpa）本轮没有真包，`local` 仍明确报「还没下载」。

## 6. 已知边界

- 本机访问 GitHub release 极慢（实测约 7 KB/s），Piper 引擎包 21 MB 会下很久；模型走 hf-mirror 相对快。
- `packs.json` 里的哈希暂时为空（开发版），正式发布前要各下一次、把 sha256 固定进去。
- 没有做「手动导入已下载的 zip」，也没有自定义 URL；需要的话下一轮加。

## 7. 测试

`packs_test.go`：安装解压 + 标记、哈希不符拒绝、路径穿越拒绝、列表与未知包。
## 6. 下载器窗口形态（2026-12-01 改）

- 下载不再堆在设置页里，而是一个独立小窗（560×520，标题「下载器」）。
- 入口：设置页头部「查看详情」左边的「下载」按钮；有下载在跑时按钮显示「下载 ●」。
- 触发：功能自己按需触发（语音里选「离线包」→「下载」按钮 → `EnsurePack("piper-zh")` → toast「下载已开始」）。下载器只负责看进度、取消、删除、重试。
- `EnsurePack` 返回 `installed / downloading / busy / started`，同一时间只允许一个包。
## 6. 下载器只是传输列表（v0.7.0 修订）

- 下载器里只出现三类条目：正在下载、已下载、下载失败（可重试/删除）。
- **没开始下载的包不出现在下载器里**；目录属于“谁需要它”的那个功能，例如：
  设置 → 语音 → 朗读引擎选「离线包」→ 未下载时提示「离线语音还没下载（约 82 MB）· 下载」。
- 点功能里的「下载」→ `EnsurePack(id)` → toast「下载已开始」→ 自动打开下载器并出现任务。
- 空列表文案「还没有下载任务。」；删掉已下载的包后不保留历史。
- 下载中关闭窗口不中断下载（下载在 Go 侧进行）。
## 8. 窗口按钮与关闭行为（2026-12-01 修）

- 下载器是独立 Wails 窗口，标题栏的最小化/关闭由 `bindWindowButtons()` 绑定；`renderDownloads()` 渲染后必须调用它，否则两个按钮是死的。
- 关闭下载器只关窗口，不中断下载（下载在 Go 侧）；再次从设置页「下载」打开会接上同一任务。
- BAB主页常驻用「最小化」而不是隐藏：`Hide()` 后 WebView2 停绘，恢复只剩透明空框；最小化保留合成表面。

## 9. 离线包加固（2026-12-01，v0.7.0 收尾）

### 9.1 哈希与来源

- `packs.json` 升到 `version: 2`，三个文件的 sha256 已固定：
  - `piper_windows_amd64.zip` 22,477,236 B `f3c58906…11efcea`
  - `zh_CN-huayan-medium.onnx` 63,201,294 B `9929917b…be230be0f3d`
  - `zh_CN-huayan-medium.onnx.json` 4,822 B `d521dc45…29ed6a82b`
- 每个文件可写 `urls: []`（按顺序重试），`url` 作为兜底；只放行 `https://`，本机回环 `http://127.0.0.1|localhost|[::1]` 额外放行（本地镜像与测试用）。
- 目录额外字段：`homepage`、`license`、`unpackedBytes`（下盘前估算用）、`required`（手动导入时按这些文件名找文件）。
- 安装完成写 `pack.json`：`id/version/kind/at/source/files[{name,bytes,sha256}]`；目录里没给哈希的文件记进 `unpinned`，界面显示「未校验」。

### 9.2 目录覆盖

- 优先读 `<数据根>/packs/catalog.json`，坏 JSON 或空目录回落内嵌 `packs.json`（`looksLikePackCatalog` 只要求有非空 `packs` 数组）。
- 注意：Windows PowerShell 的 `Set-Content -Encoding UTF8` 会带 BOM，`json.Unmarshal` 直接失败；写覆盖文件时要 `UTF8Encoding($false)`。

### 9.3 下盘前检查

- `ensurePackSpace`：压缩总量 + 解压后体积（`unpackedBytes`）+ 10% 余量；`GetDiskFreeSpaceExW` 查目标盘，查不到就不拦。
- 实现文件：`diskspace_windows.go` / `diskspace_other.go`。

### 9.4 手动导入（已解压文件夹）

- 入口：设置 → 语音 → 未下载提示里的「导入解压好的文件夹」；原生目录选择器走 `svc.pickPackFolder`（`main.go` 里 `app.Dialog.OpenFile().CanChooseDirectories(true)`）。
- `ImportPackFolder(id, dir)`：
  - 按 `required` 匹配文件名（不区分大小写、允许在子目录里，例如 `piper.exe` 在 `piper/` 下）。
  - 目录里给过 sha256 的文件必须匹配。
  - 先 `copyTree` 到 `packs/.import-<id>`，成功再 rename 成 `packs/<id>`，失败不留半装目录。
  - 已安装时拒绝再次导入（先删除）。
- 没有原生 zip 导入：解压是用户的事，程序只管文件夹。

### 9.5 删除保护

- `RemovePack` 前扫 `<数据根>/agents/*/entity/config/voice.json`；只要有智能体的 `tts.engine == "local"` 就拒绝，并提示先换回系统引擎。
- 目的：避免删掉引擎后语音设置还停在 `local`，之后每次合成报错。

### 9.6 启动即定数据根（真 bug 修复）

- 以前 `packsRT.root` 只在 `Packs()` / `StartPack()` 里赋值；新进程启动后、界面还没拉列表时，`packInstalledGlobal` 恒为 false，于是「离线包已装好」却显示「还没下载 / 朗读未就绪」。
- 现在 `runAgent` / `runSelector` 启动时先 `packsSetRoot(st.Root)`；`TestPackInstalledGlobalUsesRuntimeRoot` 覆盖。

### 9.7 实测（2026-12-01）

- 用本机回环目录（`catalog.json` 指向 `http://127.0.0.1:8731/…`）跑完整安装：下载 → sha 校验 → 解压 → `pack.json` + `state.json`，364 个文件、102,052,998 B。
- `piper.exe` 手工合成正常（`Loaded voice 0.27s`、RTF 0.045、71,840 B WAV）。
- 应用内「试听一句」用 local 引擎写出新缓存 `a3cc4bbf….wav` 187,668 B；设置页显示「朗读就绪 · 识别就绪」。
- 语音引擎停在 local 时点「删除」被拒绝，`pack.json` 仍在。

### 9.8 文件夹导入实测（2026-12-01 17:27）

- 入口只在智能体窗口里有：BAB主页那边也挂了 `pickPackFolder`，但设置页属于 agent 窗口；此前 agent 的 `AppService.pickPackFolder` 是 nil，点了只弹「当前窗口不能导入离线包」——同一个坑（`openPacks` 只在 BAB主页里赋值）第二次出现，现在两个窗口都接。
- 选一个解压好的 `piper-pack`（`piper\piper.exe` + 根目录模型与 json）→ 弹原生「选择文件夹」→ 确认后提示「离线语音已装好」。
- 落盘：`packs\piper-zh` 364 个文件、约 102.05 MB（含 `pack.json`）；`pack.json` 里 `source: local-folder`、模型与 json 两处 sha 与清单一致、`piper.exe` 记为 `unpinned` 并附实测 sha（`96f3da38…`）；`state.json` 的 `bytes` 按整棵树算（102,052,998），不再只算清单点名的文件。
- `.import` 暂存目录在成功后清掉；失败路径不留半装目录（单测覆盖）。
- 设置页提示消失、显示「朗读就绪 · 识别就绪」；「试听一句」命中既有缓存（同句 → 同 sha1），说明 local 引擎仍指向导入的包。
