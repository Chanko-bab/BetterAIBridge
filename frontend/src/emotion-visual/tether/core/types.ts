// #提线 · #坐标系
/**
 * 类型再导出：消费层只依赖基础层定义（单一类型来源）。
 * 详见 提线底层二维坐标系-设计.md §7 / 提线底层二维坐标系-消费层-设计.md §6.1。
 */
export type {
  FrameSpec,
  LineSpec,
  LineId,
  FrameId,
  Vec2,
  Dof,
  DofKind,
  DofTarget,
  ParamRef,
  LineShape,
} from "./base";
