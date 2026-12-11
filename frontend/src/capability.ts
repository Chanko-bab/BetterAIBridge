/**
 * 提线能力自检与参数抓取：数据模型 + 纯计算（不碰渲染）。
 *
 * 设计见 `提线能力自检与参数抓取-方案.md`：
 *   枚举参数 → 效果探测（写值→update→render→像素差）→ 区域归因 → 确切参数表 → capability.json 缓存。
 *
 * 本文件只放「能测」的部分：类型、阈值、差分/归因/生成表的纯函数；
 * 真正的探测（依赖 pixi 与模型内部结构）在 live2d-stage.ts 里实现。
 */

export type LineId = "L0" | "L1" | "L2" | "L3" | "L4" | "L5" | "L6" | "L7" | "L8" | "L9" | "L10" | "L11";

// ---- P0/P3 语义：观测器类别（设计见 提线探测自取-重设计方案.md §6） ----

/** 观测器类别：T 平移 / R 旋转 / M 形变。 */
export type ProbeClass = "T" | "R" | "M";

/** 轴 → 观测器类别（纯映射：L5.tilt→R，L8/L10/L11→M，其余→T）。 */
export function classifyAxis(lineId: LineId, axis: string): ProbeClass {
    if (lineId === "L5" && axis === "tilt") return "R";
    if (lineId === "L8" || lineId === "L10" || lineId === "L11") return "M";
    return "T";
}

/** 参数状态。schema 2。 */
export type ParamStatus = "verified" | "candidate" | "微调通道" | "blacklist";
/** 极性/绑定来源。schema 2。 */
export type ParamConsent = "semantic" | "probed" | "manual";

/** 每条线每轴的最终绑定（探测结果，可能 != 注册表 param）。 */
export interface AxisBinding {
    /** 实际驱动参数名。 */
    param: string;
    /** 归一/逻辑值 → 原始值 增益。 */
    gain: number;
    /** 极性：+1 原样，-1 取反。 */
    pol: 1 | -1;
    /** 零位 = 出厂姿态 = defaultValue（不是数值 0）。schema 2。 */
    restOffset?: number;
    /** 参数声明量程 [minValue, maxValue]。schema 2。 */
    range?: [number, number];
    /** 饱和点（P3 产出，供可用性量化）。schema 2。 */
    sat?: number;
    /** 满幅可见位移（像素）。schema 2。 */
    vis?: number;
    /** 状态。schema 2。 */
    status?: ParamStatus;
    /** 极性/绑定来源。schema 2。 */
    consent?: ParamConsent;
}

/** 单条线的能力结论。 */
export interface LineCapability {
    /** true=有有效参数；false=「无」，运行期彻底切断。 */
    available: boolean;
    /** 每轴最终绑定。 */
    axes: Record<string, AxisBinding>;
    /** semantic=语义落表；probed=方向观测器；capability=旧像素探测；registry=回退静态；none=切断。 */
    source: "semantic" | "probed" | "capability" | "registry" | "none";
}

/** 一个模型的能力表（与 moc3 哈希绑定）。 */
export interface CapabilityTable {
    schema: 1;
    /** moc3 内容 sha256 前 16 hex。 */
    modelHash: string;
    generatedAt: number;
    lines: Partial<Record<LineId, LineCapability>>;
}

/** schema 2：治理限位（全部来自 提线治理-影响与限位.md，零硬编码）。 */
export interface Limits {
    headEllipsoid: [number, number, number];
    totalPitch: number;
    squintReach: number;
    armUpUnderShoulder: number;
}

/** schema 2：配对治理边。 */
export interface Coupling {
    from: string;
    to: string;
    k: number;
    kind: "lockline" | "shrink";
}

export const PARAM_SCHEMA = 2;

