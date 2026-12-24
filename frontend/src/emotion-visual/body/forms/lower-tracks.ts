// #身体 · #神形
/**
 * 叠加神的两条独立轨道：姿态（头/眼/捕/身等）与表情（眉/嘴/笑眼/脸红）。
 * 纯计算模块，不读写运行时；运行时只在网格写入后读取目标值。
 */
import type { ResolvedCase } from "./case-plan";
import type { ManagedDof } from "../runtime/managed";

export type LowerTrackDimension = "posture" | "expression";

export interface LowerTrackSpec {
    dimension: LowerTrackDimension;
    lowerId: string;
    targets: Record<string, number>;
}

export interface LowerTrackClock {
    elapsedMs: number;
    totalMs: number;
    eyeLandMs: number;
    headLandMs: number;
}

const EXPRESSION_LINE_GROUPS = new Set(["BrowLine", "MouthLine", "SmileEyeLine", "FaceRedLine"]);

function lineGroup(key: string): string {
    const dot = key.indexOf(".");
    return dot < 0 ? key : key.slice(0, dot);
}

function ownsKey(c: ResolvedCase | undefined, key: string): boolean {
    return !!c && Object.prototype.hasOwnProperty.call(c.targets, key);
}

/**
 * 每个受管线只归属一条轨道。先看两个 case 的显式 targets，
 * 两边都写或两边都未写的 key 再按线组落到表情/姿态。
 */
export function splitLowerTrackKeys(
    managed: ManagedDof[],
    posture: ResolvedCase | undefined,
    expression: ResolvedCase | undefined,
): { posture: string[]; expression: string[] } {
    const out = { posture: [] as string[], expression: [] as string[] };
    for (const m of managed) {
        const key = m.key;
        const inPosture = ownsKey(posture, key);
        const inExpression = ownsKey(expression, key);
        let dimension: LowerTrackDimension;
        if (inPosture && !inExpression) dimension = "posture";
        else if (inExpression && !inPosture) dimension = "expression";
        else dimension = EXPRESSION_LINE_GROUPS.has(lineGroup(key)) ? "expression" : "posture";
        out[dimension].push(key);
    }
    return out;
}

const clamp01 = (v: number): number => {
    if (!Number.isFinite(v)) return 0;
    return v < 0 ? 0 : v > 1 ? 1 : v;
};

/** 姿态进度从头线目标到位计时；表情进度在眼线落点后才开始。 */
export function lowerTrackProgress(clock: LowerTrackClock): { posture: number; expression: number } {
    const elapsed = Math.max(0, Number.isFinite(clock.elapsedMs) ? clock.elapsedMs : 0);
    const headLand = clock.headLandMs > 0 ? clock.headLandMs : 0;
    const eyeLand = Math.max(0, Number.isFinite(clock.eyeLandMs) ? clock.eyeLandMs : 0);
    const total = clock.totalMs > 0 ? clock.totalMs : 0;
    const posture = headLand <= 0 ? 1 : clamp01(elapsed / headLand);
    const expression = elapsed < eyeLand || total <= 0 ? 0 : clamp01((elapsed - eyeLand) / total);
    return { posture, expression };
}
