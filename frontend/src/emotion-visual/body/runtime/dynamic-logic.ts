// #身体 · #动态逻辑
/**
 * 按神动态逻辑层（纯模块，不写参数、不碰运行时状态）。
 *
 * 口径（2026-12-25 用户确认的新设计）：
 * - 动态形不是固定循环、不是动作库、也不是神格表演，而是「当前姿态神的动态逻辑层」：
 *   每个神有自己的运动状态（energy / tempo / lift / tension / stillness / recovery）与
 *   一段段有限的微行为（mode）。调度器按神逻辑 + 转移图 + 历史/冷却选下一段，绝不立即重复、
 *   不用固定周期、不复播同一动作；随机只做逻辑允许模式间的加权选择与 ±4%/±5% 的微差。
 * - 只走 8 条姿态/头/捕线通道：BodyLine.x/y、HeadLine.x/y、CaptureLine.x/y/depth/tilt。
 *   不写 BreathLine（呼吸由现有 DynamicsLayer 的呼吸驱动协调）、不写眼神/表情/嘴/眉。
 * - 档位只调幅度与节奏质感：拟真收敛（最小最慢）、动漫中档、主播略明显但仍是层；
 *   同一 seed 下三档的模式序列一致，只改每段形的幅度/时长，不改变模式语义与转移。
 * - calm 不特殊化：它和其余 12 神走同一张 logic 表、同一编译/调度管线；只是它的
 *   energy/tempo 低、stillness/recovery 高，自然得到小幅度慢节拍的层。
 * - 动态层整体：首次 `next()` 进入该神的 entry 模式（layerPhase="enter"），之后在
 *   「处于」中一段接一段；离开时由 runtime 以当前形的 exit 段收束，或由调用方
 *   `leave(spiritId)` 结束本次运行（下次再从 entry 进入）。
 * - 每个模式自身仍是一段完整微行为：enter 起势 → stay 停留/换拍 → exit 回落，
 *   三段非空、有限、有起落，stay.loop=false；整段时长 = enter+stay+exit，
 *   可直接交给现有 isThreePhaseDone / applyThreePhaseForm 消费。
 * - 不引用外部参考片，不用旧 39 份曲线，也不写 cycleTargets 目标点。
 *
 * 集成入口（供 BodyRuntime 使用）：
 *   const scheduler = new DynamicScheduler({ seed });
 *   const selection = scheduler.next(spiritId, profile, this.spiritId);
 *   // selection.form 是有限 FormSpec；selection 还带 modeId/modeLabel/reason/总时长等诊断字段。
 *   纯编译（不推进历史/冷却/RNG）：compileDynamicMode(spiritId, modeId, profile, styleId)。
 */
import type { ProfileName } from "../../tether/dynamics";
import { clamp } from "../shared/curve";
import type { CurveKeyframe, FormPath, FormSpec } from "../shared/types";

// ---------------------------------------------------------------------------
// 常量与类型
// ---------------------------------------------------------------------------

/** 动态形白名单（与 body/catalog/dynamic-form-rules.ts 的 8 DOF 一致）。 */
export const DYNAMIC_DOFS = [
    "BodyLine.x",
    "BodyLine.y",
    "HeadLine.x",
    "HeadLine.y",
    "CaptureLine.x",
    "CaptureLine.y",
    "CaptureLine.depth",
    "CaptureLine.tilt",
] as const;
export type DynamicDof = (typeof DYNAMIC_DOFS)[number];

/** 与 dynamic-form-rules 的硬上限一致；本模块的层预算更小，见 DYNAMIC_LAYER_AMPLITUDE_LIMIT。 */
export const DYNAMIC_AMPLITUDE_LIMIT = 0.35;
/** 动态层建议预算（raw 上限）：本模块生成的每个值都夹在 ±0.12 内。 */
export const DYNAMIC_LAYER_AMPLITUDE_LIMIT = 0.12;
/** 模式手势未乘「神能量 × 档位 × 抖动」前的峰值上限；乘完后仍落在 0.12 内。 */
export const DYNAMIC_GESTURE_PEAK_LIMIT = 0.1;

/** 随机仅微差：幅度 ±4%，整段时长 ±5%。 */
export const DYNAMIC_AMPLITUDE_JITTER = 0.04;
export const DYNAMIC_DURATION_JITTER = 0.05;
/** 默认 seed：固定、可复现；集成方要每次启动不同，可在构造时传运行时 seed。 */
export const DYNAMIC_DEFAULT_SEED = 0x5eed2026;

/**
 * enter/exit 是动态层每一段的「起势 / 收束」边，不承担长停：stay 才承载停留与换拍。
 * 两者在编译时统一缩短，保证被强制退出（换神/动作）时不会拖住状态机：拟真档最慢的神
 * exit 也 ≤ ~1.13s、enter ≤ ~0.9s（调度抖动后分别 ≤ ~1.19s / ~0.94s）；anime/streamer 更快。
 * 实际值 = 模式 base × 神逻辑 / 档位因子 × 这里的缩短系数。
 */
export const DYNAMIC_ENTER_SCALE = 0.9;
export const DYNAMIC_EXIT_SCALE = 0.45;

/** 最近 N 次选择参与「重复」惩罚；位置越近惩罚越重。 */
export const DYNAMIC_HISTORY_WINDOW = 5;
export const DYNAMIC_HISTORY_DECAY = [0.2, 0.26, 0.4, 0.58, 0.78] as const;
/** 本轮运行内（最近 8 次）某模式出现 ≥2 次后额外降权，保证 60s 内不偏食、不「变成同一个动作」。 */
export const DYNAMIC_RUN_FREQUENCY_WINDOW = 8;
export const DYNAMIC_RUN_FREQUENCY_DECAY = 0.5;
/** 选择时禁止制造长度 1..4 的相邻重复块（1=立即重复，2..4=固定周期）。 */
export const DYNAMIC_ANTI_PERIODS = [1, 2, 3, 4] as const;

/** 13 神（12 情绪 + calm），顺序与 DEBUG_EMOTION_KEYS 一致、calm 殿后。 */
export const DYNAMIC_SPIRIT_IDS = [
    "joy",
    "love",
    "pride",
    "anger",
    "anxiety",
    "fear",
    "sadness",
    "shame",
    "disgust",
    "envy",
    "surprise",
    "confusion",
    "calm",
] as const;
export type DynamicSpiritId = (typeof DYNAMIC_SPIRIT_IDS)[number];

/** 一个通道在一次模式里的形状（raw 峰值基底；实际值 = peak/settle/beat × 能量增益 × 档位 × 抖动）。 */
export interface DynamicGesture {
    /** enter 结束 / stay 开始时的值（峰值或平台值）。 */
    peak: number;
    /** stay 结束 / exit 开始时的值；缺省 peak × 0.86（停留中缓慢回落一点，保证 stay 有起落）。 */
    settle?: number;
    /** stay 中的一次额外拍点；u 是 stay 内的相对位置（会夹到 0.12..0.88）。 */
    beat?: { u: number; value: number };
}
/** 数字 = 只给 peak 的简写（settle 取 peak × 0.86）；对象 = 显式 settle / beat。 */
export type DynamicGestureSpec = number | DynamicGesture;
export type DynamicChannelMap = Partial<Record<DynamicDof, DynamicGestureSpec>>;

export interface DynamicModeBase {
    enterMs: number;
    stayMs: number;
    exitMs: number;
}

export interface DynamicModeDef {
    /** 本神内唯一；完整 form id = dynamic_<spiritId>_<modeId>。 */
    id: string;
    label: string;
    /** 该模式在本神逻辑里的固定理由（为什么会进入这个状态）。 */
    reason: string;
    /** 该神的进入模式（每神恰一个；首次 next 直接进入，不走随机）。 */
    entry?: boolean;
    /** 逻辑内基础权重（与转移权重、逻辑适配、历史惩罚相乘）。 */
    weight: number;
    /** 0 活跃 .. 1 安静；用于 stillness/recovery 的逻辑适配。 */
    quiet: number;
    /** 0 低耗 .. 1 高耗；用于 energy 的逻辑适配。 */
    energy: number;
    /** -1 下沉/内收 .. +1 上提/外放；用于 lift 的逻辑适配。 */
    lift: number;
    /** 同一模式两次开始之间的最小毫秒数（冷却）。 */
    cooldownMs: number;
    /** 允许的下一模式 → 转移权重；不得包含自身，且至少 2 个后继。 */
    next: Readonly<Record<string, number>>;
    /** 本模式的三段基础时长（按神逻辑与档位缩放后得到实际时长）。 */
    base: DynamicModeBase;
    /** 本模式主动用的通道；只能出现 DYNAMIC_DOFS 中的键。 */
    channels: DynamicChannelMap;
}

export interface DynamicSpiritLogic {
    id: DynamicSpiritId;
    label: string;
    /** 一句话状态逻辑摘要（文档/调试用）。 */
    summary: string;
    /** 0..1 运动能量：调幅度增益与高耗模式偏好。 */
    energy: number;
    /** 0..1 节奏：高=整体更快（时长更短）。 */
    tempo: number;
    /** -1 下沉 .. +1 上提：偏好同向模式。 */
    lift: number;
    /** 0..1 张力：高=起势更快、停留更紧、更少拖泥带水。 */
    tension: number;
    /** 0..1 静止：高=停留更久、更偏安静模式。 */
    stillness: number;
    /** 0..1 恢复：高=退出更慢、更偏安静模式。 */
    recovery: number;
    modes: readonly DynamicModeDef[];
}

export interface DynamicProfileStyle {
    profile: ProfileName;
    label: string;
    description: string;
    /** 幅度倍率（拟真 < 动漫 < 主播）。 */
    amplitude: number;
    /** 整段时长倍率（拟真 > 主播 > 动漫）。 */
    duration: number;
    /** 仅 stay 的额外保持倍率（拟真更久、动漫更短、主播略长）。 */
    hold: number;
}

/**
 * 三档只调「幅度 / 节奏质感」：
 * - realistic（拟真收敛）：幅度 0.55、时长 ×1.25、stay 再 ×1.12 → 最小、最慢、留白最长；
 * - anime（动漫中档）：幅度 0.78、时长 ×0.90、stay 再 ×0.94 → 中等、节拍更清晰干净；
 * - streamer（主播略明显）：幅度 1.0、时长 ×1.05、stay 再 ×1.06 → 略大略长，仍是层。
 * 不改变模式选择、转移图或语义；同 seed 同神三档的模式序列一致。
 */
export const DYNAMIC_PROFILE_STYLES: Readonly<Record<ProfileName, DynamicProfileStyle>> = {
    realistic: {
        profile: "realistic",
        label: "拟真",
        description: "收敛：幅度最小、时长最长、停留最稳，像人自然收着。",
        amplitude: 0.55,
        duration: 1.25,
        hold: 1.12,
    },
    anime: {
        profile: "anime",
        label: "动漫",
        description: "中档：幅度中等、节拍更清晰、起落干净。",
        amplitude: 0.78,
        duration: 0.9,
        hold: 0.94,
    },
    streamer: {
        profile: "streamer",
        label: "主播",
        description: "略明显：幅度最大但仍为层，停留略长、节奏略活，不做夸张动作。",
        amplitude: 1.0,
        duration: 1.05,
        hold: 1.06,
    },
};

