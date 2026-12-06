/**
 * 提线预设：头线动作（headLineFor）与「两维四线」16 姿态表。
 * 调试台与应用共用同一份；层级与映射见「提线16姿态落地方案.md §3」与「立绘接入-执行计划.md §0」。
 *
 * 坐标约定：全部是「观众视角」——左 = 屏幕左，右 = 屏幕右（立绘自身的左 = 屏幕右）。
 * 实测 ParamAngleX / ParamEyeBallX 为负时头部/视线朝屏幕左，所以数据里 x 负 = 左。
 */
import type { HeadLine, PoseSpec } from "./tether";

export interface Line {
    id: string;
    label: string;
    x: number;
    y: number;
}

export type DirId = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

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

const sign = (n: number) => (n > 0 ? 1 : n < 0 ? -1 : 0);

/** 头线矩形角点：对角取 (±0.80, ±0.55)，十字取单轴满幅（sign(0)=0）。 */
export const headToPose = (dir: DirId) => {
    const d = dirOf(dir);
    const x = sign(d.ux) * 0.80;
    const y = sign(d.uy) * 0.55;
    return { yaw: +(x * 22).toFixed(1), pitch: +(y * 12).toFixed(1) };
};

/** 眼线矩形角点：对角 (±0.95, ±0.75)，十字单轴满幅。 */
export const eyeToPose = (dir: DirId) => {
    const d = dirOf(dir);
    const x = sign(d.ux) * 0.95;
    const y = sign(d.uy) * 0.75;
    return { eyeX: +(x).toFixed(2), eyeY: +(y).toFixed(2) };
};

/** 头线 8 档：矩形角点（活动区占比坐标）。yaw = x*22、pitch = y*12（参数系，正=上）。 */
export const HEAD_LINES: Line[] = [
    { id: "N",  label: "仰头", x: 0,     y: 0.55 },
    { id: "NE", label: "右上", x: 0.80,  y: 0.55 },
    { id: "E",  label: "看右", x: 0.80,  y: 0 },
    { id: "SE", label: "右下", x: 0.80,  y: -0.55 },
    { id: "S",  label: "低头", x: 0,     y: -0.55 },
    { id: "SW", label: "左下", x: -0.80, y: -0.55 },
    { id: "W",  label: "看左", x: -0.80, y: 0 },
    { id: "NW", label: "左上", x: -0.80, y: 0.55 },
];

/** 眼线 8 档：矩形角点，参数系（y 正=上看，负=下看）。 */
export const EYE_LINES: Line[] = [
    { id: "N",  label: "抬眼", x: 0,     y: 0.75 },
    { id: "NE", label: "右上", x: 0.95,  y: 0.75 },
    { id: "E",  label: "看右", x: 0.95,  y: 0 },
    { id: "SE", label: "右下", x: 0.95,  y: -0.75 },
    { id: "S",  label: "垂眼", x: 0,     y: -0.75 },
    { id: "SW", label: "左下", x: -0.95, y: -0.75 },
    { id: "W",  label: "看左", x: -0.95, y: 0 },
    { id: "NW", label: "左上", x: -0.95, y: 0.75 },
];

export interface Combo {
    h: number;
    e: number;
    name: string;
    feature: string;
    kind: "同向" | "反向" | "交叉";
}

// 8 个「纯向」姿态的语义名（head==eye）；其余 56 个合成「头向语义 · 眼向语义」。
export const COMBOS: Combo[] = DIRS.flatMap((h, hi) =>
    DIRS.map((e, ei) => {
        const pure = hi === ei;
        const name = pure
            ? HEAD_LINES[hi].label
            : `${HEAD_LINES[hi].label}·${EYE_LINES[ei].label}`;
        // kind：同向（同方向）/ 反向（对角相反）/ 交叉（其余）。
        const opp = (hi + 4) % 8 === ei;
        const kind: Combo["kind"] = pure ? "同向" : opp ? "反向" : "交叉";
        return { h: hi, e: ei, name, feature: "", kind };
    }),
);

