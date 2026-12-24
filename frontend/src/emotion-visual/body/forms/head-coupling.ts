// #身体 · #神形
/**
 * 头线位移到捕线/身线/肩线的纯联动计算。
 * 三档平均值是物理单位下的整段平均可视幅度；归一化坐标只用于输出。
 */
import type { ProfileName } from "../../tether/dynamics";
import { clamp } from "../shared/curve";
import type { TransitionVec } from "./spirit-transition";

export const CAPTURE_MEAN_BY_PROFILE: Record<ProfileName, { x: number; y: number }> = {
    realistic: { x: 2, y: 4 },
    anime: { x: 3, y: 6 },
    streamer: { x: 4, y: 8 },
};
export const HEAD_HALF = { x: 30, y: 20 };
export const CAPTURE_HALF = { x: 40, y: 20 };
export const HEAD_COUPLING_LINKS = [
    { key: "BodyLine.x", axis: "x", ratio: 0.35, halfPhysical: 30 },
    { key: "BodyLine.y", axis: "y", ratio: 0.25, halfPhysical: 20 },
    { key: "ShoulderLine.y", axis: "y", ratio: 0.25, halfPhysical: 40 },
] as const;

const smooth = (u: number): number => {
    const x = Math.max(0, Math.min(1, u));
    return x * x * (3 - 2 * x);
};

export function captureArc(
    startCapture: TransitionVec,
    headDelta: TransitionVec,
    u: number,
    profile: ProfileName,
): TransitionVec {
    const t = Math.max(0, Math.min(1, u));
    const fade = smooth(t);
    const envelope = 6 * t * (1 - t);
    const mean = CAPTURE_MEAN_BY_PROFILE[profile];
    const axis = (key: "x" | "y", start: number, delta: number) => {
        const physicalDelta = delta * HEAD_HALF[key];
        const sign = Math.sign(physicalDelta);
        const ratio = Math.abs(physicalDelta) / HEAD_HALF[key];
        const arc = (mean[key] * ratio * sign * envelope) / CAPTURE_HALF[key];
        return clamp(start * (1 - fade) + arc, -1, 1);
    };
    return { x: axis("x", startCapture.x, headDelta.x), y: axis("y", startCapture.y, headDelta.y) };
}

export function headCouplingOffsets(
    headDelta: TransitionVec,
    u: number,
): Record<string, number> {
    const t = Math.max(0, Math.min(1, u));
    const envelope = 4 * t * (1 - t);
    const out: Record<string, number> = {};
    for (const link of HEAD_COUPLING_LINKS) {
        const physical = headDelta[link.axis] * HEAD_HALF[link.axis];
        out[link.key] = (link.ratio * physical) / link.halfPhysical * envelope;
    }
    return out;
}
