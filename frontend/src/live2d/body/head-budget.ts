/**
 * 头线最大幅度预算纯函数：情绪主值 → 幅度因子 p、当前动态形 stay 头线峰峰值 R，
 * 以及围绕“基座偏置 + 动态形中点”的 HeadLine 允许带。全部在 DOF 的 [-1,1] 归一化空间。
 */
import { sampleCurve } from "./curve";
import { isDynamicForm, motionPathScale, stayDurationMs } from "./form-plan";
import { profileGain } from "./intensity";
import type { BehaviorProfile } from "./behavior";
import type { FormSpec } from "./types";
import type { ProfileName } from "../../tether/dynamics";

export const HEAD_FACTOR_FLOOR = 0.12;
export const HEAD_FACTOR_CEILING = 0.80;

/** 情绪主值 → 幅度因子 p 的分段折线锚点，段内线性插值。 */
const HEAD_FACTOR_ANCHORS: ReadonlyArray<readonly [number, number]> = [
    [0, HEAD_FACTOR_FLOOR],
    [5000, HEAD_FACTOR_FLOOR],
    [7000, 0.30],
    [7500, 0.40],
    [8500, 0.60],
    [10000, HEAD_FACTOR_CEILING],
];

export interface HeadBudget {
    /** 当前情绪主值的 p 值（0.12..0.80）。 */
    factor: number;
    /** 当前动态形 stay 头线 R（峰峰值），已含 pathScale 与 profileGain，不含 p。 */
    span: { x: number; y: number };
    /** 预算中心（基座偏置 + 动态形中点，已乘 p × profileGain）。 */
    center: { x: number; y: number };
    /** 相对中心的半宽（p × R / 2）。 */
    half: { x: number; y: number };
    /** HeadLine.x/y 允许带（归一化空间）。 */
    band: {
        x: { min: number; max: number };
        y: { min: number; max: number };
    };
}

export interface HeadBudgetInput {
    form: FormSpec | null | undefined;
    behavior: BehaviorProfile | null;
    profile: ProfileName;
    explicitPosture: boolean;
    /** 基座神的原始归一化头线目标，不包含动态形路径。 */
    baseHead: { x: number; y: number };
}

export function isHeadLineKey(key: string): boolean {
    return key === "HeadLine.x" || key === "HeadLine.y";
}

export function headAmplitudeFactor(primaryValue: number): number {
    const value = Number.isFinite(primaryValue) ? primaryValue : 0;
    if (value <= HEAD_FACTOR_ANCHORS[0][0]) return HEAD_FACTOR_FLOOR;
    const last = HEAD_FACTOR_ANCHORS[HEAD_FACTOR_ANCHORS.length - 1];
    if (value >= last[0]) return HEAD_FACTOR_CEILING;
    let factor = HEAD_FACTOR_FLOOR;
    for (let i = 0; i < HEAD_FACTOR_ANCHORS.length - 1; i++) {
        const [x0, y0] = HEAD_FACTOR_ANCHORS[i];
        const [x1, y1] = HEAD_FACTOR_ANCHORS[i + 1];
        if (value >= x0 && value <= x1) {
            const span = x1 - x0;
            factor = span <= 0 ? y1 : y0 + ((y1 - y0) * (value - x0)) / span;
            break;
        }
    }
    return Math.min(HEAD_FACTOR_CEILING, Math.max(HEAD_FACTOR_FLOOR, factor));
}

interface HeadAxisExtents {
    min: number;
    max: number;
    /** 峰峰值 max - min。 */
    span: number;
    /** 路径中点 (max + min) / 2。 */
    mid: number;
}

const ZERO_EXTENTS: HeadAxisExtents = { min: 0, max: 0, span: 0, mid: 0 };

/** 取 stay 段 [0, stayDurationMs] 内该轴头线曲线的极值；路径/曲线缺失时按 0。 */
function stayHeadExtents(form: FormSpec, key: string): HeadAxisExtents {
    const curve = form.stay?.path?.[key];
    if (!curve || curve.length === 0) return ZERO_EXTENTS;
    const rawDuration = stayDurationMs(form);
    const duration = Number.isFinite(rawDuration) ? Math.max(0, rawDuration) : 0;
    let min = sampleCurve(curve, 0);
    let max = min;
    const consider = (t: number): void => {
        const value = sampleCurve(curve, t);
        if (value < min) min = value;
        if (value > max) max = value;
    };
    // 分段线性曲线的极值只可能落在关键帧或区间端点上。
    for (const keyframe of curve) {
        if (Number.isFinite(keyframe.atMs) && keyframe.atMs >= 0 && keyframe.atMs <= duration) {
            consider(keyframe.atMs);
        }
    }
    consider(duration);
    return { min, max, span: max - min, mid: (max + min) / 2 };
}

export function dynamicFormHeadSpan(
    form: FormSpec | null | undefined,
    profile: ProfileName,
): { x: number; y: number } {
    if (!form || !isDynamicForm(form)) return { x: 0, y: 0 };
    const gain = profileGain(profile);
    return {
        x: stayHeadExtents(form, "HeadLine.x").span * motionPathScale(form.motion, "HeadLine.x") * gain,
        y: stayHeadExtents(form, "HeadLine.y").span * motionPathScale(form.motion, "HeadLine.y") * gain,
    };
}

interface AxisBudget {
    span: number;
    center: number;
    half: number;
}

function computeAxisBudget(form: FormSpec, key: string, base: number, factor: number, gain: number): AxisBudget {
    const extents = stayHeadExtents(form, key);
    const pathScale = motionPathScale(form.motion, key);
    const span = extents.span * pathScale * gain;
    const center = factor * gain * (base + extents.mid * pathScale);
    const half = (factor * span) / 2;
    return { span, center, half };
}

export function computeHeadBudget(input: HeadBudgetInput): HeadBudget | null {
    const { form, behavior, profile, explicitPosture, baseHead } = input;
    if (!form || !isDynamicForm(form) || !behavior || explicitPosture !== false) return null;
    const factor = headAmplitudeFactor(behavior.primaryValue);
    const gain = profileGain(profile);
    const x = computeAxisBudget(form, "HeadLine.x", baseHead.x, factor, gain);
    const y = computeAxisBudget(form, "HeadLine.y", baseHead.y, factor, gain);
    return {
        factor,
        span: { x: x.span, y: y.span },
        center: { x: x.center, y: y.center },
        half: { x: x.half, y: y.half },
        band: {
            x: { min: x.center - x.half, max: x.center + x.half },
            y: { min: y.center - y.half, max: y.center + y.half },
        },
    };
}
