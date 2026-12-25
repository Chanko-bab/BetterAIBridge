// #身体 · #运行时
/**
 * 文本驱动的说话行为计划（纯模块：不碰 DOM / 音频 / 计时器 / 嘴型）。
 *
 * 口径（用户已确认）：
 *  - 说话形不是一份固定参考曲线，也不是单个 speaking 曲线循环；它是「多个完整行为单元」的串，
 *    每个单元都有真正的进入（enter）/ 处于（stay）/ 退出（exit）三态，整段音频由这些单元首尾相接覆盖。
 *  - 文本判定优先：TTS 段文本 + 分句/标点/语气词/笑声标记/重复词/强调词 + 段首段尾决定「做什么行为」；
 *    随机（seed）只做幅度微差，不改变行为、顺序、变体或时间结构。
 *  - 音频能量只调幅度：本模块不读 analyser / energy；采样时把 `amplitude` 传进来即可
 *    （`speechUnitOffsets(unit, localMs, amplitude)` / `speechPlanAt(plan, atMs, amplitude)`）。
 *  - 表情与说话不冲突：本模块只输出归一化 offset，不写嘴型 `MouthLine`，不设置/不清空表情层、
 *    不拥有表情资产；笑/疑惑/强调等只是同一组 offset 里的少量眼睑/眉/嘴角点缀（`unit.accent` 仅为元数据）。
 *  - 三档质量：realistic 自然收敛（幅小、起落长、单元长）/ anime 清晰节拍（起落利落、幅度中等）/
 *    streamer 更有表演感（幅大、hold 更长、单元更碎、表情点缀更明显）。
 *  - 不新增神、不改选神：`spiritId` 只作为幅度/表情点缀的轻微染色；未知神按中性处理，原样回写到 plan。
 *  - 参考片只校准过质感（幅度量级参考现有 speaking 曲线/动作形），不包含任何参考片表驱动数据。
 *
 * 与现有链路的关系：
 *  - 复用只读的 `buildMouthTimeline` 做“文本 → 真实音频时间”的落点（分句边界落在标点停顿中点），
 *    复用 `sampleCurve` 做曲线采样；不修改 mouth-timeline / curve / speech-layer / runtime / form-library。
 *  - 输出 `SpeechPlan.units[].path` 是通道 → 关键帧（相对单元起点，首尾均为 0 的归一化 offset），
 *    可直接由 lead 合入 BodyRuntime 的说话层；也提供 `speechUnitOffsets` / `speechPlanAt` 直接采样。
 */

import { sampleCurve, clamp } from "../shared/curve";
import type { CurveKeyframe, FormPath } from "../shared/types";
import type { ProfileName } from "../../tether/dynamics";
import {
    buildMouthTimeline,
    type MouthTimeline,
    type MouthToken,
} from "../../../live2d/mouth/mouth-timeline";

// ────────────────────────────────────────────────────────────────────────────
// 公共类型
// ────────────────────────────────────────────────────────────────────────────

export type SpeechBehaviorKind =
    | "attention"
    | "talk"
    | "question"
    | "exclaim"
    | "emphasis"
    | "laugh"
    | "pause"
    | "breath"
    | "settle";

export type SpeechPhaseName = "enter" | "stay" | "exit";

export type SpeechAccentMood = "attend" | "curious" | "emphasis" | "laugh" | "think" | "soft";

export type SpeechChannelGroup = "posture" | "capture" | "expression" | "breath";

/** 归一化 offset；键为 DOF 提线名（不含 MouthLine / 绝对表情写入）。 */
export type SpeechOffsets = Record<string, number>;

export type SpeechFallbackReason = "preview" | "empty" | "punctuation" | "duration";

export interface SpeechFallbackInfo {
    reason: SpeechFallbackReason;
    /** 兜底永远是保守微幅：无表情点缀、无嘴型、只走姿态/视线/呼吸的轻摆。 */
    conservative: true;
}

/** 表情点缀元数据：只是“这些 offset 通道是本单元的表情色彩”，不代表任何表情层所有权。 */
export interface SpeechAccent {
    mood: SpeechAccentMood;
    /** 承载点缀的通道（都在 SPEECH_EXPRESSION_CHANNELS 内，且都在 unit.path 里）。 */
    channels: readonly string[];
    /** 0..1 的观感强度（由实际 offset 峰值折算，仅诊断/调试用）。 */
    strength: number;
    /** 恒为 true：只做 offset 叠加，不设置、不清空表情层。 */
    offsetOnly: true;
}

export interface SpeechPlanUnit {
    id: string;
    index: number;
    kind: SpeechBehaviorKind;
    /** 行为 + 变体名（如「问句·探看」「起势·抬头到场」「收束·松气收束」）。 */
    label: string;
    /** 变体 id（question 的 probe/tilt/lean 等）。 */
    variant: string;
    /** 该单元对应的文本片段；起势/收束/兜底等结构单元为空串。 */
    text: string;
    startMs: number;
    endMs: number;
    durationMs: number;
    enterMs: number;
    stayMs: number;
    exitMs: number;
    /** 三态在绝对时间轴上的边界（enterStartMs = startMs，exitEndMs = endMs）。 */
    phases: { enterStartMs: number; enterEndMs: number; stayEndMs: number; exitEndMs: number };
    /** 单元幅度倍率（变体 gain × 结构/兜底系数 × seed 微差）；仅诊断，已乘进 path。 */
    intensity: number;
    /** 表情点缀（只读元数据）；无表情点缀的行为为 null。 */
    accent: SpeechAccent | null;
    /** 相对单元起点的关键帧曲线（每个通道首 0、末 0）；采样用 speechUnitOffsets。 */
    path: FormPath;
    /** path 的通道键（按构造顺序）。 */
    channels: readonly string[];
    /** 若因「同行为不连续重复」被换成了另一种行为，这里记录文本原本判定的行为（如追问 question→emphasis）。 */
    resolvedFrom?: SpeechBehaviorKind;
    /** 兜底单元标记。 */
    fallback?: true;
}

export interface SpeechHistory {
    /** 上一单元/上一段最后使用的行为 kind。 */
    lastKind?: SpeechBehaviorKind | null;
    /** 最近使用过的行为 kind（旧→新，最多保留 8 个）。 */
    recentKinds?: readonly SpeechBehaviorKind[];
    /** 各行为 kind 已使用次数：用于变体轮换（history/变体，避免连续同款）。 */
    variantCounts?: Partial<Record<SpeechBehaviorKind, number>>;
}

/** history 接受归一化对象、上一份计划（直接传上一份 plan 或 plan.nextHistory），或“最近行为 kind 数组”（旧→新）。 */
export type SpeechHistoryInput =
    | SpeechHistory
    | readonly SpeechBehaviorKind[]
    | SpeechPlan
    | null
    | undefined;

/** 现有 TTS 段 `MouthCue` 的结构子集；可直接传 MouthCue。 */
export interface SpeechCueInput {
    id?: string;
    text: string;
    durationMs: number;
    segmentIndex?: number;
    segmentCount?: number;
}

export interface SpeechPlanOptions {
    /** 档位；缺省 anime。 */
    profile?: ProfileName;
    /** 当前神 id（只染色，不选神、不新增神）；缺省/未知按中性。 */
    spiritId?: string | null;
    /** 前序 history（上一份计划可直接传上一份 plan 或 `plan.nextHistory`）。 */
    history?: SpeechHistoryInput;
    /** 预览/纯音频：忽略文本，直接给保守兜底。 */
    preview?: boolean;
    /** 仅幅度微差：不改变行为/顺序/变体/时间结构，缺省 0；同输入同 seed 完全确定。 */
    seed?: number;
}

export interface SpeechSample {
    atMs: number;
    unit: SpeechPlanUnit;
    localMs: number;
    phase: SpeechPhaseName;
    phaseProgress: number;
    offsets: SpeechOffsets;
}

export interface SpeechPlan {
    version: 1;
    cue: {
        id: string;
        text: string;
        durationMs: number;
        segmentIndex?: number;
        segmentCount?: number;
    };
    profile: ProfileName;
    profileLabel: string;
    spiritId: string;
    /** 实际计划时长（通常等于 cue.durationMs；非法/≤0 时取 SPEECH_PLAN_FALLBACK_MS）。 */
    durationMs: number;
    /** cue 原样时长（非法时 0）。 */
    requestedDurationMs: number;
    seed: number;
    /** 恒为 offset：只输出归一化增量，由调用方叠加/限幅。 */
    layer: "offset";
    /** 恒为 false：不拥有/不覆盖表情层。 */
    ownsExpression: false;
    /** 恒为 false：不写 MouthLine。 */
    writesMouthLine: false;
    units: SpeechPlanUnit[];
    kinds: SpeechBehaviorKind[];
    accents: SpeechAccent[];
    fallback: SpeechFallbackInfo | null;
    coverage: { startMs: number; endMs: number; coveredMs: number; gapMs: number; overlapMs: number };
    history: SpeechHistory;
    /** 把本段接进 history 之后的结果；下一段直接传 `history: plan.nextHistory`。 */
    nextHistory: SpeechHistory;
}

// ────────────────────────────────────────────────────────────────────────────
// 常量：通道 / 档位 / 神染色 / 行为与变体
// ────────────────────────────────────────────────────────────────────────────

export const SPEECH_PLAN_VERSION = 1 as const;
export const SPEECH_PLAN_FALLBACK_MS = 480;
export const SPEECH_MAX_OFFSET = 0.65;

/** 允许输出的全部通道（已实装 DOF；不含 MouthLine，不含未实装的肩/手/脸红等）。 */
export const SPEECH_CHANNELS = [
    "HeadLine.x",
    "HeadLine.y",
    "BodyLine.x",
    "BodyLine.y",
    "CaptureLine.x",
    "CaptureLine.y",
    "CaptureLine.depth",
    "CaptureLine.tilt",
    "EyeLine.x",
    "EyeLine.y",
    "LeftEyeLine.y",
    "RightEyeLine.y",
    "BrowLine.L",
    "BrowLine.R",
    "MouthCornerLine.corner",
    "BreathLine.y",
] as const;

export type SpeechChannel = (typeof SPEECH_CHANNELS)[number];

/** 表情类通道：只作为 offset 点缀（眼睑、眉、嘴角），不写嘴型、不涉及表情层所有权。 */
export const SPEECH_EXPRESSION_CHANNELS = [
    "LeftEyeLine.y",
    "RightEyeLine.y",
    "BrowLine.L",
    "BrowLine.R",
    "MouthCornerLine.corner",
] as const;

export const SPEECH_KINDS = [
    "attention",
    "talk",
    "question",
    "exclaim",
    "emphasis",
    "laugh",
    "pause",
    "breath",
    "settle",
] as const;

export interface SpeechProfileSpec {
    label: string;
    /** 全通道基础幅度倍率（三档：realistic < anime < streamer）。 */
    gain: number;
    groupGain: Record<SpeechChannelGroup, number>;
    /** 进入/退出占单元时长比例的档位倍率：realistic 更长更缓，anime 利落，streamer 起得快、hold 更长。 */
    enterScale: number;
    exitScale: number;
    /** 段首起势 / 段尾收束的目标时长（预算不足时按 minMs 收缩）。 */
    attentionMs: number;
    settleMs: number;
    /** 各行为单元最短时长（ms）；预算不足时按 DROP 顺序丢弃内容单元，保行为语义。 */
    minMs: Record<SpeechBehaviorKind, number>;
    /** 长句无标点时，每单元目标字数 / 目标语音时长（ms）；更小 = 单元更碎。 */
    charsPerUnit: number;
    maxUnitMs: number;
    /** 幅度微差上限（±比例）；seed 只作用在这里。 */
    micro: number;
    /** 表情点缀的档位倍率（realistic 收敛、streamer 更表演）。 */
    accentGain: number;
}

