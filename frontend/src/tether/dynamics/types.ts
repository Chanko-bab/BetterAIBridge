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
  blink: ["value"],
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
  /** 眨眼间隔倍率（>1 更稀）。 */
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
  /** 是否采样常驻驱动（呼吸/眨眼/视线/重心）；false 时驱动按 0 记，不推进相位。缺省 true。 */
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
