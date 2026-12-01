# 下载器（离线包）

## 1. 它管什么

启动器里所有需要下载的东西都走这一条通道：语音离线包、识别包、以后模组的依赖包。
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