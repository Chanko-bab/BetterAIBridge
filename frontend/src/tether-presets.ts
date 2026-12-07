/**
 * 提线预设：头线动作（headLineFor）与「两维九线」49 姿态表。
 * 调试台与应用共用同一份；层级与映射见「眼线锁线与49姿态-执行计划.md」与「提线设计.txt」。
 *
 * 坐标约定：全部是「观众视角」——左 = 屏幕左，右 = 屏幕右（立绘自身的左 = 屏幕右）。
 * 实测 ParamAngleX / ParamEyeBallX 为负时头部/视线朝屏幕左，所以数据里 x 负 = 左。
 * 眼线是「头线子级偏移」：eyeToPose 的 eyeX/eyeY 是相对头线的眼偏移（0=目视前方），正=右/上。
 */
import type { HeadLine, PoseSpec } from "./tether";

export interface Line {
    id: string;
    label: string;
    x: number;
    y: number;
}

export type DirId = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

/** 姿态九态：8 方向 + C（正/中心）。 */
export type StateId = "C" | DirId;

/** 8 方向单位向量（从活动区中心指向该方向；ux 正=右，uy 正=上）。单一数据源。 */
export const DIRS = [
    { id: "N",  ux: 0,     uy: 1     },
    { id: "NE", ux: 0.707, uy: 0.707 },
    { id: "E",  ux: 1,     uy: 0     },
    { id: "SE", ux: 0.707, uy: -0.707 },
    { id: "S",  ux: 0,     uy: -1    },
    { id: "SW", ux: -0.707, uy: -0.707 },
    { id: "W",  ux: -1,    uy: 0     },
    { id: "NW", ux: -0.707, uy: 0.707 },
] as const;

export const dirOf = (id: DirId) => DIRS.find((d) => d.id === id)!;

/**
 * 九参考点（中心 / 四边中点 / 四角）：几何唯一数据源。
 * x 正 = 屏幕右，y 正 = 上（归一化 -1..1）。
 */
export type Ref9 = StateId;

export const REF9: Record<Ref9, { x: number; y: number; label: string }> = {
    C:  { x: 0,  y: 0,  label: "中心" },
    N:  { x: 0,  y: 1,  label: "上边中点" },
    NE: { x: 1,  y: 1,  label: "右上角" },
    E:  { x: 1,  y: 0,  label: "右边中点" },
    SE: { x: 1,  y: -1, label: "右下角" },
    S:  { x: 0,  y: -1, label: "下边中点" },
    SW: { x: -1, y: -1, label: "左下角" },
    W:  { x: -1, y: 0,  label: "左边中点" },
    NW: { x: -1, y: 1,  label: "左上角" },
};

/** 九态归一化坐标（由 REF9 派生；保持既有导出形状）。 */
export const STATE_COORD: Record<StateId, { x: number; y: number }> = Object.keys(REF9).reduce(
    (acc, id) => {
        const c = REF9[id as Ref9];
        acc[id as StateId] = { x: c.x, y: c.y };
        return acc;
    },
    {} as Record<StateId, { x: number; y: number }>,
);

/** 头线满幅角：yaw = x*22、pitch = y*12（x/y 取 -1/0/1，正=右/上）。 */
export const headToPose = (id: StateId) => {
    const c = STATE_COORD[id];
    return { yaw: +(c.x * 22).toFixed(1), pitch: +(c.y * 12).toFixed(1) };
};

/** 眼线满幅偏移（头线子级）：eyeX = x*0.95、eyeY = y*0.75（0=目视前方，正=右/上）。 */
export const eyeToPose = (id: StateId) => {
    const c = STATE_COORD[id];
    return { eyeX: +(c.x * 0.95).toFixed(2), eyeY: +(c.y * 0.75).toFixed(2) };
};

