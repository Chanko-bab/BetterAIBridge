// #情绪视觉 · #情绪调试
// 调试视图板的数据形状、颜色、时间格式与 12 情绪小趋势图。
// 只读快照；这里不写回任何情绪状态。

export type DebugEmotionKey = "joy" | "love" | "pride" | "anger" | "anxiety" | "fear"
    | "sadness" | "shame" | "disgust" | "envy" | "surprise" | "confusion";
export type EmotionDebugSample = {
    at: number;
    values: Record<string, number>;
    reason: number;
};

export type EmotionDebugChange = {
    key: string;
    name: string;
    kind: "main" | "push" | "suppress" | "direct" | string;
    before: number;
    after: number;
    delta: number;
    displayBefore: number;
    displayAfter: number;
    displayDelta: number;
};

export type EmotionDebugGroup = {
    at: number;
    source: string;
    why: string;
    mainEmotion?: string;
    mainName?: string;
    reasonBefore: number;
    reasonAfter: number;
    changes: EmotionDebugChange[];
};

export const EMOTION_DEBUG_KEYS: DebugEmotionKey[] = [
    "joy", "love", "pride", "anger", "anxiety", "fear",
    "sadness", "shame", "disgust", "envy", "surprise", "confusion",
];

export const EMOTION_DEBUG_COLORS: Record<DebugEmotionKey, string> = {
    joy: "#d79a12",
    love: "#c95897",
    pride: "#8a63d2",
    anger: "#d34e45",
    anxiety: "#de8520",
    fear: "#6d62b8",
    sadness: "#4480c9",
    shame: "#b76e91",
    disgust: "#718d27",
    envy: "#24988f",
    surprise: "#079ebd",
    confusion: "#7f8794",
};

export function debugClock(atMs: number): string {
    const d = new Date(atMs);
    const p = (n: number): string => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function debugSourceLabel(source: string): string {
    switch (source) {
        case "braineval": return "小脑判断";
        case "rule": return "规则";
        case "stimulus": return "刺激";
        case "projection": return "情绪投射";
        default: return source || "情绪变化";
    }
}

export function kindLabel(kind: string): string {
    switch (kind) {
        case "main": return "主情绪";
        case "push": return "推动";
        case "suppress": return "压制";
        default: return "直接变化";
    }
}

export function compactNumber(value: number): string {
    const n = Number.isFinite(value) ? value : 0;
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export type SparkRange = { lo: number; hi: number; thresholds: number[] };

/** 小图纵轴跟着该情绪自己的变化走，只在阈值确实靠近时把它纳入视野。 */
export function sparkRange(
    samples: EmotionDebugSample[],
    key: string,
    baseline: number,
    bands: number[],
): SparkRange {
    const vals: number[] = [];
    for (const s of samples) {
        const v = Number(s.values?.[key]);
        if (Number.isFinite(v)) vals.push(v);
    }
    if (vals.length === 0) vals.push(Number.isFinite(baseline) ? baseline : 5000);
    let lo = Math.min(...vals, baseline);
    let hi = Math.max(...vals, baseline);
    const span = Math.max(30, hi - lo);
    const pad = Math.max(12, span * 0.22);
    lo = Math.max(0, lo - pad);
    hi = Math.min(10000, hi + pad);
    const thresholds = bands.filter((b) => b >= lo - span * 0.4 && b <= hi + span * 0.4);
    if (thresholds.length > 0) {
        hi = Math.min(10000, Math.max(hi, Math.max(...thresholds) + span * 0.12));
    }
    if (hi - lo < 24) {
        const mid = (lo + hi) / 2;
        lo = Math.max(0, mid - 12);
        hi = Math.min(10000, mid + 12);
    }
    return {lo, hi, thresholds};
}

export function drawEmotionSparkline(
    cv: HTMLCanvasElement,
    key: string,
    samples: EmotionDebugSample[],
    baseline: number,
    bands: number[],
): void {
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const W = cv.width;
    const H = cv.height;
    const padL = 36;
    const padR = 8;
    const padT = 8;
    const padB = 8;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const r = sparkRange(samples, key, baseline, bands);
    const y = (v: number): number => padT + (1 - (Math.max(r.lo, Math.min(r.hi, v)) - r.lo) / (r.hi - r.lo)) * plotH;
    ctx.clearRect(0, 0, W, H);
    ctx.font = "10px sans-serif";
    ctx.textBaseline = "middle";

    // 基线：该角色自己的稳定值。
    ctx.strokeStyle = "rgba(110,130,155,.55)";
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, y(baseline));
    ctx.lineTo(W - padR, y(baseline));
    ctx.stroke();
    ctx.fillStyle = "rgba(90,110,140,.8)";
    ctx.fillText("基线", 2, y(baseline));

    ctx.setLineDash([4, 3]);
    const bandNames: Record<number, string> = {7000: "有点", 7500: "非常", 8500: "极度"};
    for (const b of r.thresholds) {
        ctx.strokeStyle = "rgba(120,140,170,.48)";
        ctx.beginPath();
        ctx.moveTo(padL, y(b));
        ctx.lineTo(W - padR, y(b));
        ctx.stroke();
        ctx.fillStyle = "rgba(90,110,140,.82)";
        ctx.fillText(`${b} ${bandNames[b] || ""}`, 2, y(b));
    }
    ctx.setLineDash([]);

    const pts = samples
        .map((s) => ({at: Number(s.at), v: Number(s.values?.[key])}))
        .filter((p) => Number.isFinite(p.v));
    const color = EMOTION_DEBUG_COLORS[key as DebugEmotionKey] || "#6f879f";
    if (pts.length === 0) {
        ctx.fillStyle = "rgba(90,110,140,.85)";
        ctx.fillText("等待下一次变化", padL + 6, H / 2);
        return;
    }
    const t0 = pts[0].at;
    const t1 = pts[pts.length - 1].at;
    const x = (at: number, i: number): number => {
        if (pts.length === 1 || t1 <= t0) return padL + plotW / 2;
        return padL + ((at - t0) / (t1 - t0)) * plotW;
    };
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.beginPath();
    pts.forEach((p, i) => {
        const px = x(p.at, i);
        const py = y(p.v);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    });
    ctx.stroke();
    const last = pts[pts.length - 1];
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x(last.at, pts.length - 1), y(last.v), 3, 0, Math.PI * 2);
    ctx.fill();
    if (pts.length === 1) {
        ctx.fillStyle = "rgba(90,110,140,.85)";
        ctx.fillText("已有当前值，等待下一次变化", padL + 8, H - 14);
    }
}
