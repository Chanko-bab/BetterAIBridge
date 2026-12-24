// #身体 · #神形
/**
 * 情绪 → 行为潜变量与选神。纯计算，不读写舞台；
 * 数值是阶段一默认原型，后续按下位神/试跑数据校准。
 */
import {
    DEBUG_EMOTION_BASELINE,
    DEBUG_EMOTION_KEYS,
    type DebugEmotionKey,
    type DebugEmotionValues,
} from "../shared/debug-emotion";
import type { EmotionSpiritSpec, SpiritSpec } from "../shared/types";

export interface BehaviorProfile {
    energy: number;
    tension: number;
    warmth: number;
    low: number;
    dominance: number;
    ampGain: number;
    idleAmp: number;
    idleTempo: number;
    gazeActivity: number;
    microExpression: number;
    tremor: number;
    formAmp: number;
    formSpeed: number;
    expressionGain: number;
    postureBias: { lift: number; shrink: number; forward: number; open: number; gaze: number };
    primaryEmotion: DebugEmotionKey;
    primaryValue: number;
}

export interface EmotionSpiritChoice {
    spiritId: string;
    score: number;
    primaryEmotion: DebugEmotionKey;
    primaryValue: number;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

function safeValue(values: DebugEmotionValues, key: DebugEmotionKey): number {
    const value = values[key];
    return Number.isFinite(value) ? clamp(value, 0, 10000) : DEBUG_EMOTION_BASELINE;
}

function delta(values: DebugEmotionValues, key: DebugEmotionKey): number {
    return clamp((safeValue(values, key) - DEBUG_EMOTION_BASELINE) / 5000, -1, 1);
}

export function computeBehaviorProfile(values: DebugEmotionValues): BehaviorProfile {
    const d = {} as Record<DebugEmotionKey, number>;
    for (const key of DEBUG_EMOTION_KEYS) d[key] = delta(values, key);

    const energy = clamp(
        0.30 * d.joy + 0.15 * d.anger + 0.15 * d.pride + 0.15 * d.love + 0.15 * d.surprise
            - 0.15 * d.sadness - 0.25 * d.shame - 0.35 * d.disgust - 0.10 * d.envy - 0.25 * d.fear - 0.15 * d.confusion,
        -1, 1,
    );
    const tension = clamp(
        0.35 * d.fear + 0.30 * d.anxiety + 0.25 * d.anger + 0.10 * d.surprise - 0.15 * d.joy + 0.05 * d.confusion,
        -1, 1,
    );
    const warmth = clamp(
        0.35 * d.joy + 0.30 * d.love - 0.30 * d.anger - 0.20 * d.disgust - 0.10 * d.envy + 0.05 * d.sadness,
        -1, 1,
    );
    const low = clamp(
        0.35 * d.sadness + 0.30 * d.shame + 0.20 * d.fear + 0.15 * d.confusion - 0.15 * d.anger - 0.20 * d.pride - 0.10 * d.joy,
        -1, 1,
    );
    const dominance = clamp(
        0.35 * d.pride + 0.30 * d.anger + 0.10 * d.disgust - 0.35 * d.fear - 0.20 * d.shame - 0.15 * d.sadness,
        -1, 1,
    );

    let primaryEmotion: DebugEmotionKey = DEBUG_EMOTION_KEYS[0];
    let primaryValue = safeValue(values, primaryEmotion);
    for (const key of DEBUG_EMOTION_KEYS) {
        const value = safeValue(values, key);
        if (value > primaryValue) {
            primaryEmotion = key;
            primaryValue = value;
        }
    }
    const ampGain = clamp(0.25 + 0.75 * (primaryValue / 10000), 0.25, 1);
    const idleAmp = clamp((0.45 + 0.35 * energy + 0.25 * tension - 0.35 * low) * ampGain, 0.15, 1.2);
    const idleTempo = clamp(1 + 0.5 * energy + 0.3 * tension - 0.3 * low, 0.5, 2);
    const gazeActivity = clamp(0.55 + 0.25 * energy + 0.25 * Math.max(0, tension) - 0.2 * low, 0.15, 1.2);
    const microExpression = clamp(0.35 + 0.25 * energy + 0.20 * warmth + 0.15 * tension, 0.15, 1.2);
    const tremor = clamp(0.15 + 0.45 * Math.max(0, tension) + 0.25 * Math.max(0, -dominance) + 0.15 * Math.max(0, low), 0.1, 1.2);
    const formAmp = clamp((0.45 + 0.55 * energy + 0.25 * Math.max(0, tension) - 0.25 * low) * ampGain, 0.2, 1.2);
    const formSpeed = clamp(1 + 0.35 * energy + 0.25 * tension - 0.25 * low, 0.5, 1.7);
    const expressionGain = clamp(0.65 + 0.35 * ampGain + 0.15 * Math.abs(dominance) + 0.10 * Math.max(0, tension), 0.5, 1.3);

    return {
        energy, tension, warmth, low, dominance, ampGain, idleAmp, idleTempo,
        gazeActivity, microExpression, tremor, formAmp, formSpeed, expressionGain,
        postureBias: {
            lift: clamp(dominance - 0.5 * low, -1, 1),
            shrink: clamp(low + Math.max(0, -dominance) * 0.5, 0, 1),
            forward: clamp(Math.max(0, warmth) + 0.2 * Math.max(0, low), 0, 1),
            open: clamp(Math.max(0, dominance) + 0.3 * warmth, 0, 1),
            gaze: clamp(0.5 + 0.5 * energy + 0.2 * gazeActivity, 0, 1.5),
        },
        primaryEmotion,
        primaryValue,
    };
}

interface SpiritRule {
    spiritId: string;
    primary: DebugEmotionKey;
    companions?: DebugEmotionKey[];
}

/** 初始映射表；没有规则的 focused/lazy 暂不参与自动选择。 */
const SPIRIT_RULES: SpiritRule[] = [
    { spiritId: "playful", primary: "joy" },
    { spiritId: "intimate", primary: "love", companions: ["joy"] },
    { spiritId: "confident", primary: "pride", companions: ["joy"] },
    { spiritId: "arrogant", primary: "disgust", companions: ["pride", "anger"] },
    { spiritId: "pleasing", primary: "shame", companions: ["anxiety", "love"] },
    { spiritId: "alert", primary: "fear", companions: ["surprise"] },
    { spiritId: "defensive", primary: "anger", companions: ["fear"] },
    { spiritId: "tired", primary: "sadness", companions: ["anxiety"] },
    { spiritId: "blank", primary: "confusion", companions: ["sadness"] },
];

const HIGH_COMPANION = DEBUG_EMOTION_BASELINE + 1000;
const MIN_PRIMARY = DEBUG_EMOTION_BASELINE + 500;
const COMPANION_BONUS = 600;

export interface VisualEmotionChoice {
    spiritId: string;
    score: number;
    primaryEmotion: DebugEmotionKey;
    primaryValue: number;
}

export const EMOTION_SPIRIT_ENTER = 7000;
export const CALM_SPIRIT_ENTER = 5000;

/**
 * 自然/动漫档：最高情绪 >=7000 取情绪神；5000~7000 取 calm；
 * 全部低于 5000 为低态（不选神）。
 */
export function resolveNaturalSpirit(values: DebugEmotionValues, currentEmotionId: string | null = null): VisualSpiritSelection {
    let primaryEmotion: DebugEmotionKey = DEBUG_EMOTION_KEYS[0];
    let primaryValue = safeValue(values, primaryEmotion);
    for (const key of DEBUG_EMOTION_KEYS) {
        const value = safeValue(values, key);
        if (value > primaryValue || (value === primaryValue && key === currentEmotionId && primaryEmotion !== currentEmotionId)) {
            primaryEmotion = key;
            primaryValue = value;
        }
    }
    if (primaryValue >= EMOTION_SPIRIT_ENTER) {
        return { spiritId: primaryEmotion, kind: "emotion", primaryEmotion, primaryValue };
    }
    if (primaryValue >= CALM_SPIRIT_ENTER) {
        return { spiritId: "calm", kind: "calm", primaryEmotion, primaryValue };
    }
    return { spiritId: null, kind: "low", primaryEmotion, primaryValue };
}

export interface VisualSpiritSelection {
    spiritId: string | null;
    kind: "low" | "calm" | "emotion";
    primaryEmotion: DebugEmotionKey;
    primaryValue: number;
}

/** 情绪神主路径（兼容旧调用）：非低态返回神 ID，低态返回 calm 占位。 */
export function resolveVisualEmotionSpirit(values: DebugEmotionValues): VisualEmotionChoice {
    const natural = resolveNaturalSpirit(values);
    return {
        spiritId: natural.spiritId ?? "calm",
        score: natural.primaryValue,
        primaryEmotion: natural.primaryEmotion,
        primaryValue: natural.primaryValue,
    };
}

/**
 * 主播档：本轮 applied brain changes 的正向变化优先（变化档位最大者，
 * 平票保留当前情绪/取当前值大者），没有正向变化再取最高情绪；
 * 仍全部 <5000 则低态。changes 为当前一轮五档跃迁值（-5..5）。
 */
export function resolveStreamerSpirit(
    values: DebugEmotionValues,
    changes: Partial<Record<DebugEmotionKey, number>> | null | undefined,
    currentEmotionId: string | null,
): VisualSpiritSelection {
    let bestKey: DebugEmotionKey | null = null;
    let bestBand = 0;
    let bestValue = -1;
    for (const key of DEBUG_EMOTION_KEYS) {
        const band = Math.trunc(Number(changes?.[key]) || 0);
        if (band <= 0) continue;
        const value = safeValue(values, key);
        const better = band > bestBand
            || (band === bestBand && key === currentEmotionId)
            || (band === bestBand && key !== currentEmotionId && bestKey !== currentEmotionId && value > bestValue);
        if (better) {
            bestKey = key;
            bestBand = band;
            bestValue = value;
        }
    }
    if (bestKey) {
        return { spiritId: bestKey, kind: "emotion", primaryEmotion: bestKey, primaryValue: safeValue(values, bestKey) };
    }
    const fallback = resolveNaturalSpirit(values, currentEmotionId);
    if (fallback.kind === "emotion") return fallback;
    // 主播档没有固定自然状态：没有正跃迁时也不走 calm；
    // 最大值 >=5000 直接按最大值情绪神演绎，只有全部 <5000 才低态。
    if (fallback.primaryValue < CALM_SPIRIT_ENTER) return fallback;
    return {
        spiritId: fallback.primaryEmotion,
        kind: "emotion",
        primaryEmotion: fallback.primaryEmotion,
        primaryValue: fallback.primaryValue,
    };
}

/** 下位神类概率：叠加神 70%，姿态 15%，表情 15%；缺失类按剩余权重归一。 */
export const LOWER_STACK_WEIGHT = 0.70;
export const LOWER_POSTURE_WEIGHT = 0.15;
export const LOWER_EXPRESSION_WEIGHT = 0.15;

export type LowerDrawClass = "stack" | "posture" | "expression";
/** 单个情绪神内、每类上一次被抽中的条目；只保留下一次抽取需要排除的那个。 */
export type LowerDrawMemory = Partial<Record<LowerDrawClass, string>>;
export interface LowerRoll {
    kind: LowerDrawClass;
    stackId: string | null;
    postureId: string;
    expressionId: string;
}

type LowerLike = { id: string; emotionId?: string; postureId?: string; expressionId?: string; technicalDimension?: string; visualDimension?: string };

function pickRandom<T>(items: T[], rng: () => number): T {
    const r = Math.min(Math.max(rng(), 0), 0.999999999);
    return items[Math.floor(r * items.length)];
}

/**
 * 进入情绪神事件时抽一个下位选择：
 * - 类权重 叠加 70 / 姿态 15 / 表情 15，缺失类按可抽类权重归一；
 * - 类内单轮不放回：每类记住上次抽中的条目，下次该类排除它；
 * - 单候选类抽中后，下一轮退出该类去另外两类，再下一轮恢复；
 * - 姿态类保留当前表情，表情类保留当前姿态；不要求组合预先存在 stackSpirit。
 * memory 由调用方按情绪神保存（切神/低态清空），这里原地更新。
 */
export function rollLowerSpirit(
    emotionId: string | null,
    stacks: LowerLike[],
    lowers: LowerLike[],
    current: { stackId?: string | null; postureId?: string | null; expressionId?: string | null },
    rng: () => number = Math.random,
    memory: LowerDrawMemory = {},
): LowerRoll | null {
    const mineStacks = stacks.filter((s) => s.postureId && s.expressionId
        && (emotionId === null || s.emotionId === undefined || s.emotionId === emotionId));
    const mineLowers = lowers.filter((l) => emotionId === null || l.emotionId === undefined || l.emotionId === emotionId);
    const dimOf = (l: LowerLike) => l.technicalDimension ?? l.visualDimension;
    const postures = [...new Set(mineLowers.filter((l) => dimOf(l) === "posture").map((l) => l.id))];
    const expressions = [...new Set(mineLowers.filter((l) => dimOf(l) === "expression").map((l) => l.id))];
    const stackById = new Map(mineStacks.map((s) => [s.id, s] as const));
    const pools: Record<LowerDrawClass, string[]> = {
        stack: mineStacks.map((s) => s.id),
        posture: postures,
        expression: expressions,
    };
    const weights: Record<LowerDrawClass, number> = {
        stack: LOWER_STACK_WEIGHT,
        posture: LOWER_POSTURE_WEIGHT,
        expression: LOWER_EXPRESSION_WEIGHT,
    };
    const order: LowerDrawClass[] = ["stack", "posture", "expression"];

    const candidatesFor = (cls: LowerDrawClass): string[] => {
        const last = memory[cls];
        return last ? pools[cls].filter((id) => id !== last) : [...pools[cls]];
    };
    const candidates: Partial<Record<LowerDrawClass, string[]>> = {};
    const exhaustedAtStart: LowerDrawClass[] = [];
    const eligible: LowerDrawClass[] = [];
    for (const cls of order) {
        if (pools[cls].length === 0) continue;
        const list = candidatesFor(cls);
        if (list.length === 0) exhaustedAtStart.push(cls);
        else {
            candidates[cls] = list;
            eligible.push(cls);
        }
    }
    if (eligible.length === 0) {
        // 防御：正常调用不可能同时把所有非空类耗尽；清掉记忆重来一轮。
        for (const cls of order) if (pools[cls].length) {
            memory[cls] = undefined;
            candidates[cls] = [...pools[cls]];
            eligible.push(cls);
        }
        exhaustedAtStart.length = 0;
    }
    if (eligible.length === 0) return null;

    const total = eligible.reduce((sum, cls) => sum + weights[cls], 0);
    const classRoll = Math.min(Math.max(rng(), 0), 0.999999999) * total;
    let acc = 0;
    let chosen: LowerDrawClass = eligible[eligible.length - 1];
    for (const cls of eligible) {
        acc += weights[cls];
        if (classRoll < acc) {
            chosen = cls;
            break;
        }
    }
    const itemId = pickRandom(candidates[chosen]!, rng);
    for (const cls of exhaustedAtStart) memory[cls] = undefined;
    memory[chosen] = itemId;
    const baseExpression = current.expressionId && expressions.includes(current.expressionId)
        ? current.expressionId
        : expressions[0] ?? "";
    const basePosture = current.postureId && postures.includes(current.postureId)
        ? current.postureId
        : postures[0] ?? "";

    if (chosen === "stack") {
        const s = stackById.get(itemId)!;
        return { kind: "stack", stackId: s.id, postureId: s.postureId!, expressionId: s.expressionId! };
    }
    const postureId = chosen === "posture" ? itemId : basePosture;
    const expressionId = chosen === "expression" ? itemId : baseExpression;
    const pair = mineStacks.find((s) => s.postureId === postureId && s.expressionId === expressionId);
    return { kind: chosen, stackId: pair?.id ?? null, postureId, expressionId };
}

export function resolveEmotionSpirit(spirits: SpiritSpec[], values: DebugEmotionValues): EmotionSpiritChoice | null {
    const topValue = Math.max(...DEBUG_EMOTION_KEYS.map((k) => safeValue(values, k)));
    if (topValue <= DEBUG_EMOTION_BASELINE) return null;
    let primaryEmotion: DebugEmotionKey = DEBUG_EMOTION_KEYS[0];
    let primaryValue = safeValue(values, primaryEmotion);
    for (const key of DEBUG_EMOTION_KEYS) {
        const value = safeValue(values, key);
        if (value > primaryValue) {
            primaryEmotion = key;
            primaryValue = value;
        }
    }
    const known = new Set(spirits.map((g) => g.id));
    let best: EmotionSpiritChoice | null = null;
    for (const rule of SPIRIT_RULES) {
        if (!known.has(rule.spiritId)) continue;
        const base = safeValue(values, rule.primary);
        if (base < MIN_PRIMARY) continue;
        const boosted = (rule.companions ?? []).some((k) => safeValue(values, k) >= HIGH_COMPANION);
        const score = base + (boosted ? COMPANION_BONUS : 0);
        if (!best || score > best.score) {
            best = { spiritId: rule.spiritId, score, primaryEmotion, primaryValue };
        }
    }
    return best;
}

/**
 * 选神滞回：最高情绪领先至少 300，同一候选持续 500ms 才返回目标神。
 * update 由身体运行时的行为时钟驱动（毫秒）。
 */
export class EmotionSelector {
    private pending: { spiritId: string; sinceMs: number } | null = null;
    private readonly margin: number;
    private readonly dwellMs: number;