/** 头线 9 档（含 C 正）。x/y 用 STATE_COORD 归一化值。 */
export const HEAD_LINES: Line[] = [
    { id: "C",  label: "正视", x: 0,  y: 0  },
    { id: "N",  label: "仰头", x: 0,  y: 1  },
    { id: "NE", label: "右上", x: 1,  y: 1  },
    { id: "E",  label: "看右", x: 1,  y: 0  },
    { id: "SE", label: "右下", x: 1,  y: -1 },
    { id: "S",  label: "低头", x: 0,  y: -1 },
    { id: "SW", label: "左下", x: -1, y: -1 },
    { id: "W",  label: "看左", x: -1, y: 0  },
    { id: "NW", label: "左上", x: -1, y: 1  },
];

/** 眼线 9 档（含 C 眼正）。 */
export const EYE_LINES: Line[] = [
    { id: "C",  label: "眼正", x: 0,  y: 0  },
    { id: "N",  label: "抬眼", x: 0,  y: 1  },
    { id: "NE", label: "右上", x: 1,  y: 1  },
    { id: "E",  label: "看右", x: 1,  y: 0  },
    { id: "SE", label: "右下", x: 1,  y: -1 },
    { id: "S",  label: "垂眼", x: 0,  y: -1 },
    { id: "SW", label: "左下", x: -1, y: -1 },
    { id: "W",  label: "看左", x: -1, y: 0  },
    { id: "NW", label: "左上", x: -1, y: 1  },
];

export interface Combo {
    h: number;
    e: number;
    key: string;
    name: string;
    feature: string;
}

// 姿态语义名（键 "h:e"）。49 项，来自姿态表.txt；feature 用语义标签（逗号分隔）。
const POS_NAME: Record<string, string> = {
    "C:C": "正视前方", "C:N": "头正·眼上", "C:S": "头正·眼下", "C:W": "头正·眼左", "C:E": "头正·眼右",
    "C:NW": "头正·眼左上", "C:SW": "头正·眼左下", "C:NE": "头正·眼右上", "C:SE": "头正·眼右下",
    "N:C": "头上·眼正", "N:N": "头上·眼上", "N:W": "头上·眼左", "N:E": "头上·眼右", "N:NW": "头上·眼左上", "N:NE": "头上·眼右上",
    "S:C": "头下·眼正", "S:S": "头下·眼下", "S:W": "头下·眼左", "S:E": "头下·眼右", "S:SW": "头下·眼左下", "S:SE": "头下·眼右下",
    "W:C": "头左·眼正", "W:N": "头左·眼上", "W:S": "头左·眼下", "W:W": "头左·眼左", "W:NW": "头左·眼左上", "W:SW": "头左·眼左下",
    "E:C": "头右·眼正", "E:N": "头右·眼上", "E:S": "头右·眼下", "E:E": "头右·眼右", "E:NE": "头右·眼右上", "E:SE": "头右·眼右下",
    "NW:C": "头左上·眼正", "NW:N": "头左上·眼上", "NW:W": "头左上·眼左", "NW:NW": "头左上·眼左上",
    "NE:C": "头右上·眼正", "NE:N": "头右上·眼上", "NE:E": "头右上·眼右", "NE:NE": "头右上·眼右上",
    "SW:C": "头左下·眼正", "SW:S": "头左下·眼下", "SW:W": "头左下·眼左", "SW:SW": "头左下·眼左下",
    "SE:C": "头右下·眼正", "SE:S": "头右下·眼下", "SE:E": "头右下·眼右", "SE:SE": "头右下·眼右下",
};

