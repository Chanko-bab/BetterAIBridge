// #提线 · #动态拟真
/**
 * 动态拟真（dynamics）的纯类型定义。
 *
 * 坐标系事实仍来自 `tether/coordinate-system.json`；本层只处理归一化 DOF 值：
 * 所有方向 / 幅度 / 预算都在归一化空间 [-1,1] 里定义，落到参数由 resolve 负责。
 */

export type ProfileName = "realistic" | "anime" | "streamer";

export type DriverKind = "breath" | "blink" | "gaze" | "weight" | "idle";

export const DRIVER_CHANNELS: Record<DriverKind, string[]> = {
  breath: ["value"],
  // value = 闭合强度指令（0..2.5，>1 为强调闭眼）；smile = 笑眼通道（0..1，仅表演档会输出非零）
  blink: ["value", "smile"],
  gaze: ["x", "y"],
  weight: ["value"],
  idle: ["bodyX", "bodyY", "captureDepth", "blink"],
};

export interface BreathDriverConfig {
  id: string;
  kind: "breath";
  period: [number, number];
  amp: number;
  jitter?: number;
}

export interface BlinkDriverConfig {
  id: string;
  kind: "blink";
  interval: [number, number];
  durationMs: number;
  doubleProb: number;
  amp: number;
}

/**
 * 情绪/语音响应配置：value = clamp(base + Σ coef × 输入, min, max)。
 * 输入为 0..1 的 arousal / speaking / speech 与 -1..1 的 energy / tension / warmth / low / dominance。
 * 省略的系数按 0；min 缺省 0.2，max 缺省 2.5。
 */
export interface MoodResponseConfig {
  base: number;
  arousal?: number;
  energy?: number;
  tension?: number;
  warmth?: number;
  low?: number;
  dominance?: number;
  /** 语音能量 0..1（TTS / 预览说话中）。 */
  speech?: number;
  /** 是否正在说话 0..1。 */
  speaking?: number;
  min?: number;
  max?: number;
}

/** 眨眼波形：blink=直线闭合再睁开；soft=缓起缓落的轻波；squint=快压、保持、缓放。 */
export type BlinkShape = "blink" | "soft" | "squint";

/**
 * 单个眨眼层（常驻微动层 / 偶发大强调层各自一份）。
 * 两次动作的间隔、时长、幅度、保持、连眨概率、波形与情绪响应全部独立配置。
 */
export interface BlinkLayerConfig {
  /** 上一动作结束到下一动作开始的间隔（秒，绝对区间；旧档位标量不再二次相乘）。 */
  interval: [number, number];
  /** 单次动作总时长（毫秒）。 */
  durationMs: [number, number];
  /**
   * 闭眼/眯眼闭合强度范围（乘 profile.amplitude 与 gain 后作为 driver:blink.value 输出，夹到 2.5）。
   * 微动层通常 0.1–0.5；强调层可 > 1，用较高原始强度穿过软预算，使眼线真正接近全闭。
   */
  amp: [number, number];
  /** 动作结束后再接一次同层眨眼的概率；省略 0。 */
  doubleProb?: number;
  /** 连眨前的等待（毫秒）；省略 120（沿用旧连眨）。 */
  doubleDelayMs?: number;
  /** 首次动作前等待 = interval × 该倍率；省略 0.6（沿用旧实现）。 */
  firstDelay?: number;
  /** 闭眼峰值保持（毫秒，运行时夹到总时长的 60%）；省略 0。 */
  holdMs?: [number, number];
  /** 非保持段中“闭合/下压”占比；省略 0.35（沿用旧眨眼形状）。 */
  closeRatio?: number;
  /** 波形；省略 blink。 */
  shape?: BlinkShape;
  /** 节奏倍率（>1 更快）；省略 1。 */
  pace?: MoodResponseConfig;
  /** 幅度倍率；省略 1。 */
  gain?: MoodResponseConfig;
}