/** schema 2 参数表（替代 schema 1 CapabilityTable，见 提线探测自取-重设计方案.md §3）。 */
export interface ParamTable {
    schema: 2;
    /** moc3 内容 sha256 前 16 hex。 */
    modelHash: string;
    renderProfile: { canvas: [number, number]; dpr: number; aa: boolean; bg: string };
    noise: { epsilon: number };
    generatedAt: number;
    lines: Partial<Record<LineId, LineCapability>>;
    limits: Limits;
    coupling: Coupling[];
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
export function capabilityRows(table: ParamTable | null): Array<{ lineId: LineId; param: string; gain: number; pol: 1 | -1; available: boolean }> {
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

// ---- schema 2 参数表：build / parse / diff（见 提线探测自取-重设计方案.md §3） ----

/** schema 2 默认渲染画像（buildParamTable 用；B1 会传入实测值）。 */
const DEFAULT_RENDER_PROFILE: ParamTable["renderProfile"] = { canvas: [0, 0], dpr: 1, aa: false, bg: "" };
/** schema 2 默认限位（提线治理-影响与限位.md §3 现有值：头椭球 [yaw,pitch,roll]=[22,12,16]、
 *  总俯仰 34°、眯眼收窄半宽 0.5、臂上摆上限系数 0.5；M4 再实测标定）。 */
export const DEFAULT_LIMITS: Limits = { headEllipsoid: [22, 12, 16], totalPitch: 34, squintReach: 0.5, armUpUnderShoulder: 0.5 };

/** schema 2 默认耦合边（提线治理-影响与限位.md §1 影响图：锁线 L4→L7，
 *  组合缩量 L0→L4 总俯仰 / L10→L7 眯眼 / L1→L2 臂上摆）。 */
export const DEFAULT_COUPLING: Coupling[] = [
    { from: "L4", to: "L7", k: 1, kind: "lockline" },
    { from: "L0", to: "L4", k: 1, kind: "shrink" },
    { from: "L10", to: "L7", k: 1, kind: "shrink" },
    { from: "L1", to: "L2", k: 1, kind: "shrink" },
];

/** 由已解析的线能力 + 治理元数据生成 schema 2 参数表。 */
export function buildParamTable(
    modelHash: string,
    chosen: Partial<Record<LineId, LineCapability>>,
    limits: Limits,
    coupling: Coupling[],
): ParamTable {
    return {
        schema: PARAM_SCHEMA,
        modelHash,
        renderProfile: DEFAULT_RENDER_PROFILE,
        noise: { epsilon: 0 },
        generatedAt: Date.now(),
        lines: chosen,
        limits,
        coupling,
    };
}

/** 解析 schema 2 参数表缓存文本；schema/哈希不符返回 null。 */
export function parseParamTable(text: string, expectedHash?: string): ParamTable | null {
    if (!text) return null;
    try {
        const parsed = JSON.parse(text) as Partial<ParamTable>;
        if (parsed?.schema !== PARAM_SCHEMA) return null;
        if (typeof parsed.modelHash !== "string" || !parsed.lines) return null;
        if (expectedHash && parsed.modelHash && parsed.modelHash !== expectedHash) return null;
        return {
            schema: PARAM_SCHEMA,
            modelHash: parsed.modelHash,
            renderProfile: (parsed.renderProfile ?? DEFAULT_RENDER_PROFILE) as ParamTable["renderProfile"],
            noise: (parsed.noise ?? { epsilon: 0 }) as ParamTable["noise"],
            generatedAt: Number(parsed.generatedAt) || 0,
            lines: parsed.lines as Partial<Record<LineId, LineCapability>>,
            limits: (parsed.limits ?? DEFAULT_LIMITS) as Limits,
            coupling: (parsed.coupling ?? []) as Coupling[],
        };
    } catch {
        return null;
    }
}

/** 参与逐轴比对的绑定字段。 */
const BINDING_FIELDS = ["param", "gain", "pol", "restOffset", "status", "consent"] as const;

/** 比较两张 schema 2 参数表，返回可读差异行；无差异返回空数组。generatedAt 不参与（幂等比对）。 */
export function diffParamTables(a: ParamTable, b: ParamTable): string[] {
    const diffs: string[] = [];
    const lineIds = new Set<LineId>([...(Object.keys(a.lines) as LineId[]), ...(Object.keys(b.lines) as LineId[])]);
    for (const lineId of lineIds) {
        const la = a.lines[lineId];
        const lb = b.lines[lineId];
        if (!la && !lb) continue;
        if (!la || !lb) {
            diffs.push(`${lineId}: 存在性 ${la ? "有" : "无"}→${lb ? "有" : "无"}`);
            continue;
        }
        if (la.available !== lb.available) diffs.push(`${lineId}.available: ${la.available}→${lb.available}`);
        if (la.source !== lb.source) diffs.push(`${lineId}.source: ${la.source}→${lb.source}`);
        const axes = new Set([...(Object.keys(la.axes ?? {})), ...(Object.keys(lb.axes ?? {}))]);
        for (const axis of axes) {
            const ba = la.axes?.[axis];
            const bb = lb.axes?.[axis];
            if (!ba && !bb) continue;
            if (!ba || !bb) {
                diffs.push(`${lineId}.${axis}: 存在性 ${ba ? "有" : "无"}→${bb ? "有" : "无"}`);
                continue;
            }
            for (const field of BINDING_FIELDS) {
                if (ba[field] !== bb[field]) diffs.push(`${lineId}.${axis}.${field}: ${String(ba[field])}→${String(bb[field])}`);
            }
            const ra = ba.range ?? [0, 0];
            const rb = bb.range ?? [0, 0];
            if (ra[0] !== rb[0] || ra[1] !== rb[1]) diffs.push(`${lineId}.${axis}.range: [${ra}]→[${rb}]`);
            if (ba.sat !== bb.sat) diffs.push(`${lineId}.${axis}.sat: ${ba.sat}→${bb.sat}`);
            if (ba.vis !== bb.vis) diffs.push(`${lineId}.${axis}.vis: ${ba.vis}→${bb.vis}`);
        }
    }
    if (JSON.stringify(a.limits) !== JSON.stringify(b.limits)) diffs.push(`limits: ${JSON.stringify(a.limits)}→${JSON.stringify(b.limits)}`);
    if (JSON.stringify(a.coupling) !== JSON.stringify(b.coupling)) diffs.push(`coupling: ${JSON.stringify(a.coupling)}→${JSON.stringify(b.coupling)}`);
    return diffs;
}

// ---- B5 隔离区：candidate 参数的二值确认写回（见 提线探测自取-重设计方案.md §9 B5） ----

export type QuarantineVerdict = "对" | "反" | "无感";

export interface QuarantineItem {
    lineId: LineId;
    axis: string;
    binding: AxisBinding;
}

/** 列出隔离区：所有 status === "candidate" 的绑定（HUD 逐条预览的数据源）。 */
export function candidateBindings(table: ParamTable): QuarantineItem[] {
    const items: QuarantineItem[] = [];
    for (const lineId of Object.keys(table.lines) as LineId[]) {
        const cap = table.lines[lineId];
        if (!cap?.axes) continue;
        for (const axis of Object.keys(cap.axes)) {
            const binding = cap.axes[axis];
            if (binding?.status === "candidate") items.push({ lineId, axis, binding });
        }
    }
    return items;
}

/**
 * 一次二值确认写回（不可变，返回新表）：
 * - "对"：方向正确 → status "verified"、consent "manual"（pol 不变）。
 * - "反"：方向相反 → pol 取反、status "verified"、consent "manual"。
 * - "无感"：满幅不可见 → status "blacklist"、consent "manual"（不进主提线通道）。
 * 确认后不再是 candidate，重跑 candidateBindings 不再列出（重跑不再问）。
 */
export function confirmCandidate(table: ParamTable, lineId: LineId, axis: string, verdict: QuarantineVerdict): ParamTable {
    const cap = table.lines[lineId];
    const binding = cap?.axes?.[axis];
    if (!cap || !binding) return table;
    const next: AxisBinding = { ...binding };
    if (verdict === "反") {
        next.pol = (next.pol === 1 ? -1 : 1) as 1 | -1;
        next.status = "verified";
        next.consent = "manual";
    } else if (verdict === "无感") {
        next.status = "blacklist";
        next.consent = "manual";
    } else {
        next.status = "verified";
        next.consent = "manual";
    }
    return {
        ...table,
        lines: {
            ...table.lines,
            [lineId]: { ...cap, axes: { ...cap.axes, [axis]: next } },
        },
    };
}

// ---- §6 方向观测器：纯函数（设计见 提线探测自取-重设计方案.md §6） ----

/** 一帧像素（RGBA，4 字节/像素），与 live2d-stage 的 captureScreen 同格式。 */
export interface Shot {
    px: Uint8Array;
    w: number;
    h: number;
}

/** 方向信号：dx/dy 平移位移（像素）、roll 旋转符号、morph 形变符号。 */
export interface DirectionSignal {
    dx: number;
    dy: number;
    roll: number;
    morph: number;
}

/** 单像素亮度（Rec.601 灰阶）。 */
function lumAt(shot: Shot, x: number, y: number): number {
    const i = (y * shot.w + x) * 4;
    return shot.px[i] * 0.299 + shot.px[i + 1] * 0.587 + shot.px[i + 2] * 0.114;
}

/** 灰度投影（列投影随 x、行投影随 y）。 */
function grayProfile(shot: Shot): { cols: Float32Array; rows: Float32Array } {
    const cols = new Float32Array(shot.w);
    const rows = new Float32Array(shot.h);
    for (let y = 0; y < shot.h; y += 1) {
        let rowSum = 0;
        for (let x = 0; x < shot.w; x += 1) {
            const lum = lumAt(shot, x, y);
            cols[x] += lum;
            rowSum += lum;
        }
        rows[y] = rowSum;
    }
    return { cols, rows };
}

/** 两条投影按 SAD 找最佳整像素平移量（>0 表 b 相对 a 右移/下移）。 */
function profileShiftSAD(a: Float32Array, b: Float32Array, maxShift: number): number {
    const len = Math.min(a.length, b.length);
    if (len <= 2 * maxShift) return 0;
    let best = 0;
    let bestCost = Infinity;
    for (let s = -maxShift; s <= maxShift; s += 1) {
        let cost = 0;
        let n = 0;
        for (let i = maxShift; i < len - maxShift; i += 1) {
            cost += Math.abs(a[i] - b[i + s]);
            n += 1;
        }
        if (n && cost / n < bestCost) {
            bestCost = cost / n;
            best = s;
        }
    }
    return best;
}

/** 指定行带 [y0,y1) 的水平位移（P 相对 B，像素，>0 = 右移）。 */
function bandShiftX(B: Shot, P: Shot, y0: number, y1: number, maxShift: number): number {
    const w = Math.min(B.w, P.w);
    const colB = new Float32Array(w);
    const colP = new Float32Array(w);
    for (let y = y0; y < y1 && y < Math.min(B.h, P.h); y += 1) {
        for (let x = 0; x < w; x += 1) {
            colB[x] += lumAt(B, x, y);
            colP[x] += lumAt(P, x, y);
        }
    }
    return profileShiftSAD(colB, colP, maxShift);
}

/** 半区 [x0,x1)×[y0,y1) 的变化能量（P 相对 B 的亮度差绝对值之和）。 */
function halfEnergy(B: Shot, P: Shot, x0: number, x1: number, y0: number, y1: number): number {
    let e = 0;
    for (let y = y0; y < y1 && y < Math.min(B.h, P.h); y += 1) {
        for (let x = x0; x < x1 && x < Math.min(B.w, P.w); x += 1) {
            e += Math.abs(lumAt(P, x, y) - lumAt(B, x, y));
        }
    }
    return e;
}

/**
 * 基准帧 B 与 +mag 帧 P 的方向信号。
 * - T：灰度投影互相关位移（dx 水平、dy 垂直）。
 * - R：上半/下半区水平位移差（roll>0 = 顶向右倒）。
 * - M：上/下半区变化能量差（morph>0 = 上半区变化更大）。
 */
export function directionSignal(B: Shot, P: Shot, cls: ProbeClass): DirectionSignal {
    if (cls === "R") {
        const maxShift = Math.min(24, Math.max(1, Math.floor(Math.min(B.w, P.w) / 4)));
        const mid = Math.floor(Math.min(B.h, P.h) / 2);
        const dxUpper = bandShiftX(B, P, 0, mid, maxShift);
        const dxLower = bandShiftX(B, P, mid, Math.min(B.h, P.h), maxShift);
        return { dx: 0, dy: 0, roll: Math.sign(dxUpper - dxLower), morph: 0 };
    }
    if (cls === "M") {
        const w = Math.min(B.w, P.w);
        const h = Math.min(B.h, P.h);
        const mid = Math.floor(h / 2);
        const up = halfEnergy(B, P, 0, w, 0, mid);
        const down = halfEnergy(B, P, 0, w, mid, h);
        return { dx: 0, dy: 0, roll: 0, morph: Math.sign(up - down) };
    }
    const pB = grayProfile(B);
    const pP = grayProfile(P);
    const maxShiftX = Math.min(24, Math.max(1, Math.floor(Math.min(B.w, P.w) / 4)));
    const maxShiftY = Math.min(24, Math.max(1, Math.floor(Math.min(B.h, P.h) / 4)));
    const dx = profileShiftSAD(pB.cols, pP.cols, maxShiftX);
    const dy = profileShiftSAD(pB.rows, pP.rows, maxShiftY);
    return { dx, dy, roll: 0, morph: 0 };
}

/** 由方向信号 + 语义方向约定判 pol（+1 原样 / -1 取反）；无信号退化为 +1。 */
export function polFromDirection(
    sig: DirectionSignal,
    semantic: { dx?: 1 | -1; dy?: 1 | -1; roll?: 1 | -1; morph?: 1 | -1 },
): 1 | -1 {
    if (semantic.dx && sig.dx !== 0) return sig.dx * semantic.dx > 0 ? 1 : -1;
    if (semantic.dy && sig.dy !== 0) return sig.dy * semantic.dy > 0 ? 1 : -1;
    if (semantic.roll && sig.roll !== 0) return sig.roll * semantic.roll > 0 ? 1 : -1;
    if (semantic.morph && sig.morph !== 0) return sig.morph * semantic.morph > 0 ? 1 : -1;
    return 1;
}

/**
 * 阶段 A 取证包（方案 §8 D1–D4）。
 * live 侧由 live2d-stage.ts 的 dumpParamEvidence() 产出 D1/D2/D3；
 * D4（连跑两次 diff 为空）由 frontend/scripts/probe-evidence.ts 用 diffParamTables 编排。
 */
export interface ParamEvidence {
    modelHash: string;
    generatedAt: string;
    d1: EvidenceParamDump[];
    d2: EvidenceDirection[];
    d3: EvidenceZeroDiff;
}

/** D1 参数清单：每个参数的元信息 + 是否命中语义表/候选表。 */
export interface EvidenceParamDump {
    id: string;
    min: number;
    max: number;
    default: number;
    type: number;
    /** 命中 POL_SEMANTICS（标准 Cubism 语义参数）。 */
    semantic: boolean;
    /** 命中 PROBE_CANDIDATES（任一线的候选参数）。 */
    candidate: boolean;
}

/** D2 方向实测：惯例 pol vs 实测 pol。 */
export interface EvidenceDirection {
    id: string;
    lineId: LineId;
    axis: string;
    /** 惯例极性（POL_SEMANTICS 里的 +1/-1）。 */
    conventionPol: 1 | -1;
    /** 方向观测器实测极性。 */
    measuredPol: 1 | -1;
    consistent: boolean;
    error?: string;
}

/** D3 零位差分：diff(F0, F1) vs diff(F0, F2)。 */
export interface EvidenceZeroDiff {
    /** diff(F0 零写入, F1 全写 default) */
    diffF0F1: number;
    /** diff(F0 零写入, F2 全写 0) */
    diffF0F2: number;
}
