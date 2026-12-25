// #身体 · #共享
import type { ProfileName } from "../../tether/dynamics";
import type { DebugEmotionKey, DebugEmotionValues } from "./debug-emotion";

export type TransitionType = "spring" | "curve" | "cut";

export interface TransitionSpec {
    type: TransitionType;
    durationMs?: number;
    ease?: string;
}

/** 形进入时的起始基底：delta 相对神/姿态偏移；transition 从当前实际姿态过渡到路径。 */
export type FormBasis = "delta" | "transition";

export interface CurveKeyframe {
    atMs: number;
    value: number;
    ease?: string;
}

/** 形三段的目标端点：回到某个神，或落在“无形”状态。 */
export type FormEndpoint = { kind: "spirit"; id: string } | { kind: "formless" };

/** 一条曲线路径可按 DOF 提供关键帧。 */
export type FormPath = Record<string, CurveKeyframe[]>;

export type FormPhase = "enter" | "stay" | "exit";

/** 形类别：动作形、神的常驻动态形、预留口型/语音形。 */
export type FormKind = "action" | "dynamic" | "speech";
/** 形的叠加层：base 归神基线，overlay 叠加在基线上。 */
export type FormLayer = "base" | "overlay";

export interface FormMotionPathScale {
    head?: number;
    capture?: number;
    body?: number;
}

export interface FormMotionStyle {
    /** 按 DOF 组缩放动态形烘焙路径；缺省 1。 */
    pathScale?: FormMotionPathScale;
    /** 缩放动态形激活时的共享运动链输出；缺省 1，允许 0..2。 */
    chainGain?: number;
}

export interface BodyAssetSpec {
    kind: "engineExpr" | "engineMotion";
    id: string;
    play: "toggle" | "once";
}

/**
 * 皮套自带资产的执行端口。BodyRuntime 只发语义（显示/播放哪个资产），
 * 不知道模型有没有这些资产；has* 返回 false 时按缺资源降级。
 */
export interface BodyAssetPort {
    hasExpression(id: string): boolean;
    hasMotion(id: string): boolean;
    /** null 表示清掉身体层占着的表情 */
    showExpression(id: string | null): void;
    /** 播放一次自带动作；resolve(true) 表示自然播完，false 表示被打断/失败 */
    playMotion(id: string): Promise<boolean>;
    stopMotion(): void;
}

export type BodyDimension = "posture" | "expression";

/** 姿态神下的一个具体姿态/神态情况；只有列出的维度由该 case 接管 */
export interface BodyCase {
    id: string;
    label: string;
    aliases?: string[];
    dimension: BodyDimension;
    /** H：头朝向，[-1,1]；仅 posture 可用 */
    head?: { x: number; y: number };
    /** G：视线中心，[-1,1]；仅 posture 可用 */
    gaze?: { x: number; y: number };
    targets?: Record<string, number>;
    transitionMs?: number;
    residualLock?: string[];
}

export interface ActiveSpirit {
    spiritId: string;
    /** 省略时使用该神的 extremeCase */
    caseId?: string;
}

export interface ActiveSpiritInfo {
    spiritId: string;
    caseId: string;
    dimension: BodyDimension;
}

export interface SpiritSpec {
    id: string;
    label: string;
    /** 神之下位神「表情」的显示名（神之表情由 face 参数组成） */
    expressionLabel?: string;
    aliases?: string[];
    targets?: Record<string, number>;
    face?: Record<string, number>;
    forms?: string[];
    expressionAsset?: string | null;
    residualLock?: string[];
    emotion?: string[];
    cases?: BodyCase[];
    /** 有 cases 时必填；setSpirit 默认取这个情况 */
    extremeCase?: string;
}

