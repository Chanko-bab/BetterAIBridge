// #身体 · #神形
/**
 * 情绪头线幅度预算：情绪主值 → 幅度因子 p。
 *
 * 自动状态下头线只能使用物理可动范围（x ±30° / y ±20°）的 p 成，
 * p 先按情绪主值分段，再按档位封顶（拟真 50% / 动漫 60% / 主播 80%）。
 * 不按当前动态形的固有摆幅换算，也不提供“最远满幅”调试分支。
 * 参数直调仍走 ±30° / ±20° 的完整范围。
 */
import type { BehaviorProfile } from "./behavior";
import type { ProfileName } from "../../tether/dynamics";

export const HEAD_FACTOR_FLOOR = 0;
/** 所有档位中的最高自动上限；各档的实际封顶见 HEAD_FACTOR_CEILINGS。 */
export const HEAD_FACTOR_CEILING = 0.80;
/** 情绪神自动头线封顶：拟真 50% / 动漫 60% / 主播 80%。 */
export const HEAD_FACTOR_CEILINGS: Readonly<Record<ProfileName, number>> = {
    realistic: 0.50,
    anime: 0.60,
    streamer: HEAD_FACTOR_CEILING,
};
/** 5000~7000（平静区）的线性上限，先按 spec 暂定 0.08，实机再调。 */
export const HEAD_CALM_CAP = 0.08;
export const HEAD_PHYSICAL_LIMIT = { x: 30, y: 20 } as const;
/** 前景动作形的头线上限：按“动漫档情绪值 7500”的自动头线预算取值（p=0.40）。 */
export const ACTION_HEAD_CAP_VALUE = 7500;

/** 7000 起的分段折线锚点，段内线性插值；0..5000=0，5000..7000=0..0.08。 */
const HEAD_FACTOR_ANCHORS: ReadonlyArray<readonly [number, number]> = [
    [7000, 0.30],
    [7500, 0.40],
    [8500, 0.60],
    [10000, HEAD_FACTOR_CEILING],
];

export interface HeadBudget {
    /** 当前情绪主值的 p 值（0.12..0.80）。 */
    factor: number;
    p: number;
    /** 归一化空间允许范围（-p..p）。 */
    min: { x: number; y: number };
    max: { x: number; y: number };
    /** 对应物理角度峰值（±30p°, ±20p°）。 */
    degrees: { x: number; y: number };
}

export function isHeadLineKey(key: string): boolean {
    return key === "HeadLine.x" || key === "HeadLine.y";
}

/** 不分档的情绪主值折线；动作形的固定 0.40 上限也从这条基准曲线取值。 */
function headAmplitudeCurve(primaryValue: number): number {
    const value = Number.isFinite(primaryValue) ? primaryValue : 0;
    if (value <= 5000) return HEAD_FACTOR_FLOOR;
    if (value < 7000) return HEAD_CALM_CAP * ((value - 5000) / 2000);
    const last = HEAD_FACTOR_ANCHORS[HEAD_FACTOR_ANCHORS.length - 1];
    if (value >= last[0]) return HEAD_FACTOR_CEILING;
    let factor = HEAD_FACTOR_ANCHORS[0][1];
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

/** 当前档位的自动头线系数：基准折线再按档位封顶（拟真 .50 / 动漫 .60 / 主播 .80）。 */
export function headAmplitudeFactor(primaryValue: number, profile: ProfileName): number {
    return Math.min(headAmplitudeCurve(primaryValue), HEAD_FACTOR_CEILINGS[profile]);
}

export function computeHeadBudget(
    behavior: BehaviorProfile | null,
    profile: ProfileName,
    primaryValueOverride?: number,
): HeadBudget | null {
    if (!behavior) return null;
    const value = primaryValueOverride ?? behavior.primaryValue;
    const factor = headAmplitudeFactor(value, profile);
    return {
        factor,
        p: factor,
        min: { x: -factor, y: -factor },
        max: { x: factor, y: factor },
        degrees: {
            x: HEAD_PHYSICAL_LIMIT.x * factor,
            y: HEAD_PHYSICAL_LIMIT.y * factor,
        },
    };
}

export const ACTION_HEAD_CAP_FACTOR = headAmplitudeCurve(ACTION_HEAD_CAP_VALUE);

/** 前景动作形期间的固定头线预算：不随当前情绪高低放宽，也不改变其他线的规则。 */
export function actionHeadCapBudget(): HeadBudget {
    const factor = ACTION_HEAD_CAP_FACTOR;
    return {
        factor,
        p: factor,
        min: { x: -factor, y: -factor },
        max: { x: factor, y: factor },
        degrees: {
            x: HEAD_PHYSICAL_LIMIT.x * factor,
            y: HEAD_PHYSICAL_LIMIT.y * factor,
        },
    };
}
