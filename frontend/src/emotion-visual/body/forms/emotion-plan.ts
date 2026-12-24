// #身体 · #神形
/**
 * 情绪神 → 旧风格基座 + 下位神槽位的纯解析。
 * 执行层仍使用旧的风格/形算法；本模块只产出“有效基座 + 激活 case”。
 */
import { resolveCase, type ResolvedCase } from "./case-plan";
import type { BodyDimension, EmotionSpiritSpec, SpiritSpec, LowerSpiritSpec } from "../shared/types";

export type LowerSlots = Partial<Record<BodyDimension, string>>;

export interface EmotionSelection {
    emotion: EmotionSpiritSpec;
    /** 有效基座风格：姿态槽 ?? 表情槽 ?? baseStyle。 */
    styleId: string;
    lowerIds: LowerSlots;
    cases: ResolvedCase[];
    postureCase?: ResolvedCase;
    expressionCase?: ResolvedCase;
    /** 下位神覆盖的动态形（无覆盖时用有效基座的默认动态形）。 */
    dynamicId?: string;
}

export function defaultLowerIds(emotion: EmotionSpiritSpec): LowerSlots {
    return { posture: emotion.defaultPosture, expression: emotion.defaultExpression };
}

export function makeLowerSlots(
    lowers: Map<string, LowerSpiritSpec>,
    ids: readonly string[] | undefined,
    fallback?: EmotionSpiritSpec,
): LowerSlots | null {
    if (ids && ids.length > 0) {
        const slots: LowerSlots = {};
        for (const id of ids) {
            const lower = lowers.get(id);
            if (!lower) return null;
            if (slots[lower.technicalDimension] && slots[lower.technicalDimension] !== id) return null;
            slots[lower.technicalDimension] = id;
        }
        return slots;
    }
    return fallback ? defaultLowerIds(fallback) : {};
}

/**
 * 把 lowerSpirit 槽位解析成有效风格与 case；任一引用不成立则整体失败。
 * 槽位与分组都按 technicalDimension 区分；visualDimension 与它保持一致，只做冗余校验。
 */
export function resolveEmotionSelection(
    spirits: Map<string, SpiritSpec>,
    lowers: Map<string, LowerSpiritSpec>,
    emotion: EmotionSpiritSpec,
    lowerIds: LowerSlots,
    /** 档位指定的固定演员基座；缺省沿用 emotion.baseStyle。下位 case 仍从各自 style 解析。 */
    styleOverride?: string,
): EmotionSelection | null {
    const posture = lowerIds.posture ? lowers.get(lowerIds.posture) : undefined;
    const expression = lowerIds.expression ? lowers.get(lowerIds.expression) : undefined;
    if (lowerIds.posture && !posture) return null;
    if (lowerIds.expression && !expression) return null;
    for (const lower of [posture, expression]) {
        if (lower && (lower.emotionId !== emotion.id || lower.technicalDimension !== (lower === posture ? "posture" : "expression"))) {
            return null;
        }
    }
    // 基座只来自情绪神自身；下位神的旧风格只是它 case 的宿主，不能把旧脸/旧体态带进基座。
    const styleId = styleOverride && spirits.has(styleOverride) ? styleOverride : emotion.baseStyle;
    if (!spirits.has(styleId)) return null;
    const cases: ResolvedCase[] = [];
    for (const lower of [posture, expression]) {
        if (!lower) continue;
        const spirit = spirits.get(lower.styleId);
        if (!spirit) return null;
        const resolved = resolveCase(spirit, lower.caseId);
        if (!resolved || resolved.dimension !== lower.technicalDimension) return null;
        cases.push(resolved);
    }
    const postureCase = posture ? cases[0] : undefined;
    const expressionCase = expression ? cases[posture ? 1 : 0] : undefined;
    const ids: LowerSlots = {};
    if (posture) ids.posture = posture.id;
    if (expression) ids.expression = expression.id;
    return {
        emotion,
        styleId,
        lowerIds: ids,
        cases,
        postureCase,
        expressionCase,
        dynamicId: posture?.dynamicId ?? expression?.dynamicId,
    };
}
