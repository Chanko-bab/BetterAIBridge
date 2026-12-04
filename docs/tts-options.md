# TTS 选型（2026-12-03）

## 现状

| 引擎 | 音质 | 首块延迟 | 离线 | 现状 |
| --- | --- | --- | --- | --- |
| 系统 SAPI（Huihui） | 差，像 2010 年的导航 | <0.3s | 是 | 默认，用户听感“拉胯”主要来自这里 |
| 离线包 Piper（huayan-medium） | 一般，音色平 | ~0.3s（RTF 0.11） | 是 | 需下载 82MB，已可用 |
| OpenAI 兼容 | 取决于服务商 | 0.5–2s | 否 | 要 Key |
| edge（本仓当前为硬编码不可用） | 好 | 1.3–3.7s | 否 | 已验证可合成，延迟高 |

## 本机样本（可直接听）

`C:\Users\杨智\Desktop\BAB-语音对比\`

1. `1-系统-Huihui.wav`
2. `2-离线包-huayan.wav`
3. `3-edge-Xiaoxiao.mp3`
4. `4-edge-Xiaoyi-活泼.mp3`
5. `5-edge-Yunxi-男声.mp3`
6. `6-edge-Yunyang-播音.mp3`

同一句：「今天风有点凉，你出门记得加件外套。」

## 候选

| 方案 | 音质 | 延迟 | 离线 | 费用 | 接入成本 | 风险 |
| --- | --- | --- | --- | --- | --- | --- |
| Edge（非官方） | 很好 | 1.3–3.7s，需预取 | 否 | 免费 | 低（已跑通） | 微软随时改接口；文本出境 |
| Azure Speech（官方） | 与 Edge 同档 | 0.2–0.8s（官方流式） | 否 | 有每月免费额度（约 50 万字符），超出按量 | 中（要订阅 Key，REST/WS） | 需管 Key，但稳定、有 SLA |
| Kokoro（sherpa-onnx，本地） | 好，中文略逊 Edge | 0.3–1s（CPU） | 是 | 免费 | 中高（DLL + 300MB 模型 + Go 绑定） | 模型大，首次加载慢 |
| MeloTTS（sherpa-onnx） | 中上 | 快 | 是 | 免费 | 中（160MB） | 单音色，中文表现一般 |
| 火山 / MiniMax 等国内云 | 很好（豆包/MiniMax 音色） | 0.3–1s | 否 | 按量，通常有试用 | 中（账号 + Key） | 实名/计费 |

## 结论

1. **音质提升最大、最快的一步**：Edge 或 Azure。两者音色同源（Xiaoxiao 等），Azure 是官方稳定版，Edge 是免费非官方版。
2. **不想联网**：Kokoro（sherpa-onnx）是唯一“明显好于 Piper”的本地选项，但包体约 300MB，接入要引 DLL 与 Go 绑定，工作量比 Edge 大。
3. 系统 SAPI 与 Piper 都不该继续作为“唯一”默认；至少应允许选 Edge/Azure。

## 建议路线

- 第一步（1–2 小时）：把 edge 接成可选引擎 + 段间预取，先用起来；默认仍 system，失败自动回退。
- 第二步（可选，半天）：加 Azure 引擎，同音色、稳定；需要用户提供 Key。
- 第三步（可选，1–2 天）：评估 Kokoro 本地包，作为“离线高音质”选项。

## 待定

- 是否接受“文本发给微软”（Edge/Azure）。
- 是否愿意申请 Azure Key。
- 本地包体积上限（Kokoro 约 300MB）。
## 附：Piper-plus 实测（2026-12-04）

工程上可行，中文不可用。

| 项 | 结果 |
| --- | --- |
| 许可证 | MIT（唯一 MIT 的 Piper 分支；上游 rhasspy/piper 已归档，OHF 的 piper1-gpl 是 GPL-3.0） |
| Windows 预编译 | `piper-plus-cpp-windows-x64.zip` 34.9 MB，解压后 `bin/piper-plus.exe` 4.8 MB |
| 中文模型 | 没有专用中文音色，只有 `zs-v1` 零样本多语基座（base.onnx 40.8 MB，571 说话人，官方标注 quality_approval=false） |
| 冷启动 | 3.4–4.0 s/次（含模型加载）；必须常驻或走 C API，不能每句起进程 |
| 推理 | 0.144 s / 4.42 s 音频（RTF 0.032），很快 |
| 中文听感 | SAPI 识别：piper-plus「咽喉有点良心出门去本家件外套」；Piper huayan「风有点凉你出门记得加件外套」 |
| 其他 | G2P 与上游 Piper 模型不兼容；标点会报 missing phoneme；有 C API 与 `--streaming` |

结论：Piper-plus 是给日语/多语零样本准备的，中文 G2P 和音色都还没到可用程度。要用它，得自己训中文音色（项目有训练管线），那是另一个工程。
## 已接入 edge（2026-12-04）

- 依赖：`github.com/difyz9/edge-tts-go v0.0.3`（`go mod tidy` 后带 gorilla/websocket、google/uuid）。
- 代码：`tts.go` 的 `synthEdgeTTS`（默认音色 `zh-CN-XiaoxiaoNeural`，音色不含 `Neural` 时回落默认；`edgePercent` 规整语速）；`voice.go` 的 `ttsAvailable` 对 edge 返回可用；前端下拉「edge（在线，免费）」。
- 行为：走现有 `/tts`，按段合成、写入同一份 `tts_cache`（mp3），命中缓存 0 延迟；失败会明确报错并回退到界面提示。
- 实测：16 字句子 → mp3 27,072 B、4.51 秒、首段约 1.5–3 秒（未加预取）；「试听一句」在真实应用里成功。
- 已知：未做段间预取；长段（>100 字）会明显慢；需要联网；微软接口属于非官方，可能再次变动。