export interface FormSpec {
    id: string;
    label: string;
    aliases?: string[];
    kind?: FormKind;
    layer?: FormLayer;
    /** 该神默认常驻动态形。 */
    default?: boolean;
    /** 动态形的运动风格参数（仅 kind="dynamic" 可用）。 */
    motion?: FormMotionStyle;
    mode?: "offset" | "absolute";
    /** 逐提线的应用口径覆盖：absolute 为绝对目标值（不叠 rest/基线），缺省沿用 mode。 */
    valueModes?: Record<string, "absolute" | "offset">;
    /** 动态形每循环重采样目标点的范围；只在动态 stay.loop 上生效。 */
    cycleTargets?: DynamicCycleTargetSpec;
    /** 缺省时按 mode 推断：absolute→transition，其余→delta。 */
    basis?: FormBasis;
    /** 旧格式入端点；三段格式用 from。 */
    enter: { fromSpirit?: string; from?: FormEndpoint; how: TransitionSpec; path?: FormPath };
    /** 三段格式的停留段。 */
    stay?: { path?: FormPath; durationMs?: number; loop?: boolean };
    /** 旧格式出端点；三段格式用 to。 */
    exit: { toSpirit?: string; to?: FormEndpoint; how: TransitionSpec; path?: FormPath };
    /** 旧格式的整条曲线。 */
    curves?: FormPath;
    /** 旧格式时长；三段格式由各段决定。 */
    durationMs?: number;
    loop?: boolean;
    residualLock?: string[];
    asset?: BodyAssetSpec;
}

/** 动态形进入时抽一次的自然变体（只影响幅度、速度、停留；不是失误/事件）。 */
export interface DynamicVariationRange {
    amplitude?: [number, number];
    tempo?: [number, number];
    hold?: [number, number];
}

export type DynamicVariationSpec = DynamicVariationRange;

/** 某次进入动态形时采到的值；只用于该次挂载，不改变全局缓存。 */
export interface DynamicSample {
    amplitude: number;
    tempo: number;
    hold: number;
}

/**
 * 每循环目标点采样：回到 0 后，在神的“方向范围 × 距离范围”内重新找一个点。
 * 最终通道倍率 = distance × channels[通道]；channels 必须是正倍率，方向符号由 raw 曲线自身携带。
 */
export interface DynamicCycleTargetSpec {
    /** 整体距离倍率；省略为 1。最终走多远是 distance 与通道倍率的乘积。 */
    distance?: [number, number];
    /** 逐通道方向比例（必须 >0）；未列出的通道保持 1。 */
    channels?: Record<string, [number, number]>;
}

/** 某次循环实际抽到的目标点；channels 已乘上 distance 并受动态 raw 上限约束。 */
export interface DynamicCycleSample {
    /** 第几个循环（进入后的首个循环为 0）。 */
    index: number;
    distance: number;
    channels: Record<string, number>;
}

export interface FaceSpec {
    id: string;
    label: string;
    aliases?: string[];
    /** 纯资产表情脸可以省略 targets */
    targets?: Record<string, number>;
    /** 皮套自带表情（只能是 engineExpr + toggle） */
    asset?: BodyAssetSpec;
}

/** 新主界面的一级神：12 个情绪 + 1 个平静状态，只做分组与默认态。 */
export interface EmotionSpiritSpec {
    id: string;
    label: string;
    kind: "emotion" | "calm";
    aliases?: string[];
    /** 默认观感使用的旧风格库基座。 */
    baseStyle: string;
    /** 默认常驻动态形（属于 baseStyle）。 */
    defaultDynamic: string;
    /** 默认表情下位神，必须归属本神且 styleId === baseStyle。 */
    defaultExpression: string;
    /** 默认姿态下位神，必须归属本神且 styleId === baseStyle。 */
    defaultPosture: string;
    /** 视觉展示顺序。 */
    lowerSpirits: string[];
}

/** 视觉层的一个下位神条目，只引用旧风格 + case，不复制参数。 */
export interface LowerSpiritSpec {
    id: string;
    label: string;
    emotionId: string;
    styleId: string;
    caseId: string;
    visualDimension: BodyDimension;
    technicalDimension: BodyDimension;
    aliases?: string[];
    /** 可选：覆盖源风格的默认动态形。 */
    dynamicId?: string;
    provenance: "directory" | "authored";
    sourceDir?: string;
    sourceFile?: string;
}

