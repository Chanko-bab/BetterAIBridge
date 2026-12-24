// #提线 · #动态拟真
/**
 * 动态拟真层入口。
 *
 * 只依赖 coordinate-system.json 的 DOF 事实；不接面板、不接 Go。
 * 上层（神/形状态机）把 targets / authority 传进来，这里只负责每帧怎么动。
 */

export { DynamicsLayer } from "./dynamics";
export type { DynamicsOptions } from "./dynamics";
export { MotionChain } from "./motion-chain";
export type { MotionChainInput } from "./motion-chain";
export { allDofKeys, dofExists, dynamicsConfig, validateDynamicsConfig } from "./config";
export { clamp, clamp01, rateLimit, softLimit } from "./limits";
export { springStep, tuningFor } from "./spring";
export type {
  BlinkLayerConfig,
  BlinkProfileConfig,
  BlinkShape,
  CouplingConfig,
  CouplingSourceType,
  DriverConfig,
  DriverKind,
  DynamicsConfig,
  DynamicsDebug,
  DynamicsFrame,
  DynamicsHeadBand,
  DynamicsHeadBandAxis,
  DynamicsInput,
  DynamicsMods,
  GazeChainConfig,
  GazeChainStageConfig,
  HeadEmphasisConfig,
  HeadMicroAxisConfig,
  HeadMicroConfig,
  HeadPerformanceConfig,
  LimitsConfig,
  MoodResponseConfig,
  MotionChainAttentionConfig,
  MotionChainConfig,
  MotionChainStageConfig,
  MotionChainSwayConfig,
  PerformanceProfileConfig,
  ProfileConfig,
  ProfileName,
  SmileLayerConfig,
  SpringConfig,
  SpringTuning,
} from "./types";
