// #身体 · #共享
/**
 * 调试用情绪投影：12 条临时情绪值 → 当前神。
 * 边界：纯计算与常量，不读写舞台，不代表正式情绪引擎。
 */

import type { SpiritSpec } from "./types";

export const DEBUG_EMOTION_KEYS = [
    "joy", "love", "pride", "anger", "anxiety", "fear",
    "sadness", "shame", "disgust", "envy", "surprise", "confusion",
] as const;

export type DebugEmotionKey = (typeof DEBUG_EMOTION_KEYS)[number];
export type DebugEmotionValues = Record<DebugEmotionKey, number>;

export const DEBUG_EMOTION_BASELINE = 5000;
export const DEBUG_EMOTION_MAX = 10000;

export function createDebugEmotionValues(baseline = DEBUG_EMOTION_BASELINE): DebugEmotionValues {
    const out = {} as DebugEmotionValues;
    for (const key of DEBUG_EMOTION_KEYS) out[key] = baseline;
    return out;
}

/**
 * 取情绪值高于中点的最大幅度，选择含该情绪标签的神；
 * 都没超过中点时回自然（没有自然则取目录第一个）。
 */
export function projectEmotionSpirit(
    spirits: SpiritSpec[],
    values: DebugEmotionValues,
    baseline = DEBUG_EMOTION_BASELINE,
): string {
    let best: string | null = null;
    let bestScore = 0;
    for (const spirit of spirits) {
        for (const key of spirit.emotion ?? []) {
            const value = values[key as DebugEmotionKey];
            const score = (Number.isFinite(value) ? value : baseline) - baseline;
            if (score > bestScore) {
                best = spirit.id;
                bestScore = score;
            }
        }
    }
    if (best) return best;
    return spirits.find((g) => g.id === "neutral")?.id ?? spirits[0]?.id ?? "";
}
