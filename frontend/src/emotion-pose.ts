/**
 * 情绪 → 姿态：把 emotion.go 的 12 情绪 + reason（内部强度 0..10000、中性 5000）
 * 映射到 8 方向（效价×唤起 circumplex → 8 扇区）+ 强度（max|a_i|，见设计方案 §6.2）。
 * 纯函数，无 DOM/运行时依赖，供 smoke 直接测试。
 */
import { headToPose, eyeToPose, type DirId } from "./tether-presets";
import type { PoseSpec } from "./tether";

export interface EmotionVector {
    dir: DirId;
    k: number;
}

/** 12 情绪 + reason 的效价(v)/唤起(u)坐标（设计方案 §9 调研版）。 */
export const EMOTION_VA: Record<string, { v: number; u: number }> = {
    joy: { v: 1, u: 1 },
    love: { v: 1, u: 0 },
    pride: { v: 1, u: 1 },
    anger: { v: -1, u: 1 },
    anxiety: { v: -1, u: 0.8 },
    fear: { v: -0.3, u: 1 },
    sadness: { v: -0.8, u: -0.8 },
    shame: { v: -0.4, u: -1 },
    disgust: { v: -1, u: -0.6 },
    envy: { v: -1, u: 0 },
    surprise: { v: 0, u: 1 },
    confusion: { v: 0, u: 0 },
    reason: { v: 0, u: 0.3 },
};

const clip = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** 内部强度 0..10000 → 8 扇区 + 强度；全中性（Σ|a_i|<0.05）返回 null（落 reason 默认）。 */
export function emotionToDirection(values: Record<string, number>): EmotionVector | null {
    let sumAbs = 0;
    let V = 0;
    let U = 0;
    let k = 0;
    for (const [emo, va] of Object.entries(EMOTION_VA)) {
        // 缺省按中性 5000 处理（稀疏输入下「没提的情绪」= 不贡献方向）。
        const s = Number(values[emo] ?? 5000);
        if (!Number.isFinite(s)) continue;
        const a = clip((s - 5000) / 5000, -1, 1);
        sumAbs += Math.abs(a);
        V += a * va.v;
        U += a * va.u;
        k = Math.max(k, Math.abs(a));
    }
    if (sumAbs < 0.05) return null;
    V /= sumAbs;
    U /= sumAbs;
    // θ = atan2(唤起, 效价)，按 45° 分 8 桶（0°=E，逆时针 N/…）。
    const deg = (Math.atan2(U, V) * 180) / Math.PI;
    const bucket = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
    const order: DirId[] = ["E", "NE", "N", "NW", "W", "SW", "S", "SE"];
    return { dir: order[bucket], k };
}

/** 方向极值 × k 折成 PoseSpec（头/眼同向）。 */
export function poseFromEmotion(ev: EmotionVector, ms = 260): PoseSpec {
    const h = headToPose(ev.dir);
    const e = eyeToPose(ev.dir);
    return {
        id: `emo_${ev.dir}`,
        label: ev.dir,
        yaw: Math.round(h.yaw * ev.k * 10) / 10,
        pitch: Math.round(h.pitch * ev.k * 10) / 10,
        roll: 0,
        eyeX: Math.round(e.eyeX * ev.k * 100) / 100,
        eyeY: Math.round(e.eyeY * ev.k * 100) / 100,
        ms,
    };
}
