// #身体 · #神形
/**
 * 神动态化的“活着”层：所有神都有的微动，以及同神内相邻姿态的慢漂移。
 * 纯计算层；BodyRuntime 负责把偏移/目标写入提线运行时。
 */
import type { BehaviorProfile } from "./behavior";
import { computeBehaviorProfile } from "./behavior";
import { createDebugEmotionValues } from "../shared/debug-emotion";
import type { BodyCase, SpiritSpec } from "../shared/types";

export interface IdleLayerOptions {
    seed?: number;
    /** 首次漂移的最早时间（ms，身体行为时钟） */
    startMs?: number;
    minIntervalMs?: number;
    maxIntervalMs?: number;
    /** 漂移过渡时长（ms） */
    transitionMs?: number;
    /** 是否允许同神姿态间慢漂移；默认关闭，只有显式开启才漂移。 */
    drift?: boolean;
}

export interface DriftProposal {
    caseId: string;
    durationMs: number;
}

const DEFAULTS = {
    seed: 0x5eed1234,
    startMs: 8000,
    minIntervalMs: 12000,
    maxIntervalMs: 26000,
    transitionMs: 3000,
    drift: false,
};

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function hashString(text: string): number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function headGaze(c: BodyCase): { hx: number; hy: number; gx: number; gy: number } {
    const head = c.head ?? { x: 0, y: 0 };
    const gaze = c.gaze ?? head;
    return { hx: head.x, hy: head.y, gx: gaze.x, gy: gaze.y };
}

export class IdleLayer {
    private readonly rng: () => number;
    private readonly startMs: number;
    private readonly minIntervalMs: number;
    private readonly maxIntervalMs: number;
    private readonly transitionMs: number;
    private readonly driftEnabled: boolean;
    private nextDriftAt: number;
    private timeMs = 0;

    constructor(options: IdleLayerOptions = {}) {
        this.rng = mulberry32(Number.isFinite(options.seed) ? (options.seed as number) : DEFAULTS.seed);
        this.startMs = Math.max(0, Number.isFinite(options.startMs) ? (options.startMs as number) : DEFAULTS.startMs);
        const min = Math.max(1000, Number.isFinite(options.minIntervalMs) ? (options.minIntervalMs as number) : DEFAULTS.minIntervalMs);
        this.minIntervalMs = min;
        this.maxIntervalMs = Math.max(min, Number.isFinite(options.maxIntervalMs) ? (options.maxIntervalMs as number) : DEFAULTS.maxIntervalMs);
        this.transitionMs = Math.max(0, Number.isFinite(options.transitionMs) ? (options.transitionMs as number) : DEFAULTS.transitionMs);
        this.driftEnabled = options.drift === true;
        this.nextDriftAt = this.startMs + (this.maxIntervalMs === this.minIntervalMs
            ? 0
            : Math.round(this.rng() * (this.maxIntervalMs - this.minIntervalMs)));
    }

    get time(): number {
        return this.timeMs;
    }

    get nextDriftAtMs(): number {
        return this.nextDriftAt;
    }

    /** 推进行为时钟，并返回当前基线微动偏移（调试/测试用）。 */
    advance(dtMs: number): Record<string, number> {
        this.timeMs += Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;
        return this.micro(computeBehaviorProfile(createDebugEmotionValues()), "neutral");
    }

    /** 所有神都有的持续微动；按情绪/气场缩放，返回 HeadLine/EyeLine 归一化偏移。 */
    micro(profile: BehaviorProfile, spiritId: string): Record<string, number> {
        const t = this.timeMs / 1000;
        const amp = profile.idleAmp;
        const tempo = profile.idleTempo;
        const phase = (hashString(spiritId) % 1000) / 1000 * Math.PI * 2;
        return {
            "HeadLine.x": clamp(amp * 0.20 * Math.sin(t * 0.55 * tempo + phase), -0.4, 0.4),
            "HeadLine.y": clamp(amp * 0.14 * Math.sin(t * 0.43 * tempo + phase + 1.3), -0.4, 0.4),
            "EyeLine.x": clamp(amp * 0.10 * Math.sin(t * 0.31 * tempo + phase + 2.1), -0.3, 0.3),
            "EyeLine.y": clamp(amp * 0.07 * Math.sin(t * 0.27 * tempo + phase + 0.7), -0.3, 0.3),
        };
    }

    /** 到时间后在相邻（H/G 四坐标 Chebyshev ≤1）的同神姿态中漂移。 */
    maybeDrift(spirit: SpiritSpec, currentCaseId: string, _profile: BehaviorProfile): DriftProposal | null {
        if (!this.driftEnabled) return null;
        if (this.timeMs < this.nextDriftAt) return null;
        this.nextDriftAt = this.timeMs + this.minIntervalMs + this.rng() * (this.maxIntervalMs - this.minIntervalMs);
        const cases = (spirit.cases ?? []).filter((c) => c.dimension === "posture");
        const current = cases.find((c) => c.id === currentCaseId);
        if (!current) return null;
        const from = headGaze(current);
        const candidates = cases.filter((c) => {
            if (c.id === currentCaseId) return false;
            const to = headGaze(c);
            return Math.max(
                Math.abs(to.hx - from.hx), Math.abs(to.hy - from.hy),
                Math.abs(to.gx - from.gx), Math.abs(to.gy - from.gy),
            ) <= 1;
        });
        if (candidates.length === 0) return null;
        const pick = candidates[Math.floor(this.rng() * candidates.length)] ?? candidates[0];
        return { caseId: pick.id, durationMs: this.transitionMs };
    }

    debug(): Record<string, unknown> {
        return { timeMs: this.timeMs, nextDriftAtMs: this.nextDriftAt, driftEnabled: this.driftEnabled };
    }
}
