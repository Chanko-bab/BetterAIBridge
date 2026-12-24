// #身体 · #神形
import { dynamicsConfig } from "../../tether/dynamics";
import type { ProfileName } from "../../tether/dynamics";

function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}

function safe(v: number, fallback: number): number {
    return Number.isFinite(v) ? v : fallback;
}

export function profileGain(profile: ProfileName): number {
    const p = dynamicsConfig.profiles[profile];
    return p && typeof p.amplitude === "number" ? p.amplitude : 1;
}

// s0 = clamp(0.5 + 0.5·E + 0.3·T, 0.2, 1.3)，再乘档位幅度。
export function solveIntensity(
    emotion = 0,
    trait = 0,
    profile: ProfileName = dynamicsConfig.defaultProfile as ProfileName,
): number {
    const e = clamp(safe(emotion, 0), 0, 1);
    const t = clamp(safe(trait, 0), -1, 1);
    const s0 = clamp(0.5 + 0.5 * e + 0.3 * t, 0.2, 1.3);
    return s0 * profileGain(profile);
}