export const SPEECH_PROFILES: Readonly<Record<ProfileName, SpeechProfileSpec>> = {
    realistic: {
        label: "拟真",
        gain: 0.6,
        groupGain: { posture: 0.95, capture: 0.75, expression: 0.55, breath: 0.8 },
        enterScale: 1.22,
        exitScale: 1.2,
        attentionMs: 320,
        settleMs: 420,
        minMs: {
            attention: 160,
            talk: 230,
            question: 300,
            exclaim: 270,
            emphasis: 260,
            laugh: 320,
            pause: 300,
            breath: 190,
            settle: 190,
        },
        charsPerUnit: 14,
        maxUnitMs: 3000,
        micro: 0.035,
        accentGain: 0.65,
    },
    anime: {
        label: "动漫",
        gain: 0.84,
        groupGain: { posture: 1, capture: 0.95, expression: 0.9, breath: 0.9 },
        enterScale: 0.9,
        exitScale: 0.85,
        attentionMs: 240,
        settleMs: 300,
        minMs: {
            attention: 130,
            talk: 180,
            question: 250,
            exclaim: 220,
            emphasis: 210,
            laugh: 270,
            pause: 250,
            breath: 160,
            settle: 160,
        },
        charsPerUnit: 10,
        maxUnitMs: 2400,
        micro: 0.022,
        accentGain: 1,
    },
    streamer: {
        label: "主播",
        gain: 1.08,
        groupGain: { posture: 1.2, capture: 1.15, expression: 1.2, breath: 1 },
        enterScale: 0.8,
        exitScale: 0.85,
        attentionMs: 280,
        settleMs: 360,
        minMs: {
            attention: 150,
            talk: 190,
            question: 270,
            exclaim: 240,
            emphasis: 220,
            laugh: 290,
            pause: 270,
            breath: 170,
            settle: 180,
        },
        charsPerUnit: 8,
        maxUnitMs: 1900,
        micro: 0.03,
        accentGain: 1.2,
    },
};

export interface SpeechSpiritTint {
    /** 全通道幅度染色（0.92..1.08）。 */
    amp: number;
    /** 表情点缀额外染色（0.82..1.14）。 */
    accent: number;
}

/** 13 个既有情绪神的轻微说话染色（不新增神、不选神；只影响幅度/表情点缀）。 */
export const SPEECH_SPIRIT_TINTS: Readonly<Record<string, SpeechSpiritTint>> = {
    joy: { amp: 1.04, accent: 1.12 },
    love: { amp: 0.98, accent: 1.08 },
    pride: { amp: 1.06, accent: 1 },
    anger: { amp: 1.08, accent: 0.88 },
    anxiety: { amp: 0.94, accent: 0.96 },
    fear: { amp: 0.92, accent: 1.04 },
    sadness: { amp: 0.92, accent: 0.9 },
    shame: { amp: 0.94, accent: 0.94 },
    disgust: { amp: 0.98, accent: 0.82 },
    envy: { amp: 0.96, accent: 0.98 },
    surprise: { amp: 1.06, accent: 1.14 },
    confusion: { amp: 0.96, accent: 1.02 },
    calm: { amp: 0.92, accent: 0.86 },
};

const NEUTRAL_SPIRIT_TINT: SpeechSpiritTint = { amp: 1, accent: 1 };

export interface SpeechVariantTune {
    id: string;
    label: string;
    /** 主方向：+1 右 / -1 左（头、身体、捕线、视线统一取号）。 */
    dir?: number;
    /** 变体整体幅度倍率（只影响本单元，不改变行为选择）。 */
    gain?: number;
    tilt?: number;
    lift?: number;
    side?: number;
    gaze?: number;
    brow?: number;
    smile?: number;
    depth?: number;
    back?: number;
}

export interface SpeechBehaviorSpec {
    label: string;
    summary: string;
    accentMood: SpeechAccentMood | null;
    variants: readonly SpeechVariantTune[];
}

/** 9 个说话行为族：每族 3 个可轮换变体（同行为不连续重复时用变体与降级链）。 */
export const SPEECH_BEHAVIORS: Readonly<Record<SpeechBehaviorKind, SpeechBehaviorSpec>> = {
    attention: {
        label: "起势",
        summary: "段首提起注意、目光到场（enter=起势，stay=保持，exit=落回）",
        accentMood: "attend",
        variants: [
            { id: "lift", label: "抬头到场", dir: 1, gain: 1, tilt: 0.8, lift: 1.1, smile: 0.7 },
            { id: "turn", label: "转向听者", dir: -1, gain: 0.95, tilt: 1.25, lift: 0.9, gaze: 1.2 },
            { id: "lean", label: "探身起势", dir: 1, gain: 1.05, tilt: 0.6, depth: 1.4, lift: 1.0 },
        ],
    },
    talk: {
        label: "语流",
        summary: "普通陈述语流：头身轻摆 + 呼吸，不抢动作形/表情层",
        accentMood: null,
        variants: [
            { id: "sway", label: "轻摆", dir: 1, gain: 1, tilt: 1, lift: 1, side: 1, smile: 1 },
            { id: "beat", label: "点头", dir: -1, gain: 0.96, tilt: 0.85, lift: 1.08, side: 0.9 },
            { id: "center", label: "定神", dir: 1, gain: 0.9, tilt: 0.7, lift: 0.9, side: 0.75, gaze: 0.9 },
        ],
    },
    question: {
        label: "问句",
        summary: "探 → 停 → 看：偏头/抬眼 + 不对称眉 + 视线探看后停一停",
        accentMood: "curious",
        variants: [
            { id: "probe", label: "探看", dir: -1, gain: 1, tilt: 1, lift: 1, gaze: 1, brow: 1, smile: 0.8, depth: 1, side: 1 },
            { id: "tilt", label: "偏头确认", dir: 1, gain: 0.96, tilt: 1.25, lift: 0.9, gaze: 1.15, brow: 1.1, smile: 0.9, depth: 0.8, side: 0.9 },
            { id: "lean", label: "凑近询问", dir: 1, gain: 1.04, tilt: 0.65, lift: 1.15, gaze: 0.8, brow: 0.9, smile: 0.8, depth: 1.5, side: 1.1 },
        ],
    },
    exclaim: {
        label: "感叹",
        summary: "上扬/爆发/顿挫：头与捕线上提，眉开眼亮，嘴角上扬，再落回",
        accentMood: "emphasis",
        variants: [
            { id: "lift", label: "上扬", dir: 1, gain: 1, tilt: 1, lift: 1, brow: 1, smile: 1, depth: 1, side: 1 },
            { id: "burst", label: "爆发", dir: -1, gain: 1.08, tilt: 1, lift: 1.1, brow: 1.25, smile: 1.05, depth: 1.2, side: 1.1 },
            { id: "beat", label: "顿挫", dir: 1, gain: 0.95, tilt: 1.15, lift: 0.85, brow: 0.9, smile: 0.9, side: 1.15 },
        ],
    },
    emphasis: {
        label: "重音",
        summary: "重复词/强调词：点头或前推的一拍重音（头略下、捕线上托、眉闪）",
        accentMood: "emphasis",
        variants: [
            { id: "nod", label: "点头", dir: 1, gain: 1, back: 1, brow: 1, smile: 0.9, tilt: 1, side: 1, depth: 1 },
            { id: "push", label: "前推", dir: -1, gain: 1.02, back: 0.85, brow: 1.1, smile: 0.9, tilt: 1, side: 1.2, depth: 1.5 },
            { id: "brow", label: "眉闪", dir: 1, gain: 0.95, back: 0.7, brow: 1.35, smile: 1.05, tilt: 0.85, side: 0.9, depth: 0.9 },
        ],
    },
    laugh: {
        label: "笑",
        summary: "笑标记：闭眼笑 + 嘴角 + 头身小回应 + 笑气，只作 offset 点缀",
        accentMood: "laugh",
        variants: [
            { id: "bounce", label: "笑出声", dir: 1, gain: 1, lift: 1, tilt: 1, side: 1, smile: 1, brow: 1 },
            { id: "shake", label: "笑摇", dir: -1, gain: 1.08, lift: 0.9, tilt: 1.4, side: 1.35, smile: 1.02, brow: 1.1 },
            { id: "soft", label: "抿嘴笑", dir: 1, gain: 0.82, lift: 0.75, tilt: 0.8, side: 0.8, smile: 0.85, brow: 0.8 },
        ],
    },
    pause: {
        label: "停顿",
        summary: "省略/长停顿：想 → 停 → 看（偏头抬眼、垂眸或停住等一拍）",
        accentMood: "think",
        variants: [
            { id: "look-up", label: "抬眼思索", dir: -1, gain: 1, tilt: 0.9, lift: 1.05, gaze: 1, brow: 1, smile: 0.8, depth: 0.9 },
            { id: "hold", label: "停住等待", dir: 1, gain: 0.92, tilt: 1.15, lift: 0.9, gaze: 1.15, brow: 1.05, smile: 0.7, depth: 0.8 },
            { id: "think-down", label: "垂眸沉吟", dir: 1, gain: 0.9, tilt: 0.8, lift: -0.55, gaze: 1, brow: 0.8, smile: 0.6, depth: 0.7 },
        ],
    },
    breath: {
        label: "换气",
        summary: "逗号分句：换气/回正/轻收，给下一句一个干净起点",
        accentMood: null,
        variants: [
            { id: "inhale", label: "轻吸", dir: 1, gain: 1, tilt: 1, lift: 1, side: 1, smile: 1, back: 1 },
            { id: "reset", label: "回正", dir: -1, gain: 0.9, tilt: 1.15, lift: 0.9, side: 0.85, smile: 0.9, back: 0.9 },
            { id: "soft", label: "轻收", dir: 1, gain: 0.8, tilt: 0.8, lift: 0.85, side: 0.8, smile: 0.85, back: 0.8 },
        ],
    },
    settle: {
        label: "收束",
        summary: "段尾：松气/回正/软笑，眼睑轻合后落回（exit 占比较长，自然收住）",
        accentMood: "soft",
        variants: [
            { id: "release", label: "松气", dir: 1, gain: 1, tilt: 1, lift: 1, smile: 1, brow: 1, back: 1, depth: 1, side: 1 },
            { id: "recenter", label: "回正", dir: -1, gain: 0.95, tilt: 1.2, lift: 0.85, smile: 0.9, brow: 0.95, back: 0.9, depth: 0.9, side: 0.85 },
            { id: "soft-smile", label: "软笑", dir: 1, gain: 0.92, tilt: 0.85, lift: 0.8, smile: 1.35, brow: 1.05, back: 0.85, depth: 0.9, side: 0.9 },
        ],
    },
};

/** 各行为的三态基准比例（enter/exit 占单元时长；stay = 1 - enter - exit）；再乘档位 enterScale/exitScale。 */
const SPEECH_BEHAVIOR_PHASES: Readonly<Record<SpeechBehaviorKind, { enter: number; exit: number }>> = {
    attention: { enter: 0.32, exit: 0.34 },
    talk: { enter: 0.2, exit: 0.26 },
    question: { enter: 0.2, exit: 0.24 },
    exclaim: { enter: 0.14, exit: 0.3 },
    emphasis: { enter: 0.12, exit: 0.26 },
    laugh: { enter: 0.18, exit: 0.3 },
    pause: { enter: 0.22, exit: 0.3 },
    breath: { enter: 0.28, exit: 0.3 },
    settle: { enter: 0.18, exit: 0.5 },
};

/** 表情点缀通道（全部是“只叠加 offset”的表情/眼睑/眉/嘴角通道，不含嘴型）。 */
const ACCENT_CHANNELS: Readonly<Record<SpeechAccentMood, readonly SpeechChannel[]>> = {
    attend: ["BrowLine.L", "BrowLine.R", "MouthCornerLine.corner"],
    curious: ["BrowLine.L", "BrowLine.R", "LeftEyeLine.y", "RightEyeLine.y", "MouthCornerLine.corner"],
    emphasis: ["BrowLine.L", "BrowLine.R", "LeftEyeLine.y", "RightEyeLine.y", "MouthCornerLine.corner"],
    laugh: ["LeftEyeLine.y", "RightEyeLine.y", "BrowLine.L", "BrowLine.R", "MouthCornerLine.corner"],
    think: ["BrowLine.L", "BrowLine.R", "LeftEyeLine.y", "RightEyeLine.y", "MouthCornerLine.corner"],
    soft: ["LeftEyeLine.y", "RightEyeLine.y", "BrowLine.L", "BrowLine.R", "MouthCornerLine.corner"],
};

export interface SpeechTextRule {
    id: string;
    /** 触发条件（人话，供文档/调试/测试对照）。 */
    trigger: string;
    /** 文本行为；null 表示结构性/兜底/降级规则。 */
    behavior: SpeechBehaviorKind | null;
    effect: string;
}

/**
 * 文本判定规则表（实现见下方 detect* / classifyClause / terminalKind）。
 * 实际优先级：laugh 最先；句尾标点里 问/叹（含？！混用）> 省略/破折号 > 逗号；
 * 逗号分句带问句语气/强调词时让位 question/emphasis；无终止标点时看问句语气、重复/强调词，最后才是 talk。
 * 注意：起势/收束是结构单元，和文本内容单元并存。
 */