/** 姿态下位神 × 表情下位神的独立组合实体；不再从 baseStyle 偷带整张旧脸。 */
export interface StackSpiritSpec {
    id: string;
    label: string;
    aliases?: string[];
    /** 可选：仅用于分组/过滤，不强制等于 lower 的 emotionId。 */
    emotionId?: string;
    postureId: string;
    expressionId: string;
    /** 可选：显式体态基座；缺省即只叠加姿态+表情两层。 */
    baseStyle?: string;
    /** 可选：显式动态形；缺省不挂动态形。 */
    dynamicId?: string;
    tags?: string[];
}

export interface BodyCatalog {
    version: 1;
    spirits: SpiritSpec[];
    forms: FormSpec[];
    faces: FaceSpec[];
    /** 情绪神分组；旧目录缺省时保持旧行为。 */
    emotionSpirits?: EmotionSpiritSpec[];
    /** 视觉下位神视图；旧目录缺省时保持旧行为。 */
    lowerSpirits?: LowerSpiritSpec[];
    /** 姿态×表情叠加神；缺省时保持旧行为。 */
    stackSpirits?: StackSpiritSpec[];
}

/** 嘴型唯一判据：tts/preview 说话通道、action（身体/动作写嘴型）、suppressed（独显/静态核对中说话被压制为闭合）。 */
export type MouthOwner = "tts" | "preview" | "action" | "suppressed";

/** 请求来源：debug 调试面板/强制抢占；manual 手动/模型命令；auto 自动选神与自动动作。 */
export type BodyRequestSource = "debug" | "manual" | "auto";

/** 统一拒绝码（调试/自定义入口仍可传其它字符串）。 */
export type BodyRejectCode =
    | "priority"
    | "foreground_busy"
    | "busy"
    | "transition_in_progress"
    | "solo"
    | "library_unavailable"
    | "speech_compile"
    | "superseded"
    | "round_replay";

/** 待执行意图（入队前形态，seq 由 runtime 赋）：前景动作/legacy 形、基底换神/情绪/低态共用同一队列。 */
export type PendingIntentDraft =
    | { kind: "action"; id: string; priority: number; source: BodyRequestSource; ignorePolicy?: boolean }
    | { kind: "legacyForm"; id: string; priority: number; source: BodyRequestSource }
    | { kind: "emotion"; id: string; priority: number; source: BodyRequestSource }
    | { kind: "spirit"; id: string; priority: number; source: BodyRequestSource }
    | { kind: "low"; priority: number; source: BodyRequestSource };

/** 队列中的完整意图：按 (priority, seq) 排序。 */
export type PendingIntent = PendingIntentDraft & { seq: number };

/** 队列只读视图（snapshot/debugState 用）。 */
export interface PendingQueueItem {
    kind: PendingIntent["kind"];
    id?: string;
    priority: number;
    source: BodyRequestSource;
    ignorePolicy?: boolean;
    seq: number;
}

