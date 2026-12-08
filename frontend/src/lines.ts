/**
 * 提线注册表（单一数据源）。
 *
 * 一根线 = 木偶身上一个可独立控制的自由度（或一组同源自由度）。
 * 名称/参数/量程/极性/写入层/渲染规格都从这里读：
 *   - 运行时（tether.apply）用它决定「值 → 哪个参数、增益多少、极性如何」；
 *   - 调试层（live2d-stage）用它决定「画什么几何、什么颜色」；
 * 词汇契约见 提线标准-定义与总表.md，架构见 提线系统-总体设计.md。
 */

export type LineId =
    | "L0"
    | "L1"
    | "L2"
    | "L3"
    | "L4"
    | "L5"
    | "L6"
    | "L7"
    | "L8"
    | "L9"
    | "L10"
    | "L11";

export type Driver = "manual" | "pose" | "action" | "emotion" | "voice" | "engine";

export interface LineAxis {
    min: number;
    max: number;
    /** 极性：+1 原样写，-1 取反写。 */
    pol?: 1 | -1;
    /** 正方向含义（文档/调试用）。 */
    pos?: string;
    /** 参数绑定；非参数通道（如 L3 位移）不填。 */
    binding?: ParamBinding;
}

export interface ParamBinding {
    /** 标准参数名（Cubism  официальный 命名）。 */
    param: string;
    /** 别名兜底：按顺序探测，取第一个存在的（非标准/自定义模型用）。 */
    alias?: string[];
    /** 归一值 → 原始值 增益，默认 1。 */
    gain?: number;
    /** true = 引擎独占：应用层只「读基线 + 写偏移」（呼吸/眨眼/口型）。 */
    baseline?: boolean;
}

export type RenderKind =
    | "rect"
    | "circle"
    | "dot"
    | "cross"
    | "arc"
    | "bar"
    | "segment"
    | "skeleton";

export interface RenderSpec {
    kind: RenderKind;
    color: string;
    /** 几何锚点：舞台坐标 / 头捕点 / 胸腔 / 面部。 */
    anchor: "stage" | "head" | "torso" | "face";
    /** 可选几何尺寸（像素），各 kind 解释不同。 */
    size?: number;
    /** 叠层 z 序。 */
    z?: number;
}

export interface LineDef {
    id: LineId;
    /** 中文名（一字一名：身/肩/臂/头捕/头/θ/d/眼/表情/呼吸/眨眼/口型）。 */
    name: string;
    unit: "deg" | "norm" | "px";
    axes: Record<string, LineAxis>;
    /** 写入层：4 动作 / 3 手动 / 2 姿态 / 1 情绪 / 0 引擎。 */
    layer: number;
    owners: Driver[];
    render: RenderSpec;
    /** param：普通参数线；position：交给舞台位移（头捕）；engine：引擎独占基线+偏移。 */
    channel: "param" | "position" | "engine";
}

/** 每帧解析后的提线值（归一单位），应用层与调试层同源读取。 */
export interface ResolvedLine {
    id: LineId;
    axes: Record<string, number>;
    source: Driver;
}

export const LAYER = {
    action: 4,
    manual: 3,
    pose: 2,
    emotion: 1,
    engine: 0,
} as const;

