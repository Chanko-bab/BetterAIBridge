/**
 * 提线能力自检与参数抓取：数据模型 + 纯计算（不碰渲染）。
 *
 * 设计见 `提线能力自检与参数抓取-方案.md`：
 *   枚举参数 → 效果探测（写值→update→render→像素差）→ 区域归因 → 确切参数表 → capability.json 缓存。
 *
 * 本文件只放「能测」的部分：类型、阈值、差分/归因/生成表的纯函数；
 * 真正的探测（依赖 pixi 与模型内部结构）在 live2d-stage.ts 里实现。
 */

import type { LineId } from "./lines";

/** 每条线每轴的最终绑定（探测结果，可能 != 注册表 param）。 */
export interface AxisBinding {
    /** 实际驱动参数名。 */
    param: string;
    /** 归一/逻辑值 → 原始值 增益。 */
    gain: number;
    /** 极性：+1 原样，-1 取反。 */
    pol: 1 | -1;
}

/** 单条线的能力结论。 */
export interface LineCapability {
    /** true=有有效参数；false=「无」，运行期彻底切断。 */
    available: boolean;
    /** 每轴最终绑定。 */
    axes: Record<string, AxisBinding>;
    /** capability=探测命中；registry=回退静态；none=切断。 */
    source: "capability" | "registry" | "none";
}

/** 一个模型的能力表（与 moc3 哈希绑定）。 */
export interface CapabilityTable {
    schema: 1;
    /** moc3 内容 sha256 前 16 hex。 */
    modelHash: string;
    generatedAt: number;
    lines: Partial<Record<LineId, LineCapability>>;
}

/** 单参数单幅值的一次探测记录。 */
export interface ProbeHit {
    lineId: LineId;
    axis: string;
    param: string;
    /** 生效幅值（饱和点）。 */
    mag: number;
    /** 逻辑幅值 → 原始值的增益（= sat / 逻辑半幅）。 */
    gain: number;
    /** ROI 内变化率 0..1。 */
    roiScore: number;
    pol: 1 | -1;
    /** 变化质心位移（判方向用，像素）。 */
    centroidDx: number;
    centroidDy: number;
}

export const CAPABILITY_SCHEMA = 1;
/** ROI 内低于此变化率视为「无响应」。 */
export const PROBE_MIN_SCORE = 0.008;
/** 幅值扫描档位。 */
export const PROBE_MAGS: readonly number[] = [1, 10, 30];

/** 两张 ROI 像素做差分，返回变化率（0..1）；像素超阈值才算「变了」。 */
export function diffRatio(a: Uint8Array | null, b: Uint8Array | null, threshold = 12): number {
    if (!a || !b || !a.length || a.length !== b.length) return 0;
    const pixels = Math.floor(a.length / 4);
    if (pixels <= 0) return 0;
    let changed = 0;
    for (let i = 0; i < pixels; i += 1) {
        const o = i * 4;
        const d =
            Math.abs(a[o] - b[o]) +
            Math.abs(a[o + 1] - b[o + 1]) +
            Math.abs(a[o + 2] - b[o + 2]);
        if (d > threshold) changed += 1;
    }
    return changed / pixels;
}

/** 变化像素的质心（像素坐标，相对 ROI 左上角）；无变化返回 null。 */
export function diffCentroid(a: Uint8Array | null, b: Uint8Array | null, width: number, threshold = 12): { x: number; y: number } | null {
    if (!a || !b || !a.length || a.length !== b.length || width <= 0) return null;
    const pixels = Math.floor(a.length / 4);
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let i = 0; i < pixels; i += 1) {
        const o = i * 4;
        const d =
            Math.abs(a[o] - b[o]) +
            Math.abs(a[o + 1] - b[o + 1]) +
            Math.abs(a[o + 2] - b[o + 2]);
        if (d > threshold) {
            sx += i % width;
            sy += Math.floor(i / width);
            n += 1;
        }
    }
    if (!n) return null;
    return { x: sx / n, y: sy / n };
}