export const SPEECH_TEXT_RULES: readonly SpeechTextRule[] = [
    { id: "laugh.marker", trigger: "哈哈/嘿嘿/嘻嘻/笑死/（笑）/haha/lol 等笑标记（排除“笑话/微笑/可笑”等词）", behavior: "laugh", effect: "闭眼笑+嘴角+头身小回应+笑气；只做 offset 表情点缀，优先于其它标点" },
    { id: "pause.ellipsis", trigger: "省略号 ……/…/... 或破折号 ——（长停顿；无问/叹号时）", behavior: "pause", effect: "想→停→看：抬眼/垂眸/停住等一拍；若同时有问号/感叹号则按问/叹" },
    { id: "exclaim.mark", trigger: "感叹号 ！/!（含 ？！、！？ 混用）", behavior: "exclaim", effect: "上扬/爆发/顿挫；与问号混用时按感叹（惊问）" },
    { id: "question.mark", trigger: "问号 ？/?", behavior: "question", effect: "探→停→看：偏头/抬眼+不对称眉+视线探看" },
    { id: "question.tone", trigger: "无问号时：句末 吗/呢/嘛，或以 为什么/怎么/是否/能不能/有没有… 开头", behavior: "question", effect: "同问句变体；无标点语气词也能判定" },
    { id: "emphasis.repeat", trigger: "重复词：真的真的/非常非常/好好好/no no（单字需≥3 连）", behavior: "emphasis", effect: "重音一拍；纯叠词（妈妈/常常/看看/谢谢）不触发" },
    { id: "emphasis.words", trigger: "强调词：真的/非常/特别/超级/一定/必须/记住/注意/简直…", behavior: "emphasis", effect: "重音一拍（点头/前推/眉闪变体）" },
    { id: "breath.comma", trigger: "逗号/顿号/分号/冒号分句", behavior: "breath", effect: "换气/回正/轻收；带问句语气或强调词时让位问/重音" },
    { id: "structure.start", trigger: "每个 TTS 段首", behavior: "attention", effect: "段首起势（attention）；非首段为接续起势（更轻）；若 history 末端也是 attention 则改换气接续，避免同行为连续" },
    { id: "structure.end", trigger: "每个 TTS 段尾", behavior: "settle", effect: "段尾收束（settle）；非末段为交接收束（更轻）；覆盖音频尾部" },
    { id: "granularity.longClause", trigger: "长句无标点：按档位字数/语音时长拆成多个内容单元", behavior: "talk", effect: "首段 attention、尾段 settle 之外，长句串多个内容单元；各段按文本局部标记/合并规则选行为" },
    { id: "conflict.noRepeat", trigger: "相邻内容单元同行为（含 history 末行为 attention）", behavior: null, effect: "按降级链换行为（问→重音→感叹→换气；叹→重音→问→换气；重音→换气→语流；笑→感叹→重音…），并记录 resolvedFrom" },
    { id: "fallback.conservative", trigger: "空文本/纯标点/预览/时长过短/无有效 mouth timeline", behavior: "talk", effect: "单个保守兜底单元（微幅、无表情点缀、无嘴型），仍覆盖整段时长" },
];

// ────────────────────────────────────────────────────────────────────────────
// 文本判定（纯函数；文本主选、稳定可测）
// ────────────────────────────────────────────────────────────────────────────

// 与 mouth-timeline 相同：动作标记不参与文本判定/口型。
const ACTION_TOKEN_RE = /<<act:[a-z][a-z0-9_]{1,23}>>/g;

// 先剔除“别笑/不要笑/笑话/微笑…”等非笑声用法，再认笑标记；这样“你笑起来真好看”“他笑了”能识别，
// 而“别笑了”“这是一个笑话”“别微笑了”不会误触发。
const LAUGH_FALSE_RE = /别笑|不要笑|不许笑|不准笑|忍住笑|忍着笑|笑话|可笑|冷笑话|笑容|微笑|苦笑|嘲笑|讥笑|取笑|笑柄/gu;
const LAUGH_RE = /哈{2,}|嘿{2,}|嘻{2,}|呵{2,}|噗嗤|噗哧|hah(?:a|e)+|heh(?:e)+|hihi|lol|233+|笑死|笑出声|笑起来|笑了|笑得|笑意|笑颜|笑脸|笑呵呵|笑哈哈|笑盈盈|笑吟吟|笑场|大笑|偷笑|傻笑|笑眯眯|笑嘻嘻|笑着说|笑道|笑一个|笑一笑|发笑|逗笑|搞笑|捧腹|(?:[（(\[【*])\s*(?:大|偷|傻|微)?笑(?:了|着|道|声)?\s*(?:[）)\]】*])/iu;

const EMPHASIS_WORD_RE = /真的|非常|特别|超级|极其|绝对|一定|必须|千万|重点|记住|注意|简直|最喜欢|最讨厌|最重要|最棒|太好了|太棒了|真棒|好棒|好厉害|好开心|太开心了|太喜欢了|超喜欢|超好看|保证|发誓/u;
const REPEAT_CJK_LONG_RE = /([\u4e00-\u9fff]{2,4})\1+/u;
const REPEAT_CJK_CHAR_RE = /([\u4e00-\u9fff])\1{2,}/u;
const REPEAT_LATIN_RE = /\b([a-zA-Z]{2,})\b(?:[\s,，]+)\1\b/i;

