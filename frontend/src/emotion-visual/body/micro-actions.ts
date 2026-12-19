/**
 * 换神 / 换形边界的小动作（只写头、眼、捕线、身体的基础增量）。
 *
 * 这里只做纯计算：调用方负责判断边界是否可触发，并把 microOffsets()
 * 返回的归一化增量叠到基础层与 Track 层（和 speechOverlay 同一套合成）。
 */

export type MicroBoundary = "exit" | "enter";
export type MicroActionId = "capture_arc" | "blink_cover" | "head_rebound" | "body_overlap";

export interface MicroVec2 {
    x: number;
    y: number;
}

export interface MicroGazePair {
    head: MicroVec2;
    eye: MicroVec2;
}

export interface MicroDistance {
    deltaHeadDu: MicroVec2;
    deltaEyeDu: MicroVec2;
    dH: number;
    dE: number;
    uH: number;
    uE: number;
    dirH: MicroVec2;
    hasHorizontal: boolean;
    horizontalDir: -1 | 0 | 1;
    horizontalStrength: number;
}

export interface MicroAction {
    id: MicroActionId;
    boundary: MicroBoundary;
    distance: MicroDistance;
    elapsedMs: number;
    durationMs: number;
}

export interface MicroSelectOptions {
    rng: () => number;
    isAvailable: (key: string) => boolean;
    /** 形/说话已经显式控制眼睑时，跳过眨眼类小动作。 */
    eyelidsExplicit?: boolean;
}

export const MICRO_HEAD_DEADBAND_DU = 9;
export const MICRO_HEAD_FULL_DU = 30;
export const MICRO_EYE_DEADBAND_DU = 7;
export const MICRO_EYE_FULL_DU = 24;
export const MICRO_ACTION_WEIGHTS: Record<MicroActionId, number> = {
    capture_arc: 35,
    blink_cover: 30,
    head_rebound: 25,
    body_overlap: 20,
};

const KEY_SETS: Record<MicroActionId, readonly string[]> = {
    capture_arc: ["CaptureLine.x", "CaptureLine.y", "CaptureLine.depth"],
    blink_cover: ["LeftEyeLine.y", "RightEyeLine.y"],
    head_rebound: ["HeadLine.x", "HeadLine.y"],
    body_overlap: ["BodyLine.x"],
};

const clamp01 = (v: number): number => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
const clampSigned = (v: number): number => Math.min(1, Math.max(-1, Number.isFinite(v) ? v : 0));
const smooth = (v: number): number => {
    const t = clamp01(v);
    return t * t * (3 - 2 * t);
};

/**
 * 把起点/终点的归一化 (H, E) 换算为 du 距离与方向。
 * H x/y 量程为 ±30/±20 du，E x/y 量程为 ±28/±18 du。
 */
export function computeMicroDistance(before: MicroGazePair, after: MicroGazePair): MicroDistance {
    const beforeH = {x: clampSigned(before.head.x), y: clampSigned(before.head.y)};
    const beforeE = {x: clampSigned(before.eye.x), y: clampSigned(before.eye.y)};
    const afterH = {x: clampSigned(after.head.x), y: clampSigned(after.head.y)};
    const afterE = {x: clampSigned(after.eye.x), y: clampSigned(after.eye.y)};
    const deltaHeadDu = {x: (afterH.x - beforeH.x) * 30, y: (afterH.y - beforeH.y) * 20};
    const deltaEyeDu = {x: (afterE.x - beforeE.x) * 28, y: (afterE.y - beforeE.y) * 18};
    const dH = Math.hypot(deltaHeadDu.x, deltaHeadDu.y);
    const dE = Math.hypot(deltaEyeDu.x, deltaEyeDu.y);
    const uH = clamp01((dH - MICRO_HEAD_DEADBAND_DU) / (MICRO_HEAD_FULL_DU - MICRO_HEAD_DEADBAND_DU));
    const uE = clamp01((dE - MICRO_EYE_DEADBAND_DU) / (MICRO_EYE_FULL_DU - MICRO_EYE_DEADBAND_DU));
    const dirH = dH > 0 ? {x: deltaHeadDu.x / dH, y: deltaHeadDu.y / dH} : {x: 0, y: 0};
    const headX = Math.abs(deltaHeadDu.x);
    const eyeX = Math.abs(deltaEyeDu.x);
    const hasHorizontal = headX >= MICRO_HEAD_DEADBAND_DU || eyeX >= MICRO_EYE_DEADBAND_DU;
    const dominantX = headX >= eyeX ? deltaHeadDu.x : deltaEyeDu.x;
    const horizontalDir = dominantX > 0 ? 1 : dominantX < 0 ? -1 : 0;
    const horizontalStrength = Math.max(
        clamp01((headX - MICRO_HEAD_DEADBAND_DU) / (MICRO_HEAD_FULL_DU - MICRO_HEAD_DEADBAND_DU)),
        clamp01((eyeX - MICRO_EYE_DEADBAND_DU) / (MICRO_EYE_FULL_DU - MICRO_EYE_DEADBAND_DU)),
    );
    return {
        deltaHeadDu,
        deltaEyeDu,
        dH,
        dE,
        uH,
        uE,
        dirH,
        hasHorizontal,
        horizontalDir,
        horizontalStrength,
    };
}

