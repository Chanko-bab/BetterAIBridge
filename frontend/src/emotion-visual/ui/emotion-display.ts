// #情绪视觉 · #情绪显示
// 情绪显示轴（旧分段口径）：内部 0…5000…10000 → 界面 -10…0…+100。

export const EMOTION_DISPLAY_MIN = -10;
export const EMOTION_DISPLAY_MAX = 100;

export function rawToEmotionDisplay(raw: number): number {
    const n = Math.max(0, Math.min(10000, Number.isFinite(raw) ? raw : 0));
    if (n <= 5000) return Math.max(-10, Math.min(0, n / 500 - 10));
    return Math.max(0, Math.min(100, (n - 5000) / 50));
}

export function formatSigned(value: number, digits = 0): string {
    const n = Number.isFinite(value) ? value : 0;
    const factor = 10 ** digits;
    const rounded = Math.sign(n) * Math.round(Math.abs(n) * factor) / factor;
    const fixed = rounded.toFixed(digits);
    if (Number(fixed) === 0) return (0).toFixed(digits);
    return (rounded > 0 ? "+" : "") + fixed;
}

export function seedToDisplay(seed: number): number {
    const v = rawToEmotionDisplay(seed);
    return Math.round(v * 10) / 10;
}

export function formatSeedValue(seed: number): string {
    return formatSigned(seedToDisplay(seed), 1);
}

export function emotionBarGeometry(display: number): {width: number; dim: boolean} {
    const v = Math.max(EMOTION_DISPLAY_MIN, Math.min(EMOTION_DISPLAY_MAX, Number.isFinite(display) ? display : 0));
    return {
        width: Math.max(0, Math.min(100, ((v - EMOTION_DISPLAY_MIN) / (EMOTION_DISPLAY_MAX - EMOTION_DISPLAY_MIN)) * 100)),
        dim: v < 0,
    };
}