/** 档位眨眼配方：至少提供一层；有 performance.blink 后不再走旧单层眨眼。 */
export interface BlinkProfileConfig {
  micro?: BlinkLayerConfig;
  macro?: BlinkLayerConfig;
}

/** 笑眼层（主播档）：缓慢抬起/保持/回落的笑眼驱动；省略则该档不输出 smile 通道。 */
export interface SmileLayerConfig {
  interval: [number, number];
  amp: [number, number];
  riseMs: [number, number];
  holdMs: [number, number];
  fallMs: [number, number];
  firstDelay?: number;
  pace?: MoodResponseConfig;
  gain?: MoodResponseConfig;
}

/** 头部常驻微动单轴：正弦微摆的振幅范围与周期范围。 */
export interface HeadMicroAxisConfig {
  /** 归一化 DOF 振幅范围。 */
  amp: [number, number];
  /** 周期范围（秒）。 */
  period: [number, number];
}

export interface HeadMicroConfig {
  x?: HeadMicroAxisConfig;
  y?: HeadMicroAxisConfig;
}

/**
 * 偶发头部强调动作：按权重随机选 x（偏头/回正）、y（点头/仰头）、tilt（歪头），
 * 缓起 → 保持 → 缓落，再回到常驻微动。
 */
export interface HeadEmphasisConfig {
  interval: [number, number];
  /** 头部 x/y 强调峰值范围（归一化 DOF，方向随机）。 */
  amp: [number, number];
  riseMs: [number, number];
  holdMs: [number, number];
  fallMs: [number, number];
  /** 三类手势概率，和为 1。 */
  gestures: { x: number; y: number; tilt: number };
  /** 歪头峰值范围（归一化 CaptureLine.tilt）；省略时用 amp。 */
  tiltAmp?: [number, number];
  firstDelay?: number;
}

/**
 * 头部表演层：常驻微动 + 偶发强调，两者独立配置；省略则该档不产生额外头部节律
 * （只保留 MotionChain 原有的视线/重心链）。
 */
export interface HeadPerformanceConfig {
  micro?: HeadMicroConfig;
  emphasis?: HeadEmphasisConfig;
  /** 表演跟随：头部 x → CaptureLine.x、头部 y → CaptureLine.depth；系数 0..1，缺省 0。 */
  follow?: { captureX?: number; captureDepth?: number };
  /** 表演层的情绪/语音响应：amp 乘微动与强调振幅，pace 乘节奏（>1 更快）。 */
  reactivity?: { amp?: MoodResponseConfig; pace?: MoodResponseConfig };
}

/** 每档独立的表演配方；整体省略 = 该档完全沿用旧常驻驱动与旧 MotionChain 行为。 */
export interface PerformanceProfileConfig {
  blink?: BlinkProfileConfig;
  head?: HeadPerformanceConfig;
  smile?: SmileLayerConfig;
}

export interface GazeDriverConfig {
  id: string;
  kind: "gaze";
  interval: [number, number];
  amp: [number, number];
  drift: [number, number];
  driftPeriod: [number, number];
  saccadeMs: [number, number];
}

export interface WeightDriverConfig {
  id: string;
  kind: "weight";
  period: [number, number];
  amp: [number, number];
  jitter?: number;
}

export interface IdleEventConfig {
  /** 两次随机事件之间的静置间隔（秒）。 */
  interval: [number, number];
  /** 随机事件峰值振幅（归一化）；方向在事件开始时随机。 */
  amp: [number, number];
  riseMs: [number, number];
  holdMs: [number, number];
  fallMs: [number, number];
  /** 事件附带一次随机眨眼脉冲的概率。 */
  blinkProb: number;
  blinkDelayMs: [number, number];
  /** 捕线横向跟随身线的比例，同向。 */
  captureShift: number;
  /** 捕线后仰深度相对 |身线| 的比例。 */
  captureBack: number;
  /** 随机事件中选择竖直事件的比例；省略按 0.45。 */
  verticalProb?: number;
  /** 竖直随机事件峰值振幅（归一化）；省略复用 amp。 */
  verticalAmp?: [number, number];
  /** 竖直事件前后倾相对竖直位移的比例；正向上对应后仰。 */
  verticalBack?: number;
}