export const LINE_REGISTRY: Record<LineId, LineDef> = {
    L0: {
        id: "L0",
        name: "身线",
        unit: "deg",
        axes: {
            x: { min: -10, max: 10, pos: "向右倒", binding: { param: "ParamBodyAngleX", gain: 1 } },
            // y（前倾）由 d 档位驱动：±8°档 × 3.75 = ParamBodyAngleY ±30（d 正=前倾=参数负，pol -1）。
            y: { min: -10, max: 10, pos: "前倾", pol: -1, binding: { param: "ParamBodyAngleY", gain: 3.75 } },
            z: { min: -10, max: 10, pos: "顺时针扭", binding: { param: "ParamBodyAngleZ", gain: 1 } },
        },
        layer: LAYER.manual,
        owners: ["manual", "action", "pose", "emotion"],
        render: { kind: "cross", color: "#94a3b8", anchor: "torso", size: 40, z: 1 },
        channel: "param",
    },
    L1: {
        id: "L1",
        name: "肩线",
        unit: "norm",
        axes: {
            // 标准名 ParamShoulderY 无模型使用：Hiyori 实测 ParamShoulder，大肥鱼实测 ShoulderY（无 Param 前缀）。
            y: {
                min: -1, max: 1, pos: "耸肩",
                binding: { param: "ParamShoulderY", alias: ["ParamShoulder", "ShoulderY"], gain: 1 },
            },
        },
        layer: LAYER.manual,
        owners: ["manual", "action"],
        render: { kind: "segment", color: "#818cf8", anchor: "torso", size: 12, z: 1 },
        channel: "param",
    },
    L2: {
        id: "L2",
        name: "臂线",
        unit: "norm",
        axes: {
            la: { min: 0, max: 1, binding: { param: "ParamArmLA", alias: ["ArmLA"], gain: 1 } },
            ra: { min: 0, max: 1, binding: { param: "ParamArmRA", alias: ["ArmRA"], gain: 1 } },
            lb: { min: 0, max: 1, binding: { param: "ParamArmLB", alias: ["ArmLB"], gain: 1 } },
            rb: { min: 0, max: 1, binding: { param: "ParamArmRB", alias: ["ArmRB"], gain: 1 } },
            hl: { min: -1, max: 1, binding: { param: "ParamHandL", alias: ["HandL", "ParamHandLB", "LHand"], gain: 1 } },
            hr: { min: -1, max: 1, binding: { param: "ParamHandR", alias: ["HandR", "ParamHandRB", "RHand"], gain: 1 } },
        },
        layer: LAYER.manual,
        owners: ["manual", "action"],
        render: { kind: "skeleton", color: "#2dd4bf", anchor: "torso", size: 3, z: 1 },
        channel: "param",
    },
    L3: {
        id: "L3",
        name: "头捕线",
        unit: "norm",
        axes: {
            x: { min: -1, max: 1, pos: "右" },
            y: { min: -1, max: 1, pos: "下" },
        },
        layer: LAYER.manual,
        owners: ["manual", "action"],
        render: { kind: "circle", color: "#34d399", anchor: "stage", z: 2 },
        channel: "position",
    },
    L4: {
        id: "L4",
        name: "头线",
        unit: "deg",
        axes: {
            yaw: { min: -22, max: 22, pos: "看向观众右", binding: { param: "ParamAngleX", gain: 1 } },
            pitch: { min: -12, max: 12, pos: "仰头", binding: { param: "ParamAngleY", gain: 1 } },
        },
        layer: LAYER.manual,
        owners: ["manual", "action", "pose"],
        render: { kind: "rect", color: "#60a5fa", anchor: "head", z: 1 },
        channel: "param",
    },
    L5: {
        id: "L5",
        name: "θ线",
        unit: "deg",
        axes: {
            tilt: { min: -16, max: 16, pos: "顺时针歪头", binding: { param: "ParamAngleZ", gain: 1 } },
        },
        layer: LAYER.manual,
        owners: ["manual", "pose", "action"],
        render: { kind: "arc", color: "#a78bfa", anchor: "head", z: 3 },
        channel: "param",
    },
    L6: {
        id: "L6",
        name: "d线",
        unit: "deg",
        axes: {
            // 无绑定：d 已降级为 L0.y 的手动输入，参数由 L0 统一写（避免双写）。
            lean: {
                min: -8,
                max: 8,
                pos: "前倾（脸靠近）",
            },
        },
        layer: LAYER.manual,
        owners: ["manual"],
        render: { kind: "circle", color: "#fb923c", anchor: "head", z: 2 },
        channel: "param",
    },
    L7: {
        id: "L7",
        name: "眼线",
        unit: "norm",
        axes: {
            x: { min: -1, max: 1, pos: "看右", binding: { param: "ParamEyeBallX", gain: 0.95 } },
            y: { min: -1, max: 1, pos: "看上", binding: { param: "ParamEyeBallY", gain: 0.75 } },
        },
        layer: LAYER.manual,
        owners: ["manual", "pose", "action", "emotion"],
        render: { kind: "dot", color: "#e5e7eb", anchor: "head", size: 12, z: 4 },
        channel: "param",
    },
    L8: {
        id: "L8",
        name: "表情线",
        unit: "norm",
        axes: {
            browLY: { min: -1, max: 1, binding: { param: "ParamBrowLY", gain: 1 } },
            browRY: { min: -1, max: 1, binding: { param: "ParamBrowRY", gain: 1 } },
            browLX: { min: -1, max: 1, binding: { param: "ParamBrowLX", gain: 1 } },
            browRX: { min: -1, max: 1, binding: { param: "ParamBrowRX", gain: 1 } },
            browLAngle: { min: -1, max: 1, binding: { param: "ParamBrowLAngle", gain: 1 } },
            browRAngle: { min: -1, max: 1, binding: { param: "ParamBrowRAngle", gain: 1 } },
            browLForm: { min: -1, max: 1, binding: { param: "ParamBrowLForm", gain: 1 } },
            browRForm: { min: -1, max: 1, binding: { param: "ParamBrowRForm", gain: 1 } },
            eyeSmileL: { min: 0, max: 1, binding: { param: "ParamEyeLSmile", gain: 1 } },
            eyeSmileR: { min: 0, max: 1, binding: { param: "ParamEyeRSmile", gain: 1 } },
            eyeForm: { min: -1, max: 1, binding: { param: "ParamEyeBallForm", gain: 1 } },
            mouthForm: { min: -1, max: 1, binding: { param: "ParamMouthForm", gain: 1 } },
            cheek: { min: 0, max: 1, binding: { param: "ParamCheek", gain: 1 } },
        },
        layer: LAYER.emotion,
        owners: ["emotion", "pose", "manual"],
        render: { kind: "bar", color: "#f472b6", anchor: "face", z: 1 },
        channel: "param",
    },
    L9: {
        id: "L9",
        name: "呼吸线",
        unit: "norm",
        axes: {
            offset: {
                min: -0.2,
                max: 0.2,
                binding: { param: "ParamBreath", gain: 1, baseline: true },
            },
        },
        layer: LAYER.engine,
        owners: ["engine", "emotion"],
        render: { kind: "circle", color: "#22d3ee", anchor: "torso", z: 1 },
        channel: "engine",
    },
    L10: {
        id: "L10",
        name: "眨眼线",
        unit: "norm",
        axes: {
            // 偏移量（不是绝对值）：应用层读引擎基线后叠加，负 = 眯。
            left: { min: -0.2, max: 0.2, binding: { param: "ParamEyeLOpen", gain: 1, baseline: true } },
            right: { min: -0.2, max: 0.2, binding: { param: "ParamEyeROpen", gain: 1, baseline: true } },
        },
        layer: LAYER.engine,
        owners: ["engine", "emotion"],
        render: { kind: "bar", color: "#fde047", anchor: "face", z: 2 },
        channel: "engine",
    },
    L11: {
        id: "L11",
        name: "口型线",
        unit: "norm",
        axes: {
            open: { min: 0, max: 1, binding: { param: "ParamMouthOpenY", gain: 1 } },
        },
        layer: LAYER.action,
        owners: ["voice"],
        render: { kind: "bar", color: "#f87171", anchor: "face", z: 3 },
        channel: "param",
    },
};

