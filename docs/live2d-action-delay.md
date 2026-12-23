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

## 2. 动作形时机

- **朗读开启且 TTS 可用/播放中**：动作形**实时执行**（不随机等秒），由上面的说话通道让位解决“动作与说话冲突”。
  - `conversation.ts` 在每轮回复开始时 `setSpeechExpected(ttsOn)`，TTS 失败或本轮结束时清零；
  - `live2d.ts` 给 `BodyBridge` 注入：`isSpeechExpected() || live2dVoicePlaying ? 0 : actionFormDelayMs()`；
  - `bridge.ts` 里 `actionFormDelay() = 0` 时直接执行。
- **没开朗读 / 朗读失效**：回退到随机 **1000–3000ms** 后再播动作形（`action-delay.ts`）；同一时间只保留最新一条待播动作形，清空/切页/停用会撤掉。
- 旧的 `<<act>>` 队列仍受 `ActionScheduler` 忙/轮询约束；本次只补了它作为外部前景时的说话让位/恢复，没有改它的入队与轮询。

## 3. 尚未做

- **“说到某个字才触发”**没有实现：目前两条动作路径都只有动作 id，没有触发词/字位锚点；`MouthToken` 也没有字符 index 到音频时间的映射；TTS 状态未暴露逐帧播放时间。朗读开启时动作是**立即**起势（随后与说话共存），不是等说到某个字。
- 后续若要做字位实时触发，需要：在动作指令里带触发词/段内字符偏移；`mouth-timeline` 提供字符→时间映射；TTS 暴露播放进度；TTS 未开/失败时才用随机 1–3 秒回退。这属于协议/功能改动，不在本次 BUG 修复内。

## 4. 测试

- `frontend/test/action-form-delay.test.ts`：随机范围、无 TTS 时延迟/覆盖/清空、延迟为 0 时立即执行。
- `frontend/test/speech-channel.test.ts`：说话 × 前景动作淡出/恢复、旧 motion 外部前景。