export const DYNAMIC_PROFILE_ORDER: readonly ProfileName[] = ["realistic", "anime", "streamer"];

// ---------------------------------------------------------------------------
// 13 神逻辑表
// 数值均为设计初值：energy/tempo/tension/stillness/recovery ∈ [0,1]，lift ∈ [-1,1]。
// 模式的通道值单位是 raw（streamer 档、能量增益约 1 时的峰值基底）；全部 ≤ 0.10。
// 方向约定（同现役数据）：HeadLine.x + 朝屏幕右，HeadLine.y + 仰头；
// BodyLine.x + 向屏幕左倾，BodyLine.y + 躯干向自身右扭转；CaptureLine.depth + 前倾，
// CaptureLine.tilt + 头向屏幕左肩侧倾；CaptureLine.x + 整只立绘左移，CaptureLine.y + 上移。
// ---------------------------------------------------------------------------

const LOGIC: Readonly<Record<DynamicSpiritId, DynamicSpiritLogic>> = {
    joy: {
        id: "joy",
        label: "喜悦",
        summary: "势能偏高、上提快：先轻提，再外放轻摆，偶尔一轻弹；回落要留余地，不连续蹦跳。",
        energy: 0.78,
        tempo: 0.66,
        lift: 0.8,
        tension: 0.22,
        stillness: 0.18,
        recovery: 0.55,
        modes: [
            {
                id: "lift",
                label: "轻提",
                reason: "喜悦的势能先轻轻抬起来：头与捕线离地一点，给下一次外放留余势。",
                entry: true,
                weight: 1.0,
                quiet: 0.35,
                energy: 0.6,
                lift: 0.9,
                cooldownMs: 2400,
                next: { sway: 1.2, spark: 0.6 },
                base: { enterMs: 320, stayMs: 1300, exitMs: 520 },
                channels: {
                    "HeadLine.y": 0.086,
                    "HeadLine.x": 0.03,
                    "CaptureLine.depth": 0.034,
                    "CaptureLine.tilt": 0.028,
                    "BodyLine.x": 0.018,
                    "CaptureLine.y": 0.018,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "sway",
                label: "舒展轻摆",
                reason: "提起来的余势向外铺开：身体与头轻轻换到另一侧，捕线晚半拍跟着，但不摆成大幅摇晃。",
                weight: 1.1,
                quiet: 0.25,
                energy: 0.7,
                lift: 0.4,
                cooldownMs: 2400,
                next: { lift: 0.9, settle: 0.8, spark: 0.9 },
                base: { enterMs: 380, stayMs: 1650, exitMs: 680 },
                channels: {
                    "BodyLine.x": { peak: 0.052, settle: -0.018, beat: { u: 0.54, value: -0.028 } },
                    "HeadLine.x": { peak: 0.036, settle: -0.016, beat: { u: 0.54, value: -0.024 } },
                    "CaptureLine.tilt": { peak: 0.048, settle: -0.016, beat: { u: 0.54, value: -0.026 } },
                    "HeadLine.y": { peak: 0.05, settle: 0.038, beat: { u: 0.5, value: 0.058 } },
                    "CaptureLine.depth": 0.022,
                    "BodyLine.y": { peak: 0.022, settle: -0.008, beat: { u: 0.54, value: -0.012 } },
                    "CaptureLine.y": 0.018,
                    "CaptureLine.x": { peak: 0.01, settle: -0.004, beat: { u: 0.54, value: -0.006 } },
                },
            },
            {
                id: "settle",
                label: "回落收势",
                reason: "提起来的气慢慢落回：头与重心一起沉一点，收小动作，给下一次提留出空白。",
                weight: 0.7,
                quiet: 0.75,
                energy: 0.25,
                lift: -0.7,
                cooldownMs: 2400,
                next: { lift: 1.3, sway: 0.8 },
                base: { enterMs: 360, stayMs: 1500, exitMs: 760 },
                channels: {
                    "HeadLine.y": -0.034,
                    "HeadLine.x": -0.02,
                    "CaptureLine.depth": -0.022,
                    "CaptureLine.tilt": -0.024,
                    "BodyLine.x": -0.028,
                    "BodyLine.y": -0.012,
                    "CaptureLine.y": -0.014,
                    "CaptureLine.x": -0.006,
                },
            },
            {
                id: "spark",
                label: "一轻弹",
                reason: "偶尔来一下短促的轻弹：刚起来就松回去，幅度仍在层里，不演成持续狂喜。",
                weight: 0.8,
                quiet: 0.12,
                energy: 0.92,
                lift: 0.8,
                cooldownMs: 2400,
                next: { sway: 1.1, settle: 1.0 },
                base: { enterMs: 210, stayMs: 1250, exitMs: 620 },
                channels: {
                    "HeadLine.y": { peak: 0.088, settle: 0.07, beat: { u: 0.34, value: 0.096 } },
                    "HeadLine.x": 0.026,
                    "CaptureLine.depth": 0.026,
                    "CaptureLine.tilt": 0.02,
                    "BodyLine.x": 0.016,
                    "BodyLine.y": 0.01,
                    "CaptureLine.y": 0.022,
                    "CaptureLine.x": 0.008,
                },
            },
        ],
    },

    love: {
        id: "love",
        label: "爱意",
        summary: "把注意慢慢给出去：先缓靠，再偏头停住，舍不得收；回位比靠近更慢。",
        energy: 0.48,
        tempo: 0.38,
        lift: 0.22,
        tension: 0.18,
        stillness: 0.55,
        recovery: 0.82,
        modes: [
            {
                id: "lean",
                label: "缓靠近",
                reason: "注意先给出去：身体与捕线慢慢向对象前探，头微微偏过去，动作是缓的。",
                entry: true,
                weight: 1.0,
                quiet: 0.45,
                energy: 0.5,
                lift: 0.2,
                cooldownMs: 2400,
                next: { tilt: 1.3, hover: 0.7 },
                base: { enterMs: 520, stayMs: 2100, exitMs: 980 },
                channels: {
                    "CaptureLine.depth": 0.058,
                    "HeadLine.y": 0.034,
                    "HeadLine.x": 0.04,
                    "CaptureLine.tilt": 0.05,
                    "BodyLine.x": 0.024,
                    "BodyLine.y": 0.012,
                    "CaptureLine.x": 0.012,
                    "CaptureLine.y": 0.008,
                },
            },
            {
                id: "tilt",
                label: "偏头停住",
                reason: "靠过去后把头轻轻偏住，停一会儿，让靠近有落点；不是持续点头。",
                weight: 1.0,
                quiet: 0.6,
                energy: 0.38,
                lift: 0.25,
                cooldownMs: 2400,
                next: { hover: 1.0, release: 0.8, lean: 0.5 },
                base: { enterMs: 440, stayMs: 2400, exitMs: 860 },
                channels: {
                    "CaptureLine.tilt": 0.082,
                    "HeadLine.x": 0.052,
                    "HeadLine.y": 0.028,
                    "CaptureLine.depth": 0.036,
                    "BodyLine.x": 0.026,
                    "BodyLine.y": 0.014,
                    "CaptureLine.y": 0.01,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "hover",
                label: "轻悬回望",
                reason: "不急着收：停在中途，头回一点，像舍不得把注意收回来。",
                weight: 0.9,
                quiet: 0.65,
                energy: 0.36,
                lift: 0.2,
                cooldownMs: 2400,
                next: { tilt: 0.8, release: 1.1, lean: 0.8 },
                base: { enterMs: 480, stayMs: 2000, exitMs: 900 },
                channels: {
                    "HeadLine.y": 0.04,
                    "HeadLine.x": -0.026,
                    "CaptureLine.tilt": 0.03,
                    "CaptureLine.depth": 0.026,
                    "BodyLine.x": -0.022,
                    "BodyLine.y": -0.008,
                    "CaptureLine.y": 0.008,
                    "CaptureLine.x": -0.006,
                },
            },
            {
                id: "release",
                label: "慢松回位",
                reason: "慢慢收回注意：肩背与头都松下来，回位比起势更慢，不舍得一下子断掉。",
                weight: 0.8,
                quiet: 0.85,
                energy: 0.2,
                lift: -0.4,
                cooldownMs: 2400,
                next: { lean: 1.2, hover: 0.7 },
                base: { enterMs: 540, stayMs: 1800, exitMs: 1250 },
                channels: {
                    "CaptureLine.depth": -0.028,
                    "HeadLine.y": -0.026,
                    "CaptureLine.tilt": -0.026,
                    "HeadLine.x": -0.022,
                    "BodyLine.x": -0.03,
                    "BodyLine.y": -0.012,
                    "CaptureLine.x": -0.008,
                    "CaptureLine.y": -0.008,
                },
            },
        ],
    },

    pride: {
        id: "pride",
        label: "自豪",
        summary: "高度与稳定：先挺起来，再定在高处；收住时要干净，不欢蹦。",
        energy: 0.58,
        tempo: 0.42,
        lift: 0.78,
        tension: 0.55,
        stillness: 0.62,
        recovery: 0.45,
        modes: [
            {
                id: "rise",
                label: "挺起",
                reason: "脊背先直一点：头抬起来，身体回到自己的高度，捕线微微回挺而不是向前。",
                entry: true,
                weight: 1.0,
                quiet: 0.5,
                energy: 0.55,
                lift: 0.9,
                cooldownMs: 2400,
                next: { hold: 1.3, poise: 0.7, settle: 0.4 },
                base: { enterMs: 420, stayMs: 1900, exitMs: 720 },
                channels: {
                    "HeadLine.y": 0.088,
                    "HeadLine.x": 0.034,
                    "CaptureLine.depth": -0.04,
                    "BodyLine.x": 0.036,
                    "CaptureLine.tilt": 0.03,
                    "BodyLine.y": 0.014,
                    "CaptureLine.y": 0.02,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "hold",
                label: "定住高处",
                reason: "抬起来后稳住，不急着落；高处只留很轻的回稳，定得久但不僵。",
                weight: 1.1,
                quiet: 0.7,
                energy: 0.42,
                lift: 0.8,
                cooldownMs: 2400,
                next: { settle: 0.9, poise: 0.7, rise: 0.8 },
                base: { enterMs: 400, stayMs: 2600, exitMs: 820 },
                channels: {
                    "HeadLine.y": 0.072,
                    "HeadLine.x": 0.046,
                    "CaptureLine.depth": -0.03,
                    "BodyLine.x": 0.024,
                    "CaptureLine.tilt": 0.042,
                    "BodyLine.y": 0.012,
                    "CaptureLine.y": 0.016,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "settle",
                label: "收住笑",
                reason: "高处停够了：头慢慢低回一点，把得意收进身体里，不留在脸上。",
                weight: 0.8,
                quiet: 0.8,
                energy: 0.25,
                lift: -0.6,
                cooldownMs: 2400,
                next: { rise: 1.3, poise: 0.6, hold: 0.5 },
                base: { enterMs: 390, stayMs: 1800, exitMs: 900 },
                channels: {
                    "HeadLine.y": -0.034,
                    "HeadLine.x": -0.02,
                    "CaptureLine.depth": 0.022,
                    "CaptureLine.tilt": -0.024,
                    "BodyLine.x": -0.022,
                    "BodyLine.y": -0.01,
                    "CaptureLine.y": -0.014,
                    "CaptureLine.x": -0.006,
                },
            },
            {
                id: "poise",
                label: "昂首余韵",
                reason: "很轻地再抬一下下巴，把刚才的高度稳住；是余韵，不是蹦跳。",
                weight: 0.7,
                quiet: 0.3,
                energy: 0.75,
                lift: 0.85,
                cooldownMs: 2400,
                next: { hold: 1.0, settle: 0.8, rise: 0.6 },
                base: { enterMs: 220, stayMs: 1250, exitMs: 680 },
                channels: {
                    "HeadLine.y": { peak: 0.066, settle: 0.058, beat: { u: 0.35, value: 0.078 } },
                    "HeadLine.x": 0.028,
                    "CaptureLine.depth": -0.026,
                    "CaptureLine.tilt": 0.026,
                    "BodyLine.x": 0.02,
                    "BodyLine.y": 0.01,
                    "CaptureLine.y": 0.018,
                    "CaptureLine.x": 0.006,
                },
            },
        ],
    },

    anger: {
        id: "anger",
        label: "愤怒",
        summary: "前压与蓄紧：先压出去，绷住或沉一下，短促回弹；余震小、不持续大摇。",
        energy: 0.74,
        tempo: 0.62,
        lift: -0.18,
        tension: 0.88,
        stillness: 0.3,
        recovery: 0.35,
        modes: [
            {
                id: "press",
                label: "前压",
                reason: "力气先向前压出去：捕线与身体前倾、下巴微收，压得紧而不晃。",
                entry: true,
                weight: 1.0,
                quiet: 0.25,
                energy: 0.8,
                lift: -0.3,
                cooldownMs: 2400,
                next: { coil: 1.3, low_hold: 0.7, recoil: 0.4 },
                base: { enterMs: 260, stayMs: 1600, exitMs: 600 },
                channels: {
                    "CaptureLine.depth": { peak: 0.072, settle: 0.07, beat: { u: 0.6, value: 0.08 } },
                    "HeadLine.x": 0.036,
                    "HeadLine.y": -0.05,
                    "BodyLine.x": 0.04,
                    "BodyLine.y": 0.03,
                    "CaptureLine.tilt": 0.026,
                    "CaptureLine.y": -0.012,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "coil",
                label: "蓄紧",
                reason: "力气不马上发：停在前压里绷住，身体一侧收紧，带一点衰减的紧颤而不是连续抖。",
                weight: 1.0,
                quiet: 0.35,
                energy: 0.7,
                lift: -0.5,
                cooldownMs: 2400,
                next: { press: 1.0, recoil: 1.1, low_hold: 0.6 },
                base: { enterMs: 260, stayMs: 1450, exitMs: 600 },
                channels: {
                    "CaptureLine.depth": 0.058,
                    "HeadLine.x": 0.028,
                    "HeadLine.y": -0.044,
                    "BodyLine.x": { peak: 0.05, settle: 0.04, beat: { u: 0.5, value: 0.056 } },
                    "BodyLine.y": 0.04,
                    "CaptureLine.tilt": 0.032,
                    "CaptureLine.y": -0.01,
                    "CaptureLine.x": 0.004,
                },
            },
            {
                id: "recoil",
                label: "回弹余震",
                reason: "压出去之后短促地回一下，再稳住；回弹幅度小于前压，不做成大摇。",
                weight: 0.8,
                quiet: 0.35,
                energy: 0.65,
                lift: 0.4,
                cooldownMs: 2400,
                next: { press: 0.9, coil: 0.8, low_hold: 0.9 },
                base: { enterMs: 240, stayMs: 1250, exitMs: 620 },
                channels: {
                    "CaptureLine.depth": -0.05,
                    "HeadLine.y": 0.03,
                    "HeadLine.x": -0.024,
                    "BodyLine.x": -0.034,
                    "BodyLine.y": -0.02,
                    "CaptureLine.tilt": -0.022,
                    "CaptureLine.y": 0.012,
                    "CaptureLine.x": -0.006,
                },
            },
            {
                id: "low_hold",
                label: "压低停住",
                reason: "压下去之后沉住不动：重心低、下巴收，把怒意留在低位，不继续加码。",
                weight: 0.9,
                quiet: 0.65,
                energy: 0.45,
                lift: -0.8,
                cooldownMs: 2400,
                next: { press: 1.1, coil: 0.8, recoil: 0.5 },
                base: { enterMs: 300, stayMs: 1600, exitMs: 740 },
                channels: {
                    "CaptureLine.depth": 0.05,
                    "HeadLine.y": -0.06,
                    "HeadLine.x": 0.02,
                    "BodyLine.x": 0.03,
                    "BodyLine.y": 0.022,
                    "CaptureLine.tilt": 0.018,
                    "CaptureLine.y": -0.014,
                    "CaptureLine.x": 0.004,
                },
            },
        ],
    },

    anxiety: {
        id: "anxiety",
        label: "焦虑",
        summary: "不确定中的碎查：快查一侧、换侧再查、偶尔小退或不安小动；每次停得都不匀。",
        energy: 0.62,
        tempo: 0.82,
        lift: -0.12,
        tension: 0.62,
        stillness: 0.36,
        recovery: 0.5,
        modes: [
            {
                id: "check",
                label: "碎查一侧",
                reason: "头先快速偏向一边查一下，停很短；查完还补一个更小的回查，不等大。",
                entry: true,
                weight: 1.0,
                quiet: 0.25,
                energy: 0.7,
                lift: -0.2,
                cooldownMs: 2400,
                next: { scan: 1.2, withdraw: 0.7, fidget: 0.7 },
                base: { enterMs: 200, stayMs: 1300, exitMs: 560 },
                channels: {
                    "HeadLine.x": { peak: 0.072, settle: 0.056, beat: { u: 0.5, value: 0.082 } },
                    "HeadLine.y": -0.026,
                    "CaptureLine.depth": 0.034,
                    "BodyLine.x": 0.032,
                    "CaptureLine.tilt": 0.028,
                    "CaptureLine.x": 0.012,
                    "CaptureLine.y": 0.008,
                },
            },
            {
                id: "scan",
                label: "换侧再查",
                reason: "不等大地向另一边再查一次，中间留一个空拍；不是持续整身摇摆。",
                weight: 1.0,
                quiet: 0.2,
                energy: 0.75,
                lift: -0.15,
                cooldownMs: 2400,
                next: { check: 1.0, withdraw: 0.9, fidget: 0.5 },
                base: { enterMs: 220, stayMs: 1400, exitMs: 600 },
                channels: {
                    "HeadLine.x": { peak: -0.058, settle: 0.022, beat: { u: 0.42, value: 0.066 } },
                    "HeadLine.y": -0.022,
                    "CaptureLine.depth": 0.028,
                    "BodyLine.x": -0.026,
                    "CaptureLine.tilt": -0.03,
                    "CaptureLine.x": -0.01,
                    "CaptureLine.y": 0.006,
                },
            },
            {
                id: "withdraw",
                label: "小退收住",
                reason: "查完往回收一点：重心后撤、下巴收，停一停再决定要不要再查。",
                weight: 0.9,
                quiet: 0.55,
                energy: 0.45,
                lift: -0.45,
                cooldownMs: 2400,
                next: { check: 1.2, fidget: 0.8, scan: 0.6 },
                base: { enterMs: 250, stayMs: 1300, exitMs: 620 },
                channels: {
                    "CaptureLine.depth": -0.036,
                    "BodyLine.x": -0.032,
                    "HeadLine.y": -0.034,
                    "HeadLine.x": -0.022,
                    "CaptureLine.tilt": -0.02,
                    "CaptureLine.x": -0.008,
                    "CaptureLine.y": -0.008,
                },
            },
            {
                id: "fidget",
                label: "不安小动",
                reason: "坐不太住：很轻地挪一下重心，像在原地换个支撑，只一点点。",
                weight: 0.8,
                quiet: 0.25,
                energy: 0.55,
                lift: -0.1,
                cooldownMs: 2400,
                next: { check: 1.1, scan: 0.9, withdraw: 0.8 },
                base: { enterMs: 240, stayMs: 1300, exitMs: 600 },
                channels: {
                    "BodyLine.x": { peak: 0.034, settle: -0.022, beat: { u: 0.5, value: -0.03 } },
                    "HeadLine.x": 0.02,
                    "CaptureLine.tilt": 0.024,
                    "CaptureLine.depth": 0.016,
                    "BodyLine.y": { peak: 0.018, settle: -0.008 },
                    "CaptureLine.y": 0.008,
                    "CaptureLine.x": 0.006,
                },
            },
        ],
    },

    fear: {
        id: "fear",
        label: "恐惧",
        summary: "缩小、远离、僵住：先骤缩，再冻结或试探回看；起势快，幅度收着，恢复慢。",
        energy: 0.5,
        tempo: 0.78,
        lift: -0.55,
        tension: 0.8,
        stillness: 0.78,
        recovery: 0.3,
        modes: [
            {
                id: "shrink",
                label: "骤缩",
                reason: "先缩起来：身体与捕线后撤、下巴收进来；起势快，幅度小，不是逃跑。",
                entry: true,
                weight: 1.0,
                quiet: 0.35,
                energy: 0.8,
                lift: -0.9,
                cooldownMs: 2400,
                next: { freeze: 1.4, peek: 0.3 },
                base: { enterMs: 180, stayMs: 1300, exitMs: 640 },
                channels: {
                    "CaptureLine.depth": -0.07,
                    "BodyLine.x": -0.06,
                    "HeadLine.y": -0.07,
                    "HeadLine.x": 0.04,
                    "CaptureLine.tilt": 0.044,
                    "CaptureLine.y": 0.02,
                    "CaptureLine.x": -0.008,
                    "BodyLine.y": -0.016,
                },
            },
            {
                id: "freeze",
                label: "冻结微颤",
                reason: "缩住后几乎不动：只留一点很轻的余悸，不抖成筛子，也不把冻结拖到卡住。",
                weight: 1.1,
                quiet: 0.8,
                energy: 0.4,
                lift: -0.8,
                cooldownMs: 2400,
                next: { peek: 0.9, recover: 0.7, shrink: 0.5 },
                base: { enterMs: 200, stayMs: 1900, exitMs: 700 },
                channels: {
                    "HeadLine.y": { peak: -0.058, settle: -0.052, beat: { u: 0.4, value: -0.062 } },
                    "HeadLine.x": 0.034,
                    "BodyLine.x": -0.042,
                    "CaptureLine.depth": -0.05,
                    "CaptureLine.tilt": 0.036,
                    "BodyLine.y": -0.01,
                    "CaptureLine.y": 0.012,
                    "CaptureLine.x": -0.006,
                },
            },
            {
                id: "peek",
                label: "试探回看",
                reason: "冻结后很小心地探出一点：头抬一点再看一眼，随即准备收回去。",
                weight: 0.9,
                quiet: 0.3,
                energy: 0.55,
                lift: 0.5,
                cooldownMs: 2400,
                next: { shrink: 1.0, recover: 1.0, freeze: 0.5 },
                base: { enterMs: 240, stayMs: 1300, exitMs: 700 },
                channels: {
                    "HeadLine.y": 0.028,
                    "HeadLine.x": 0.048,
                    "CaptureLine.depth": 0.026,
                    "CaptureLine.tilt": 0.03,
                    "BodyLine.x": 0.022,
                    "CaptureLine.y": 0.014,
                    "CaptureLine.x": 0.006,
                    "BodyLine.y": 0.008,
                },
            },
            {
                id: "recover",
                label: "缓释回位",
                reason: "惊意慢慢退掉：身体松开一点，头和捕线回到原来的位置，恢复从急到缓。",
                weight: 0.8,
                quiet: 0.75,
                energy: 0.3,
                lift: 0.2,
                cooldownMs: 2400,
                next: { shrink: 1.0, peek: 0.6 },
                base: { enterMs: 320, stayMs: 1500, exitMs: 1000 },
                channels: {
                    "CaptureLine.depth": 0.028,
                    "HeadLine.y": 0.034,
                    "BodyLine.x": 0.026,
                    "HeadLine.x": -0.022,
                    "CaptureLine.tilt": -0.02,
                    "BodyLine.y": 0.01,
                    "CaptureLine.y": 0.01,
                    "CaptureLine.x": 0.006,
                },
            },
        ],
    },

    sadness: {
        id: "sadness",
        label: "悲伤",
        summary: "慢、松、沉：先慢慢垂下去，低垂长停；想抬也只抬回一点，恢复最慢。",
        energy: 0.28,
        tempo: 0.26,
        lift: -0.72,
        tension: 0.16,
        stillness: 0.85,
        recovery: 0.88,
        modes: [
            {
                id: "sink",
                label: "慢垂",
                reason: "头与身体慢慢往下沉，力气一点点泄掉；起势和回落都慢，不急着收。",
                entry: true,
                weight: 1.0,
                quiet: 0.6,
                energy: 0.4,
                lift: -0.9,
                cooldownMs: 2400,
                next: { low_hold: 1.3, settle: 0.7, half_lift: 0.3 },
                base: { enterMs: 620, stayMs: 2300, exitMs: 1050 },
                channels: {
                    "HeadLine.y": -0.086,
                    "HeadLine.x": 0.03,
                    "BodyLine.x": 0.034,
                    "CaptureLine.depth": 0.028,
                    "CaptureLine.tilt": 0.034,
                    "BodyLine.y": 0.016,
                    "CaptureLine.y": -0.016,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "low_hold",
                label: "低垂长停",
                reason: "沉下去以后多停一会儿，只留很轻的塌陷；不急着回，也不拖成卡住。",
                weight: 1.1,
                quiet: 0.9,
                energy: 0.28,
                lift: -0.85,
                cooldownMs: 2400,
                next: { settle: 0.9, half_lift: 0.6, sink: 0.6 },
                base: { enterMs: 540, stayMs: 2900, exitMs: 1150 },
                channels: {
                    "HeadLine.y": -0.074,
                    "HeadLine.x": 0.034,
                    "BodyLine.x": 0.03,
                    "CaptureLine.depth": 0.034,
                    "CaptureLine.tilt": 0.04,
                    "BodyLine.y": 0.012,
                    "CaptureLine.y": -0.012,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "half_lift",
                label: "只抬回一点",
                reason: "想抬起来，但只抬到一半就停住；幅度小，还留着低意。",
                weight: 0.7,
                quiet: 0.55,
                energy: 0.38,
                lift: 0.25,
                cooldownMs: 2400,
                next: { sink: 1.2, low_hold: 0.7 },
                base: { enterMs: 560, stayMs: 1800, exitMs: 1100 },
                channels: {
                    "HeadLine.y": 0.038,
                    "HeadLine.x": -0.02,
                    "CaptureLine.depth": 0.02,
                    "CaptureLine.tilt": 0.022,
                    "BodyLine.x": 0.018,
                    "BodyLine.y": -0.008,
                    "CaptureLine.y": 0.01,
                    "CaptureLine.x": 0.004,
                },
            },
            {
                id: "settle",
                label: "沉住",
                reason: "慢慢地再落回去，把重量交给身体支撑；不走快，也不弹回。",
                weight: 0.9,
                quiet: 0.85,
                energy: 0.25,
                lift: -0.8,
                cooldownMs: 2400,
                next: { sink: 1.0, low_hold: 0.8, half_lift: 0.4 },
                base: { enterMs: 640, stayMs: 2100, exitMs: 1350 },
                channels: {
                    "HeadLine.y": -0.058,
                    "HeadLine.x": 0.026,
                    "BodyLine.x": 0.03,
                    "CaptureLine.depth": 0.038,
                    "CaptureLine.tilt": 0.028,
                    "BodyLine.y": 0.014,
                    "CaptureLine.y": -0.014,
                    "CaptureLine.x": 0.006,
                },
            },
        ],
    },

    shame: {
        id: "shame",
        label: "羞赧",
        summary: "别开—藏住—极短偷看—再藏：先躲，再偷看一点，很快又收回去。",
        energy: 0.46,
        tempo: 0.55,
        lift: -0.42,
        tension: 0.48,
        stillness: 0.6,
        recovery: 0.62,
        modes: [
            {
                id: "avert",
                label: "别开",
                reason: "头先向一边别开，身体跟着缩一点，避开正面；不是单纯低头难过。",
                entry: true,
                weight: 1.0,
                quiet: 0.35,
                energy: 0.6,
                lift: -0.45,
                cooldownMs: 2400,
                next: { hide: 1.2, peek: 0.5 },
                base: { enterMs: 320, stayMs: 1400, exitMs: 700 },
                channels: {
                    "HeadLine.x": 0.076,
                    "HeadLine.y": -0.05,
                    "CaptureLine.tilt": 0.052,
                    "BodyLine.x": 0.036,
                    "CaptureLine.depth": -0.034,
                    "BodyLine.y": 0.012,
                    "CaptureLine.y": -0.01,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "hide",
                label: "藏住",
                reason: "别开之后停住：把脸和身体都收一点，安静躲一会儿，不出声。",
                weight: 1.1,
                quiet: 0.7,
                energy: 0.38,
                lift: -0.6,
                cooldownMs: 2400,
                next: { peek: 0.9, hide_again: 0.8, avert: 0.6 },
                base: { enterMs: 300, stayMs: 1900, exitMs: 760 },
                channels: {
                    "HeadLine.x": 0.062,
                    "HeadLine.y": -0.062,
                    "CaptureLine.tilt": 0.048,
                    "BodyLine.x": 0.034,
                    "CaptureLine.depth": -0.03,
                    "BodyLine.y": 0.016,
                    "CaptureLine.y": -0.012,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "peek",
                label: "极短偷看",
                reason: "忍不住回看一眼：只看一点就收回去；偷看是短促的两拍，不是一直盯着。",
                weight: 0.9,
                quiet: 0.3,
                energy: 0.55,
                lift: 0,
                cooldownMs: 2400,
                next: { hide_again: 1.2, hide: 0.6, avert: 0.5 },
                base: { enterMs: 220, stayMs: 1300, exitMs: 720 },
                channels: {
                    "HeadLine.x": { peak: -0.038, settle: 0.024, beat: { u: 0.3, value: -0.006 } },
                    "CaptureLine.tilt": { peak: -0.02, settle: 0.03, beat: { u: 0.35, value: 0.006 } },
                    "HeadLine.y": { peak: -0.012, settle: -0.046, beat: { u: 0.45, value: -0.03 } },
                    "CaptureLine.depth": { peak: 0.022, settle: -0.016, beat: { u: 0.5, value: 0.002 } },
                    "BodyLine.x": { peak: -0.014, settle: 0.02 },
                    "CaptureLine.y": 0.008,
                    "CaptureLine.x": -0.006,
                },
            },
            {
                id: "hide_again",
                label: "再藏",
                reason: "看完再躲回去：低头偏开、收住肩背，停住不出声，藏得比刚才更稳。",
                weight: 1.0,
                quiet: 0.75,
                energy: 0.35,
                lift: -0.55,
                cooldownMs: 2400,
                next: { peek: 0.9, avert: 0.9, hide: 0.6 },
                base: { enterMs: 280, stayMs: 1600, exitMs: 820 },
                channels: {
                    "HeadLine.x": 0.072,
                    "HeadLine.y": -0.06,
                    "CaptureLine.tilt": 0.056,
                    "BodyLine.x": 0.034,
                    "CaptureLine.depth": -0.032,
                    "BodyLine.y": 0.014,
                    "CaptureLine.y": -0.012,
                    "CaptureLine.x": 0.008,
                },
            },
        ],
    },

    disgust: {
        id: "disgust",
        label: "厌恶",
        summary: "撤开、抬颏、转开、停住：先远离，再抬高下巴或转开；回正时要慢。",
        energy: 0.52,
        tempo: 0.52,
        lift: 0.25,
        tension: 0.64,
        stillness: 0.5,
        recovery: 0.48,
        modes: [
            {
                id: "recoil",
                label: "撤开",
                reason: "身体先向后退一点：捕线后撤，头略微转开；是远离，不是逼近的愤怒。",
                entry: true,
                weight: 1.0,
                quiet: 0.3,
                energy: 0.6,
                lift: -0.2,
                cooldownMs: 2400,
                next: { chin_lift: 1.0, turn_away: 0.8, return: 0.5 },
                base: { enterMs: 240, stayMs: 1200, exitMs: 700 },
                channels: {
                    "CaptureLine.depth": -0.066,
                    "BodyLine.x": 0.05,
                    "HeadLine.x": 0.06,
                    "HeadLine.y": 0.04,
                    "CaptureLine.tilt": 0.04,
                    "BodyLine.y": 0.016,
                    "CaptureLine.y": 0.014,
                    "CaptureLine.x": 0.01,
                },
            },
            {
                id: "chin_lift",
                label: "抬颏",
                reason: "把下巴抬起来一点，从高处打量；带着拒绝，但不做成鬼脸。",
                weight: 1.0,
                quiet: 0.45,
                energy: 0.45,
                lift: 0.9,
                cooldownMs: 2400,
                next: { turn_away: 1.0, return: 0.6, recoil: 0.7 },
                base: { enterMs: 320, stayMs: 1500, exitMs: 700 },
                channels: {
                    "HeadLine.y": 0.07,
                    "HeadLine.x": 0.042,
                    "CaptureLine.depth": -0.04,
                    "CaptureLine.tilt": 0.036,
                    "BodyLine.x": 0.032,
                    "BodyLine.y": 0.012,
                    "CaptureLine.y": 0.018,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "turn_away",
                label: "转开停住",
                reason: "头彻底转开一边，停住，不再看；停得比撤开更久，但不过度甩头。",
                weight: 0.9,
                quiet: 0.6,
                energy: 0.5,
                lift: 0.2,
                cooldownMs: 2400,
                next: { return: 0.9, chin_lift: 0.6, recoil: 0.6 },
                base: { enterMs: 300, stayMs: 1700, exitMs: 760 },
                channels: {
                    "HeadLine.x": 0.082,
                    "CaptureLine.tilt": 0.054,
                    "HeadLine.y": 0.036,
                    "CaptureLine.depth": -0.036,
                    "BodyLine.x": 0.036,
                    "BodyLine.y": 0.02,
                    "CaptureLine.y": 0.012,
                    "CaptureLine.x": 0.01,
                },
            },
            {
                id: "return",
                label: "缓回正",
                reason: "抵触的劲慢慢松掉：头与身体慢慢转回来，不弹回、不加速。",
                weight: 0.8,
                quiet: 0.75,
                energy: 0.3,
                lift: -0.2,
                cooldownMs: 2400,
                next: { recoil: 0.9, chin_lift: 0.8, turn_away: 0.5 },
                base: { enterMs: 400, stayMs: 1400, exitMs: 920 },
                channels: {
                    "HeadLine.x": -0.044,
                    "HeadLine.y": -0.02,
                    "CaptureLine.tilt": -0.034,
                    "CaptureLine.depth": 0.024,
                    "BodyLine.x": -0.026,
                    "BodyLine.y": -0.01,
                    "CaptureLine.y": -0.008,
                    "CaptureLine.x": -0.006,
                },
            },
        ],
    },

    envy: {
        id: "envy",
        label: "嫉妒",
        summary: "探近—比较—酸到收回低一下—慢慢平：探与收两拍，不像厌恶那样立刻离开。",
        energy: 0.46,
        tempo: 0.45,
        lift: -0.12,
        tension: 0.52,
        stillness: 0.56,
        recovery: 0.68,
        modes: [
            {
                id: "probe",
                label: "侧目探近",
                reason: "头先斜向目标，身体半探一点：想看清对方到底有什么，不是立刻走开。",
                entry: true,
                weight: 1.0,
                quiet: 0.35,
                energy: 0.55,
                lift: 0.15,
                cooldownMs: 2400,
                next: { compare: 1.2, dip: 0.6 },
                base: { enterMs: 400, stayMs: 1600, exitMs: 760 },
                channels: {
                    "HeadLine.x": 0.068,
                    "CaptureLine.depth": 0.048,
                    "BodyLine.x": 0.03,
                    "HeadLine.y": 0.024,
                    "CaptureLine.tilt": 0.03,
                    "BodyLine.y": 0.01,
                    "CaptureLine.y": 0.01,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "compare",
                label: "停住比较",
                reason: "探近之后停住：头微微抬着打量，心里在比；停得比探近久。",
                weight: 1.0,
                quiet: 0.55,
                energy: 0.42,
                lift: 0.3,
                cooldownMs: 2400,
                next: { dip: 1.1, recover: 0.6, probe: 0.7 },
                base: { enterMs: 360, stayMs: 2000, exitMs: 800 },
                channels: {
                    "HeadLine.x": 0.052,
                    "HeadLine.y": { peak: 0.03, settle: 0.022, beat: { u: 0.4, value: 0.038 } },
                    "CaptureLine.depth": 0.034,
                    "BodyLine.x": 0.024,
                    "CaptureLine.tilt": 0.034,
                    "BodyLine.y": 0.014,
                    "CaptureLine.y": 0.008,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "dip",
                label: "酸到收低",
                reason: "比着比着低下去一点：头收回来、身体沉一点，捕线侧倾；酸劲收在里面。",
                weight: 0.9,
                quiet: 0.7,
                energy: 0.35,
                lift: -0.8,
                cooldownMs: 2400,
                next: { recover: 0.9, probe: 0.8, compare: 0.5 },
                base: { enterMs: 380, stayMs: 1700, exitMs: 860 },
                channels: {
                    "HeadLine.y": -0.06,
                    "HeadLine.x": -0.03,
                    "CaptureLine.depth": -0.036,
                    "BodyLine.x": -0.03,
                    "CaptureLine.tilt": 0.038,
                    "BodyLine.y": -0.01,
                    "CaptureLine.y": -0.012,
                    "CaptureLine.x": -0.006,
                },
            },
            {
                id: "recover",
                label: "慢慢平",
                reason: "那点酸劲慢慢散掉：头抬回一点，身体回到原位，不突然弹回。",
                weight: 0.8,
                quiet: 0.7,
                energy: 0.3,
                lift: 0.2,
                cooldownMs: 2400,
                next: { probe: 1.0, compare: 0.7 },
                base: { enterMs: 440, stayMs: 1500, exitMs: 1000 },
                channels: {
                    "HeadLine.y": 0.03,
                    "HeadLine.x": 0.026,
                    "CaptureLine.depth": 0.026,
                    "CaptureLine.tilt": -0.028,
                    "BodyLine.x": 0.022,
                    "BodyLine.y": -0.008,
                    "CaptureLine.y": 0.01,
                    "CaptureLine.x": 0.006,
                },
            },
        ],
    },

    surprise: {
        id: "surprise",
        label: "惊讶",
        summary: "短而脆的一弹：急弹、短定格、转去定睛；回落快，不留长预备。",
        energy: 0.86,
        tempo: 0.9,
        lift: 0.62,
        tension: 0.7,
        stillness: 0.35,
        recovery: 0.42,
        modes: [
            {
                id: "pop",
                label: "一弹",
                reason: "无预告地一弹：头与捕线一起上提，身体轻轻离开原位；起势极快，峰值很短。",
                entry: true,
                weight: 1.1,
                quiet: 0.1,
                energy: 0.95,
                lift: 0.9,
                cooldownMs: 2400,
                next: { freeze: 1.4, scan: 0.4 },
                base: { enterMs: 150, stayMs: 1300, exitMs: 650 },
                channels: {
                    "HeadLine.y": { peak: 0.094, settle: 0.086, beat: { u: 0.28, value: 0.1 } },
                    "HeadLine.x": 0.034,
                    "CaptureLine.depth": -0.04,
                    "BodyLine.x": 0.026,
                    "CaptureLine.tilt": 0.028,
                    "BodyLine.y": 0.01,
                    "CaptureLine.y": 0.028,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "freeze",
                label: "短定格",
                reason: "弹起来后定住一下：几乎不动，让惊讶落地；定格短，不拖成长时后缩。",
                weight: 1.0,
                quiet: 0.55,
                energy: 0.55,
                lift: 0.6,
                cooldownMs: 2400,
                next: { scan: 1.0, release: 0.7, pop: 0.4 },
                base: { enterMs: 160, stayMs: 1500, exitMs: 680 },
                channels: {
                    "HeadLine.y": 0.078,
                    "HeadLine.x": 0.04,
                    "CaptureLine.depth": -0.03,
                    "BodyLine.x": 0.024,
                    "CaptureLine.tilt": 0.03,
                    "BodyLine.y": 0.01,
                    "CaptureLine.y": 0.02,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "scan",
                label: "转去定睛",
                reason: "回过神来：头轻轻转向一边去看个明白，捕线跟着；不是继续惊跳。",
                weight: 0.9,
                quiet: 0.3,
                energy: 0.55,
                lift: 0.2,
                cooldownMs: 2400,
                next: { release: 0.9, pop: 0.7, freeze: 0.6 },
                base: { enterMs: 220, stayMs: 1400, exitMs: 700 },
                channels: {
                    "HeadLine.x": 0.058,
                    "HeadLine.y": 0.034,
                    "CaptureLine.tilt": 0.032,
                    "CaptureLine.depth": 0.028,
                    "BodyLine.x": 0.02,
                    "BodyLine.y": 0.01,
                    "CaptureLine.y": 0.014,
                    "CaptureLine.x": 0.008,
                },
            },
            {
                id: "release",
                label: "回落定睛",
                reason: "那一下的劲落下来：呼吸放缓，头和身体回到原位；回落比弹起慢一点。",
                weight: 0.8,
                quiet: 0.75,
                energy: 0.25,
                lift: -0.5,
                cooldownMs: 2400,
                next: { pop: 1.0, scan: 0.6, freeze: 0.5 },
                base: { enterMs: 300, stayMs: 1500, exitMs: 900 },
                channels: {
                    "HeadLine.y": -0.032,
                    "CaptureLine.depth": 0.028,
                    "BodyLine.x": 0.022,
                    "HeadLine.x": -0.02,
                    "CaptureLine.tilt": -0.02,
                    "BodyLine.y": -0.008,
                    "CaptureLine.y": -0.012,
                    "CaptureLine.x": -0.006,
                },
            },
        ],
    },

    confusion: {
        id: "confusion",
        label: "困惑",
        summary: "偏头停住—换个小反侧—空一拍—慢慢回：本质是没接上的停顿，不是摇头或卖萌。",
        energy: 0.38,
        tempo: 0.34,
        lift: 0.08,
        tension: 0.34,
        stillness: 0.72,
        recovery: 0.75,
        modes: [
            {
                id: "tilt",
                label: "偏头停住",
                reason: "头慢慢偏向一侧，停住，像在等脑子接上；不是连续来回偏。",
                entry: true,
                weight: 1.0,
                quiet: 0.55,
                energy: 0.4,
                lift: 0.1,
                cooldownMs: 2400,
                next: { shift: 0.9, pause: 0.8, return: 0.7 },
                base: { enterMs: 540, stayMs: 2300, exitMs: 1000 },
                channels: {
                    "CaptureLine.tilt": 0.08,
                    "HeadLine.x": 0.038,
                    "HeadLine.y": 0.034,
                    "CaptureLine.depth": 0.022,
                    "BodyLine.x": 0.024,
                    "BodyLine.y": 0.014,
                    "CaptureLine.y": 0.008,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "shift",
                label: "换侧再想",
                reason: "换到另一边小一点的角度，再停一会儿；是换侧，不是摇头。",
                weight: 0.9,
                quiet: 0.65,
                energy: 0.32,
                lift: -0.1,
                cooldownMs: 2400,
                next: { pause: 1.0, return: 0.9, tilt: 0.6 },
                base: { enterMs: 480, stayMs: 2000, exitMs: 920 },
                channels: {
                    "CaptureLine.tilt": -0.06,
                    "HeadLine.x": -0.03,
                    "HeadLine.y": 0.026,
                    "CaptureLine.depth": 0.02,
                    "BodyLine.x": -0.022,
                    "BodyLine.y": -0.012,
                    "CaptureLine.y": 0.006,
                    "CaptureLine.x": -0.004,
                },
            },
            {
                id: "pause",
                label: "空一拍",
                reason: "什么都不做，只停着：让没接上的那一下放过去，有一点很轻的下沉。",
                weight: 0.8,
                quiet: 0.9,
                energy: 0.2,
                lift: -0.2,
                cooldownMs: 2400,
                next: { tilt: 1.0, shift: 0.7, return: 0.7 },
                base: { enterMs: 620, stayMs: 1900, exitMs: 1000 },
                channels: {
                    "HeadLine.y": { peak: -0.025, settle: -0.018, beat: { u: 0.5, value: -0.03 } },
                    "CaptureLine.depth": -0.018,
                    "CaptureLine.tilt": 0.022,
                    "HeadLine.x": 0.014,
                    "BodyLine.x": 0.016,
                    "BodyLine.y": 0.008,
                    "CaptureLine.y": -0.008,
                    "CaptureLine.x": 0.004,
                },
            },
            {
                id: "return",
                label: "慢慢回正",
                reason: "想不通就先放一放：头慢慢回正，身体也松下来；不突然回神。",
                weight: 0.9,
                quiet: 0.7,
                energy: 0.3,
                lift: 0.2,
                cooldownMs: 2400,
                next: { tilt: 1.1, pause: 0.7, shift: 0.5 },
                base: { enterMs: 580, stayMs: 1600, exitMs: 1150 },
                channels: {
                    "CaptureLine.tilt": -0.034,
                    "HeadLine.x": -0.02,
                    "HeadLine.y": 0.02,
                    "CaptureLine.depth": 0.018,
                    "BodyLine.x": -0.018,
                    "BodyLine.y": -0.006,
                    "CaptureLine.y": 0.006,
                    "CaptureLine.x": -0.004,
                },
            },
        ],
    },

    calm: {
        id: "calm",
        label: "平静",
        summary: "低幅、慢节拍的稳态：重心稳住、极慢换重、很轻地软上提、再安顿；与其余 12 神同一管线，不设特殊分支。",
        energy: 0.22,
        tempo: 0.3,
        lift: 0.05,
        tension: 0.12,
        stillness: 0.9,
        recovery: 0.82,
        modes: [
            {
                id: "ground",
                label: "稳住重心",
                reason: "平静时先把重心轻轻落稳：身体回到支撑上，头和捕线跟着落一点，不摆姿态。",
                entry: true,
                weight: 1.2,
                quiet: 0.8,
                energy: 0.25,
                lift: -0.2,
                cooldownMs: 2400,
                next: { sway: 1.0, soft_lift: 0.8, settle: 0.6 },
                base: { enterMs: 580, stayMs: 2400, exitMs: 1050 },
                channels: {
                    "BodyLine.x": 0.036,
                    "HeadLine.y": -0.022,
                    "CaptureLine.depth": 0.018,
                    "CaptureLine.tilt": 0.018,
                    "CaptureLine.x": 0.008,
                    "CaptureLine.y": -0.008,
                },
            },
            {
                id: "sway",
                label: "轻缓换重",
                reason: "重心很慢地挪一点，头和捕线晚半拍跟着；换重幅度小，不是整身摇摆。",
                weight: 1.0,
                quiet: 0.7,
                energy: 0.35,
                lift: 0.1,
                cooldownMs: 2400,
                next: { soft_lift: 0.7, settle: 0.8, ground: 0.8 },
                base: { enterMs: 620, stayMs: 2700, exitMs: 1150 },
                channels: {
                    "BodyLine.x": { peak: 0.042, settle: -0.02, beat: { u: 0.55, value: -0.03 } },
                    "HeadLine.x": { peak: 0.02, settle: -0.01, beat: { u: 0.55, value: -0.014 } },
                    "CaptureLine.tilt": { peak: 0.026, settle: -0.012, beat: { u: 0.55, value: -0.018 } },
                    "BodyLine.y": { peak: 0.012, settle: -0.006, beat: { u: 0.55, value: -0.008 } },
                    "HeadLine.y": 0.022,
                    "CaptureLine.depth": 0.014,
                    "CaptureLine.y": 0.01,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "soft_lift",
                label: "软上提",
                reason: "很轻地抬一点头，像顺口气；抬得少、停得稳，不成为姿态。",
                weight: 0.9,
                quiet: 0.45,
                energy: 0.45,
                lift: 0.6,
                cooldownMs: 2400,
                next: { settle: 0.9, ground: 0.8, sway: 0.5 },
                base: { enterMs: 640, stayMs: 2200, exitMs: 1100 },
                channels: {
                    "HeadLine.y": 0.046,
                    "HeadLine.x": 0.016,
                    "CaptureLine.depth": 0.022,
                    "CaptureLine.tilt": 0.018,
                    "BodyLine.x": 0.018,
                    "BodyLine.y": 0.008,
                    "CaptureLine.y": 0.01,
                    "CaptureLine.x": 0.006,
                },
            },
            {
                id: "settle",
                label: "安顿",
                reason: "轻微的起伏收回到原处：身体松下来、留一点空白；不把它做成专属的安顿姿态。",
                weight: 1.0,
                quiet: 0.85,
                energy: 0.2,
                lift: -0.5,
                cooldownMs: 2400,
                next: { ground: 1.2, sway: 0.7, soft_lift: 0.5 },
                base: { enterMs: 620, stayMs: 2500, exitMs: 1250 },
                channels: {
                    "HeadLine.y": -0.03,
                    "CaptureLine.depth": -0.018,
                    "BodyLine.x": -0.024,
                    "CaptureLine.tilt": -0.02,
                    "HeadLine.x": -0.014,
                    "BodyLine.y": -0.008,
                    "CaptureLine.y": -0.008,
                    "CaptureLine.x": -0.006,
                },
            },
        ],
    },
};

function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === "object") {
        for (const key of Object.keys(value as object)) {
            deepFreeze((value as Record<string, unknown>)[key]);
        }
        Object.freeze(value);
    }
    return value;
}

/** 13 神逻辑表（只读）。key 即神 id；每个神 4 个模式，首项为 entry。 */
export const DYNAMIC_SPIRIT_LOGIC: Readonly<Record<DynamicSpiritId, DynamicSpiritLogic>> = deepFreeze(LOGIC);

// ---------------------------------------------------------------------------
// 只读查询
// ---------------------------------------------------------------------------

export function isDynamicSpiritId(value: string): value is DynamicSpiritId {
    return (DYNAMIC_SPIRIT_IDS as readonly string[]).includes(value);
}

/** 按 id 取某神逻辑；未知/空返回 null（不抛错，方便运行时兜底）。 */
export function getDynamicSpiritLogic(spiritId: string | null | undefined): DynamicSpiritLogic | null {
    if (!spiritId || !isDynamicSpiritId(spiritId)) return null;
    return DYNAMIC_SPIRIT_LOGIC[spiritId] ?? null;
}

function findMode(logic: DynamicSpiritLogic, modeId: string): DynamicModeDef | null {
    return logic.modes.find((mode) => mode.id === modeId) ?? null;
}

/** 按 (神, 模式) 取模式定义；不存在返回 null。 */
export function getDynamicModeDef(spiritId: string, modeId: string): DynamicModeDef | null {
    const logic = getDynamicSpiritLogic(spiritId);
    return logic ? findMode(logic, modeId) : null;
}

/** 模式形的完整 id：dynamic_<spiritId>_<modeId>；与现役形库 id 不冲突。 */
export function dynamicFormId(spiritId: string, modeId: string): string {
    return `dynamic_${spiritId}_${modeId}`;
}

export interface DynamicModeInfo {
    spiritId: DynamicSpiritId;
    spiritLabel: string;
    modeId: string;
    label: string;
    reason: string;
    entry: boolean;
    weight: number;
    quiet: number;
    energy: number;
    lift: number;
    cooldownMs: number;
    next: Record<string, number>;
    base: DynamicModeBase;
}

/** 调试/文档用：列出 13 神 × 4 模式（可按神过滤）；返回副本，不暴露内部表。 */
export function listDynamicModes(spiritId?: string): DynamicModeInfo[] {
    const logics: DynamicSpiritLogic[] = [];
    if (spiritId === undefined) {
        for (const id of DYNAMIC_SPIRIT_IDS) logics.push(DYNAMIC_SPIRIT_LOGIC[id]);
    } else {
        const logic = getDynamicSpiritLogic(spiritId);
        if (logic) logics.push(logic);
    }
    const out: DynamicModeInfo[] = [];
    for (const logic of logics) {
        for (const mode of logic.modes) {
            out.push({
                spiritId: logic.id,
                spiritLabel: logic.label,
                modeId: mode.id,
                label: mode.label,
                reason: mode.reason,
                entry: mode.entry === true,
                weight: mode.weight,
                quiet: mode.quiet,
                energy: mode.energy,
                lift: mode.lift,
                cooldownMs: mode.cooldownMs,
                next: { ...mode.next },
                base: { ...mode.base },
            });
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// 编译：mode → 有限三段 FormSpec
// ---------------------------------------------------------------------------

export interface DynamicCompileOptions {
    /** 幅度微差倍率；缺省 1，夹在 0.9..1.1（scheduler 用 ±4%）。 */
    amplitudeJitter?: number;
    /** 时长微差倍率；缺省 1，夹在 0.9..1.1（scheduler 用 ±5%）。 */
    durationJitter?: number;
}

export interface CompiledDynamicMode {
    /** 可交给 BodyRuntime.applyThreePhaseForm 的有限动态形；stay.loop=false。 */
    form: FormSpec;
    formId: string;
    spiritId: DynamicSpiritId;
    spiritLabel: string;
    modeId: string;
    modeLabel: string;
    /** 该模式在神逻辑里的固定理由。 */
    modeReason: string;
    /** 本次选择的理由；纯编译时等于 modeReason，调度时附带前序模式。 */
    reason: string;
    profile: ProfileName;
    styleId: string;
    totalMs: number;
    enterMs: number;
    stayMs: number;
    exitMs: number;
    /** 生成后所有关键帧的最大绝对值（raw，≤ 0.12）。 */
    peakAmplitude: number;
    /** 实际幅度增益 = 档位幅度 × 神能量增益 × 幅度抖动。 */
    amplitudeGain: number;
    amplitudeJitter: number;
    durationJitter: number;
}

const MIN_ENTER_MS = 50;
const MIN_STAY_MS = 320;
const MIN_EXIT_MS = 90;

function timeAt(durationMs: number, u: number): number {
    return Math.round(durationMs * u);
}

function roundValue(value: number): number {
    const rounded = Math.round(value * 1e5) / 1e5;
    return Object.is(rounded, -0) ? 0 : rounded;
}

/** enter 起势形状：张力越高，越早到位（快起）；低张力则更缓。返回 u=0.33 / 0.68 两帧的比例。 */
function riseFactors(tension: number): [number, number] {
    const t = clamp(tension, 0, 1);
    const early = 0.16 + 0.18 * t;
    return [early, early + (1 - early) * 0.58];
}

interface BuiltPaths {
    enterPath: FormPath;
    stayPath: FormPath;
    exitPath: FormPath;
    peakAmplitude: number;
}

/**
 * 把模式的手势表展开成三段曲线：
 * - enter：0 → peak（4 帧，按张力 shaping；首帧 0，末帧 peak）；
 * - stay：peak → [beat] → settle（末帧 settle；帧数 2 或 3，保证停留段有起落）；
 * - exit：settle → 0（4 帧；首帧 settle，末帧 0）。
 * 边界连续：enter 末帧 = stay 首帧 = peak；stay 末帧 = exit 首帧 = settle。
 */
function buildPaths(
    mode: DynamicModeDef,
    amplitudeGain: number,
    enterMs: number,
    stayMs: number,
    exitMs: number,
    tension: number,
): BuiltPaths {
    const enterPath: FormPath = {};
    const stayPath: FormPath = {};
    const exitPath: FormPath = {};
    const [riseA, riseB] = riseFactors(tension);
    const enterMidA = timeAt(enterMs, 0.33);
    const enterMidB = timeAt(enterMs, 0.68);
    const exitMidA = timeAt(exitMs, 0.34);
    const exitMidB = timeAt(exitMs, 0.7);

    for (const key of DYNAMIC_DOFS) {
        const spec = mode.channels[key];
        if (spec === undefined) continue;
        const gesture: DynamicGesture = typeof spec === "number" ? { peak: spec } : spec;
        const peak = roundValue(clamp(gesture.peak * amplitudeGain, -DYNAMIC_LAYER_AMPLITUDE_LIMIT, DYNAMIC_LAYER_AMPLITUDE_LIMIT));
        const settleRaw = gesture.settle ?? gesture.peak * 0.86;
        const settle = roundValue(clamp(settleRaw * amplitudeGain, -DYNAMIC_LAYER_AMPLITUDE_LIMIT, DYNAMIC_LAYER_AMPLITUDE_LIMIT));
        const beat = gesture.beat
            ? {
                atMs: Math.max(1, Math.min(stayMs - 1, timeAt(stayMs, clamp(gesture.beat.u, 0.12, 0.88)))),
                value: roundValue(clamp(gesture.beat.value * amplitudeGain, -DYNAMIC_LAYER_AMPLITUDE_LIMIT, DYNAMIC_LAYER_AMPLITUDE_LIMIT)),
            }
            : null;
        if (peak === 0 && settle === 0 && (beat === null || beat.value === 0)) continue;

        enterPath[key] = [
            { atMs: 0, value: 0, ease: "easeOut" },
            { atMs: enterMidA, value: roundValue(peak * riseA), ease: "easeOut" },
            { atMs: enterMidB, value: roundValue(peak * riseB), ease: "easeOut" },
            { atMs: enterMs, value: peak, ease: "easeInOut" },
        ];

        const stayCurve: CurveKeyframe[] = [
            { atMs: 0, value: peak, ease: "easeInOutSine" },
        ];
        if (beat) {
            stayCurve.push({ atMs: beat.atMs, value: beat.value, ease: "easeInOutSine" });
        }
        stayCurve.push({ atMs: stayMs, value: settle, ease: "easeInOutSine" });
        stayPath[key] = stayCurve;

        exitPath[key] = [
            { atMs: 0, value: settle, ease: "easeInOut" },
            { atMs: exitMidA, value: roundValue(settle * 0.74), ease: "easeInOut" },
            { atMs: exitMidB, value: roundValue(settle * 0.28), ease: "easeInOut" },
            { atMs: exitMs, value: 0, ease: "easeInOut" },
        ];
    }

    let peakAmplitude = 0;
    for (const path of [enterPath, stayPath, exitPath]) {
        for (const curve of Object.values(path)) {
            for (const frame of curve) {
                peakAmplitude = Math.max(peakAmplitude, Math.abs(frame.value));
            }
        }
    }
    return { enterPath, stayPath, exitPath, peakAmplitude: roundValue(peakAmplitude) };
}

/**
 * 纯编译一个动态模式形（不推进历史/冷却/RNG；同参数必然同结果）。
 *
 * 形状：kind="dynamic"、layer="base"、mode="offset"、basis="transition"、default=true、
 * enter.from / exit.to = { kind:"spirit", id: styleId }；stay.loop=false。
 * 总时长 = enter.how.durationMs + stay.durationMs + exit.how.durationMs，可被现有
 * isThreePhaseDone 直接消费。
 *
 * @param spiritId 13 神逻辑 id（joy..calm）；未知返回 null
 * @param modeId   该神模式 id；未知返回 null
 * @param profile  档位（只改幅度/时长质感）
 * @param styleId  当前姿态神/风格端点 id；空则退回逻辑神 id
 */
export function compileDynamicMode(
    spiritId: string,
    modeId: string,
    profile: ProfileName,
    styleId: string | null = null,
    options: DynamicCompileOptions = {},
): CompiledDynamicMode | null {
    const logic = getDynamicSpiritLogic(spiritId);
    if (!logic) return null;
    const mode = findMode(logic, modeId);
    if (!mode) return null;
    const style = DYNAMIC_PROFILE_STYLES[profile] ?? DYNAMIC_PROFILE_STYLES.anime;
    const endpointId = (styleId ?? "").trim() || logic.id;
    const ampJitter = clamp(
        Number.isFinite(options.amplitudeJitter) ? (options.amplitudeJitter as number) : 1,
        0.9,
        1.1,
    );
    const durJitter = clamp(
        Number.isFinite(options.durationJitter) ? (options.durationJitter as number) : 1,
        0.9,
        1.1,
    );

    // 神的节奏/张力/静止/恢复只决定时长质感；幅度只来自模式手势 × 能量增益 × 档位 × 抖动。
    const godTempo = 1.28 - 0.5 * logic.tempo;
    const enterMul = 1.14 - 0.4 * logic.tension;
    const stayMul = (0.82 + 0.5 * logic.stillness) * (1.08 - 0.16 * logic.tension);
    const exitMul = 0.76 + 0.6 * logic.recovery;
    const enterMs = Math.max(
        MIN_ENTER_MS,
        Math.round(mode.base.enterMs * godTempo * enterMul * style.duration * durJitter * DYNAMIC_ENTER_SCALE),
    );
    const stayMs = Math.max(MIN_STAY_MS, Math.round(mode.base.stayMs * godTempo * stayMul * style.duration * style.hold * durJitter));
    const exitMs = Math.max(
        MIN_EXIT_MS,
        Math.round(mode.base.exitMs * godTempo * exitMul * style.duration * durJitter * DYNAMIC_EXIT_SCALE),
    );
    const energyGain = 0.7 + 0.35 * logic.energy;
    const amplitudeGain = style.amplitude * energyGain * ampJitter;

    const paths = buildPaths(mode, amplitudeGain, enterMs, stayMs, exitMs, logic.tension);
    const totalMs = enterMs + stayMs + exitMs;
    const formId = dynamicFormId(logic.id, mode.id);
    const form: FormSpec = {
        id: formId,
        label: `${logic.label}·${mode.label}`,
        kind: "dynamic",
        layer: "base",
        default: true,
        mode: "offset",
        basis: "transition",
        enter: {
            from: { kind: "spirit", id: endpointId },
            how: { type: "curve", durationMs: enterMs, ease: "easeOut" },
            path: paths.enterPath,
        },
        stay: {
            durationMs: stayMs,
            loop: false,
            path: paths.stayPath,
        },
        exit: {
            to: { kind: "spirit", id: endpointId },
            how: { type: "curve", durationMs: exitMs, ease: "easeInOut" },
            path: paths.exitPath,
        },
    };

    return {
        form,
        formId,
        spiritId: logic.id,
        spiritLabel: logic.label,
        modeId: mode.id,
        modeLabel: mode.label,
        modeReason: mode.reason,
        reason: mode.reason,
        profile: style.profile,
        styleId: endpointId,
        totalMs,
        enterMs,
        stayMs,
        exitMs,
        peakAmplitude: paths.peakAmplitude,
        amplitudeGain: roundValue(amplitudeGain),
        amplitudeJitter: roundValue(ampJitter),
        durationJitter: roundValue(durJitter),
    };
}

// ---------------------------------------------------------------------------
// 调度：按神逻辑 / 历史 / 冷却 / 转移图选择下一模式
// ---------------------------------------------------------------------------

export interface DynamicSchedulerOptions {
    /** 随机种子；number 或 string 都行。缺省 DYNAMIC_DEFAULT_SEED（可复现）。 */
    seed?: number | string;
}

export interface DynamicHistoryEntry {
    spiritId: DynamicSpiritId;
    modeId: string;
    startedAtMs: number;
    endsAtMs: number;
    totalMs: number;
    entry: boolean;
}

export interface DynamicSchedulerSnapshot {
    spiritId: string;
    seed: number;
    clockMs: number;
    modeId: string | null;
    sequence: number;
    history: DynamicHistoryEntry[];
}

export interface DynamicModeSelection extends CompiledDynamicMode {
    /** 该次选择是否为本轮动态层的进入模式。 */
    entry: boolean;
    /** 该神在本轮的第几次选择（1 起）。 */
    index: number;
    /** 动态层整体阶段：本轮首次=enter，之后=stay；退出由 runtime 的 exit 段或 leave() 收束。 */
    layerPhase: "enter" | "stay";
    /** 上一模式 id；进入时为 null。 */
    fromModeId: string | null;
    startedAtMs: number;
    endsAtMs: number;
}

interface SpiritRunState {
    modeId: string | null;
    sequence: number;
    history: DynamicHistoryEntry[];
    lastStartByMode: Map<string, number>;
}

const SCHEDULER_HISTORY_LIMIT = 16;

function normalizeSeed(seed: number | string | undefined): number {
    if (typeof seed === "number" && Number.isFinite(seed)) return Math.trunc(seed) >>> 0;
    if (typeof seed === "string" && seed.length > 0) {
        let hash = 2166136261;
        for (let i = 0; i < seed.length; i += 1) {
            hash ^= seed.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return hash >>> 0;
    }
    return DYNAMIC_DEFAULT_SEED;
}

/** mulberry32：自带状态，不读 Math.random / Date.now，seed 可复现。 */
function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** 选 candidate 是否会让历史尾部出现长度 period ∈ {1,2,3,4} 的相邻重复块（固定周期）。 */
function wouldCreatePeriod(history: readonly { modeId: string }[], candidate: string): boolean {
    const ids: string[] = [];
    for (const entry of history) ids.push(entry.modeId);
    ids.push(candidate);
    for (const period of DYNAMIC_ANTI_PERIODS) {
        if (ids.length < period * 2) continue;
        let repeated = true;
        for (let i = 0; i < period; i += 1) {
            if (ids[ids.length - period + i] !== ids[ids.length - 2 * period + i]) {
                repeated = false;
                break;
            }
        }
        if (repeated) return true;
    }
    return false;
}

/** 近距离出现过的模式降权：越近越重；不在窗口内=1。 */
function historyPenalty(history: readonly { modeId: string }[], candidate: string): number {
    let penalty = 1;
    const limit = Math.min(DYNAMIC_HISTORY_WINDOW, history.length);
    for (let offset = 0; offset < limit; offset += 1) {
        const entry = history[history.length - 1 - offset]!;
        if (entry.modeId === candidate) penalty *= DYNAMIC_HISTORY_DECAY[offset]!;
    }
    return penalty;
}

/** 本轮内「偏食」惩罚：最近 8 次里已出现 2 次 → ×0.6，3 次 → ×0.36，4 次 → ×0.216… */
function frequencyPenalty(history: readonly { modeId: string }[], candidate: string): number {
    let count = 0;
    const start = Math.max(0, history.length - DYNAMIC_RUN_FREQUENCY_WINDOW);
    for (let i = start; i < history.length; i += 1) {
        if (history[i]!.modeId === candidate) count += 1;
    }
    if (count <= 1) return 1;
    return Math.pow(DYNAMIC_RUN_FREQUENCY_DECAY, count - 1);
}

/**
 * 神逻辑适配：energy 偏高高耗模式、stillness 偏高安静模式、lift 偏同向模式、
 * recovery 偏高安静（收束）模式。返回 0.15..3 的倍率。
 */
function logicFit(logic: DynamicSpiritLogic, mode: DynamicModeDef): number {
    const liftFit = 1 + 0.35 * logic.lift * mode.lift;
    const energyFit = 1 + 0.45 * (logic.energy - 0.5) * (mode.energy - 0.5) * 2;
    const stillFit = 1 + 0.35 * (logic.stillness - 0.5) * (mode.quiet - 0.5) * 2;
    const recoveryFit = 1 + 0.3 * logic.recovery * mode.quiet;
    return clamp(liftFit * energyFit * stillFit * recoveryFit, 0.15, 3);
}

/**
 * 按神动态逻辑层调度器。每次 `next()` 返回一段有限 FormSpec + 诊断信息。
 *
 * 选择规则（顺序）：
 * 1. 本轮首次：直接进入该神的 entry 模式（layerPhase="enter"），不走随机；
 * 2. 之后：只在上一模式的 `next` 转移图内选（不允许自环），并依次排除
 *    - 冷却中的模式（now - 上次开始 < cooldownMs）；
 *    - 会制造 1..4 长度相邻重复块（立即重复/固定周期）的模式；
 *    若都被排除，先放宽周期约束（仍守冷却），再放宽冷却（仍守转移图）；
 * 3. 候选权重 = 转移权重 × 模式基础权重 × 神逻辑适配 × 历史惩罚（最近 5 次出现降权）
 *    × 本轮偏食惩罚（最近 8 次出现 ≥2 次额外降权）；
 * 4. 加权抽取用自带 PRNG；随后幅度 ±4%、时长 ±5% 微差（也来自同一 PRNG）。
 *
 * 时间：`next(..., atMs)` 的 atMs 可显式传入单调时钟；缺省用内部虚拟时钟
 * （上次选择时自动推进 totalMs，正好对应 runtime 播完一段再调 next 的用法）。
 * 同一实例任一时刻只服务一个「当前神」：`next` 换到另一神时自动结束上一神的运行
 * （清掉其当前模式/历史/冷却）；之后回切会从该神的 entry 模式重新进入。
 * 若在神退出时就调用 `leave(spiritId)`，行为相同；不再需要跨神保留历史。
 */
export class DynamicScheduler {
    private _seed: number;
    private _rng: () => number;
    private readonly states = new Map<string, SpiritRunState>();
    private activeSpirit: string | null = null;
    private clock = 0;

    constructor(options: DynamicSchedulerOptions = {}) {
        this._seed = normalizeSeed(options.seed);
        this._rng = mulberry32(this._seed);
    }

    get seed(): number {
        return this._seed;
    }

    /** 内部虚拟时钟（ms）；显式传 atMs 时不会倒退。 */
    get clockMs(): number {
        return this.clock;
    }

    /** 当前正在服务的神 id；还没选过/已 leave 时为 null。 */
    get activeSpiritId(): string | null {
        return this.activeSpirit;
    }

    /**
     * 选出下一模式并编译成有限 FormSpec。
     * @param spiritId 13 神逻辑 id；未知返回 null
     * @param profile  档位；只调幅度/节奏质感，不改变模式序列
     * @param styleId  当前姿态神/风格端点 id；空则退回逻辑神 id
     * @param atMs     可选单调时钟（ms）；缺省用内部虚拟时钟
     */
    next(
        spiritId: string,
        profile: ProfileName,
        styleId: string | null = null,
        atMs?: number,
    ): DynamicModeSelection | null {
        const logic = getDynamicSpiritLogic(spiritId);
        if (!logic) return null;
        if (this.activeSpirit !== null && this.activeSpirit !== logic.id) {
            // 动态层同一时刻只属于一个当前神：换神即结束上一神的这一轮（回切重新从 entry 进入）。
            this.states.delete(this.activeSpirit);
        }
        this.activeSpirit = logic.id;
        const state = this.stateFor(logic.id);
        const now = atMs === undefined
            ? this.clock
            : Math.max(0, Number.isFinite(atMs) ? atMs : this.clock);
        const previousModeId = state.modeId;
        const previousMode = previousModeId ? findMode(logic, previousModeId) : null;
        const entry = previousMode === null;
        const chosen = previousMode
            ? this.pickNext(logic, state, previousMode, now)
            : (logic.modes.find((mode) => mode.entry === true) ?? logic.modes[0]!);

        // 随机只影响：逻辑允许候选间的加权选择（上面）与幅度/时长微差（下面）。
        const amplitudeJitter = 1 + (this._rng() * 2 - 1) * DYNAMIC_AMPLITUDE_JITTER;
        const durationJitter = 1 + (this._rng() * 2 - 1) * DYNAMIC_DURATION_JITTER;
        const compiled = compileDynamicMode(logic.id, chosen.id, profile, styleId, {
            amplitudeJitter,
            durationJitter,
        });
        if (!compiled) return null;

        const startedAtMs = now;
        const endsAtMs = now + compiled.totalMs;
        const index = state.sequence + 1;
        state.modeId = chosen.id;
        state.sequence = index;
        state.lastStartByMode.set(chosen.id, now);
        state.history.push({
            spiritId: logic.id,
            modeId: chosen.id,
            startedAtMs,
            endsAtMs,
            totalMs: compiled.totalMs,
            entry,
        });
        if (state.history.length > SCHEDULER_HISTORY_LIMIT) {
            state.history.splice(0, state.history.length - SCHEDULER_HISTORY_LIMIT);
        }
        this.clock = Math.max(this.clock, endsAtMs);

        const reason = previousMode
            ? `由「${previousMode.label}」转入「${chosen.label}」：${chosen.reason}`
            : `进入「${logic.label}」动态层的「${chosen.label}」：${chosen.reason}`;
        return {
            ...compiled,
            reason,
            entry,
            index,
            layerPhase: entry ? "enter" : "stay",
            fromModeId: previousModeId,
            startedAtMs,
            endsAtMs,
        };
    }

    /** 某个神最近的选择历史（副本，旧→新）。 */
    history(spiritId: string): DynamicHistoryEntry[] {
        const state = this.states.get(spiritId);
        return (state?.history ?? []).map((entry) => ({ ...entry }));
    }

    /** 某个神当前所处模式 id；还没选过/已 leave 返回 null。 */
    currentModeId(spiritId: string): string | null {
        return this.states.get(spiritId)?.modeId ?? null;
    }

    /** 调试快照（副本）。 */
    snapshot(spiritId: string): DynamicSchedulerSnapshot {
        const state = this.states.get(spiritId);
        return {
            spiritId,
            seed: this._seed,
            clockMs: this.clock,
            modeId: state?.modeId ?? null,
            sequence: state?.sequence ?? 0,
            history: (state?.history ?? []).map((entry) => ({ ...entry })),
        };
    }

    /** 结束某神这一轮动态层（离开神/切换时调用）：清掉当前模式与历史，下次从 entry 重新进入。 */
    leave(spiritId: string): void {
        this.states.delete(spiritId);
        if (this.activeSpirit === spiritId) this.activeSpirit = null;
    }

    /** leave 的别名：只重置该神运行状态，不动 PRNG 与其他神。 */
    resetSpirit(spiritId: string): void {
        this.states.delete(spiritId);
        if (this.activeSpirit === spiritId) this.activeSpirit = null;
    }

    /** 全量重置（可选换 seed）；时钟与所有神状态清零。 */
    reset(seed?: number | string): void {
        this._seed = normalizeSeed(seed ?? this._seed);
        this._rng = mulberry32(this._seed);
        this.states.clear();
        this.activeSpirit = null;
        this.clock = 0;
    }

    private stateFor(spiritId: string): SpiritRunState {
        let state = this.states.get(spiritId);
        if (!state) {
            state = { modeId: null, sequence: 0, history: [], lastStartByMode: new Map() };
            this.states.set(spiritId, state);
        }
        return state;
    }

    private pickNext(logic: DynamicSpiritLogic, state: SpiritRunState, previous: DynamicModeDef, now: number): DynamicModeDef {
        const allowed = logic.modes.filter((mode) =>
            mode.id !== previous.id
            && Object.prototype.hasOwnProperty.call(previous.next, mode.id)
            && (previous.next[mode.id] ?? 0) > 0,
        );
        const cooling = (mode: DynamicModeDef): boolean => {
            const lastStart = state.lastStartByMode.get(mode.id);
            return lastStart !== undefined && now - lastStart < mode.cooldownMs;
        };
        // 1) 转移图内 + 不在冷却 + 不制造固定周期；
        // 2) 放宽周期（仍守转移图与冷却）；3) 放宽冷却（仍守转移图）；4) 兜底为本神非上一模式；5) 最后才允许重复。
        let pool = allowed.filter((mode) => !cooling(mode) && !wouldCreatePeriod(state.history, mode.id));
        if (pool.length === 0) pool = allowed.filter((mode) => !cooling(mode));
        if (pool.length === 0) pool = allowed;
        if (pool.length === 0) pool = logic.modes.filter((mode) => mode.id !== previous.id);
        if (pool.length === 0) pool = [...logic.modes];

        const weights: number[] = [];
        let total = 0;
        for (const mode of pool) {
            const transition = previous.next[mode.id] ?? 0;
            const weight = Math.max(0, transition)
                * mode.weight
                * logicFit(logic, mode)
                * historyPenalty(state.history, mode.id)
                * frequencyPenalty(state.history, mode.id);
            weights.push(weight);
            total += weight;
        }
        if (!(total > 0)) {
            // 数据异常时的保底：候选等概率；仍不动用外部随机。
            const index = Math.min(pool.length - 1, Math.floor(this._rng() * pool.length));
            return pool[Math.max(0, index)]!;
        }
        let roll = this._rng() * total;
        for (let i = 0; i < pool.length; i += 1) {
            roll -= weights[i]!;
            if (roll < 0) return pool[i]!;
        }
        return pool[pool.length - 1]!;
    }
}

// ---------------------------------------------------------------------------
// 便捷默认实例（可选；集成方更推荐自己 new DynamicScheduler 以控制 seed 生命周期）
// ---------------------------------------------------------------------------

let sharedScheduler: DynamicScheduler | null = null;

/** 便捷：用模块默认调度器取下一模式（默认 seed 固定，可复现；要每轮不同请 new DynamicScheduler({seed})）。 */
export function nextDynamicMode(
    spiritId: string,
    profile: ProfileName,
    styleId: string | null = null,
    atMs?: number,
): DynamicModeSelection | null {
    if (!sharedScheduler) sharedScheduler = new DynamicScheduler();
    return sharedScheduler.next(spiritId, profile, styleId, atMs);
}

/** 重置模块默认调度器（可换 seed）。 */
export function resetDynamicModes(seed?: number | string): void {
    sharedScheduler = new DynamicScheduler(seed === undefined ? {} : { seed });
}

/** 只重置默认调度器里某个神的运行状态（离开该神时调用）。 */
export function leaveDynamicModes(spiritId: string): void {
    sharedScheduler?.leave(spiritId);
}
