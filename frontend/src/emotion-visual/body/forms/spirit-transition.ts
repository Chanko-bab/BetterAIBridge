// #身体 · #神形
/**
 * 换神过渡的纯计算：输入当前快照与目标静态视线，输出该时刻的头/眼/捕线姿态。
 * 三阶段仅表示节奏：进入 → 无形 → 退出；连续插值不制造无动态形状态。
 */
import type { ProfileName } from "../../tether/dynamics";
import { DEFAULT_FORMLESS_CURVES, sampleFormlessCurve, type FormlessCurves } from "./form-library";
import { captureArc, headCouplingOffsets } from "./head-coupling";

export interface TransitionVec {
    x: number;
    y: number;
}

export interface TransitionSnapshot {
    head: TransitionVec;
    eye: TransitionVec;
    capture: TransitionVec;
    eyelids: { left: number; right: number };
}

export interface SpiritTransitionParams {
    elapsedMs: number;
    totalMs: number;
    pNow: number;
    start: TransitionSnapshot;
    headStatic: TransitionVec;
    eyeStatic: TransitionVec;
    headNear: boolean;
    eyeNear: boolean;
    profile: ProfileName;
    blinkDurationScale?: number;
    /** 形库无形模板的三段时长；缺省沿用旧的 45%/剩余/300ms 时间轴。 */
    phaseEnterMs?: number;
    phaseStayMs?: number;
    phaseExitMs?: number;
    /** 形库无形模板的形状曲线；缺省沿用内置默认曲线。 */
    curves?: FormlessCurves;
    /** 近距视线到位时长；缺省 260ms。 */
    nearEyeMs?: number;
}

export interface SpiritTransitionFrame {
    phase: "enter" | "formless" | "exit";
    head: TransitionVec;
    eye: TransitionVec;
    capture: TransitionVec;
    /** 随头线位移联动的身线/肩线归一化偏移（形状结束后归零）。 */
    coupled: Record<string, number>;
    eyelids: { left: number; right: number };
    blinkClosed: boolean;
}

export const SPIRIT_TRANSITION_MS = 1200;
export const SPIRIT_TRANSITION_EXIT_MS = 300;
/** 近距视线接近普通落点所需的时间（远距走强制眨眼，不受此限）。 */
export const SPIRIT_TRANSITION_NEAR_EYE_MS = 260;
export const SPIRIT_TRANSITION_NEAR_THRESHOLD = 0.5;
export const SPIRIT_TRANSITION_NEAR_DENOM = 0.8;

const FALLBACK_BLINK_SCALE: Record<ProfileName, number> = {
    realistic: 1,
    streamer: 1.25,
    anime: 1.6,
};

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
    return clamp(v, 0, 1);
}

function smooth(v: number): number {
    const u = clamp01(v);
    return u * u * (3 - 2 * u);
}

function lerp(from: number, to: number, u: number): number {
    return from + (to - from) * u;
}

function lerpVec(from: TransitionVec, to: TransitionVec, u: number): TransitionVec {
    return { x: lerp(from.x, to.x, u), y: lerp(from.y, to.y, u) };
}

/** 距离以视觉最大范围 80% 为 1 归一化；任一轴达到 50% 即视为远距。 */
export function classifySpiritDistance(start: TransitionVec, target: TransitionVec): { near: boolean; distance: number } {
    const distance = Math.max(
        Math.abs(target.x - start.x) / SPIRIT_TRANSITION_NEAR_DENOM,
        Math.abs(target.y - start.y) / SPIRIT_TRANSITION_NEAR_DENOM,
    );
    return { near: distance < SPIRIT_TRANSITION_NEAR_THRESHOLD, distance };
}