export interface BodySnapshot {
    spirit: string;
    /** 当前有效风格基座；legacy 选择与 spirit 相同。 */
    style?: string;
    /** 当前情绪神 ID（仅情绪层激活时）。 */
    emotionSpirit?: string;
    /** 当前视觉呈现情绪神（形内 visualSpirit 覆盖时为被覆盖神，未覆盖时同 emotionSpirit）。 */
    visualEmotionSpirit: string | null;
    /** 当前叠加神 ID（仅叠加神激活时）。 */
    stackSpirit?: string;
    /** 当前激活的下位神 ID（默认表情也会出现在这里）。 */
    lowerSpirits?: string[];
    /** case 模式下当前激活的神/情况；legacy 目录可省略 */
    activeSpirits?: ActiveSpiritInfo[];
    form: string | null;
    formElapsedMs?: number;
    formPhase?: FormPhase;
    formBasis?: FormBasis;
    formKind?: FormKind;
    formLayer?: FormLayer;
    /** 三段切换途中、不持有任何神的“无形”状态。 */
    formless?: boolean;
    /** 当前形库前景形（动作/说话）；底层神与下位神仍保持逻辑状态。 */
    libraryForm?: { templateId: string; kind: "action" | "speech"; label: string } | null;
    /** 本次动态形挂载抽到的自然变体；没有动态形或未启用随机时为 null。 */
    dynamicSample?: DynamicSample | null;
    /** 当前循环的目标点（每次回到 0 后重新抽样）；未启用时为 null。 */
  dynamicCycle?: DynamicCycleSample | null;
  /** 按神动态逻辑当前模式（旧动态形 id 保留在 form，模式细节在此）。 */
  dynamicMode?: {
    spiritId: string;
    modeId: string;
    modeLabel: string;
    reason: string;
    layerPhase: "enter" | "stay";
    index: number;
  } | null;
  /** 文本说话行为层诊断：按语音时间取样的当前单元/阶段；旧 overlay 兜底时为空。 */
  speechBehavior?: {
    phase: "enter" | "stay" | "exited";
    atMs: number;
    unitIndex: number;
    unitId: string;
    kind: string;
    label: string;
    unitPhase: string;
    enterProgress: number;
    active: boolean;
    planDurationMs: number;
    units: number;
  } | null;
  /** 真实语音/模拟说话是否开启说话叠加层。 */
    speechActive?: boolean;
    /** 当前说话源：tts 优先于 preview；none 表示两槽皆空。 */
    speechSource?: "tts" | "preview" | "none";
    /** 两个说话槽各自的独立开关状态（F6）：TTS 优先占用嘴型/叠加，但不会掩盖预览槽的开关。 */
    speechSlots?: { tts: boolean; preview: boolean };
    /** 嘴型所有权：说话通道 / 身体动作 / 独显或静态核对下的强制闭合。 */
    mouthOwner?: MouthOwner;
    /** TTS 说话叠加层诊断：与前景形、独显、低态可同时存在。 */
    speechOverlay?: { templateId: string; energy: number };
    /** 说话身体叠加增益 0..1（仅 11 条身体提线；嘴型由 speechSource/mouthOwner 决定，不受此增益影响）。 */
    speechBodyGain?: number;
    /** 正在前往的目标神（包括无形过渡中）。 */
    switchTo?: string;
    /** 情绪神换神过渡（三阶段）中的诊断信息。 */
    transition?: {
        targetEmotionId: string;
        elapsedMs: number;
        totalMs: number;
        headNear: boolean;
        eyeNear: boolean;
        pTrigger: number;
    } | null;
    lastReject?: { code: string; reason: string; priority?: number; source?: BodyRequestSource; id?: string } | null;
    /** 待执行队列只读快照（不改动队列）。 */
    pendingQueue?: PendingQueueItem[];
    /** 同神内慢漂移的状态（不换神）。 */
    drift?: { from: string; to: string; elapsedMs: number; durationMs: number };
    scale: number;
    profile: ProfileName;
    expressionAsset?: string | null;
    /** 本轮因模型缺能力而降级的资产（expr:xxx / motion:xxx） */
    degradedAssets?: string[];
    /** 当前模型缺失的 DOF（lineId.key）：运行期跳过，不写入参数 */
    missingDofs?: string[];
    /** 当前通过别名/标定改绑的 DOF：std 是冻结表名，param 是实际写入名 */
    mappedAliases?: Array<{ key: string; std: string; param: string }>;
    takeover: "none" | "manual" | "probe";
    face: string | null;
    /** 调试独显层：仅显示该维度，其余层静止。 */
    soloLayer?: "posture" | "expression" | null;
    /** 当前是否处于无神低态（全情绪 <5000；主播档可能低头）。 */
    lowState?: boolean;
    /** 自动选神状态（生产/调试用）。 */
    autoSpirit?: boolean;
    /** 静态提线核对：暂停动态形与自动选神，H/G 满幅、不经过 p。 */
    inspectHold?: boolean;
    manualOverride?: boolean;
    policyBaseline?: { kind: "low" | "calm" | "emotion"; spiritId: string | null; primaryEmotion?: DebugEmotionKey; primaryValue?: number } | null;
}