export function microActionDurationMs(id: MicroActionId, distance: MicroDistance): number {
    switch (id) {
        case "capture_arc":
            return 480 + 320 * distance.uH;
        case "blink_cover":
            return 120 + 80 * distance.uE;
        case "head_rebound":
            return 280 + 180 * distance.uH;
        case "body_overlap":
            return 320 + 200 * distance.horizontalStrength;
    }
}

/**
 * 一次边界只会选一个小动作；不满足触发条件时返回 null。
 * exit：capture_arc / blink_cover / body_overlap。
 * enter：capture_arc / blink_cover / head_rebound。
 */
export function selectMicroAction(
    boundary: MicroBoundary,
    distance: MicroDistance,
    options: MicroSelectOptions,
): MicroActionId | null {
    const ids: MicroActionId[] =
        boundary === "exit"
            ? ["capture_arc", "blink_cover", "body_overlap"]
            : ["capture_arc", "blink_cover", "head_rebound"];
    const candidates = ids.filter((id) => {
        if (id === "capture_arc") return distance.uH > 0 && KEY_SETS[id].every(options.isAvailable);
        if (id === "blink_cover") return distance.uE > 0 && !options.eyelidsExplicit && KEY_SETS[id].every(options.isAvailable);
        if (id === "head_rebound") return boundary === "enter" && distance.uH > 0 && KEY_SETS[id].every(options.isAvailable);
        return boundary === "exit" && distance.hasHorizontal && distance.horizontalDir !== 0
            && KEY_SETS[id].every(options.isAvailable);
    });
    if (!candidates.length) return null;
    const total = candidates.reduce((sum, id) => sum + MICRO_ACTION_WEIGHTS[id], 0);
    const roll = clamp01(options.rng()) * total;
    let acc = 0;
    for (const id of candidates) {
        acc += MICRO_ACTION_WEIGHTS[id];
        if (roll < acc) return id;
    }
    return candidates[candidates.length - 1];
}

export function createMicroAction(id: MicroActionId, boundary: MicroBoundary, distance: MicroDistance): MicroAction {
    return {
        id,
        boundary,
        distance,
        elapsedMs: 0,
        durationMs: microActionDurationMs(id, distance),
    };
}

export function advanceMicroAction(action: MicroAction, dtMs: number): void {
    action.elapsedMs += Math.max(0, Number.isFinite(dtMs) ? dtMs : 0);
}

export function microActionActive(action: MicroAction): boolean {
    return action.elapsedMs < action.durationMs;
}

/** 返回当前时刻的归一化增量；动作结束后返回空对象。 */
export function microOffsets(action: MicroAction): Record<string, number> {
    if (!microActionActive(action)) return {};
    const u = clamp01(action.elapsedMs / action.durationMs);
    const p = 4 * u * (1 - u);
    const out: Record<string, number> = {};
    const {distance} = action;
    switch (action.id) {
        case "capture_arc": {
            const amplitude = 2 + 5 * distance.uH;
            out["CaptureLine.x"] = (distance.dirH.x * amplitude * p) / 40;
            out["CaptureLine.y"] = (distance.dirH.y * amplitude * p) / 20;
            if (Math.abs(distance.dirH.y) >= 0.25) {
                const sign = distance.dirH.y >= 0 ? 1 : -1;
                out["CaptureLine.depth"] = -sign * (0.04 + 0.12 * distance.uH) * p;
            }
            break;
        }
        case "blink_cover": {
            const depth = 0.55 + 0.35 * distance.uE;
            const close = (u < 0.3 ? u / 0.3 : (1 - u) / 0.7);
            const value = -depth * close;
            out["LeftEyeLine.y"] = value;
            out["RightEyeLine.y"] = value;
            break;
        }
        case "head_rebound": {
            const amplitude = 1.5 + 4.5 * distance.uH;
            out["HeadLine.x"] = (distance.dirH.x * amplitude * p) / 30;
            out["HeadLine.y"] = (distance.dirH.y * amplitude * p) / 20;
            break;
        }
        case "body_overlap": {
            const uAmt = distance.horizontalStrength;
            const peak = 0.05 + 0.11 * uAmt;
            const envelope = u < 0.3 ? smooth(u / 0.3) : 1 - smooth((u - 0.5) / 0.5);
            out["BodyLine.x"] = -distance.horizontalDir * peak * envelope;
            break;
        }
    }
    return out;
}