    constructor(margin = 300, dwellMs = 500) {
        this.margin = Math.max(0, margin);
        this.dwellMs = Math.max(0, dwellMs);
    }

    update(values: DebugEmotionValues, spirits: SpiritSpec[], currentSpiritId: string, nowMs: number): string | null {
        const valuesSorted = DEBUG_EMOTION_KEYS
            .map((key) => safeValue(values, key))
            .sort((a, b) => b - a);
        if (valuesSorted.length < 2 || valuesSorted[0] - valuesSorted[1] < this.margin) {
            this.pending = null;
            return null;
        }
        const choice = resolveEmotionSpirit(spirits, values);
        if (!choice || choice.spiritId === currentSpiritId) {
            this.pending = null;
            return null;
        }
        if (!this.pending || this.pending.spiritId !== choice.spiritId) {
            this.pending = { spiritId: choice.spiritId, sinceMs: nowMs };
        }
        if (nowMs - this.pending.sinceMs < this.dwellMs) return null;
        this.pending = null;
        return choice.spiritId;
    }

    /** 新主路径：返回情绪神 ID；低情绪返回 calm，不要求与其他情绪比较 margin。 */
    updateByEmotions(
        values: DebugEmotionValues,
        emotions: EmotionSpiritSpec[],
        currentSpiritId: string,
        nowMs: number,
    ): string | null {
        const known = new Set(emotions.map((e) => e.id));
        const choice = resolveVisualEmotionSpirit(values);
        if (!known.has(choice.spiritId)) return null;
        if (choice.spiritId === currentSpiritId) {
            this.pending = null;
            return null;
        }
        if (choice.spiritId !== "calm") {
            const valuesSorted = DEBUG_EMOTION_KEYS
                .map((key) => safeValue(values, key))
                .sort((a, b) => b - a);
            if (valuesSorted.length < 2 || valuesSorted[0] - valuesSorted[1] < this.margin) {
                this.pending = null;
                return null;
            }
        }
        if (!this.pending || this.pending.spiritId !== choice.spiritId) {
            this.pending = { spiritId: choice.spiritId, sinceMs: nowMs };
        }
        if (nowMs - this.pending.sinceMs < this.dwellMs) return null;
        this.pending = null;
        return choice.spiritId;
    }

    reset(): void {
        this.pending = null;
    }

    debug(): Record<string, unknown> {
        return { pending: this.pending ? { ...this.pending } : null, margin: this.margin, dwellMs: this.dwellMs };
    }
}