export const LINE_ORDER: LineId[] = [
    "L0",
    "L1",
    "L2",
    "L3",
    "L4",
    "L5",
    "L6",
    "L7",
    "L8",
    "L9",
    "L10",
    "L11",
];

/** 找到某个参数实际可用的名字（标准名优先，其次别名）。 */
export function resolveParam(binding: ParamBinding, has: (id: string) => boolean): string | null {
    if (has(binding.param)) return binding.param;
    for (const alias of binding.alias ?? []) {
        if (has(alias)) return alias;
    }
    return null;
}

// ---- P0 语义表：标准 Cubism 参数名 → (线, 轴, 极性惯例) ----
// 惯例值 = 待测假设（非结论）：取证工具 D2 对每模型实测方向并与此比对，
// consent 记录 semantic(一致) / probed(不一致) / manual(人工)。
// 见 提线探测自取-重设计方案.md §4。

export interface SemanticBinding {
    lineId: LineId;
    axis: string;
    /** 惯例极性：+1 原样，-1 取反。L0.y 因「d 正=前倾=参数负」为 -1，其余 +1。 */
    pol: 1 | -1;
}

export const POL_SEMANTICS: Record<string, SemanticBinding> = {
    ParamAngleX: { lineId: "L4", axis: "yaw", pol: 1 },
    ParamAngleY: { lineId: "L4", axis: "pitch", pol: 1 },
    ParamAngleZ: { lineId: "L5", axis: "tilt", pol: 1 },
    ParamBodyAngleX: { lineId: "L0", axis: "x", pol: 1 },
    ParamBodyAngleY: { lineId: "L0", axis: "y", pol: -1 },
    ParamBodyAngleZ: { lineId: "L0", axis: "z", pol: 1 },
    ParamShoulderY: { lineId: "L1", axis: "y", pol: 1 },
    ParamArmLA: { lineId: "L2", axis: "la", pol: 1 },
    ParamArmRA: { lineId: "L2", axis: "ra", pol: 1 },
    ParamArmLB: { lineId: "L2", axis: "lb", pol: 1 },
    ParamArmRB: { lineId: "L2", axis: "rb", pol: 1 },
    ParamHandL: { lineId: "L2", axis: "hl", pol: 1 },
    ParamHandR: { lineId: "L2", axis: "hr", pol: 1 },
    ParamEyeBallX: { lineId: "L7", axis: "x", pol: 1 },
    ParamEyeBallY: { lineId: "L7", axis: "y", pol: 1 },
    ParamBrowLY: { lineId: "L8", axis: "browLY", pol: 1 },
    ParamBrowRY: { lineId: "L8", axis: "browRY", pol: 1 },
    ParamBrowLX: { lineId: "L8", axis: "browLX", pol: 1 },
    ParamBrowRX: { lineId: "L8", axis: "browRX", pol: 1 },
    ParamBrowLAngle: { lineId: "L8", axis: "browLAngle", pol: 1 },
    ParamBrowRAngle: { lineId: "L8", axis: "browRAngle", pol: 1 },
    ParamBrowLForm: { lineId: "L8", axis: "browLForm", pol: 1 },
    ParamBrowRForm: { lineId: "L8", axis: "browRForm", pol: 1 },
    ParamEyeLSmile: { lineId: "L8", axis: "eyeSmileL", pol: 1 },
    ParamEyeRSmile: { lineId: "L8", axis: "eyeSmileR", pol: 1 },
    ParamEyeBallForm: { lineId: "L8", axis: "eyeForm", pol: 1 },
    ParamMouthForm: { lineId: "L8", axis: "mouthForm", pol: 1 },
    ParamCheek: { lineId: "L8", axis: "cheek", pol: 1 },
    ParamBreath: { lineId: "L9", axis: "offset", pol: 1 },
    ParamEyeLOpen: { lineId: "L10", axis: "left", pol: 1 },
    ParamEyeROpen: { lineId: "L10", axis: "right", pol: 1 },
    ParamMouthOpenY: { lineId: "L11", axis: "open", pol: 1 },
};