export interface IdleDriverConfig {
  id: string;
  kind: "idle";
  /** 常态慢摆周期（秒）。 */
  period: [number, number];
  /** 常态慢摆振幅（归一化）。 */
  amp: number;
  jitter?: number;
  event: IdleEventConfig;
}

export type DriverConfig =
  | BreathDriverConfig
  | BlinkDriverConfig
  | GazeDriverConfig
  | WeightDriverConfig
  | IdleDriverConfig;

/** `from` 支持 `driver:<id>[.<channel>]`、`line:<lineId>.<dofKey>`。 */
export type CouplingSourceType = "velocity" | "position";

export interface CouplingConfig {
  from: string;
  to: string;
  coef: number;
  cap?: number;
  delayMs?: number;
  type?: CouplingSourceType;
  tauMs?: number;
}

export interface SpringTuning {
  omega: number;
  zeta: number;
}

export interface SpringConfig {
  default: SpringTuning;
  byLine?: Record<string, SpringTuning>;
  byDof?: Record<string, SpringTuning>;
}

export interface LimitsConfig {
  defaultBudget: number;
  budgets?: Record<string, number>;
  defaultRate: number;
  rates?: Record<string, number>;
  /** 速度归一用的参考速度（归一化单位 / 秒）。 */
  refSpeed: number;
}

export interface GazeChainStageConfig {
  /** 相对上一阶段的增益。 */
  gain: number;
  /** 相对上一阶段的延迟（毫秒）。 */
  delayMs: number;
  /** 本阶段输出的绝对值上限。 */
  cap: number;
}

export interface GazeChainConfig {
  /** 视线驱动源 id（必须是 gaze 类型）。 */
  driver: string;
  /** 眼线舒适阈值（0..1）：阈值以内只动眼，超出部分才牵动头。 */
  threshold: number;
  head: GazeChainStageConfig;
  capture: GazeChainStageConfig;
  body: GazeChainStageConfig;
}

export interface MotionChainStageConfig {
  gain: number;
  delayMs: number;
  cap: number;
}

export interface MotionChainAttentionConfig {
  /** 视线驱动源 id（必须是 gaze 类型）。 */
  driver: string;
  /** 阈值以内只动眼，超出部分才牵动头。 */
  threshold: number;
  head: { x: MotionChainStageConfig; y: MotionChainStageConfig };
  capture: {
    x: MotionChainStageConfig;
    y: MotionChainStageConfig;
    depth: MotionChainStageConfig;
  };
}

export interface MotionChainSwayConfig {
  /** 重心驱动源 id（必须是 weight 类型）。 */
  driver: string;
  head: { x: MotionChainStageConfig };
  capture: { x: MotionChainStageConfig };
}

export interface MotionChainConfig {
  attention: MotionChainAttentionConfig;
  sway: MotionChainSwayConfig;
}

export interface ProfileConfig {
  /** 驱动源振幅倍率。 */
  amplitude: number;
  /** 呼吸周期倍率（>1 更慢）。 */
  breathPeriod: number;
  /** 眨眼间隔倍率（>1 更稀）；仅在档位未提供 performance.blink 的旧单层眨眼里生效。 */
  blinkInterval: number;
  gazeActivity: number;
  weight: number;
  /** 弹簧固有频率倍率。 */
  omega: number;
  /** 阻尼比倍率。 */
  zeta: number;
  /** 自主残差预算倍率。 */
  budget: number;
  /** 目标变化速率倍率。 */
  rate: number;
  /** 无外部干预时身线/捕线常驻摆动的振幅倍率；省略按 1。 */
  idle?: number;
  /** 常驻摆动周期倍率（>1 更慢）；省略按 1。 */
  idlePeriod?: number;
  /**
   * 本档表演配方（分层眨眼 / 头部节律 / 笑眼）；省略 = 沿用旧单层眨眼与旧 MotionChain 行为。
   * 旧配置没有该字段时完全兼容；三档可各自给出不同形状、节奏与层次，而不是共享标量。
   */
  performance?: PerformanceProfileConfig;
}

