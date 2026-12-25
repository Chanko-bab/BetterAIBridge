# 立绘：说话形 × 动作形共存与动作形时机

> 规则（用户口径）：**说话形与动作形不冲突**，即使说话形有自己的身体动作。
> 说话形期间播放动作形时，以动作形为主；此时说话形只表现为**嘴线**；动作形播完，自动回到说话形。不是谁独占谁。
> 实现：`frontend/src/emotion-visual/body/runtime/runtime.ts`（speech 通道）、`action-delay.ts`、`bridge.ts`、`panel/live2d/page.ts`、`panel/shared/voice.ts`、`panel/chat/conversation.ts`。
> **2026-12-25 晚更新**：TTS 带 cue 时现役路径是 `speechBehavior` 三态说话层（见 `2026-12-25-动态逻辑与说话行为设计.md`）：动作打断→说话形退出；动作完成→说话形从动作终点重新 `enter`，按当前语音/文本位置选下一行为；嘴型与表情继续。下文 §1 的 `speechBodyGain` 叠加层是**无 cue/预览/旧测试的回退路径**。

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

## 2. 动作形时机：每段中段槽 + 音频门控

12-24 纠偏：不是“整轮只做一个”，而是**每一段（TTS segment / 一个气泡）都有概率在中间做一个动作形**；主动机（自发）与自动机（下意识）按同一套段槽协作。

- `ActionCueGate`（`frontend/src/emotion-visual/body/runtime/action-cue-gate.ts`）按 `cue.segmentIndex/segmentCount` 管理**每段独立槽位**：
  - 有朗读：命令先挂起，**音频起播前绝不执行**；
  - 主动机（`kind=action`, 模型/身体工具）：`at` 锚点命中哪一段就属于哪一段；无 `at` 时落在整轮**中段那一段**的中点；同一段多个主动机只留最靠近中段的一个；
  - 自动机（`source="body-auto"`）：朗读期间触发时补**当前段的中点**，不再打在音头；同一段已有主动机则让位；无朗读/空闲时保持原有即时行为；
  - 每段最多一个动作；段与段之间 `playing=false` 只是段间隔，**不是整轮结束**，不清后段待播、不取消动作（修复图1多段长回复丢动作）；
  - **同形整轮只播一次**：某个前景形在一段里真正开始后，本轮后续段/后续来源（主动机、Go 自动机、空闲自动动作、意识机、自然行为、旧形名）都不再接受同一个形 ID，避免动作复播；不同形仍可继续；段间不清，整轮结束/打断/失败清空，下一轮可重新出现。统一事实在 `BodyRuntime.beginActionRound/actionPlayedThisRound`，`ActionCueGate` 提前过滤并作废同 ID 待播；
  - **头线上限（仅头线）**：前景动作形播放时，`HeadLine.x/y` 按“动漫档情绪值 7500”的固定 `p=0.40`（±12° / ±8°）收束，不随当前情绪高于 7500 放宽、也不按说话段区分；基线+动作+残差合计收进 ±0.40，动作头线路径按基线余量等比缩放，保持形状/时长；眼/嘴/眉/身体/捕线不动；自动动态形仍按原 p 规则。实现：`ACTION_HEAD_CAP_VALUE/FACTOR`、`actionHeadCapBudget()`、`BodyRuntime.actionHeadCapped` + `actionHeadPathGain`；
  - 整轮结束（`speechExpected: true→false`）/打断/失败：待播作废并取消音频期间的动作形；
  - 没开朗读/TTS 失败：主动机回退随机 **1000–3000ms**；TTS 失败时已挂起且未锁定音频段的动作也转随机回退；
  - `at` 当前段找不到会等下一段；整轮结束仍找不到作废；`mouthStartMsForChar()` 负责字位→音频时间。
- body 工具 schema 已加可选 `at`（回复原句里的连续字/词）；`BodyCommand` 透传 `at`。
- **图1的“诗被中断”另有一个分段 BUG**：`reply.go` 的 `splitReply()` 在「」引文内部遇到“。”也会切气泡，把一首诗劈成两段；已改为成对引号/书名号（「」『』“”‘’《》）内不在句末切，且硬切时不在引号内下刀（极长引文才硬切）。新增 `TestSplitReplyKeepsQuotedPoemTogether`。
- 旧的 `<<act>>` 回复动作队列仍是旧路（1.5 秒轮询、无字位锚点）：未被纳入 `ActionCueGate`；只保留外部前景让位与整轮结束 `stopAction`。

## 3. 尚未做 / 已知边界

- 旧 `<<act>>` 路径没有接入音频门控与字位触发（仍按 ActionScheduler 轮询；仅执行音频结束取消与外部前景让位）。
- `at` 目前取当前 TTS 段的**第一次**匹配；重复词/跨段锚点的选择规则还没有更细的配置。
- 音频时长非法时退到“音频起点”执行，而不是字位时间。
- 整轮结束/打断时新形库动作走 `cancelLibraryForeground()` 的优雅退出，exit 过渡仍可能延续一小段；若要求瞬间硬切需再改。
- 说话形与动作形共存的让位/恢复（`speechBodyGain`）已存在，旧 motion 的外部前景也已接入。

## 4. 测试

- `frontend/test/action-cue-gate.test.ts`：命令早到不播、音频起播后到锚点字才执行、无锚点不早于音频、音频结束作废、音频结束取消动作、无朗读回退、TTS 失败回退、清空/auto。
- `frontend/test/action-form-delay.test.ts`：随机范围、无 TTS 时延迟/覆盖/清空、延迟为 0 时立即执行。
- `frontend/test/speech-channel.test.ts`：说话 × 前景动作淡出/恢复、旧 motion 外部前景。
