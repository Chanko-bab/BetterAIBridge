import { clamp, sampleCurve } from "./curve";
import type { ManagedDof } from "./managed";
import type { FaceSpec, FormSpec, GodSpec } from "./types";
import { caseTargetsForScale, type ResolvedCase } from "./case-plan";
import { isHeadLineKey } from "./head-budget";

export interface LegacyFormState {
    form: FormSpec;
    elapsedMs: number;
}

function managedKeys(managed: ManagedDof[]): Set<string> {
    return new Set(managed.map((m) => m.key));
}

function applyGodFaces(
    finalNorm: Map<string, number>,
    managed: ManagedDof[],
    god: GodSpec,
    face: FaceSpec | undefined,
    scale: number,
): void {
    const keys = managedKeys(managed);
    for (const [key, value] of Object.entries(god.face ?? {})) {
        if (keys.has(key)) finalNorm.set(key, clamp(value * scale, -1, 1));
    }
    for (const [key, value] of Object.entries(face?.targets ?? {})) {
        if (keys.has(key)) finalNorm.set(key, clamp(value * scale, -1, 1));
    }
}

function applyFormNorms(
    finalNorm: Map<string, number>,
    managed: ManagedDof[],
    active: LegacyFormState,
    scale: number,
    headScale?: number,
    formScale?: number,
): void {
    const t = active.elapsedMs;
    for (const [key, curve] of Object.entries(active.form.curves ?? {})) {
        if (!managed.some((m) => m.key === key)) continue;
        const value = sampleCurve(curve, t);
        const valueScale = formScale !== undefined
            ? formScale
            : (headScale !== undefined && isHeadLineKey(key) ? headScale : scale);
        if (active.form.mode === "absolute") {
            finalNorm.set(key, clamp(value * valueScale, -1, 1));
        } else {
            const base = finalNorm.get(key) ?? 0;
            finalNorm.set(key, clamp(base + value * valueScale, -1, 1));
        }
    }
}

/** 神的旧目标 + 神表情 + 全局脸作为基线，供 case 模式与 legacy 共用。 */
export function buildGodBaseNorms(args: {
    managed: ManagedDof[];
    god: GodSpec;
    face?: FaceSpec;
    faceGod?: GodSpec;
    scale: number;
    headScale?: number;
}): Map<string, number> {
    const { managed, god, face, faceGod, scale, headScale } = args;
    const finalNorm = new Map<string, number>();
    const targets = god.targets ?? {};
    for (const m of managed) {
        if (Object.prototype.hasOwnProperty.call(targets, m.key)) {
            const valueScale = headScale !== undefined && isHeadLineKey(m.key) ? headScale : scale;
            finalNorm.set(m.key, clamp(targets[m.key] * valueScale, -1, 1));
        } else {
            finalNorm.set(m.key, m.restNorm);
        }
    }
    applyGodFaces(finalNorm, managed, faceGod ?? god, face, scale);
    return finalNorm;
}

export function buildLegacyNorms(args: {
    managed: ManagedDof[];
    god: GodSpec;
    face?: FaceSpec;
    active?: LegacyFormState | null;
    scale: number;
    headScale?: number;
    /** 显式形自身的曲线不跟随情绪幅度（动作/全局脸形可写满物理量程）。 */
    formScale?: number;
}): Map<string, number> {
    const { managed, god, face, active, scale, headScale, formScale } = args;
    const finalNorm = new Map<string, number>();
    const targets = god.targets ?? {};
    for (const m of managed) {
        if (Object.prototype.hasOwnProperty.call(targets, m.key)) {
            const valueScale = headScale !== undefined && isHeadLineKey(m.key) ? headScale : scale;
            finalNorm.set(m.key, clamp(targets[m.key] * valueScale, -1, 1));
        } else {
            finalNorm.set(m.key, m.restNorm);
        }
    }
    if (god.face) {
        for (const [key, value] of Object.entries(god.face)) {
            if (managed.some((m) => m.key === key)) {
                finalNorm.set(key, clamp(value * scale, -1, 1));
            }
        }
    }
    if (face) {
        for (const [key, value] of Object.entries(face.targets ?? {})) {
            if (managed.some((m) => m.key === key)) {
                finalNorm.set(key, clamp(value * scale, -1, 1));
            }
        }
    }
    if (active) {
        applyFormNorms(finalNorm, managed, active, scale, headScale, formScale);
    }
    return finalNorm;
}

/** case 模式 + 形：神基线 → 下位神目标覆盖 → 形曲线叠加。 */
export function buildCaseFormNorms(args: {
    managed: ManagedDof[];
    god: GodSpec;
    face?: FaceSpec;
    faceGod?: GodSpec;
    cases: ResolvedCase[];
    active: LegacyFormState;
    scale: number;
    headScale?: number;
    caseScale?: (item: ResolvedCase, key?: string) => number;
}): Map<string, number> {
    const { managed, god, face, faceGod, cases, active, scale, headScale, caseScale } = args;
    const finalNorm = buildGodBaseNorms({ managed, god, face, faceGod, scale, headScale });
    const keys = managedKeys(managed);
    for (const item of cases) {
        const targets = caseTargetsForScale(item, (c, key) => caseScale ? caseScale(c, key) : 1);
        for (const [key, value] of Object.entries(targets)) {
            if (!keys.has(key)) continue;
            finalNorm.set(key, clamp(value, -1, 1));
        }
    }
    applyFormNorms(finalNorm, managed, active, scale, headScale);
    return finalNorm;
}
