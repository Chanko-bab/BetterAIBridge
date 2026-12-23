# 立绘：动作形延迟 1–3 秒（说话/动作冲突）

> 2026-12-23 起执行；实现在 `frontend/src/emotion-visual/body/action-delay.ts` 与 `bridge.ts` 的 `BodyBridge.handleCommand`。

## 问题

模型/自动机发出**动作形**（`body:command` 的 `kind=action`）时，过去一到达就立即进入动作形；说话形、TTS 嘴型稍后才起势，于是容易出现“动作形 → 说话形 → 动作形”的观感，嘴动和体动结合不起来。

## 规则

- **动作形指令到达后，不立刻播放**：统一等随机 **1000–3000ms**（含端点）再交给 `BodyRuntime`。
- 延迟期间：
  - 说话（`speech`）、换神、表情、姿态、动态形、档位等指令**照常立即执行**，不排队；因此说话形/嘴型可以先起势；
  - 又有新的动作形到达：**新动作形覆盖旧待播**（避免连续动作形叠在短时间里）；
  - 收到清空/取消类动作（`action` 或 `form` 的 `none/off/cancel`）：**立即撤掉待播动作形**，同时照常执行取消；
  - `stop()` / `suspend()`（切页、卸载、调试预览）也会清掉待播动作形。
- 到点后走原有 `handleCommand` 流程：执行 `applyBodyCommand`、上报形起点、失败时发 `body:rejected`。
- 只延迟 `kind=action` 的可执行动作形。旧的 `<<act:...>>` 动作队列、`kind=form` 的动态形/legacy 形、旧动作按钮**不在此延迟范围内**。
- 随机源可注入（`actionFormDelay` 选项）；测试见 `frontend/test/action-form-delay.test.ts`。

## 未覆盖 / 后续

- 本延迟只解决“动作形抢在说话形前面起势”；说话形与动作形在运行中的通道叠加仍由现有 `speechOverlay` / BodyRuntime 处理。
- 用户还会继续补参考视频用于动作捕捉；新动作形沿用同一规则，无需逐个改调度。
