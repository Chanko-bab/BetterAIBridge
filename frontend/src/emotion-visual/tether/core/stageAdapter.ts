// #提线 · #坐标系
/**
 * BAB薄壳（stageAdapter）：把 live2d-stage.ts 的模型写参能力
 * 桥接成 CoordRuntime 需要的 RuntimeHost。
 * 见 提线底层二维坐标系-运行时接线-设计.md §3 / §3.2。
 *
 * 定位：纯能力桥接，不掺几何/映射/平滑。
 * 接入点（P3 一次性切断）：替换 live2d-stage.ts 的 `new Tether` 段，
 * 用本模块 + CoordRuntime 接管模型写参。
 */

import type { RuntimeHost } from "../runtime/runtime";

/** 模型侧最小能力（由 live2d-stage.ts 提供）。 */
export interface StageModel {
  /** 参数是否存在（真实模型用 getParameterIndex + 回读 id 校验）。 */
  hasParam(id: string): boolean;
  /** 写一个参数值（真实模型 setParameterValueById）。 */
  writeParam(id: string, value: number): void;
  /**
   * 整体位移（捕线 x/y 的 target="stage" 兜底）。
   * 若模型有 PositionX/ParamPositionX1/ParamPositionX 参数，此处应写参而非移动整体；
   * 该选择属于 live2d-stage.ts 的 setOffset 实现，本模块只负责转发。
   */
  setOffset?(x: number, y: number): void;
}

/** 把模型侧能力包成 RuntimeHost（唯一职责：能力桥接）。 */
export function makeStageAdapter(model: StageModel): RuntimeHost {
  return {
    hasParam: model.hasParam,
    writeParam: model.writeParam,
    setOffset: model.setOffset,
  };
}