export const POSE_SPECS: PoseSpec[] = COMBOS.map((c) => {
    const h = headToPose(DIRS[c.h].id);
    const e = eyeToPose(DIRS[c.e].id);
    return {
        id: `pose_${DIRS[c.h].id}_${DIRS[c.e].id}`,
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

/** 把头线预设翻译成关键帧；只有「头」类预设走这条路径，sway 仍留在程序化里。
 *  （从 live2d-stage.ts 原闭包原样搬出，行为不变；beats>1 时为多拍节奏。） */
export const headLineFor = (
    preset: string,
    plan: { amp: number; dur: number; attack: number; beats?: number },
): HeadLine | null => {
    const dur = plan.dur;
    const beats = Math.max(1, Math.round(plan.beats || 1));
    // 峰值停顿：升到峰值后停一小会儿再回，动作更「看得见」。
    const hold = 0.08;
    if (preset === "nod") {
        // 多拍 = 连续下探回正：每拍一个峰，末拍精确回 0。
        const period = dur / beats;
        const keys: { t: number; v: number }[] = [{ t: 0, v: 0 }];
        for (let i = 0; i < beats; i += 1) {
            keys.push({ t: Math.round(i * period + plan.attack * period), v: plan.amp });
            keys.push({ t: Math.round(i * period + (plan.attack + hold) * period), v: plan.amp });
            keys.push({ t: Math.round((i + 1) * period), v: 0 });
        }
        return { axis: "pitch", mode: "offset", keys };
    }
    if (preset === "shake") {
        // 多拍 = 连续左右往返：每拍一个「右→左→0」，末拍精确回 0。
        const period = dur / beats;
        const keys: { t: number; v: number }[] = [{ t: 0, v: 0 }];
        for (let i = 0; i < beats; i += 1) {
            keys.push({ t: Math.round(i * period + 0.25 * period), v: plan.amp });
            keys.push({ t: Math.round(i * period + 0.75 * period), v: -plan.amp });
        }
        keys.push({ t: dur, v: 0 });
        return { axis: "yaw", mode: "offset", keys };
    }
    if (preset === "tilt") {
        return {
            axis: "roll",
            mode: "offset",
            keys: [
                { t: 0, v: 0 },
                { t: Math.round(dur * plan.attack), v: plan.amp },
                { t: Math.round(dur * (plan.attack + hold)), v: plan.amp },
                { t: dur, v: 0 },
            ],
        };
    }
    if (preset === "look_left" || preset === "look_right") {
        return {
            axis: "yaw",
            mode: "offset",
            keys: [
                { t: 0, v: 0 },
                { t: Math.round(dur * 0.28), v: plan.amp },
                { t: Math.round(dur * 0.68), v: plan.amp },
                { t: dur, v: 0 },
            ],
        };
    }
    if (preset === "nod-diag") {
        // 对角点头：沿 NE–SW 轴往返，yaw 与 pitch 同步正弦。
        // 对角角点比例：yaw 满幅 0.80*22=17.6、pitch 满幅 0.55*12=6.6 → pitch/yaw = 6.6/17.6 = 0.375。
        const period = dur / beats;
        const ky: { t: number; v: number }[] = [{ t: 0, v: 0 }];
        const kp: { t: number; v: number }[] = [{ t: 0, v: 0 }];
        const ampY = plan.amp;
        const ampP = plan.amp * 0.375;
        for (let i = 0; i < beats; i += 1) {
            ky.push({ t: Math.round(i * period + plan.attack * period), v: ampY });
            ky.push({ t: Math.round(i * period + (plan.attack + hold) * period), v: ampY });
            ky.push({ t: Math.round((i + 1) * period), v: 0 });
            kp.push({ t: Math.round(i * period + plan.attack * period), v: ampP });
            kp.push({ t: Math.round(i * period + (plan.attack + hold) * period), v: ampP });
            kp.push({ t: Math.round((i + 1) * period), v: 0 });
        }
        return { axis: "yaw", axis2: "pitch", mode: "offset", keys: ky, keys2: kp };
    }
    if (preset === "glance-up") {
        // 惊讶抬头：跳到 N（pitch 正）快进慢停，yaw 保持 0。
        return {
            axis: "pitch",
            mode: "offset",
            keys: [
                { t: 0, v: 0 },
                { t: Math.round(dur * plan.attack), v: plan.amp },
                { t: Math.round(dur * (plan.attack + hold)), v: plan.amp },
                { t: dur, v: 0 },
            ],
        };
    }
    if (preset === "scan-arc") {
        // 环视：E→SE→S→SW→W，5 个方向关键帧线性插值；yaw 从 +A 到 -A，pitch 0→-A·0.375→0（0.375=6.6/17.6，矩形角点比例；俯视向下为负）。
        const A = plan.amp;
        const B = A * (6.6 / 17.6);
        const seg = dur / 4;
        return {
            axis: "yaw",
            axis2: "pitch",
            mode: "offset",
            keys: [
                { t: 0, v: A },
                { t: Math.round(seg), v: A },
                { t: Math.round(seg * 2), v: 0 },
                { t: Math.round(seg * 3), v: -A },
                { t: dur, v: -A },
            ],
            keys2: [
                { t: 0, v: 0 },
                { t: Math.round(seg), v: -B },
                { t: Math.round(seg * 2), v: -B },
                { t: Math.round(seg * 3), v: -B },
                { t: dur, v: 0 },
            ],
        };
    }
    return null;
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