export interface DynamicsConfig {
  version: number;
  defaultProfile: ProfileName;
  profiles: Record<ProfileName, ProfileConfig>;
  drivers: DriverConfig[];
  couplings: CouplingConfig[];
  gazeChain?: GazeChainConfig;
  motionChain?: MotionChainConfig;
  spring: SpringConfig;
  limits: LimitsConfig;
  velocityTauMs: number;
}

export interface DynamicsMods {
  /** 唤醒度 0..1；缺省 0.5。 */
  arousal?: number;
  /** 效价 -1..1。 */
  valence?: number;
  /** 以下行为潜变量均为 -1..1，缺省 0。 */
  energy?: number;
  tension?: number;
  warmth?: number;
  low?: number;
  dominance?: number;
  /** 语音能量 0..1（TTS / 预览说话）；缺省 0。仅表演层（主播档等）可调。 */
  speech?: number;
  /** 是否正在说话 0..1；缺省 0。 */
  speaking?: number;
}

/** 头线允许带单轴范围（归一化 DOF 空间）。 */
export interface DynamicsHeadBandAxis {
  min: number;
  max: number;
}

/** HeadLine.x/y 输出允许带；缺省轴不裁剪。 */
export interface DynamicsHeadBand {
  x?: DynamicsHeadBandAxis;
  y?: DynamicsHeadBandAxis;
}

export interface DynamicsInput {
  /** 语义层（神/形/自动机）给的归一化目标 S。缺省 0（静止基线）。 */
  targets?: Record<string, number>;
  /** 自主残差权威：1 = 允许牵动，0 = 锁住；缺省 1。 */
  authority?: Record<string, number>;
  profile?: ProfileName;
  mods?: DynamicsMods;
  /** 是否采样常驻驱动（呼吸/眨眼/视线/重心）与头部表演层；false 时按 0 记、不推进相位。缺省 true。 */
  drivers?: boolean;
  /** 运动链整体增益（0..2），缺省 1；来自当前动态形的 motion.chainGain。 */
  motionChainGain?: number;
  /** 仅缩放 MotionChain 写入 HeadLine.x/y 的 rawP；缺省 1，范围 0..1。 */
  motionHeadGain?: number;
  /** HeadLine.x/y 最终输出允许带；缺省不裁剪。 */
  headBand?: DynamicsHeadBand;
}

/** 调试快照：归一化 DOF 空间的最终值、残差、目标、权威与驱动采样。 */
export interface DynamicsDebug {
  enabled: boolean;
  profile: ProfileName;
  time: number;
  values: Record<string, number>;
  residual: Record<string, number>;
  desired: Record<string, number>;
  authority: Record<string, number>;
  drivers: Record<string, Record<string, number>>;
  /** 头线 MotionChain 增益（调试快照用）。 */
  motionHeadGain?: number;
  /** 当前头线允许带；null 或缺省 = 不裁剪。 */
  headBand?: DynamicsHeadBand | null;
}

export interface DynamicsFrame {
  /** 每 DOF 最终归一化值（含基线、耦合与弹簧）。 */
  values: Record<string, number>;
  /** 本帧实际施加的自主残差 P*。 */
  residual: Record<string, number>;
  /** 弹簧的目标（已限速）。 */
  desired: Record<string, number>;
  authority: Record<string, number>;
  drivers: Record<string, Record<string, number>>;
  profile: ProfileName;
  time: number;
}
