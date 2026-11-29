# 语音：朗读、按住说话、声音波动

## 1. 配置（voice.json）

`<agent>/entity/config/voice.json`：

```json
{
  "enabled": true,
  "read_aloud": false,
  "ptt_key": "Alt",
  "tts": {"engine": "system", "voice": "", "rate": "+0%", "volume": "+0%",
          "openai": {"base": "", "key": "", "model": "tts-1", "voice": "alloy"},
          "local": {"pack": "", "port": 0}},
  "asr": {"enabled": true, "engine": "system", "language": "zh",
          "openai": {"base": "", "key": "", "model": "whisper-1", "voice": ""},
          "local": {"pack": "", "port": 0}},
  "level": {"enabled": false},
  "updatedAt": "2026-11-29T20:17:42+08:00"
}
```

- `engine` 取值：TTS `system|edge|openai|local`；ASR `system|openai|local`。
- `system` = Windows 自带（SAPI 合成 / 系统听写），零下载、离线可用。
- `openai` = 任意 OpenAI 兼容服务（`/audio/speech`、`/audio/transcriptions`）。
- `edge` = 微软在线语音，**暂时不可用**：微软已要求 v2 防滥用令牌，Go 侧还没移植，选中会明确报错，不会静默失败。
- `local` = 离线包槽位，**下载器还没做**（`packs.go` 只留了接口），选中会提示「离线包还没下载」。
- API Key 只进不出：`VoiceConfig()` 只回 `ttsKeySet`/`asrKeySet`，不回明文；保存时留空表示不改。

## 2. 朗读

- 读什么：每一段回复（`splitReply` 切出来的段），最后一段也念；段与段之间等音频放完再多 150 ms。
- 没开朗读时，段间停留按字数估：`clamp(500 + 45 × 字数, 700, 2400) ms`。
- 缓存：`<agent>/entity/state/tts_cache/<sha1(engine|model|voice|rate|text)>.wav|mp3`，>800 B 才算命中；最多 120 个、保留 7 天。
- 打断：`interrupt()` 先停播放再收尾，已经播出去的段算已发，没播的丢弃。
- 试听：设置页「试听一句」走同一条 `Speak` 路径。

## 3. 按住说话

- 触发：按住麦克风按钮，或在窗口内按住 `ptt_key`（默认 `Alt`，可在设置里改）；松开结束。
- 录音：`getUserMedia`（单声道、回声消除、降噪）→ 4096 帧 `ScriptProcessor` → 线性重采样到 16 kHz、16-bit 单声道 WAV。
- 限制：最短 0.5 s、最长 90 s、上传上限 25 MB；太短提示「说话太短」。
- 结果：文字填进输入框，**不自动发送**；失败只提示原因，不吞录音。
- 权限：智能体窗口已设 `Permissions{microphone: allow}`，不会弹 WebView2 权限条。

## 4. 声音波动

- 播放时用 `AnalyserNode` 取频谱，画 12 根柱（纯本地，不上传）。
- `level.enabled` 打开时显示波形；接模组的 `voice.level` 事件留到语音 V4。

## 5. 边界

- 系统中文听写要在 Windows 里装好「中文（简体）语音识别」；没装时识别会报「系统没有听清这录音」。
- 系统 TTS 的音色取决于系统装的语音包；`voice` 留空用 SAPI 默认。
- 录音与播放都不写记忆、不进提示词；只有转写出的文字按普通用户消息处理。

## 6. 测试

`voice_test.go`：默认归一化、OpenAI 往返、`voiceView` 不泄露 Key、可用性规则、`parsePercent`、缓存键、缓存清理、未开启时拒绝、系统 TTS→ASR 串跑（`BAB_TEST_STT=1`，本机实测识别出「你好我写下来」）。