export interface BodyRuntimeOptions {
    catalog?: BodyCatalog;
    initialSpirit?: string;
    initialSpiritPriority?: number;
    profile?: ProfileName;
    emotionIntensity?: number;
    traitBias?: number;
    isDofAvailable?: (dofKey: string) => boolean;
    /** 皮套自带资产通道；缺省即视为模型没有资产（全部降级） */
    assets?: BodyAssetPort;
    /** 无形过渡时长（ms），默认 220。 */
    formlessMs?: number;
    /** 神动态化 idle 层；true 用默认参数，false/缺省关闭。 */
    idle?: boolean | import("../forms/idle-layer").IdleLayerOptions;
    /** 初始情绪向量；提供后行为幅度替代旧 intensity。 */
    emotions?: DebugEmotionValues;
    /** 是否启用情绪主导自动选神。 */
    autoSpirit?: boolean;
    /** 是否挂载每神默认动态形；缺省启用。 */
    dynamicForms?: boolean;
    /** 下位抽签随机源（测试注入；生产用 Math.random）。 */
    rng?: () => number;
    /** 动态形进入时抽自然变体用的独立随机源；不与 rng / DynamicsLayer 共流。缺省不启用（测试/旧装配保持确定）。 */
    dynamicRng?: () => number;
    /** 平静专属动作调度：空闲多久后抽一个动作，默认 45~75s。 */
    calmActionIntervalMs?: [number, number];
    /** 平静专属自动动作候选；缺省使用内置轻动作集。 */
    calmActionIds?: string[];
    /** 非平静情绪神自动动作间隔（ms），默认 [30000, 60000]。 */
    autoActionIntervalMs?: [number, number];
    /** 非平静自动动作候选；缺省使用当前神/档位允许的全部动作。 */
    autoActionIds?: string[];
    /** 说话形编译入口（测试/调试可注入失败实现）；缺省使用真实 compileLibraryForm。 */
    compileSpeech?: (
        kind: "action" | "speech",
        templateId: string,
        profile: ProfileName,
        spiritId: string | null,
        options?: { ignorePolicy?: boolean },
    ) => import("../forms/form-library").CompiledLibraryForm | null;
}

export interface BodyRequestOptions {
    priority?: number;
    /** 请求来源；缺省为 "manual"。 */
    source?: BodyRequestSource;
    /** 仅 source === "debug" 时生效：允许立即中止当前前景形/过渡并执行本次请求。 */
    allowPreempt?: boolean;
    /** 调试入口：忽略神的动作倾向策略，直接编译并播放形。 */
    ignorePolicy?: boolean;
    /** 下位神取静态 H/G 核对：不挂动态形、不走情绪 p，直到退出或切到其他命令。 */
    staticPose?: boolean;
}

/** 调试面板动作/强制 legacy 形：debug 来源，可抢占当前前景（不清队列），并绕过动作倾向策略。 */
export const DEBUG_ACTION_OPTIONS: BodyRequestOptions = {
    priority: 0,
    source: "debug",
    allowPreempt: true,
    ignorePolicy: true,
};

/** 调试面板换神/情绪请求：debug 来源，可抢占当前前景（不清队列）。 */
export const DEBUG_BASE_OPTIONS: BodyRequestOptions = {
    priority: 0,
    source: "debug",
    allowPreempt: true,
};

/** 调试调试面板进入前的身体状态快照，关闭时原样恢复。 */
export interface BodyDebugRestore {
    spirit: string;
    style?: string;
    emotionSpirit?: string;
    lowerSpirits?: string[];
    spiritPriority: number;
    activeSpirits?: ActiveSpirit[];
    form: string | null;
    formPriority?: number | null;
    face: string | null;
    emotions?: DebugEmotionValues | null;
    autoSpirit?: boolean;
}
