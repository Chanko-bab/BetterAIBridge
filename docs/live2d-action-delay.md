# 立绘：说话形 × 动作形共存与动作形时机

> 规则（用户口径）：**说话形与动作形不冲突**，即使说话形有自己的身体动作。
> 说话形期间播放动作形时，以动作形为主；此时说话形只表现为**嘴线**；动作形播完，自动回到说话形。不是谁独占谁。
> 实现：`frontend/src/emotion-visual/body/runtime.ts`（speech 通道）、`action-delay.ts`、`bridge.ts`、`panel/live2d.ts`、`panel/voice.ts`、`panel/chat/conversation.ts`。

## 1. 共存与优先级（当前实现）

- 说话通道是独立叠加层，不占前景形；TTS 播放期间 `setSpeechAudio()` 开启 `ttsOverlay`，嘴型归 TTS（`mouthOwner() === "tts"`），说话身体动作由 `speechBodyGain` 控制。
- 一旦有前景形（`hasForegroundForm()`：形库动作 / 非动态前景形 / 旧 motion 外部前景）：
  - `syncSpeechChannels()` 把 `speechBodyGain` 目标设为 0，约 120ms 淡出；
  - 说话身体动作让位，**嘴线继续由 TTS/文本口型时间轴驱动**；动作形按自己的路径播放；
  - 动作结束/取消后，若 TTS 仍在播放，`speechBodyGain` 在约 220ms 内淡入回 1，自动回到说话形，不重启音频/说话通道。
- 旧回复动作路径（`<<act:id>>` → `ActionScheduler` → `live2dStage.playAction()` 的 Cubism motion）不经过 `BodyRuntime` 形库；现在在 `live2d.ts` 的 `play` 包装里用 `beginExternalForeground()` / `endExternalForeground()` 标为外部前景，走同一套说话让位/恢复规则。
- 旧 motion 的等待改为可被 `stop()`/新动作唤醒：停止或被顶掉时旧 `play` 立即 `resolve(false)`，`finally` 随即撤掉外部前景；说话身体不用等旧动作原时长走完才回来。
- 已验证：`frontend/test/speech-channel.test.ts` 覆盖
  - 动作开始约 120ms 内说话身体淡出、期间头线不被说话带偏；
  - 动作自然 exit 后约 220ms 内说话身体淡入恢复；
  - 旧 motion 外部前景时 `speechBodyGain=0`、`mouthOwner=tts`、结束后恢复；
  - 动作先起、TTS 在动作中才开始时，动作仍为主、说话只留嘴线，动作结束自动进说话；
  - 取消动作后说话身体自动淡入；
  - `motion-stop.test.ts`：`stop()`/新动作顶掉旧动作时旧 `play` 立即结束。
  - 独显/低态/无形/换神等硬暂停路径的既有测试。

## 2. 动作形时机：音频门控 + 触发词

- 新路径（body 工具动作）：`ActionCueGate`（`frontend/src/emotion-visual/body/action-cue-gate.ts`）统一管时机：
  - `conversation.ts` 在 `runTurn()` 开始发请求前就按朗读配置设置 `speechExpected`，body 工具动作命令到达时门控已知道本轮会不会朗读；
  - 有朗读：命令先挂起，**音频起播前绝不执行**；音频 `playing` 后按 `at` 触发词在当前 TTS 段文本中定位字符，用 `mouthStartMsForChar()`（`mouth-timeline.ts`，已补 char 下标）换算目标时间，`audio.currentTime*1000 >= targetMs` 才执行；
  - 无 `at`：音频起播后立即执行（仍不早于音频）；
  - `at` 当前段找不到：等下一段 cue；音频结束仍未找到 → 作废，不补到无声期；
  - 音频结束/打断：待播作废，并取消音频期间的动作形（新形库 `cancelLibraryForeground` + 旧 motion `stopAction`），不留到无声期；
  - 没开朗读 / TTS 失败（`isSpeechFailed()`）：新模型动作回退随机 **1000–3000ms**（`action-delay.ts`）；`source="body-auto"` 的空闲自动动作保持原有即时行为。
- body 工具 schema 已加可选 `at`（回复原句里的连续字/词）；`BodyCommand` 透传 `at`。
- 旧的 `<<act>>` 回复动作队列仍是旧路（1.5 秒轮询、无字位锚点）：它没有被纳入 `ActionCueGate`；只保留外部前景让位与音频结束时 `stopAction`。**它尚不满足“音频门控+字位触发”。**

## 3. 尚未做 / 已知边界

- 旧 `<<act>>` 路径没有接入音频门控与字位触发（仍按 ActionScheduler 轮询；仅执行音频结束取消与外部前景让位）。
- `at` 目前取当前 TTS 段的**第一次**匹配；重复词/跨段锚点的选择规则还没有更细的配置。
- 音频时长非法时退到“音频起点”执行，而不是字位时间。
- 音频结束时新形库动作走 `cancelLibraryForeground()` 的优雅退出，exit 过渡仍可能延续一小段；若要求瞬间硬切需再改。
- 说话形与动作形共存的让位/恢复（`speechBodyGain`）已存在，旧 motion 的外部前景也已接入。

## 4. 测试

- `frontend/test/action-cue-gate.test.ts`：命令早到不播、音频起播后到锚点字才执行、无锚点不早于音频、音频结束作废、音频结束取消动作、无朗读回退、TTS 失败回退、清空/auto。
- `frontend/test/action-form-delay.test.ts`：随机范围、无 TTS 时延迟/覆盖/清空、延迟为 0 时立即执行。
- `frontend/test/speech-channel.test.ts`：说话 × 前景动作淡出/恢复、旧 motion 外部前景。