const POS_FEATURE: Record<string, string> = {
    "C:C": "平静的、坦诚的、专注的、礼貌的、中性的",
    "C:N": "仰慕的、憧憬的、祈愿的、沉思的、天真的",
    "C:S": "谦逊的、羞怯的、沉思的、审视的、忧郁的",
    "C:W": "回忆的、倾听的、内省的、回避的、疑惑的",
    "C:E": "想象的、警觉的、评估的、建构的、迟疑的",
    "C:NW": "回忆的、梦幻的、内省的、怀旧的",
    "C:SW": "内省的、羞怯的、忧郁的、自我对话的",
    "C:NE": "想象的、策划的、展望的、建构的、乐观的",
    "C:SE": "感受的、怀疑的、内省的、犹豫的",
    "N:C": "高傲的、轻蔑的、自信的、优越的、疏离的",
    "N:N": "傲慢的、倨傲的、戏剧化的、向往的、不可一世的",
    "N:W": "怀疑的、不屑的、回忆的、疏离的、斜睨的",
    "N:E": "评估的、警觉的、不屑的、算计的、疏离的",
    "N:NW": "轻蔑的、回忆的、不屑的、怀旧的、遐想的",
    "N:NE": "傲慢的、想象的、算计的、鄙视的、展望的",
    "S:C": "谦卑的、顺从的、沉思的、羞怯的、专注的",
    "S:S": "沮丧的、羞怯的、卑屈的、沉思的、忧郁的",
    "S:W": "内省的、回忆的、羞怯的、回避的、忧郁的",
    "S:E": "迟疑的、评估的、内疚的、回避的、思索的",
    "S:SW": "忧郁的、内省的、羞怯的、自责的、感受的",
    "S:SE": "内疚的、怀疑的、感受的、沉思的、退缩的",
    "W:C": "好奇的、疑惑的、倾听的、亲昵的、询问的",
    "W:N": "天真的、好奇的、遐想的、调情的、向往的",
    "W:S": "羞怯的、犹豫的、同情的、内省的、忧郁的",
    "W:W": "回忆的、倾听的、内省的、回避的、疑惑的",
    "W:NW": "怀旧的、回忆的、梦幻的、亲昵的、调情的",
    "W:SW": "内省的、羞怯的、忧郁的、倾听的、同情的",
    "E:C": "警觉的、评估的、好奇的、不信任的、询问的",
    "E:N": "遐想的、乐观的、好奇的、期待的、天真的",
    "E:S": "怀疑的、审慎的、内疚的、忧郁的、评估的",
    "E:E": "警觉的、评估的、建构的、不信任的、观察的",
    "E:NE": "想象的、策划的、乐观的、展望的、算计的",
    "E:SE": "怀疑的、感受的、内省的、犹豫的、评估的",
    "NW:C": "思考的、犹豫的、询问的、梦幻的",
    "NW:N": "憧憬的、梦幻的、怀旧的、天真的、浪漫的",
    "NW:W": "回忆的、内省的、怀旧的、回避的、梦幻的",
    "NW:NW": "怀旧的、梦幻的、内省的、浪漫的、遐想的",
    "NE:C": "策划的、好奇的、评估的、自信的",
    "NE:N": "乐观的、展望的、傲慢的、憧憬的、戏剧化的",
    "NE:E": "建构的、策划的、算计的、警觉的、观察的",
    "NE:NE": "想象的、策划的、乐观的、展望的、自信的",
    "SW:C": "内省的、羞怯的、忧郁的、询问的",
    "SW:S": "沮丧的、羞怯的、忧郁的、自责的",
    "SW:W": "内省的、回忆的、忧郁的、回避的、倾听的",
    "SW:SW": "忧郁的、内省的、自责的、羞怯的、感受的",
    "SE:C": "怀疑的、内省的、犹豫的、询问的",
    "SE:S": "内疚的、怀疑的、忧郁的、退缩的",
    "SE:E": "评估的、怀疑的、内省的、观察的",
    "SE:SE": "怀疑的、感受的、内省的、犹豫的、自我对话的",
};

