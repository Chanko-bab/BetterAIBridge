// #身体 · #共享
/** 身体数值工具：曲线线性采样与数值/优先级夹紧。 */

import type { CurveKeyframe } from "./types";

export function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}

export function clampPriority(v: number | undefined): number {
    if (!Number.isFinite(v)) return 2;
    return Math.min(3, Math.max(0, Math.round(v as number)));
}

export function sampleCurve(curve: CurveKeyframe[], t: number): number {
    if (curve.length === 0) return 0;
    if (t <= curve[0].atMs) return curve[0].value;
    const last = curve[curve.length - 1];
    if (t >= last.atMs) return last.value;
    for (let i = 0; i < curve.length - 1; i++) {
        const a = curve[i];
        const b = curve[i + 1];
        if (t >= a.atMs && t <= b.atMs) {
            const span = b.atMs - a.atMs;
            if (span <= 0) return b.value;
            const f = (t - a.atMs) / span;
            return a.value + (b.value - a.value) * f;
        }
    }
    return last.value;
}
