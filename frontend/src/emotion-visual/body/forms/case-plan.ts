// #身体 · #神形
import type { ActiveSpirit, ActiveSpiritInfo, BodyCase, BodyDimension, SpiritSpec } from "../shared/types";
import { resolveHeadGaze, semanticDofTargets, type ResolvedHeadGaze } from "./semantics";

export const DEFAULT_CASE_TRANSITION_MS = 250;

export interface ResolvedCase extends ActiveSpiritInfo {
    spec: BodyCase;
    targets: Record<string, number>;
    /** 语义姿态的 H/G 来源；E 始终由 G-H 派生，缩放时必须一起重算。 */
    semantic?: ResolvedHeadGaze;
    transitionMs: number;
    residualLock: string[];
}

export interface CasePlanEntry {
    value: number;
    durationMs: number;
}

/** 解析一个神的具体情况；省略 caseId 时取 extremeCase。 */
export function resolveCase(spirit: SpiritSpec, caseId?: string): ResolvedCase | null {
    const spec = caseId
        ? spirit.cases?.find((c) => c.id === caseId || (c.aliases ?? []).includes(caseId))
        : spirit.cases?.find((c) => c.id === spirit.extremeCase);
    if (!spec) return null;
    const targets: Record<string, number> = {};
    let semantic: ResolvedHeadGaze | undefined;
    if (spec.dimension === "posture" && (spec.head || spec.gaze)) {
        const head = spec.head ?? { x: 0, y: 0 };
        const gaze = spec.gaze ?? head;
        semantic = resolveHeadGaze(head, gaze);
        Object.assign(targets, semanticDofTargets(semantic));
    }
    for (const [key, value] of Object.entries(spec.targets ?? {})) {
        targets[key] = value;
    }
    if (semantic && ["HeadLine.x", "HeadLine.y", "EyeLine.x", "EyeLine.y"]
        .some((key) => Object.prototype.hasOwnProperty.call(spec.targets ?? {}, key))) {
        // 手工写线的旧 case 保持逐键缩放，不做 H/G 重算。
        semantic = undefined;
    }
    const ms = spec.transitionMs;
    return {
        spiritId: spirit.id,
        caseId: spec.id,
        dimension: spec.dimension,
        spec,
        targets,
        ...(semantic ? { semantic } : {}),
        transitionMs: typeof ms === "number" && Number.isFinite(ms) ? Math.max(0, ms) : DEFAULT_CASE_TRANSITION_MS,
        residualLock: [...(spec.residualLock ?? [])],
    };
}

function clamp(v: number): number {
    return v < -1 ? -1 : v > 1 ? 1 : v;
}

/**
 * 缩放后的 case 目标。语义姿态先缩放 H 与视线中心 G，再用 E=G-H 还原眼线相对量；
 * 这样头部乘 p 时，世界视线 G 不会在参数面板里被头部缩放带跑。
 */
export function caseTargetsForScale(
    c: ResolvedCase,
    scaleFor?: (c: ResolvedCase, key?: string) => number,
): Record<string, number> {
    const factor = (key: string) => scaleFor ? scaleFor(c, key) : 1;
    if (!c.semantic) {
        const out: Record<string, number> = {};
        for (const [key, value] of Object.entries(c.targets)) out[key] = value * factor(key);
        return out;
    }
    const hx = clamp(c.semantic.head.x * factor("HeadLine.x"));
    const hy = clamp(c.semantic.head.y * factor("HeadLine.y"));
    const gx = clamp(c.semantic.gaze.x * factor("EyeLine.x"));
    const gy = clamp(c.semantic.gaze.y * factor("EyeLine.y"));
    const out: Record<string, number> = {
        "HeadLine.x": hx,
        "HeadLine.y": hy,
        "EyeLine.x": clamp(gx - hx),
        "EyeLine.y": clamp(gy - hy),
    };
    for (const [key, value] of Object.entries(c.targets)) {
        if (key in out) continue;
        out[key] = value * factor(key);
    }
    return out;
}

/** 校验并解析激活集：最多两项、每维最多一项、失败全部不生效。 */
export function resolveActiveSpirits(
    spirits: Map<string, SpiritSpec>,
    entries: ActiveSpirit[],
): ResolvedCase[] | null {
    if (!Array.isArray(entries) || entries.length > 2) return null;
    const out: ResolvedCase[] = [];
    const dims = new Set<BodyDimension>();
    for (const entry of entries) {
        const spirit = spirits.get(entry.spiritId);
        if (!spirit || !spirit.cases?.length) return null;
        const resolved = resolveCase(spirit, entry.caseId);
        if (!resolved || dims.has(resolved.dimension)) return null;
        dims.add(resolved.dimension);
        out.push(resolved);
    }
    return out;
}

/** posture 先写、expression 后写；生成逐 DOF 归一化目标与过渡时长。 */
export function composeCaseTargets(
    cases: ResolvedCase[],
    durationFor?: (c: ResolvedCase) => number,
    scaleFor?: (c: ResolvedCase, key?: string) => number,
): Record<string, CasePlanEntry> {
    const ordered = [...cases].sort((a, b) => (a.dimension === b.dimension ? 0 : a.dimension === "posture" ? -1 : 1));
    const plan: Record<string, CasePlanEntry> = {};
    for (const c of ordered) {
        const durationMs = durationFor ? durationFor(c) : c.transitionMs;
        for (const [key, value] of Object.entries(caseTargetsForScale(c, scaleFor))) {
            plan[key] = { value, durationMs };
        }
    }
    return plan;
}