/**
 * 按 (lineId, axis) 归因：每个轴取 ROI 变化率最高的参数。
 * 同一参数不能同时绑定两条线的两个轴（正交保护）：先到先得，后到者重选。
 */
export function pickBestPerAxis(hits: ProbeHit[], minScore = PROBE_MIN_SCORE): ProbeHit[] {
    const byAxis = new Map<string, ProbeHit>();
    for (const hit of hits) {
        if (hit.roiScore < minScore) continue;
        const key = `${hit.lineId}|${hit.axis}`;
        const prev = byAxis.get(key);
        if (!prev || hit.roiScore > prev.roiScore) byAxis.set(key, hit);
    }
    const used = new Set<string>();
    const out: ProbeHit[] = [];
    // L4/L5 先归因（头线优先），其余按 roiScore 高者优先。
    const ordered = [...byAxis.values()].sort((a, b) => {
        const rank = (id: LineId) => (id === "L4" ? 0 : id === "L5" ? 1 : 2);
        const byRank = rank(a.lineId) - rank(b.lineId);
        return byRank !== 0 ? byRank : b.roiScore - a.roiScore;
    });
    for (const hit of ordered) {
        if (used.has(hit.param)) continue;
        used.add(hit.param);
        out.push(hit);
    }
    return out;
}

/** 由归因结果生成能力表；没有命中的线 → available:false（「无」）。 */
export function buildCapabilityTable(modelHash: string, chosen: ProbeHit[]): CapabilityTable {
    const lines: Partial<Record<LineId, LineCapability>> = {};
    const byLine = new Map<LineId, ProbeHit[]>();
    for (const hit of chosen) {
        const list = byLine.get(hit.lineId) ?? [];
        list.push(hit);
        byLine.set(hit.lineId, list);
    }
    for (const [lineId, list] of byLine) {
        const axes: Record<string, AxisBinding> = {};
        for (const hit of list) {
            axes[hit.axis] = { param: hit.param, gain: hit.gain, pol: hit.pol };
        }
        lines[lineId] = { available: true, axes, source: "capability" };
    }
    return { schema: CAPABILITY_SCHEMA, modelHash, generatedAt: Date.now(), lines };
}

/** 解析缓存文本；schema/哈希不符时返回 null（视为过期）。 */
export function parseCapability(text: string, expectedHash?: string): CapabilityTable | null {
    if (!text) return null;
    try {
        const parsed = JSON.parse(text) as Partial<CapabilityTable>;
        if (parsed?.schema !== CAPABILITY_SCHEMA) return null;
        if (typeof parsed.modelHash !== "string" || !parsed.lines) return null;
        if (expectedHash && parsed.modelHash && parsed.modelHash !== expectedHash) return null;
        return {
            schema: CAPABILITY_SCHEMA,
            modelHash: parsed.modelHash,
            generatedAt: Number(parsed.generatedAt) || 0,
            lines: parsed.lines as Partial<Record<LineId, LineCapability>>,
        };
    } catch {
        return null;
    }
}

/** 供 UI 展示的摘要行。 */
export function capabilityRows(table: CapabilityTable | null): Array<{ lineId: LineId; param: string; gain: number; pol: 1 | -1; available: boolean }> {
    const rows: Array<{ lineId: LineId; param: string; gain: number; pol: 1 | -1; available: boolean }> = [];
    const lines = table?.lines ?? {};
    for (const [lineId, cap] of Object.entries(lines) as Array<[LineId, LineCapability]>) {
        const first = Object.values(cap.axes ?? {})[0];
        rows.push({
            lineId,
            param: first?.param ?? "",
            gain: first?.gain ?? 0,
            pol: (first?.pol ?? 1) as 1 | -1,
            available: cap.available,
        });
    }
    return rows;
}