// 49 组合 = 9 头态 × 9 眼态，按入侵公式过滤（每轴 |e-h| ≤ 1）。
const HEAD_IDS: StateId[] = ["C", "N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const EYE_IDS: StateId[] = ["C", "N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export const COMBOS: Combo[] = HEAD_IDS.flatMap((h) =>
    EYE_IDS.filter((e) => {
        const hc = STATE_COORD[h];
        const ec = STATE_COORD[e];
        return Math.abs(ec.x - hc.x) <= 1 && Math.abs(ec.y - hc.y) <= 1; // 入侵：|e-h|≤1 每轴
    }).map((e) => {
        const key = h + ":" + e;
        return { h: HEAD_IDS.indexOf(h), e: EYE_IDS.indexOf(e), key, name: POS_NAME[key], feature: POS_FEATURE[key] ?? "" };
    }),
);

export const POSE_SPECS: PoseSpec[] = COMBOS.map((c) => {
    const hid = HEAD_IDS[c.h];
    const eid = EYE_IDS[c.e];
    const h = headToPose(hid);
    const e = eyeToPose(eid);
    return {
        id: `pose_${hid}_${eid}`,
        label: c.name,
        yaw: h.yaw,
        pitch: h.pitch,
        roll: 0,
        eyeX: e.eyeX,
        eyeY: e.eyeY,
        ms: 260,
    };
});

/** 按 Go 侧 preset（形如 "NE:SW"，"none" 不在这里解析）找姿态。 */
export const poseByPreset = (preset: string): PoseSpec | null => {
    const [h, e] = (preset || "").split(":");
    const hit = POSE_SPECS.find((p) => p.id === `pose_${h}_${e}`);
    return hit ?? null;
};

/** 路径形状：pulse=单峰往返（含多拍）；sweep=往返；arc=多段弧线。 */
export type PathShape = "pulse" | "sweep" | "arc";

/** 一条可编译的「头线动作路径」：轴 + 形状 + 参考点语义（from→to）。 */
export interface PathDef {
    id: string;
    axis: "yaw" | "pitch" | "roll";
    axis2?: "yaw" | "pitch" | "roll";
    /** 第二轴幅度比（对角路径用；6.6/17.6 = 0.375）。 */
    ampRatio?: number;
    from?: Ref9;
    to?: Ref9;
    shape: PathShape;
    /** 多拍（每拍一个峰）。 */
    perBeat?: boolean;
    /** 单拍内峰值起止（归一化）；缺省用 plan.attack / attack+hold。 */
    peaks?: [number, number];
}

/** 头线动作路径表（7 条内置动作；点/角/扫掠都由同一套编译生成；tilt 由 θ 滚动取代）。 */
export const HEAD_PATHS: PathDef[] = [
    { id: "nod", axis: "pitch", shape: "pulse", perBeat: true, from: "C", to: "S" },
    { id: "shake", axis: "yaw", shape: "sweep", perBeat: true, from: "W", to: "E" },
    { id: "look_left", axis: "yaw", shape: "pulse", peaks: [0.28, 0.68], from: "C", to: "W" },
    { id: "look_right", axis: "yaw", shape: "pulse", peaks: [0.28, 0.68], from: "C", to: "E" },
    { id: "nod-diag", axis: "yaw", axis2: "pitch", ampRatio: 0.375, shape: "pulse", perBeat: true, from: "C", to: "NE" },
    { id: "glance-up", axis: "pitch", shape: "pulse", from: "C", to: "N" },
    { id: "scan-arc", axis: "yaw", axis2: "pitch", ampRatio: 0.375, shape: "arc", from: "E", to: "W" },
];

export const HEAD_PATH_BY_ID: Record<string, PathDef> = HEAD_PATHS.reduce(
    (acc, p) => {
        acc[p.id] = p;
        return acc;
    },
    {} as Record<string, PathDef>,
);

/** 参考点对：一条路径记作「X 点 → Y 点」。 */
export interface PathPair {
    id: string;
    from: Ref9;
    to: Ref9;
    kind: "radial" | "sweep" | "return";
}

const RADIAL_TARGETS: Ref9[] = ["N", "S", "W", "E", "NW", "NE", "SW", "SE"];
const SWEEP_PAIRS: [Ref9, Ref9][] = [
    ["W", "E"],
    ["N", "S"],
    ["NW", "SE"],
    ["NE", "SW"],
];

/** 头线几何路径 20 条：8 放射 + 4 扫掠 + 8 回正。 */
export const HEAD_PATH_PAIRS: PathPair[] = [
    ...RADIAL_TARGETS.map((t) => ({ id: `C->${t}`, from: "C" as Ref9, to: t, kind: "radial" as const })),
    ...SWEEP_PAIRS.map(([a, b]) => ({ id: `${a}<->${b}`, from: a, to: b, kind: "sweep" as const })),
    ...RADIAL_TARGETS.map((t) => ({ id: `${t}->C`, from: t, to: "C" as Ref9, kind: "return" as const })),
];

/** 眼线几何路径 20 条（蓝框坐标系，与头线同构；可达性受入侵公式限制）。 */
export const EYE_PATH_PAIRS: PathPair[] = HEAD_PATH_PAIRS.map((p) => ({ ...p }));

/** 眼线路径可达性：from/to 两个端点是否都在入侵允许区内（头向 h，归一化）。 */
export const eyePathReachable = (from: Ref9, to: Ref9, h: { x: number; y: number }): boolean => {
    const ok = (id: Ref9) => {
        const c = STATE_COORD[id];
        return Math.abs(c.x - h.x) <= 1 && Math.abs(c.y - h.y) <= 1;
    };
    return ok(from) && ok(to);
};

/** 归一化头向 → 最近参考点（最近点判定，0 附近自然吸附到中心）。 */
export const headState = (nx: number, ny: number): Ref9 => {
    let best: Ref9 = "C";
    let bestD = Infinity;
    for (const id of Object.keys(REF9) as Ref9[]) {
        const c = REF9[id];
        const d = (c.x - nx) * (c.x - nx) + (c.y - ny) * (c.y - ny);
        if (d < bestD) {
            bestD = d;
            best = id;
        }
    }
    return best;
};

/** 把一条路径编译成关键帧（与改造前 headLineFor 的关键帧逐点一致）。 */
export const compilePath = (
    def: PathDef,
    plan: { amp: number; dur: number; attack: number; beats?: number },
): HeadLine => {
    const dur = plan.dur;
    const beats = Math.max(1, Math.round(plan.beats || 1));
    const hold = 0.08;
    const amp = plan.amp;
    const amp2 = amp * (def.ampRatio ?? 0);
    const mk = (t: number, v: number) => ({ t: Math.round(t), v });
    if (def.shape === "arc") {
        const seg = dur / 4;
        return {
            axis: def.axis,
            axis2: def.axis2!,
            mode: "offset",
            keys: [mk(0, amp), mk(seg, amp), mk(seg * 2, 0), mk(seg * 3, -amp), mk(dur, -amp)],
            keys2: [mk(0, 0), mk(seg, -amp2), mk(seg * 2, -amp2), mk(seg * 3, -amp2), mk(dur, 0)],
        };
    }
    if (def.shape === "sweep") {
        const period = dur / beats;
        const keys: { t: number; v: number }[] = [mk(0, 0)];
        for (let i = 0; i < beats; i += 1) {
            keys.push(mk(i * period + 0.25 * period, amp));
            keys.push(mk(i * period + 0.75 * period, -amp));
        }
        keys.push(mk(dur, 0));
        return { axis: def.axis, mode: "offset", keys };
    }
    const [p0, p1] = def.peaks ?? [plan.attack, plan.attack + hold];
    if (def.perBeat) {
        const period = dur / beats;
        const keys: { t: number; v: number }[] = [mk(0, 0)];
        const keys2: { t: number; v: number }[] | null = def.axis2 ? [mk(0, 0)] : null;
        for (let i = 0; i < beats; i += 1) {
            keys.push(mk(i * period + p0 * period, amp));
            keys.push(mk(i * period + p1 * period, amp));
            keys.push(mk((i + 1) * period, 0));
            if (keys2) {
                keys2.push(mk(i * period + p0 * period, amp2));
                keys2.push(mk(i * period + p1 * period, amp2));
                keys2.push(mk((i + 1) * period, 0));
            }
        }
        const line: HeadLine = { axis: def.axis, mode: "offset", keys };
        if (def.axis2 && keys2) {
            line.axis2 = def.axis2;
            line.keys2 = keys2;
        }
        return line;
    }
    return {
        axis: def.axis,
        mode: "offset",
        keys: [mk(0, 0), mk(dur * p0, amp), mk(dur * p1, amp), mk(dur, 0)],
    };
};

/** 把头线预设翻译成关键帧：查路径表 → 通用编译（未知预设返回 null）。 */
export const headLineFor = (
    preset: string,
    plan: { amp: number; dur: number; attack: number; beats?: number },
): HeadLine | null => {
    const def = HEAD_PATH_BY_ID[preset];
    return def ? compilePath(def, plan) : null;
};
/** 加权随机（纯函数，r∈[0,1)，由调用方给随机数，便于测试）。 */
export interface Weighted<T> {
    value: T;
    weight: number;
}

export const pickWeighted = <T>(items: Weighted<T>[], r: number): T => {
    const last = items[items.length - 1];
    if (!items.length) return last?.value as T;
    const total = items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
    if (total <= 0) return last.value;
    const target = Math.min(1, Math.max(0, r)) * total;
    let acc = 0;
    for (const item of items) {
        acc += Math.max(0, item.weight);
        if (target < acc) return item.value;
    }
    return last.value;
};

/** 区间均匀采样（纯函数）。 */
export const uniformIn = (lo: number, hi: number, r: number): number => lo + Math.min(1, Math.max(0, r)) * (hi - lo);

/**
 * 8 个语义栏目（与 49 姿态表的语义标签对齐；一条姿态可属多栏，故 keys 可重复出现）。
 * 注意：keys 必须都在 POSE_SPECS 内（smoke 有不变量校验）；8 栏合计覆盖 49/49。
 * 顺序即操作台显示顺序。
 */
export const POSE_COLUMNS: readonly { id: string; label: string; keys: string[] }[] = [
    { id: "c1", label: "平静·专注", keys: ["C:C", "C:S", "S:C"] },
    {
        id: "c2",
        label: "积极·期待",
        keys: ["C:N", "C:NE", "N:N", "N:NE", "W:N", "E:N", "E:NE", "NW:C", "NW:N", "NE:N", "NE:NE"],
    },
    {
        id: "c3",
        label: "回忆·内省",
        keys: [
            "C:W", "C:NW", "C:SW", "C:SE", "N:W", "N:NW", "S:W", "W:W", "W:NW", "W:SW",
            "E:SE", "NW:C", "NW:W", "NW:NW", "SW:C", "SW:W", "SW:SW", "SE:C", "SE:E", "SE:SE",
        ],
    },
    {
        id: "c4",
        label: "羞怯·忧郁",
        keys: ["C:S", "C:SW", "S:C", "S:S", "S:SW", "W:S", "W:SW", "E:S", "SW:C", "SW:S", "SW:SW", "SE:S"],
    },
    { id: "c5", label: "高傲·轻蔑", keys: ["N:C", "N:N", "N:W", "N:E", "N:NW", "N:NE", "NE:N"] },
    {
        id: "c6",
        label: "怀疑·警觉",
        keys: [
            "C:E", "C:SE", "N:W", "N:E", "S:E", "S:SE", "E:C", "E:S", "E:E", "E:SE", "NE:E",
            "SE:C", "SE:S", "SE:E", "SE:SE",
        ],
    },
    {
        id: "c7",
        label: "好奇·亲昵",
        keys: ["C:W", "W:C", "W:N", "W:S", "W:W", "W:NW", "W:SW", "E:C", "E:N", "NW:C", "NE:C", "SW:C", "SW:W", "SE:C"],
    },
    {
        id: "c8",
        label: "迟疑·退缩",
        keys: ["C:E", "C:SE", "S:E", "S:SE", "W:S", "E:SE", "NW:C", "SE:C", "SE:S", "SE:SE"],
    },
];