// ---- P3 方向观测器：语义正方向约定 ----
// 与 POL_SEMANTICS 对应：T 类用 dx/dy，R 类用 roll，M 类用 morph。
// 帧约定 = directionSignal 的图像坐标：x 右+、y 下+（dy>0 表内容下移）。
// 语义为「该线 pos 方向在灰阶投影上的位移方向」，是实测标定值，不是物理直觉（如「仰头」脸朝上但发冠下压 → 灰阶整体下移 → dy+1）。
// 例外：ParamBreath 是膨胀非平移，观测器测不出方向（三模型实测方向不一致），D2 对其标记不可靠即可。
// 见 提线探测自取-重设计方案.md §6。

export interface SemanticPos {
    dx?: 1 | -1;
    dy?: 1 | -1;
    roll?: 1 | -1;
    morph?: 1 | -1;
}

export const SEMANTIC_POS: Record<string, SemanticPos> = {
    // T 类（平移）。
    ParamAngleX: { dx: 1 },
    ParamAngleY: { dy: 1 },
    ParamBodyAngleX: { dx: 1 },
    ParamBodyAngleY: { dy: 1 },
    ParamBodyAngleZ: { dx: 1 },
    ParamShoulderY: { dy: 1 },
    ParamArmLA: { dy: 1 },
    ParamArmRA: { dy: 1 },
    ParamArmLB: { dy: 1 },
    ParamArmRB: { dy: 1 },
    ParamHandL: { dy: 1 },
    ParamHandR: { dy: 1 },
    ParamEyeBallX: { dx: 1 },
    ParamEyeBallY: { dy: 1 },
    ParamBrowLY: { dy: 1 },
    ParamBrowRY: { dy: 1 },
    ParamBrowLX: { dx: 1 },
    ParamBrowRX: { dx: -1 },
    ParamBreath: { dy: 1 },
    // R 类（旋转）。
    ParamAngleZ: { roll: 1 },
    // M 类（形变）。
    ParamBrowLAngle: { morph: 1 },
    ParamBrowRAngle: { morph: 1 },
    ParamBrowLForm: { morph: 1 },
    ParamBrowRForm: { morph: 1 },
    ParamEyeLSmile: { morph: 1 },
    ParamEyeRSmile: { morph: 1 },
    ParamEyeBallForm: { morph: 1 },
    ParamMouthForm: { morph: 1 },
    ParamCheek: { morph: 1 },
    ParamEyeLOpen: { morph: 1 },
    ParamEyeROpen: { morph: 1 },
    ParamMouthOpenY: { morph: 1 },
};

