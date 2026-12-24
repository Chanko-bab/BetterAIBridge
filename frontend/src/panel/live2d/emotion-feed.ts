// #控制面板 · #立绘
/**
 * 立绘页情绪输入：把内核情绪快照喂给皮套身体运行时。
 *
 * 自动选神只在尚未开启、且没有手动覆盖时启用：原来每拍都调 setAutoSpirit(true)，会把「全部归正」
 * 等手动作留下的覆盖基线清掉，下一拍就把旧情绪神写回来。手动覆盖（含全部归正）交给 setEmotions
 * 内部按“策略真正变化才接管”处理；一旦策略变化释放了覆盖，下一拍会恢复旧的重置/接管节奏。
 * 抽成纯函数便于用 BodyRuntime 单测覆盖这条自动运行路径。
 */
import type {BodyRuntime} from "../../emotion-visual/body";
import {DEBUG_EMOTION_KEYS, type DebugEmotionValues} from "../../emotion-visual/body/shared/debug-emotion";

export type EmotionBrainEval = {seq?: number; changes?: Record<string, number>};

export type EmotionFeedState = {
    values: DebugEmotionValues;
    brainEval: EmotionBrainEval | null;
};

/** 解析 AppService.EmotionState() 的返回；12 条情绪必须齐全且都是有限数，否则跳过本拍。 */
export function parseEmotionState(state: unknown): EmotionFeedState | null {
    const raw = state as {values?: Record<string, unknown>; brainEval?: EmotionBrainEval} | null;
    const values = raw?.values;
    if (!values || typeof values !== "object") return null;
    const next = {} as DebugEmotionValues;
    for (const key of DEBUG_EMOTION_KEYS) {
        const n = Number(values[key]);
        if (!Number.isFinite(n)) return null;
        next[key] = n;
    }
    return {values: next, brainEval: raw?.brainEval ?? null};
}

/**
 * 喂一拍情绪状态。
 * - 自动选神未开启或当前没有手动覆盖时才 setAutoSpirit(true)，不会每拍清零手动覆盖；
 * - setBrainEval / setEmotions 的先后与原实现一致。
 */
export function applyEmotionFeed(body: BodyRuntime, state: unknown): boolean {
    const parsed = parseEmotionState(state);
    if (!parsed) return false;
    const snap = body.snapshot();
    if (!snap.autoSpirit || !snap.manualOverride) body.setAutoSpirit(true);
    const brain = parsed.brainEval;
    if (brain) body.setBrainEval(Number(brain.seq) || 0, brain.changes ?? null);
    body.setEmotions(parsed.values);
    return true;
}