const CLOSER_RE = /["'”’」』）)】\]》〉]/;
const TAIL_PUNCT_RE = /[。．.!！?？…,，、;；:：—–~～\-]/;

/** 笑标记检测：先剔除“笑话/微笑/可笑”等非笑词语，再看笑标记或整句“笑”。 */
function detectLaugh(text: string): boolean {
    const stripped = text.replace(LAUGH_FALSE_RE, " ");
    if (LAUGH_RE.test(stripped)) return true;
    return /^\s*笑[!！。.~～…\s]*$/u.test(text);
}

/** 重复词 / 强调词。纯叠词（妈妈、常常、看看、谢谢）不触发：双字重复需成词重复≥2 次，单字重复需≥3 连。 */
function detectEmphasis(text: string): boolean {
    return (
        REPEAT_CJK_LONG_RE.test(text) ||
        REPEAT_CJK_CHAR_RE.test(text) ||
        REPEAT_LATIN_RE.test(text) ||
        EMPHASIS_WORD_RE.test(text)
    );
}

/** 取句尾的标点串（先剥掉收尾引号/括号，只回看标点；不把句中标点当终止符）。 */
function clauseTail(text: string): string {
    let t = text.trim();
    while (t.length > 0 && CLOSER_RE.test(t[t.length - 1])) t = t.slice(0, -1).trimEnd();
    let i = t.length;
    while (i > 0 && TAIL_PUNCT_RE.test(t[i - 1])) i -= 1;
    return t.slice(i);
}

/**
 * 句尾标点终止符（优先级：惊问混用 > 问 > 叹 > 省略 > 逗号分句）。
 * `。`/`.` 只是陈述句末，不单独成行为（由段尾 settle 收束）。
 */
function terminalKind(text: string): SpeechBehaviorKind | null {
    const tail = clauseTail(text);
    if (!tail) return null;
    const hasQ = /[？?]/.test(tail);
    const hasE = /[！!]/.test(tail);
    const hasEllipsis = /…|\.{3,}|。{2,}/.test(tail);
    const hasDash = /[—–]/.test(tail);
    const hasComma = /[，,、；;：:]/.test(tail);
    if (hasQ && hasE) return "exclaim";
    if (hasQ) return "question";
    if (hasE) return "exclaim";
    // 省略号与破折号都是“长停顿”→ pause（想/停/看）；逗号/顿号/分号/冒号才是 breath。
    if (hasEllipsis || hasDash) return "pause";
    if (hasComma) return "breath";
    return null;
}

/** 无问号时的语气/疑问词判定（句末 吗/呢/嘛；或以疑问词开头）。 */
function questionTone(text: string): boolean {
    const t = text
        .trim()
        .replace(/[”’」』）)】\]》〉"'~～。.…，,、；;：:—–\s]+$/u, "");
    if (!t) return false;
    if (/(?:吗|呢|嘛)[啊呀呢吧]?$/u.test(t)) return true;
    return /^(?:为什么|为何|怎么|怎样|难道|是否|能不能|可不可以|要不要|好不好|是不是|对不对|有没有|谁会|谁知道|哪里|哪儿|什么(?:时候|东西|事|意思|情况))/u.test(t);
}

/** 整句（或分句）文本 → 主行为。laugh 最先；有问/叹/省略时直接定；逗号分句再看问句语气/强调词；普通句末→talk。 */
function classifyClause(text: string): SpeechBehaviorKind {
    if (detectLaugh(text)) return "laugh";
    const term = terminalKind(text);
    if (term === "exclaim" || term === "question" || term === "pause") return term;
    if (term === "breath") {
        if (questionTone(text)) return "question";
        if (detectEmphasis(text)) return "emphasis";
        return "breath";
    }
    if (questionTone(text)) return "question";
    if (detectEmphasis(text)) return "emphasis";
    return "talk";
}

// ────────────────────────────────────────────────────────────────────────────
// 轨迹配方（各行为 × 变体 × 档位；值=相对峰值，实际幅度在 buildPath 统一乘）
// 每条 stay 均从 u=0 到 u=1；enter/exit 缺省按 stay 首尾自动补平滑过渡。
// ────────────────────────────────────────────────────────────────────────────

type StayPoint = readonly [number, number];

interface TrackSpec {
    channel: SpeechChannel;
    /** 基础峰值（已按现有说话/动作曲线量级校准的归一化 offset；之后乘档位/神/seed/变体）。 */
    peak: number;
    /** stay 段内的 [u∈0..1, 相对 peak 倍率]；必须覆盖 u=0 与 u=1。 */
    stay: readonly StayPoint[];
    /** enter 段内关键点 [u∈0..1, 相对 peak]；缺省自动 ease-in。 */
    enter?: readonly StayPoint[];
    /** exit 段内关键点 [u∈0..1, 相对 peak]；缺省自动回落。 */
    exit?: readonly StayPoint[];
}

function tr(
    channel: SpeechChannel,
    peak: number,
    stay: readonly StayPoint[],
    extra?: { enter?: readonly StayPoint[]; exit?: readonly StayPoint[] },
): TrackSpec {
    return {
        channel,
        peak,
        stay,
        ...(extra?.enter ? { enter: extra.enter } : {}),
        ...(extra?.exit ? { exit: extra.exit } : {}),
    };
}

interface ResolvedTune {
    dir: number;
    gain: number;
    tilt: number;
    lift: number;
    side: number;
    gaze: number;
    brow: number;
    smile: number;
    depth: number;
    back: number;
}

function resolveTune(tune: SpeechVariantTune): ResolvedTune {
    return {
        dir: tune.dir ?? 1,
        gain: tune.gain ?? 1,
        tilt: tune.tilt ?? 1,
        lift: tune.lift ?? 1,
        side: tune.side ?? 1,
        gaze: tune.gaze ?? 1,
        brow: tune.brow ?? 1,
        smile: tune.smile ?? 1,
        depth: tune.depth ?? 1,
        back: tune.back ?? 1,
    };
}

/**
 * 行为轨迹配方。峰值量级参考现有 speaking 曲线与动作形校准（realistic 更小、streamer 更大由档位 gain 再乘）：
 *  - 头/身：≈0.03–0.15（× 档位 posture 组）；
 *  - 捕线：≈0.03–0.20（× capture 组，streamer 更明显）；
 *  - 眼睑/眉/嘴角：≈0.02–0.34（× expression 组；笑时嘴角 0.34、眼睑 -0.26 为闭眼笑）；
 *  - 呼吸：≈0.04–0.13。
 */
function buildTracks(kind: SpeechBehaviorKind, tune: ResolvedTune): TrackSpec[] {
    const d = tune.dir;
    const tilt = tune.tilt;
    const lift = tune.lift;
    const side = tune.side;
    const gaze = tune.gaze;
    const brow = tune.brow;
    const smile = tune.smile;
    const depth = tune.depth;
    const back = tune.back;

    switch (kind) {
        case "attention":
            return [
                tr("HeadLine.x", 0.06 * d * tilt, [[0, 0.6], [0.5, 0.9], [1, 0.7]], { exit: [[0.55, 0.4]] }),
                tr("HeadLine.y", 0.1 * lift, [[0, 0.9], [0.35, 1], [1, 0.86]], { exit: [[0.5, 0.3]] }),
                tr("BodyLine.x", 0.035 * d * side, [[0, 0.5], [0.5, 0.9], [1, 0.7]]),
                tr("BodyLine.y", 0.03 * lift, [[0, 0.8], [0.5, 1], [1, 0.85]]),
                tr("CaptureLine.x", 0.05 * d * side, [[0, 0.4], [0.5, 0.8], [1, 0.6]]),
                tr("CaptureLine.y", 0.11 * lift, [[0, 0.25], [0.4, 1], [1, 0.8]], { exit: [[0.5, 0.35]] }),
                tr("CaptureLine.depth", 0.05 * depth, [[0, 0.3], [0.45, 1], [1, 0.75]]),
                tr("CaptureLine.tilt", 0.035 * d * tilt, [[0, 0.5], [0.5, 0.9], [1, 0.7]]),
                tr("EyeLine.x", 0.07 * d * gaze, [[0, 0.6], [0.45, 1], [1, 0.8]]),
                tr("EyeLine.y", 0.03 * lift * gaze, [[0, 0.7], [0.5, 1], [1, 0.85]]),
                tr("LeftEyeLine.y", 0.06 * brow, [[0, 0.8], [0.45, 1], [0.85, 0.9]]),
                tr("RightEyeLine.y", 0.06 * brow, [[0, 0.8], [0.45, 1], [0.85, 0.9]]),
                tr("BrowLine.L", 0.06 * brow, [[0, 0.8], [0.4, 1], [1, 0.85]]),
                tr("BrowLine.R", 0.06 * brow, [[0, 0.8], [0.4, 1], [1, 0.85]]),
                tr("MouthCornerLine.corner", 0.06 * smile, [[0, 0.8], [0.45, 1], [1, 0.88]]),
                tr("BreathLine.y", 0.06 * lift, [[0, 0.4], [0.45, 1], [1, 0.8]]),
            ];

        case "talk":
            return [
                tr("HeadLine.x", 0.055 * d * tilt, [[0, 0.2], [0.3, 0.95], [0.62, 0.35], [1, 0.75]]),
                tr("HeadLine.y", 0.055 * lift, [[0, 0.7], [0.28, 1], [0.55, 0.62], [0.82, 0.95], [1, 0.75]]),
                tr("BodyLine.x", 0.03 * d * side, [[0, 0.3], [0.35, 0.9], [0.7, 0.3], [1, 0.7]]),
                tr("BodyLine.y", 0.02 * lift, [[0, 0.7], [0.5, 1], [1, 0.8]]),
                tr("CaptureLine.x", 0.055 * d * side, [[0, 0.3], [0.35, 0.9], [0.7, 0.3], [1, 0.7]]),
                tr("CaptureLine.y", 0.1 * lift, [[0, 0.6], [0.3, 1], [0.58, 0.55], [0.84, 0.92], [1, 0.7]]),
                tr("CaptureLine.tilt", 0.03 * d * tilt, [[0, 0.4], [0.5, 0.9], [1, 0.6]]),
                tr("EyeLine.x", 0.05 * d * gaze, [[0, 0.4], [0.4, 1], [0.75, 0.5], [1, 0.8]]),
                tr("EyeLine.y", 0.025 * lift * gaze, [[0, 0.7], [0.5, 1], [1, 0.8]]),
                tr("LeftEyeLine.y", -0.05 * back, [[0, 0.8], [0.35, 1], [0.68, 0.65], [1, 0.9]]),
                tr("RightEyeLine.y", -0.05 * back, [[0, 0.8], [0.35, 1], [0.68, 0.65], [1, 0.9]]),
                tr("BrowLine.L", 0.045 * brow, [[0, 0.7], [0.35, 1], [0.7, 0.7], [1, 0.85]]),
                tr("BrowLine.R", 0.045 * brow, [[0, 0.7], [0.35, 1], [0.7, 0.7], [1, 0.85]]),
                tr("MouthCornerLine.corner", 0.07 * smile, [[0, 0.8], [0.4, 1], [0.75, 0.85], [1, 0.9]]),
                tr("BreathLine.y", 0.06 * lift, [[0, 0.5], [0.4, 1], [0.72, 0.5], [1, 0.8]]),
            ];

        case "question":
            return [
                tr("HeadLine.x", 0.11 * d * tilt, [[0, 0.75], [0.35, 1], [0.62, 0.78], [1, 0.9]], { exit: [[0.5, 0.4]] }),
                tr("HeadLine.y", 0.08 * lift, [[0, 0.85], [0.3, 1], [0.65, 0.72], [1, 0.85]]),
                tr("BodyLine.x", 0.045 * d * side, [[0, 0.5], [0.4, 0.9], [1, 0.7]]),
                tr("BodyLine.y", 0.025 * lift, [[0, 0.7], [0.5, 1], [1, 0.8]]),
                tr("CaptureLine.x", 0.075 * d * side, [[0, 0.55], [0.38, 1], [0.65, 0.7], [1, 0.85]]),
                tr("CaptureLine.y", 0.13 * lift, [[0, 0.7], [0.25, 1], [0.56, 0.68], [0.8, 0.95], [1, 0.82]]),
                tr("CaptureLine.depth", 0.06 * depth, [[0, 0.5], [0.4, 1], [0.7, 0.5], [1, 0.8]]),
                tr("CaptureLine.tilt", 0.055 * d * tilt, [[0, 0.6], [0.45, 1], [1, 0.8]]),
                tr("EyeLine.x", 0.09 * d * gaze, [[0, 0.7], [0.35, 1], [0.62, 0.45], [1, 0.9]]),
                tr("EyeLine.y", 0.05 * lift * gaze, [[0, 0.8], [0.3, 1], [0.6, 0.55], [1, 0.9]]),
                tr("LeftEyeLine.y", 0.09 * brow, [[0, 0.8], [0.4, 1], [0.7, 0.75], [1, 0.9]]),
                tr("RightEyeLine.y", 0.08 * brow, [[0, 0.8], [0.4, 1], [0.7, 0.75], [1, 0.9]]),
                tr("BrowLine.L", 0.11 * brow * (d >= 0 ? 1 : 0.55), [[0, 0.8], [0.32, 1], [0.66, 0.78], [1, 0.88]]),
                tr("BrowLine.R", 0.11 * brow * (d >= 0 ? 0.55 : 1), [[0, 0.8], [0.32, 1], [0.66, 0.78], [1, 0.88]]),
                tr("MouthCornerLine.corner", 0.055 * smile, [[0, 0.8], [0.35, 1], [0.65, 0.6], [1, 0.85]]),
                tr("BreathLine.y", 0.05 * lift, [[0, 0.6], [0.4, 1], [0.7, 0.5], [1, 0.8]]),
            ];

        case "exclaim":
            return [
                tr("HeadLine.y", 0.15 * lift, [[0, 0.95], [0.3, 1], [0.58, 0.78], [0.8, 0.98], [1, 0.85]], {
                    enter: [[0.55, 1.05]],
                    exit: [[0.45, 0.45], [0.75, 0.15]],
                }),
                tr("HeadLine.x", 0.06 * d * tilt, [[0, 0.7], [0.4, 1], [1, 0.8]]),
                tr("BodyLine.x", 0.04 * d * side, [[0, 0.5], [0.35, 0.9], [0.7, 0.6], [1, 0.8]]),
                tr("BodyLine.y", 0.035 * lift, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                tr("CaptureLine.x", 0.07 * d * side, [[0, 0.5], [0.35, 1], [1, 0.8]]),
                tr("CaptureLine.y", 0.2 * lift, [[0, 0.95], [0.28, 1], [0.55, 0.7], [0.78, 0.98], [1, 0.88]], {
                    enter: [[0.5, 1.05]],
                    exit: [[0.5, 0.4]],
                }),
                tr("CaptureLine.depth", 0.05 * depth, [[0, 0.6], [0.4, 1], [1, 0.75]]),
                tr("CaptureLine.tilt", 0.05 * d * tilt, [[0, 0.6], [0.45, 1], [1, 0.8]]),
                tr("EyeLine.x", 0.05 * d * gaze, [[0, 0.6], [0.4, 0.9], [1, 0.7]]),
                tr("EyeLine.y", 0.07 * lift * gaze, [[0, 0.9], [0.35, 1], [0.65, 0.7], [1, 0.9]]),
                tr("LeftEyeLine.y", 0.12 * brow, [[0, 0.9], [0.3, 1], [0.62, 0.55], [0.85, 0.9], [1, 0.8]]),
                tr("RightEyeLine.y", 0.12 * brow, [[0, 0.9], [0.3, 1], [0.62, 0.55], [0.85, 0.9], [1, 0.8]]),
                tr("BrowLine.L", 0.13 * brow, [[0, 0.95], [0.35, 1], [0.65, 0.72], [0.85, 0.95], [1, 0.88]], { enter: [[0.6, 1.05]] }),
                tr("BrowLine.R", 0.13 * brow, [[0, 0.95], [0.35, 1], [0.65, 0.72], [0.85, 0.95], [1, 0.88]], { enter: [[0.6, 1.05]] }),
                tr("MouthCornerLine.corner", 0.16 * smile, [[0, 0.9], [0.35, 1.05], [0.65, 0.7], [0.85, 0.95], [1, 0.9]], { enter: [[0.55, 1.02]] }),
                tr("BreathLine.y", 0.11 * lift, [[0, 0.9], [0.35, 1], [0.65, 0.55], [1, 0.88]], { enter: [[0.55, 1.05]] }),
            ];

        case "emphasis":
            return [
                tr("HeadLine.y", -0.11 * back, [[0, 0.9], [0.24, 1], [0.54, 0.52], [0.8, 0.9], [1, 0.7]], {
                    enter: [[0.5, 1.0]],
                    exit: [[0.5, 0.3]],
                }),
                tr("HeadLine.x", 0.045 * d * tilt, [[0, 0.6], [0.4, 1], [1, 0.75]]),
                tr("BodyLine.x", 0.035 * d * side, [[0, 0.5], [0.35, 1], [1, 0.7]]),
                tr("BodyLine.y", -0.03 * back, [[0, 0.7], [0.3, 1], [0.6, 0.5], [1, 0.8]]),
                tr("CaptureLine.x", 0.06 * d * side, [[0, 0.5], [0.35, 1], [1, 0.75]]),
                tr("CaptureLine.y", 0.13 * back, [[0, 0.9], [0.22, 1], [0.5, 0.55], [0.76, 0.95], [1, 0.8]], {
                    enter: [[0.5, 1.02]],
                    exit: [[0.5, 0.35]],
                }),
                tr("CaptureLine.depth", 0.05 * depth, [[0, 0.6], [0.4, 1], [1, 0.8]]),
                tr("CaptureLine.tilt", 0.035 * d * tilt, [[0, 0.6], [0.45, 1], [1, 0.8]]),
                tr("EyeLine.x", 0.04 * d * gaze, [[0, 0.6], [0.4, 0.9], [1, 0.7]]),
                tr("EyeLine.y", -0.04 * back * gaze, [[0, 0.8], [0.3, 1], [0.6, 0.4], [1, 0.8]]),
                tr("LeftEyeLine.y", -0.06 * back, [[0, 0.8], [0.28, 1], [0.6, 0.55], [1, 0.85]]),
                tr("RightEyeLine.y", -0.06 * back, [[0, 0.8], [0.28, 1], [0.6, 0.55], [1, 0.85]]),
                tr("BrowLine.L", 0.1 * brow, [[0, 0.8], [0.22, 1], [0.55, 0.65], [0.8, 0.95], [1, 0.8]], { enter: [[0.55, 1.0]] }),
                tr("BrowLine.R", 0.1 * brow, [[0, 0.8], [0.22, 1], [0.55, 0.65], [0.8, 0.95], [1, 0.8]], { enter: [[0.55, 1.0]] }),
                tr("MouthCornerLine.corner", 0.07 * smile, [[0, 0.7], [0.3, 1], [0.6, 0.65], [1, 0.85]]),
                tr("BreathLine.y", 0.07 * back, [[0, 0.7], [0.28, 1], [0.58, 0.5], [1, 0.82]]),
            ];

        case "laugh":
            return [
                tr("HeadLine.y", 0.1 * lift, [[0, 0.85], [0.2, 1], [0.4, 0.62], [0.6, 1], [0.8, 0.7], [1, 0.88]]),
                tr("HeadLine.x", 0.05 * d * tilt, [[0, 0.5], [0.25, 0.9], [0.5, 0.35], [0.75, 0.85], [1, 0.6]]),
                tr("BodyLine.x", 0.035 * d * side, [[0, 0.4], [0.3, 0.9], [0.6, 0.4], [1, 0.7]]),
                tr("BodyLine.y", 0.035 * lift, [[0, 0.8], [0.25, 1], [0.5, 0.7], [0.75, 1], [1, 0.85]]),
                tr("CaptureLine.x", 0.06 * d * side, [[0, 0.5], [0.28, 0.9], [0.55, 0.4], [0.8, 0.85], [1, 0.65]]),
                tr("CaptureLine.y", 0.15 * lift, [[0, 0.8], [0.22, 1], [0.45, 0.62], [0.68, 1], [0.85, 0.8], [1, 0.88]]),
                tr("CaptureLine.depth", 0.04 * depth, [[0, 0.6], [0.4, 1], [1, 0.8]]),
                tr("CaptureLine.tilt", 0.04 * d * tilt, [[0, 0.5], [0.35, 0.9], [1, 0.7]]),
                tr("EyeLine.x", 0.04 * d * gaze, [[0, 0.6], [0.4, 1], [1, 0.7]]),
                tr("EyeLine.y", 0.02 * gaze, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                // 闭眼笑：眼睑向下（负值）配合嘴角上扬；只在 offset 里加，不覆盖表情层。
                tr("LeftEyeLine.y", -0.26 * smile, [[0, 0.95], [0.25, 1], [0.5, 0.86], [0.75, 1], [1, 0.9]], {
                    enter: [[0.75, 1.05]],
                    exit: [[0.55, 0.4]],
                }),
                tr("RightEyeLine.y", -0.26 * smile, [[0, 0.95], [0.25, 1], [0.5, 0.86], [0.75, 1], [1, 0.9]], {
                    enter: [[0.75, 1.05]],
                    exit: [[0.55, 0.4]],
                }),
                tr("BrowLine.L", 0.09 * brow, [[0, 0.8], [0.25, 1], [0.5, 0.72], [0.75, 0.98], [1, 0.85]]),
                tr("BrowLine.R", 0.09 * brow, [[0, 0.8], [0.25, 1], [0.5, 0.72], [0.75, 0.98], [1, 0.85]]),
                tr("MouthCornerLine.corner", 0.34 * smile, [[0, 0.92], [0.22, 1.02], [0.45, 0.86], [0.68, 1.02], [0.86, 0.92], [1, 0.94]], {
                    enter: [[0.6, 1.0]],
                    exit: [[0.5, 0.45]],
                }),
                tr("BreathLine.y", 0.13 * lift, [[0, 0.8], [0.22, 1], [0.42, 0.5], [0.65, 1], [0.85, 0.55], [1, 0.85]]),
            ];

        case "pause":
            return [
                tr("HeadLine.x", 0.07 * d * tilt, [[0, 0.7], [0.25, 1], [0.7, 0.95], [1, 0.85]]),
                tr("HeadLine.y", 0.055 * lift, [[0, 0.8], [0.3, 1], [0.7, 0.9], [1, 0.85]]),
                tr("BodyLine.x", 0.025 * d * side, [[0, 0.5], [0.35, 0.9], [1, 0.75]]),
                tr("BodyLine.y", 0.015 * lift, [[0, 0.7], [0.4, 1], [1, 0.8]]),
                tr("CaptureLine.x", 0.05 * d * side, [[0, 0.5], [0.35, 0.9], [1, 0.75]]),
                tr("CaptureLine.y", 0.085 * lift, [[0, 0.7], [0.28, 1], [0.68, 0.82], [1, 0.86]]),
                tr("CaptureLine.depth", 0.035 * depth, [[0, 0.6], [0.4, 1], [1, 0.8]]),
                tr("CaptureLine.tilt", 0.035 * d * tilt, [[0, 0.6], [0.4, 0.95], [1, 0.8]]),
                tr("EyeLine.x", 0.11 * d * gaze, [[0, 0.9], [0.3, 1], [0.65, 0.7], [1, 0.85]], { enter: [[0.7, 1.0]] }),
                tr("EyeLine.y", 0.1 * lift * gaze, [[0, 0.85], [0.3, 1], [0.7, 0.8], [1, 0.9]], { enter: [[0.7, 1.0]] }),
                tr("LeftEyeLine.y", -0.05 * back, [[0, 0.8], [0.4, 1], [1, 0.85]]),
                tr("RightEyeLine.y", -0.05 * back, [[0, 0.8], [0.4, 1], [1, 0.85]]),
                tr("BrowLine.L", 0.095 * brow * (d >= 0 ? 1 : 0.55), [[0, 0.8], [0.3, 1], [0.7, 0.85], [1, 0.9]]),
                tr("BrowLine.R", 0.095 * brow * (d >= 0 ? 0.55 : 1), [[0, 0.8], [0.3, 1], [0.7, 0.85], [1, 0.9]]),
                tr("MouthCornerLine.corner", 0.02 * smile, [[0, 0.8], [0.5, 1], [1, 0.8]]),
                tr("BreathLine.y", 0.055 * lift, [[0, 0.8], [0.35, 1], [0.72, 0.62], [1, 0.82]], { enter: [[0.65, 0.85]] }),
            ];

        case "breath":
            return [
                tr("HeadLine.y", 0.07 * lift, [[0, 0.85], [0.3, 1], [0.62, 0.7], [1, 0.85]]),
                tr("HeadLine.x", 0.05 * d * tilt, [[0, 0.8], [0.35, 1], [1, 0.8]]),
                tr("BodyLine.x", 0.025 * d * side, [[0, 0.6], [0.4, 1], [1, 0.8]]),
                tr("BodyLine.y", 0.03 * lift, [[0, 0.7], [0.35, 1], [0.7, 0.75], [1, 0.9]]),
                tr("CaptureLine.x", 0.045 * d * side, [[0, 0.6], [0.4, 1], [1, 0.8]]),
                tr("CaptureLine.y", 0.1 * lift, [[0, 0.65], [0.38, 1], [0.7, 0.55], [1, 0.82]]),
                tr("CaptureLine.depth", 0.03 * depth, [[0, 0.6], [0.4, 1], [1, 0.8]]),
                tr("EyeLine.x", 0.04 * d * gaze, [[0, 0.7], [0.4, 1], [1, 0.8]]),
                tr("EyeLine.y", 0.02 * lift * gaze, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                tr("LeftEyeLine.y", -0.06 * back, [[0, 0.8], [0.35, 1], [0.65, 0.6], [1, 0.85]]),
                tr("RightEyeLine.y", -0.06 * back, [[0, 0.8], [0.35, 1], [0.65, 0.6], [1, 0.85]]),
                tr("BrowLine.L", 0.05 * brow, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                tr("BrowLine.R", 0.05 * brow, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                tr("MouthCornerLine.corner", 0.05 * smile, [[0, 0.8], [0.4, 1], [1, 0.85]]),
                tr("BreathLine.y", 0.11 * lift, [[0, 0.95], [0.3, 1], [0.65, 0.45], [1, 0.85]], { enter: [[0.62, 1.0]] }),
            ];

        case "settle":
            return [
                tr("HeadLine.y", -0.05 * back, [[0, 0.9], [0.35, 1], [1, 0.8]], { exit: [[0.55, 0.35]] }),
                tr("HeadLine.x", 0.035 * d * tilt, [[0, 0.7], [0.4, 1], [1, 0.85]]),
                tr("BodyLine.x", 0.02 * d * side, [[0, 0.6], [0.4, 1], [1, 0.8]]),
                tr("BodyLine.y", -0.03 * back, [[0, 0.8], [0.4, 1], [1, 0.85]]),
                tr("CaptureLine.x", 0.035 * d * side, [[0, 0.6], [0.4, 0.95], [1, 0.8]]),
                tr("CaptureLine.y", -0.075 * lift, [[0, 0.8], [0.35, 1], [0.72, 0.7], [1, 0.85]]),
                tr("CaptureLine.depth", -0.03 * depth, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                tr("EyeLine.x", 0.03 * d * gaze, [[0, 0.7], [0.4, 1], [1, 0.8]]),
                tr("EyeLine.y", -0.03 * lift * gaze, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                // 收束时眼睑轻合再落回（软眨眼），不覆盖表情层。
                tr("LeftEyeLine.y", -0.14 * back, [[0, 0.9], [0.35, 1], [0.7, 0.8], [1, 0.85]], {
                    enter: [[0.7, 1.0]],
                    exit: [[0.55, 0.35]],
                }),
                tr("RightEyeLine.y", -0.14 * back, [[0, 0.9], [0.35, 1], [0.7, 0.8], [1, 0.85]], {
                    enter: [[0.7, 1.0]],
                    exit: [[0.55, 0.35]],
                }),
                tr("BrowLine.L", 0.05 * brow, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                tr("BrowLine.R", 0.05 * brow, [[0, 0.8], [0.4, 1], [1, 0.8]]),
                tr("MouthCornerLine.corner", 0.12 * smile, [[0, 0.75], [0.38, 1], [0.72, 0.85], [1, 0.9]]),
                // 呼气下沉（负值）后回正。
                tr("BreathLine.y", -0.07 * lift, [[0, 0.8], [0.35, 1], [0.72, 0.6], [1, 0.85]], { enter: [[0.65, 0.9]] }),
            ];
    }
}

/** 兜底：无文本/预览/纯标点/过短时只用姿态+视线+呼吸的保守轻摆；无表情点缀、无嘴型、无捕线深度。 */
function fallbackTracks(): TrackSpec[] {
    return [
        tr("HeadLine.x", 0.045, [[0, 0.5], [0.4, 1], [0.75, 0.35], [1, 0.8]]),
        tr("HeadLine.y", 0.05, [[0, 0.6], [0.4, 1], [0.72, 0.55], [1, 0.85]]),
        tr("BodyLine.x", 0.02, [[0, 0.6], [0.4, 1], [1, 0.8]]),
        tr("BodyLine.y", 0.015, [[0, 0.7], [0.45, 1], [1, 0.85]]),
        tr("CaptureLine.x", 0.03, [[0, 0.6], [0.4, 1], [1, 0.8]]),
        tr("CaptureLine.y", 0.06, [[0, 0.55], [0.4, 1], [0.72, 0.5], [1, 0.8]]),
        tr("CaptureLine.depth", 0.02, [[0, 0.7], [0.45, 1], [1, 0.8]]),
        tr("EyeLine.x", 0.025, [[0, 0.6], [0.4, 1], [0.75, 0.5], [1, 0.8]]),
        tr("EyeLine.y", 0.012, [[0, 0.7], [0.45, 1], [1, 0.85]]),
        tr("BreathLine.y", 0.04, [[0, 0.5], [0.4, 1], [0.72, 0.6], [1, 0.85]]),
    ];
}

function channelGroup(channel: SpeechChannel): SpeechChannelGroup {
    if (channel.startsWith("CaptureLine.")) return "capture";
    if ((SPEECH_EXPRESSION_CHANNELS as readonly string[]).includes(channel)) return "expression";
    if (channel === "BreathLine.y") return "breath";
    return "posture";
}

// ────────────────────────────────────────────────────────────────────────────
// 工具：数值 / hash / PRNG / 阶段切分
// ────────────────────────────────────────────────────────────────────────────

function round3(v: number): number {
    return Math.round(v * 1000) / 1000;
}

function round4(v: number): number {
    return Math.round(v * 10000) / 10000;
}

function round5(v: number): number {
    return Math.round(v * 100000) / 100000;
}

function clampOffset(v: number): number {
    return clamp(v, -SPEECH_MAX_OFFSET, SPEECH_MAX_OFFSET);
}

function hashString(input: string): number {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < input.length; i += 1) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

interface PhaseMs {
    enterMs: number;
    stayMs: number;
    exitMs: number;
}

function toPhases(durationMs: number, enterShare: number, exitShare: number): PhaseMs {
    const enterMs = round3(durationMs * enterShare);
    const exitMs = round3(durationMs * exitShare);
    const stayMs = round3(durationMs - enterMs - exitMs);
    return { enterMs, stayMs, exitMs };
}

/** kind × 档位 → 三态时长。realistic 起落长（stay 占比最小）、anime 利落、streamer 起得快且 stay 占比最大。 */
function splitPhaseMs(kind: SpeechBehaviorKind, durationMs: number, profile: SpeechProfileSpec): PhaseMs {
    const base = SPEECH_BEHAVIOR_PHASES[kind];
    let enterShare = clamp(base.enter * profile.enterScale, 0.08, 0.4);
    let exitShare = clamp(base.exit * profile.exitScale, 0.1, 0.58);
    if (enterShare + exitShare > 0.84) {
        const k = 0.84 / (enterShare + exitShare);
        enterShare *= k;
        exitShare *= k;
    }
    return toPhases(durationMs, enterShare, exitShare);
}

// ────────────────────────────────────────────────────────────────────────────
// 关键帧路径 / 表情点缀
// ────────────────────────────────────────────────────────────────────────────

interface PathContext {
    profile: SpeechProfileSpec;
    spiritAmp: number;
    spiritAccent: number;
    baselineGain: number;
    tuneGain: number;
    jitter: number;
    enterMs: number;
    stayMs: number;
    exitMs: number;
    durationMs: number;
}

/**
 * 把 TrackSpec 三态封装成绝对关键帧（相对单元起点）：
 *  - 0ms = 0；enter 平滑升到 stay 首值；stay 按配方走（已含 hold/二次拍）；exit 回落到 0。
 *  - 所有通道首尾均为 0，所以任何单元被打断/开始/结束都不会把偏移留在脸上或身体上。
 */
function buildPath(tracks: readonly TrackSpec[], ctx: PathContext): FormPath {
    const path: FormPath = {};
    const { enterMs, stayMs, exitMs, durationMs } = ctx;
    for (const spec of tracks) {
        const group = channelGroup(spec.channel);
        let gain =
            ctx.profile.gain *
            ctx.profile.groupGain[group] *
            ctx.spiritAmp *
            ctx.baselineGain *
            ctx.tuneGain *
            ctx.jitter;
        if (group === "expression") gain *= ctx.profile.accentGain * ctx.spiritAccent;
        const peak = spec.peak * gain;
        const points: CurveKeyframe[] = [{ atMs: 0, value: 0 }];

        const firstStay = spec.stay[0]?.[1] ?? 0;
        const enterPts: readonly StayPoint[] =
            spec.enter ?? (Math.abs(firstStay) > 1e-6 ? [[0.66, firstStay * 0.82]] : []);
        for (const [u, v] of enterPts) {
            const at = clamp(u, 0, 1) * enterMs;
            if (at > 0 && at < enterMs) points.push({ atMs: at, value: round5(clampOffset(peak * v)) });
        }
        for (const [u, v] of spec.stay) {
            points.push({ atMs: enterMs + clamp(u, 0, 1) * stayMs, value: round5(clampOffset(peak * v)) });
        }
        const lastStay = spec.stay[spec.stay.length - 1]?.[1] ?? 0;
        const exitPts: readonly StayPoint[] =
            spec.exit ?? (Math.abs(lastStay) > 1e-6 ? [[0.5, lastStay * 0.4]] : []);
        for (const [u, v] of exitPts) {
            const at = enterMs + stayMs + clamp(u, 0, 1) * exitMs;
            if (at > enterMs + stayMs && at < durationMs) points.push({ atMs: at, value: round5(clampOffset(peak * v)) });
        }
        points.push({ atMs: durationMs, value: 0 });
        path[spec.channel] = points;
    }
    return path;
}

/** 由 path 的实际峰值生成 accent 元数据（只是这几条“眼/眉/嘴角” offset 的强度说明）。 */
function buildAccent(kind: SpeechBehaviorKind, path: FormPath): SpeechAccent | null {
    const mood = SPEECH_BEHAVIORS[kind].accentMood;
    if (!mood) return null;
    const channels = ACCENT_CHANNELS[mood].filter((channel) => path[channel] !== undefined);
    if (!channels.length) return null;
    let peak = 0;
    for (const channel of channels) {
        for (const key of path[channel]) peak = Math.max(peak, Math.abs(key.value));
    }
    return {
        mood,
        channels,
        strength: Math.round(clamp(peak / 0.4, 0, 1) * 100) / 100,
        offsetOnly: true,
    };
}

// ────────────────────────────────────────────────────────────────────────────
// 口型时间轴分组 → 分句 → 长句拆分 → 内容行为候选
// ────────────────────────────────────────────────────────────────────────────

interface MouthGroup {
    tokens: MouthToken[];
    startMs: number;
    endMs: number;
    firstChar: number;
    lastCharEnd: number;
}

/** 按口型时间轴把 open token 分组成“句读块”：冒号/分号/逗号/句末/省略/换行切分；英文词间空格不切。 */
function groupMouthTokens(timeline: MouthTimeline): MouthGroup[] {
    const groups: MouthGroup[] = [];
    let current: MouthToken[] = [];
    const flush = (): void => {
        if (!current.length) return;
        const first = current[0];
        const last = current[current.length - 1];
        const firstChar = first.charStart ?? 0;
        const lastCharEnd = last.charEnd ?? (last.charStart ?? 0) + 1;
        groups.push({
            tokens: current,
            startMs: first.startMs,
            endMs: last.endMs,
            firstChar,
            lastCharEnd,
        });
        current = [];
    };
    for (const token of timeline.tokens) {
        if (token.kind === "open") {
            current.push(token);
            continue;
        }
        if (token.kind === "pause") {
            // 词间空格不构成行为单元边界；其余停顿（soft/clause/hard/ellipsis）切分句读块。
            if (token.pause === "space") continue;
            flush();
            continue;
        }
        flush(); // tail
    }
    flush();
    return groups;
}

interface RawClause {
    tokens: MouthToken[];
    text: string;
    /** clause 文本在 cleaned chars 里的下标（[textStart, textEnd)）。 */
    textStart: number;
    textEnd: number;
    /** raw 时间跨度（首尾单元含全部停顿/静音，保证覆盖）。 */
    startMs: number;
    endMs: number;
}

interface RawItem {
    baseKind: SpeechBehaviorKind;
    weight: number;
    text: string;
}

/** 长句无标点/无停顿时的拆分粒度（按字数与语音时长，档位不同）。 */
function splitClause(clause: RawClause, profile: SpeechProfileSpec, chars: readonly string[]): RawItem[] {
    const tokens = clause.tokens;
    const text = clause.text;
    if (!tokens.length) return [];
    const speechMs = tokens.reduce((n, t) => n + Math.max(1, t.endMs - t.startMs), 0);
    const charSpan = Math.max(1, (tokens[tokens.length - 1].charEnd ?? 0) - (tokens[0].charStart ?? 0));
    // 字数先判：不超过档位每单元字数上限的短句不拆（避免慢读/长音把一句问话拆成“语流+问句”）。
    // 只有长句（字数已超限）才同时按时长上限继续细分。
    const charChunks = Math.max(1, Math.ceil(charSpan / profile.charsPerUnit));
    const chunkCount = Math.min(
        tokens.length,
        charChunks > 1 ? Math.max(charChunks, Math.ceil(speechMs / profile.maxUnitMs)) : 1,
    );
    const clauseKind = classifyClause(text);
    if (chunkCount <= 1) {
        return [{ baseKind: clauseKind, weight: Math.max(1, clause.endMs - clause.startMs), text }];
    }

    // 按 token 数与语音时长均衡切块（不按总 span，避免长停顿把句子误拆碎）。
    const chunks: MouthToken[][] = [];
    let current: MouthToken[] = [];
    let currentDur = 0;
    let remainingTokens = tokens.length;
    let remainingDur = speechMs;
    let remainingChunks = chunkCount;
    for (const token of tokens) {
        if (
            current.length > 0 &&
            remainingChunks > 1 &&
            (current.length >= remainingTokens / remainingChunks || currentDur >= remainingDur / remainingChunks)
        ) {
            chunks.push(current);
            remainingTokens -= current.length;
            remainingDur -= currentDur;
            remainingChunks -= 1;
            current = [];
            currentDur = 0;
        }
        current.push(token);
        currentDur += Math.max(1, token.endMs - token.startMs);
    }
    if (current.length) chunks.push(current);

    const out: RawItem[] = [];
    for (let k = 0; k < chunks.length; k += 1) {
        const chunk = chunks[k];
        const firstToken = chunk[0];
        const lastToken = chunk[chunk.length - 1];
        const nextChunk = chunks[k + 1];
        const isLast = k === chunks.length - 1;
        const chunkTextStart = k === 0 ? clause.textStart : (firstToken.charStart ?? clause.textStart);
        const chunkTextEnd = nextChunk ? (nextChunk[0].charStart ?? clause.textEnd) : clause.textEnd;
        const chunkText = chars.slice(chunkTextStart, chunkTextEnd).join("");

        let baseKind: SpeechBehaviorKind;
        if (isLast) {
            baseKind = clauseKind;
            if (clauseKind === "laugh" && !detectLaugh(chunkText)) {
                baseKind = detectEmphasis(chunkText) ? "emphasis" : "talk";
            } else if (clauseKind === "talk" && detectEmphasis(chunkText)) {
                baseKind = "emphasis";
            }
        } else if (detectLaugh(chunkText)) {
            baseKind = "laugh";
        } else if (detectEmphasis(chunkText)) {
            baseKind = "emphasis";
        } else {
            baseKind = "talk";
        }

        const startMs =
            k === 0
                ? clause.startMs
                : (chunks[k - 1][chunks[k - 1].length - 1].endMs + firstToken.startMs) / 2;
        const endMs = isLast
            ? clause.endMs
            : (lastToken.endMs + nextChunk[0].startMs) / 2;
        out.push({ baseKind, weight: Math.max(1, endMs - startMs), text: chunkText });
    }
    return out;
}

interface TimelineAnalysis {
    items: RawItem[];
    clauseCount: number;
}

/** 文本 → 口型时间轴 → 句读块 → 内容候选（每个候选带文本局部行为与时间权重）。 */
function analyzeTimeline(cleaned: string, timeline: MouthTimeline, durationMs: number, profile: SpeechProfileSpec): TimelineAnalysis {
    const chars = Array.from(cleaned);
    const groups = groupMouthTokens(timeline);
    const items: RawItem[] = [];
    if (!groups.length) return { items, clauseCount: 0 };
    for (let g = 0; g < groups.length; g += 1) {
        const group = groups[g];
        const next = groups[g + 1];
        const textStart = g === 0 ? 0 : group.firstChar;
        const textEnd = g === groups.length - 1 ? chars.length : next.firstChar;
        const text = chars.slice(textStart, textEnd).join("");
        const startMs = g === 0 ? 0 : (groups[g - 1].endMs + group.startMs) / 2;
        const endMs = g === groups.length - 1 ? durationMs : (group.endMs + next.startMs) / 2;
        const clause: RawClause = {
            tokens: group.tokens,
            text,
            textStart,
            textEnd,
            startMs,
            endMs,
        };
        items.push(...splitClause(clause, profile, chars));
    }
    return { items, clauseCount: groups.length };
}

// ────────────────────────────────────────────────────────────────────────────
// 行为冲突：同行为不连续重复 → 降级链；预算不足 → 保留语义优先的单元
// ────────────────────────────────────────────────────────────────────────────

/** 相邻同行为时的候选降级链（始终包含自身；第一个 ≠ 上一个行为的即采用）。 */
const NO_REPEAT_CHAINS: Readonly<Record<SpeechBehaviorKind, readonly SpeechBehaviorKind[]>> = {
    attention: ["attention", "emphasis", "breath"],
    talk: ["talk", "breath", "emphasis"],
    question: ["question", "emphasis", "exclaim", "breath"],
    exclaim: ["exclaim", "emphasis", "question", "breath"],
    emphasis: ["emphasis", "breath", "talk", "exclaim"],
    laugh: ["laugh", "exclaim", "emphasis"],
    pause: ["pause", "breath", "talk", "emphasis"],
    breath: ["breath", "talk", "emphasis"],
    settle: ["settle", "breath", "talk"],
};

/** 预算不足时谁先被丢：换气 < 语流 < 重音 < 停顿 < 感叹 < 问句 < 笑（越靠后越优先保留语义）。 */
const DROP_SCORE: Readonly<Record<SpeechBehaviorKind, number>> = {
    attention: 0,
    breath: 1,
    talk: 2,
    emphasis: 3,
    pause: 4,
    exclaim: 5,
    question: 6,
    laugh: 7,
    settle: 0,
};

interface ResolvedItem {
    kind: SpeechBehaviorKind;
    baseKind: SpeechBehaviorKind;
    weight: number;
    text: string;
}

function resolveItems(items: readonly RawItem[], prevKind: SpeechBehaviorKind): ResolvedItem[] {
    const out: ResolvedItem[] = [];
    let prev = prevKind;
    for (const item of items) {
        const chain = NO_REPEAT_CHAINS[item.baseKind];
        let chosen = chain[0];
        for (const candidate of chain) {
            if (candidate !== prev) {
                chosen = candidate;
                break;
            }
        }
        out.push({ kind: chosen, baseKind: item.baseKind, weight: item.weight, text: item.text });
        prev = chosen;
    }
    return out;
}

// ────────────────────────────────────────────────────────────────────────────
// history 归一化 / 变体轮换
// ────────────────────────────────────────────────────────────────────────────

interface NormalizedHistory {
    lastKind: SpeechBehaviorKind | null;
    recentKinds: SpeechBehaviorKind[];
    variantCounts: Partial<Record<SpeechBehaviorKind, number>>;
}

function isBehaviorKind(value: unknown): value is SpeechBehaviorKind {
    return typeof value === "string" && (SPEECH_KINDS as readonly string[]).includes(value);
}

function normalizeHistory(input: SpeechHistoryInput): NormalizedHistory {
    if (!input) return { lastKind: null, recentKinds: [], variantCounts: {} };
    if (Array.isArray(input)) {
        const kinds = (input as readonly SpeechBehaviorKind[]).filter(isBehaviorKind);
        const counts: Partial<Record<SpeechBehaviorKind, number>> = {};
        for (const kind of kinds) counts[kind] = (counts[kind] ?? 0) + 1;
        return {
            lastKind: kinds.length ? kinds[kinds.length - 1] : null,
            recentKinds: kinds.slice(-8),
            variantCounts: counts,
        };
    }
    // 允许直接传上一份计划（内部取 nextHistory）；必须放在通用对象分支之前。
    if (typeof input === "object" && input !== null && "nextHistory" in input && "units" in input) {
        return normalizeHistory((input as SpeechPlan).nextHistory);
    }
    const obj = input as SpeechHistory;
    const recent = Array.isArray(obj.recentKinds) ? obj.recentKinds.filter(isBehaviorKind).slice(-8) : [];
    const lastKind = isBehaviorKind(obj.lastKind)
        ? obj.lastKind
        : recent.length
          ? recent[recent.length - 1]
          : null;
    const counts: Partial<Record<SpeechBehaviorKind, number>> = {};
    if (obj.variantCounts && typeof obj.variantCounts === "object") {
        for (const kind of SPEECH_KINDS) {
            const n = obj.variantCounts[kind];
            if (typeof n === "number" && Number.isFinite(n) && n > 0) counts[kind] = Math.floor(n);
        }
    }
    return { lastKind, recentKinds: recent, variantCounts: counts };
}

/** 变体选择：同文本稳定（hash） + history 次数轮换 + 本段内第几次出现；完全确定，不受 seed 影响。 */
function pickVariantIndex(
    kind: SpeechBehaviorKind,
    occurrence: number,
    history: NormalizedHistory,
    textKey: string,
): number {
    const variants = SPEECH_BEHAVIORS[kind].variants;
    if (variants.length <= 1) return 0;
    const base = (history.variantCounts[kind] ?? 0) + occurrence;
    const textOffset = hashString(`${textKey}|${kind}`) % variants.length;
    return (base + textOffset) % variants.length;
}

/** 把 history + 本段行为折算成下一段可接着用的 history。 */
function advanceHistory(
    history: NormalizedHistory,
    unitKinds: readonly SpeechBehaviorKind[],
): SpeechHistory {
    const counts: Partial<Record<SpeechBehaviorKind, number>> = { ...history.variantCounts };
    for (const kind of unitKinds) counts[kind] = (counts[kind] ?? 0) + 1;
    const recent = [...history.recentKinds, ...unitKinds].slice(-8);
    return {
        lastKind: unitKinds.length ? unitKinds[unitKinds.length - 1] : history.lastKind,
        recentKinds: recent,
        variantCounts: counts,
    };
}

// ────────────────────────────────────────────────────────────────────────────
// 单元合成
// ────────────────────────────────────────────────────────────────────────────

interface ComposeArgs {
    index: number;
    kind: SpeechBehaviorKind;
    label: string;
    variantId: string;
    text: string;
    startMs: number;
    endMs: number;
    profile: SpeechProfileSpec;
    spirit: SpeechSpiritTint;
    jitter: number;
    /** 结构/兜底系数（1 = 正文；起势接续 0.82、收束交接 0.82、兜底 0.8）。 */
    baselineGain: number;
    tune: ResolvedTune;
    tracks: readonly TrackSpec[];
    resolvedFrom?: SpeechBehaviorKind;
    fallback?: true;
}

function composeUnit(args: ComposeArgs): SpeechPlanUnit {
    const {
        index,
        kind,
        label,
        variantId,
        text,
        startMs,
        endMs,
        profile,
        spirit,
        jitter,
        baselineGain,
        tune,
        tracks,
        resolvedFrom,
        fallback,
    } = args;
    const durationMs = Math.max(0, endMs - startMs);
    const phases = fallback
        ? toPhases(durationMs, 0.24, 0.28)
        : splitPhaseMs(kind, durationMs, profile);
    const { enterMs, stayMs, exitMs } = phases;
    const ctx: PathContext = {
        profile,
        spiritAmp: spirit.amp,
        spiritAccent: spirit.accent,
        baselineGain,
        tuneGain: tune.gain,
        jitter,
        enterMs,
        stayMs,
        exitMs,
        durationMs,
    };
    const path = buildPath(tracks, ctx);
    const accent = fallback ? null : buildAccent(kind, path);
    const channels = Object.keys(path);
    const unit: SpeechPlanUnit = {
        id: `u${index}-${fallback ? "fallback" : kind}`,
        index,
        kind,
        label,
        variant: variantId,
        text,
        startMs,
        endMs,
        durationMs,
        enterMs,
        stayMs,
        exitMs,
        phases: {
            enterStartMs: startMs,
            enterEndMs: startMs + enterMs,
            stayEndMs: startMs + enterMs + stayMs,
            exitEndMs: startMs + enterMs + stayMs + exitMs,
        },
        intensity: round4(tune.gain * baselineGain * jitter),
        accent,
        path,
        channels,
        ...(resolvedFrom ? { resolvedFrom } : {}),
        ...(fallback ? { fallback: true as const } : {}),
    };
    return unit;
}

function computeCoverage(units: readonly SpeechPlanUnit[], durationMs: number): SpeechPlan["coverage"] {
    let coveredMs = 0;
    let gapMs = 0;
    let overlapMs = 0;
    for (let i = 0; i < units.length; i += 1) {
        const unit = units[i];
        coveredMs += Math.max(0, unit.endMs - unit.startMs);
        if (i > 0) {
            const prev = units[i - 1];
            const gap = unit.startMs - prev.endMs;
            if (gap > 0) gapMs += gap;
            else overlapMs += -gap;
        }
    }
    return {
        startMs: units.length ? units[0].startMs : 0,
        endMs: units.length ? units[units.length - 1].endMs : 0,
        coveredMs: round4(coveredMs),
        gapMs: round4(gapMs),
        overlapMs: round4(overlapMs),
    };
}

// ────────────────────────────────────────────────────────────────────────────
// buildSpeechPlan
// ────────────────────────────────────────────────────────────────────────────

interface NormalizedCue {
    id: string;
    rawText: string;
    cleaned: string;
    trimmed: string;
    rawDuration: number;
    requestedDurationMs: number;
    durationMs: number;
    segmentIndex?: number;
    segmentCount?: number;
}

function normalizeCue(cue: SpeechCueInput): NormalizedCue {
    const rawText = cue && typeof cue.text === "string" ? cue.text : "";
    const cleaned = rawText.replace(ACTION_TOKEN_RE, "");
    const rawDuration = cue ? Number(cue.durationMs) : Number.NaN;
    const requestedDurationMs = Number.isFinite(rawDuration) ? rawDuration : 0;
    // 非法/≤0 时长给一个保守预览时长；极小正时长抬到 1ms，保证三态都为正。
    const durationMs =
        Number.isFinite(rawDuration) && rawDuration > 0 ? Math.max(1, rawDuration) : SPEECH_PLAN_FALLBACK_MS;
    const segmentCount =
        cue && typeof cue.segmentCount === "number" && Number.isFinite(cue.segmentCount) && cue.segmentCount >= 1
            ? Math.floor(cue.segmentCount)
            : undefined;
    const segmentIndex =
        cue && typeof cue.segmentIndex === "number" && Number.isFinite(cue.segmentIndex) && cue.segmentIndex >= 0
            ? Math.floor(cue.segmentIndex)
            : undefined;
    const id = typeof cue?.id === "string" && cue.id ? cue.id : "speech-plan";
    return {
        id,
        rawText,
        cleaned,
        trimmed: cleaned.trim(),
        rawDuration,
        requestedDurationMs,
        durationMs,
        ...(segmentIndex !== undefined ? { segmentIndex } : {}),
        ...(segmentCount !== undefined ? { segmentCount } : {}),
    };
}

interface SegmentFlags {
    index: number;
    count: number;
    first: boolean;
    last: boolean;
}

function normalizeSegment(cue: SpeechCueInput): SegmentFlags {
    const rawCount =
        cue && typeof cue.segmentCount === "number" && Number.isFinite(cue.segmentCount) && cue.segmentCount >= 1
            ? Math.floor(cue.segmentCount)
            : 1;
    const rawIndex =
        cue && typeof cue.segmentIndex === "number" && Number.isFinite(cue.segmentIndex) && cue.segmentIndex >= 0
            ? Math.floor(cue.segmentIndex)
            : 0;
    const index = Math.min(rawIndex, rawCount - 1);
    return { index, count: rawCount, first: index === 0, last: index === rawCount - 1 };
}

interface PlanContext {
    cue: NormalizedCue;
    profileName: ProfileName;
    profile: SpeechProfileSpec;
    spiritId: string;
    spirit: SpeechSpiritTint;
    segment: SegmentFlags;
    history: NormalizedHistory;
    seed: number;
}

function planCueSnapshot(cue: NormalizedCue): SpeechPlan["cue"] {
    return {
        id: cue.id,
        text: cue.rawText,
        durationMs: cue.requestedDurationMs,
        ...(cue.segmentIndex !== undefined ? { segmentIndex: cue.segmentIndex } : {}),
        ...(cue.segmentCount !== undefined ? { segmentCount: cue.segmentCount } : {}),
    };
}

function buildFallbackPlan(ctx: PlanContext, reason: SpeechFallbackReason): SpeechPlan {
    const { cue, profileName, profile, spiritId, spirit, history, seed } = ctx;
    const rng = mulberry32(seed ^ 0x9e3779b9);
    const jitter = 1 + (rng() * 2 - 1) * profile.micro;
    const unit = composeUnit({
        index: 0,
        kind: "talk",
        label: reason === "preview" ? "预览兜底·微幅" : "保守兜底·微幅",
        variantId: "fallback",
        text: "",
        startMs: 0,
        endMs: cue.durationMs,
        profile,
        spirit,
        jitter,
        baselineGain: 0.8,
        tune: resolveTune({ id: "fallback", label: "保守兜底" }),
        tracks: fallbackTracks(),
        fallback: true,
    });
    const unitKinds = [unit.kind];
    const nextHistory = advanceHistory(history, unitKinds);
    return {
        version: SPEECH_PLAN_VERSION,
        cue: planCueSnapshot(cue),
        profile: profileName,
        profileLabel: profile.label,
        spiritId,
        durationMs: cue.durationMs,
        requestedDurationMs: cue.requestedDurationMs,
        seed,
        layer: "offset",
        ownsExpression: false,
        writesMouthLine: false,
        units: [unit],
        kinds: unitKinds,
        accents: [],
        fallback: { reason, conservative: true },
        coverage: computeCoverage([unit], cue.durationMs),
        history: {
            lastKind: history.lastKind,
            recentKinds: history.recentKinds,
            variantCounts: { ...history.variantCounts },
        },
        nextHistory,
    };
}

/**
 * 文本 + 真实 TTS 段时长 → 说话行为计划。
 *
 * @param cue 现有 MouthCue 形状（至少 text/durationMs；可带 id/segmentIndex/segmentCount）。
 * @param options profile（三档）、spiritId（只染色，不选神）、history（前序行为，避免连续同款/轮换变体）、
 *                preview（预览兜底）、seed（仅幅度微差）。
 * @returns SpeechPlan：units 首尾相接覆盖 [0, durationMs]，每个 unit 有 enter/stay/exit 三态与 path。
 */
export function buildSpeechPlan(cue: SpeechCueInput, options: SpeechPlanOptions = {}): SpeechPlan {
    const rawProfile = options.profile;
    const profileName: ProfileName =
        rawProfile === "realistic" || rawProfile === "anime" || rawProfile === "streamer" ? rawProfile : "anime";
    const profile = SPEECH_PROFILES[profileName];
    const spiritId = typeof options.spiritId === "string" && options.spiritId ? options.spiritId : "neutral";
    const spirit = SPEECH_SPIRIT_TINTS[spiritId] ?? NEUTRAL_SPIRIT_TINT;
    const normalizedCue = normalizeCue(cue);
    const segment = normalizeSegment(cue ?? ({} as SpeechCueInput));
    const history = normalizeHistory(options.history);
    // hash 不含 profile：同文本/神/段/seed 的三档使用同一组微差随机数（三档幅度排序不被 seed 打破）。
    const seed = hashString(
        `${normalizedCue.trimmed}|${spiritId}|${segment.index}|${segment.count}|${options.seed ?? 0}`,
    );
    const ctx: PlanContext = {
        cue: normalizedCue,
        profileName,
        profile,
        spiritId,
        spirit,
        segment,
        history,
        seed,
    };

    // ── 兜底判定（顺序：preview > empty > duration > punctuation） ──
    const minPlanMs = profile.minMs.attention + profile.minMs.settle;
    let fallbackReason: SpeechFallbackReason | null = null;
    if (options.preview) fallbackReason = "preview";
    else if (normalizedCue.trimmed.length === 0) fallbackReason = "empty";
    else if (
        !Number.isFinite(normalizedCue.rawDuration) ||
        normalizedCue.rawDuration <= 0 ||
        normalizedCue.rawDuration < minPlanMs
    ) {
        fallbackReason = "duration";
    }
    if (fallbackReason) return buildFallbackPlan(ctx, fallbackReason);

    const timeline = buildMouthTimeline(normalizedCue.cleaned, normalizedCue.durationMs);
    if (!timeline) return buildFallbackPlan(ctx, "punctuation");
    const analysis = analyzeTimeline(normalizedCue.cleaned, timeline, normalizedCue.durationMs, profile);
    if (!analysis.items.length) return buildFallbackPlan(ctx, "punctuation");

    // ── 预算内保留内容单元：先确保能放下起势+收束+各内容最短时长；不够就按 DROP_SCORE 丢低优先单元 ──
    const attMin = profile.minMs.attention;
    const settleMin = profile.minMs.settle;
    // history 末行为是 attention 时，段首改用“换气接续”，避免跨段同行为连续。
    const leadInKind: SpeechBehaviorKind = history.lastKind === "attention" ? "breath" : "attention";
    let kept: RawItem[] = analysis.items.slice();
    let resolved: ResolvedItem[] = [];
    for (;;) {
        resolved = resolveItems(kept, leadInKind);
        const minSum = resolved.reduce((sum, item) => sum + profile.minMs[item.kind], 0);
        if (attMin + settleMin + minSum <= normalizedCue.durationMs + 1e-6) break;
        if (!kept.length) break;
        let dropIndex = -1;
        let worstScore = Number.POSITIVE_INFINITY;
        for (let i = 0; i < resolved.length; i += 1) {
            const score = DROP_SCORE[resolved[i].kind];
            // 同分丢靠后的（保留句首/语义更强的先出现者）；越界防护用 >=。
            if (score <= worstScore) {
                worstScore = score;
                dropIndex = i;
            }
        }
        if (dropIndex < 0) break;
        kept = kept.filter((_, i) => i !== dropIndex);
    }

    const contentMinSum = resolved.reduce((sum, item) => sum + profile.minMs[item.kind], 0);
    const durationMs = normalizedCue.durationMs;

    // ── 预算分配：起势 / 内容 / 收束 ──
    let attentionMs: number;
    let settleMs: number;
    if (resolved.length > 0) {
        const extraBudget = Math.max(0, durationMs - attMin - settleMin - contentMinSum);
        const desiredAtt = profile.attentionMs * (segment.first ? 1 : 0.72);
        const desiredSettle = profile.settleMs * (segment.last ? 1 : 0.68);
        const extraAtt = Math.max(0, desiredAtt - attMin);
        const extraSettle = Math.max(0, desiredSettle - settleMin);
        const wanted = extraAtt + extraSettle;
        const k = wanted > 0 ? Math.min(1, extraBudget / wanted) : 0;
        attentionMs = round3(attMin + extraAtt * k);
        settleMs = round3(settleMin + extraSettle * k);
    } else {
        // 只放得下起势 + 收束（例如极短的“嗯。”）：收束取目标时长，剩余给起势。
        const desiredSettle = profile.settleMs * (segment.last ? 1 : 0.68);
        settleMs = round3(clamp(desiredSettle, settleMin, Math.max(settleMin, durationMs - attMin)));
        attentionMs = round3(durationMs - settleMs);
    }
    const contentTotal = Math.max(0, durationMs - attentionMs - settleMs);
    const weightSum = resolved.reduce((sum, item) => sum + item.weight, 0) || 1;
    const extraContent = Math.max(0, contentTotal - contentMinSum);

    // ── 逐单元合成（起势 → 内容 → 收束；变体按出现顺序轮换；seed 只给幅度微差） ──
    const rng = mulberry32(seed ^ 0x9e3779b9);
    const nextJitter = (): number => 1 + (rng() * 2 - 1) * profile.micro;
    const used: Record<SpeechBehaviorKind, number> = {
        attention: 0,
        talk: 0,
        question: 0,
        exclaim: 0,
        emphasis: 0,
        laugh: 0,
        pause: 0,
        breath: 0,
        settle: 0,
    };
    const nextVariant = (kind: SpeechBehaviorKind): SpeechVariantTune => {
        const variants = SPEECH_BEHAVIORS[kind].variants;
        const idx = pickVariantIndex(kind, used[kind], history, normalizedCue.trimmed);
        used[kind] += 1;
        return variants[idx];
    };

    const units: SpeechPlanUnit[] = [];

    // 1) 段首起势（或 history 连续时的换气接续）
    {
        const variant = nextVariant(leadInKind);
        const tune = resolveTune(variant);
        const isBreathLeadIn = leadInKind === "breath";
        const label = isBreathLeadIn
            ? `换气接续·${variant.label}`
            : segment.first
              ? `起势·${variant.label}`
              : `接续起势·${variant.label}`;
        const baselineGain = isBreathLeadIn ? 0.86 : segment.first ? 1 : 0.82;
        units.push(
            composeUnit({
                index: units.length,
                kind: leadInKind,
                label,
                variantId: variant.id,
                text: "",
                startMs: 0,
                endMs: attentionMs,
                profile,
                spirit,
                jitter: nextJitter(),
                baselineGain,
                tune,
                tracks: buildTracks(leadInKind, tune),
            }),
        );
    }

    // 2) 文本内容单元（resolved 已保证相邻不同；resolvedFrom 记录被降级的原行为）
    {
        let cursor = attentionMs;
        for (let i = 0; i < resolved.length; i += 1) {
            const item = resolved[i];
            const variant = nextVariant(item.kind);
            const tune = resolveTune(variant);
            const isLast = i === resolved.length - 1;
            const dur = profile.minMs[item.kind] + extraContent * (item.weight / weightSum);
            const endMs = isLast ? round3(durationMs - settleMs) : round3(cursor + dur);
            const resolvedFrom = item.baseKind !== item.kind ? item.baseKind : undefined;
            units.push(
                composeUnit({
                    index: units.length,
                    kind: item.kind,
                    label: `${SPEECH_BEHAVIORS[item.kind].label}·${variant.label}`,
                    variantId: variant.id,
                    text: item.text,
                    startMs: cursor,
                    endMs,
                    profile,
                    spirit,
                    jitter: nextJitter(),
                    baselineGain: 1,
                    tune,
                    tracks: buildTracks(item.kind, tune),
                    resolvedFrom,
                }),
            );
            cursor = endMs;
        }
    }

    // 3) 段尾收束（覆盖到 durationMs；非末段为更轻的交接收束）
    {
        const variant = nextVariant("settle");
        const tune = resolveTune(variant);
        const label = segment.last ? `收束·${variant.label}` : `交接收束·${variant.label}`;
        const settleStart = round3(durationMs - settleMs);
        units.push(
            composeUnit({
                index: units.length,
                kind: "settle",
                label,
                variantId: variant.id,
                text: "",
                startMs: settleStart,
                endMs: durationMs,
                profile,
                spirit,
                jitter: nextJitter(),
                baselineGain: segment.last ? 1 : 0.82,
                tune,
                tracks: buildTracks("settle", tune),
            }),
        );
    }

    const unitKinds = units.map((unit) => unit.kind);
    const accents = units.map((unit) => unit.accent).filter((accent): accent is SpeechAccent => accent !== null);
    const nextHistory = advanceHistory(history, unitKinds);

    return {
        version: SPEECH_PLAN_VERSION,
        cue: planCueSnapshot(normalizedCue),
        profile: profileName,
        profileLabel: profile.label,
        spiritId,
        durationMs,
        requestedDurationMs: normalizedCue.requestedDurationMs,
        seed,
        layer: "offset",
        ownsExpression: false,
        writesMouthLine: false,
        units,
        kinds: unitKinds,
        accents,
        fallback: null,
        coverage: computeCoverage(units, durationMs),
        history: {
            lastKind: history.lastKind,
            recentKinds: history.recentKinds,
            variantCounts: { ...history.variantCounts },
        },
        nextHistory,
    };
}

/** 预览/无声兜底计划：忽略文本，给一个保守微幅单元覆盖 durationMs（非法时长按 480ms）。 */
export function previewSpeechPlan(durationMs: number, options: Omit<SpeechPlanOptions, "preview"> = {}): SpeechPlan {
    return buildSpeechPlan({ text: "", durationMs }, { ...options, preview: true });
}

// ────────────────────────────────────────────────────────────────────────────
// 采样 / 当前单元 / history 助手
// ────────────────────────────────────────────────────────────────────────────

/**
 * 按当前说话时间取当前行为单元。
 * 边界归属：startMs（含）≤ ms < endMs（不含），即边界时刻归后一个单元；
 * ms ≥ durationMs 归最后一个单元（尾帧不丢行为），ms ≤ 0 归第一个；非有限值返回 null。
 */
export function speechUnitAt(plan: SpeechPlan, atMs: number): SpeechPlanUnit | null {
    if (!Number.isFinite(atMs)) return null;
    const units = plan.units;
    if (!units.length) return null;
    if (atMs <= 0) return units[0];
    if (atMs >= plan.durationMs) return units[units.length - 1];
    for (const unit of units) {
        if (atMs >= unit.startMs && atMs < unit.endMs) return unit;
    }
    return units[units.length - 1];
}

/** 单元内时间 → 三态阶段与阶段进度（0..1）；非法 localMs 返回 null。边界归 stay/exit 起点的后一阶段。 */
export function speechPhaseAt(
    unit: SpeechPlanUnit,
    localMs: number,
): { phase: SpeechPhaseName; progress: number } | null {
    if (!Number.isFinite(localMs)) return null;
    const t = clamp(localMs, 0, unit.durationMs);
    if (t >= unit.durationMs) return { phase: "exit", progress: 1 };
    if (t < unit.enterMs) {
        return { phase: "enter", progress: unit.enterMs > 0 ? clamp(t / unit.enterMs, 0, 1) : 1 };
    }
    if (t < unit.enterMs + unit.stayMs) {
        return { phase: "stay", progress: unit.stayMs > 0 ? clamp((t - unit.enterMs) / unit.stayMs, 0, 1) : 1 };
    }
    return {
        phase: "exit",
        progress: unit.exitMs > 0 ? clamp((t - unit.enterMs - unit.stayMs) / unit.exitMs, 0, 1) : 1,
    };
}

/**
 * 采样一个单元的归一化 offset。
 * @param localMs 相对该单元起点；越界夹到 [0, durationMs]。
 * @param amplitude 音频能量/叠加增益（只调幅度，不改行为/时间）；缺省 1，非法/负值按 0；结果夹到 ±1。
 */
export function speechUnitOffsets(
    unit: SpeechPlanUnit,
    localMs: number,
    amplitude = 1,
): SpeechOffsets {
    const amp = Number.isFinite(amplitude) ? Math.max(0, amplitude) : 0;
    const t = Number.isFinite(localMs) ? clamp(localMs, 0, unit.durationMs) : 0;
    const out: SpeechOffsets = {};
    for (const channel of unit.channels) {
        const curve = unit.path[channel];
        if (!curve) continue;
        // `+ 0` 把 -0 归一成 +0（amplitude=0/负数时调用方按 0 处理更干净）。
        out[channel] = clamp(sampleCurve(curve, t) * amp, -1, 1) + 0;
    }
    return out;
}

/** 按当前说话时间采样：取当前单元 + 本单元局部时间 + 阶段 + offset（越界自动夹到整段）。 */
export function speechPlanAt(plan: SpeechPlan, atMs: number, amplitude = 1): SpeechSample | null {
    const unit = speechUnitAt(plan, atMs);
    if (!unit) return null;
    const t = Number.isFinite(atMs) ? clamp(atMs, 0, plan.durationMs) : 0;
    const localMs = clamp(t - unit.startMs, 0, unit.durationMs);
    const phase = speechPhaseAt(unit, localMs) ?? { phase: "enter" as const, progress: 0 };
    return {
        atMs: t,
        unit,
        localMs,
        phase: phase.phase,
        phaseProgress: progressOrZero(phase.progress),
        offsets: speechUnitOffsets(unit, localMs, amplitude),
    };
}

function progressOrZero(v: number): number {
    return Number.isFinite(v) ? v : 0;
}

/** 只要 offset 的便捷版本：没有当前单元时返回空对象。 */
export function speechPlanOffsets(plan: SpeechPlan, atMs: number, amplitude = 1): SpeechOffsets {
    const sample = speechPlanAt(plan, atMs, amplitude);
    return sample ? sample.offsets : {};
}

/** 取计划的 nextHistory（下一段直接传 `history: speechHistoryFromPlan(plan)`）。 */
export function speechHistoryFromPlan(plan: SpeechPlan): SpeechHistory {
    return plan.nextHistory;
}