// ---- 能力自检：候选参数 + 区域 ROI（设计见 提线能力自检与参数抓取-方案.md） ----

/** 每条线每轴的候选参数名（标准名在前，变体/别名在后）。 */
export const PROBE_CANDIDATES: Record<LineId, Record<string, string[]>> = {
    L4: {
        yaw: ["ParamAngleX", "ParamAngleX1", "ParamAngleDY", "ParamAngleY1", "ParamAngleY2"],
        pitch: ["ParamAngleY", "ParamAngleY1", "ParamAngleY2", "ParamAngleX", "ParamAngleX1"],
    },
    L5: { tilt: ["ParamAngleZ", "ParamAngleZ1", "ParamAngleX1", "ParamAngleDY"] },
    L7: { x: ["ParamEyeBallX"], y: ["ParamEyeBallY"] },
    L0: {
        x: ["ParamBodyAngleX", "ParamBodyAngleX1"],
        y: ["ParamBodyAngleY", "ParamBodyAngleY1"],
        z: ["ParamBodyAngleZ", "ParamBodyAngleZ1"],
    },
    L1: { y: ["ParamShoulderY", "ParamShoulder", "ShoulderY"] },
    L2: {
        la: ["ParamArmLA", "ArmLA"], ra: ["ParamArmRA", "ArmRA"],
        lb: ["ParamArmLB", "ArmLB"], rb: ["ParamArmRB", "ArmRB"],
        hl: ["ParamHandL", "HandL", "ParamHandLB", "LHand"],
        hr: ["ParamHandR", "HandR", "ParamHandRB", "RHand"],
    },
    L9: { offset: ["ParamBreath"] },
    L10: { left: ["ParamEyeLOpen"], right: ["ParamEyeROpen"] },
    L11: { open: ["ParamMouthOpenY"] },
    L8: {
        mouthForm: ["ParamMouthForm"], browLY: ["ParamBrowLY"], browRY: ["ParamBrowRY"],
        cheek: ["ParamCheek", "ParamCheekPuff"],
    },
    // L3 是位移通道、L6 是 d 档位（收进 L0.y），不参与参数探测。
    L3: {},
    L6: {},
};

/** 画面区域（相对模型绘制盒的比例）。 */
export interface RoiSpec {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** 每条线归属的 ROI（比例初值，实测可微调；只影响归因精度不影响正确性）。 */
export const LINE_ROI: Partial<Record<LineId, RoiSpec>> = {
    L4: { x: 0.30, y: 0.02, w: 0.40, h: 0.30 },
    L5: { x: 0.30, y: 0.02, w: 0.40, h: 0.30 },
    L7: { x: 0.34, y: 0.10, w: 0.32, h: 0.10 },
    L0: { x: 0.30, y: 0.32, w: 0.40, h: 0.40 },
    L1: { x: 0.32, y: 0.30, w: 0.36, h: 0.10 },
    L2: { x: 0.05, y: 0.32, w: 0.40, h: 0.45 },
    L9: { x: 0.28, y: 0.20, w: 0.44, h: 0.55 },
    L10: { x: 0.34, y: 0.10, w: 0.32, h: 0.06 },
    L11: { x: 0.40, y: 0.22, w: 0.20, h: 0.08 },
    L8: { x: 0.30, y: 0.16, w: 0.40, h: 0.16 },
};

/** 探测顺序：头线优先，其余按视觉显著性。 */
export const PROBE_PRIORITY: LineId[] = ["L4", "L5", "L7", "L0", "L1", "L2", "L9", "L10", "L11", "L8"];