export function computeSpiritTransitionFrame(params: SpiritTransitionParams): SpiritTransitionFrame {
    const total = Math.max(1, params.totalMs);
    const u = clamp01(params.elapsedMs / total);
    const configuredEnter = params.phaseEnterMs;
    const configuredStay = params.phaseStayMs;
    const configuredExit = params.phaseExitMs;
    const exitStart = clamp01(1 - (configuredExit ?? SPIRIT_TRANSITION_EXIT_MS) / total);
    const enterEnd = configuredEnter !== undefined ? clamp01(configuredEnter / total) : 0.45;
    const formlessEnd = configuredStay !== undefined
        ? clamp01(((configuredEnter ?? 0) + configuredStay) / total)
        : exitStart;
    const phase: SpiritTransitionFrame["phase"] = u < enterEnd ? "enter" : u < Math.max(enterEnd, formlessEnd) ? "formless" : "exit";
    const curves = params.curves ?? DEFAULT_FORMLESS_CURVES;
    const eased = smooth(u);
    const headEased = sampleFormlessCurve(curves.head, u);
    const pNow = clamp(params.pNow, 0, 0.8);
    const blinkScale = transitionBlinkScale(params.profile, params.blinkDurationScale);
    const blinkMs = Math.max(40, 140 * blinkScale);

    // 头部自动目标始终在 ±p(t) 内；p 变化时实时收缩，不锁旧边界。
    const headTarget = {
        x: clamp(params.headStatic.x * pNow, -pNow, pNow),
        y: clamp(params.headStatic.y * pNow, -pNow, pNow),
    };
    const head = lerpVec(params.start.head, headTarget, headEased);

    const eyeTarget = {
        x: clamp(params.eyeStatic.x, -1, 1),
        y: clamp(params.eyeStatic.y, -1, 1),
    };
    const nearEyeMs = params.nearEyeMs !== undefined && Number.isFinite(params.nearEyeMs) && params.nearEyeMs > 0
        ? params.nearEyeMs
        : SPIRIT_TRANSITION_NEAR_EYE_MS;
    let eye = params.eyeNear
        ? lerpVec(params.start.eye, eyeTarget, sampleFormlessCurve(curves.eyeNear, params.elapsedMs / nearEyeMs))
        : lerpVec(params.start.eye, eyeTarget, eased);
    let eyelids = {
        left: lerp(params.start.eyelids.left, 0, eased),
        right: lerp(params.start.eyelids.right, 0, eased),
    };
    if (params.eyeNear) {
        // 近距不强制闭眼：眼睑若正处在闭合途中，只按普通眨眼的速度睁开，之后正常睁开。
        const open = smooth(params.elapsedMs / blinkMs);
        eyelids = {
            left: lerp(params.start.eyelids.left, 0, open),
            right: lerp(params.start.eyelids.right, 0, open),
        };
    }
    let blinkClosed = false;

    if (!params.eyeNear) {
        // 远距：先强制闭合眨眼，在闭合瞬间把眼线跳到目标，再按档案速度睁开。
        if (params.elapsedMs < blinkMs) {
            const b = clamp01(params.elapsedMs / blinkMs);
            const lid = -sampleFormlessCurve(curves.eyeFarBlink, b);
            eyelids = { left: lid, right: lid };
            eye = b >= 0.5 ? eyeTarget : { ...params.start.eye };
            blinkClosed = b > 0 && b < 1;
        } else {
            eyelids = { left: 0, right: 0 };
            eye = eyeTarget;
        }
    }

    const headDelta = {
        x: headTarget.x - params.start.head.x,
        y: headTarget.y - params.start.head.y,
    };
    const capture = captureArc(params.start.capture, headDelta, u, params.profile);
    const coupled = headCouplingOffsets(headDelta, u);
    return { phase, head, eye, capture, coupled, eyelids, blinkClosed };
}

export function transitionBlinkScale(profile: ProfileName, configured?: number): number {
    if (typeof configured === "number" && Number.isFinite(configured) && configured > 0) return configured;
    return FALLBACK_BLINK_SCALE[profile] ?? 1;
}
