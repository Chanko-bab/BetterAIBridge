/**
 * 输入映射（最小集）：屏幕/region 像素 ↔ du 几何值。
 * 见 提线底层二维坐标系-运行时接线-设计.md §3.3。
 *
 * 约定：
 * - region 中心 = ActiveFrame 中心（原点）。
 * - 比例：**按目标 DOF 自身的 range 换算**（指针到 region 边 → 该 DOF 到满幅）。详见下方说明。
 * - 直接线性映射，不做平滑/治理（lerpExp / saccade / tanh 均属上层，本期不做）。
 * - 不夹制：越界几何值由 CoordRuntime.setDof 夹到 range。
 *
 * 为什么是 DOF range 而不是 ActiveFrame 的 ±60/±40：
 * ActiveFrame 是 120×80du 的**画面框**，而捕线是一个半径 20du 的圆 —— 「边为准」意味着
 * 指针到 region 边时，圆的**边**贴到 region 边，圆心只能走到 ±(60−20)=±40 / ±(40−20)=±20，
 * 这正是 coordinate-system.json 里 CaptureLine 的冻结 range。所以：
 *     指针 px → du 的比例 = DOF 的 range / region 半宽，
 * 这样指针位移与形象位移才 1:1（旧实现固定用 60/40，导致 x 1.5×、y 2.0× 且 2/3 处饱和）。
 */
import { dofByKey, type CoordState } from "./coordinateSystem";
import type { LineId } from "./types";

export interface RegionSpec {
  /** region 中心 x（屏幕像素） */
  cx: number;
  /** region 中心 y（屏幕像素） */
  cy: number;
  /** region 半宽（屏幕像素） */
  halfW: number;
  /** region 半高（屏幕像素） */
  halfH: number;
}

/** 某个 DOF 的半量程（缺省 ±60/±40：ActiveFrame 框，仅作兜底）。 */
function halfRanges(lineId: LineId): { x: number; y: number } {
  const x = dofByKey(lineId, "x");
  const y = dofByKey(lineId, "y");
  return {
    x: x ? Math.max(Math.abs(x.range[0]), Math.abs(x.range[1])) : 60,
    y: y ? Math.max(Math.abs(y.range[0]), Math.abs(y.range[1])) : 40,
  };
}

/** 屏幕像素 → du（原点 = region 中心；屏幕 y 向下为正，du y 向上为正，故 y 取负）。 */
export function pxToDu(px: number, py: number, region: RegionSpec, lineId: LineId): { x: number; y: number } {
  const half = halfRanges(lineId);
  return {
    x: ((px - region.cx) / region.halfW) * half.x,
    y: -((py - region.cy) / region.halfH) * half.y,
  };
}

/** du → 屏幕像素（调试叠层反推用；y 反向）。 */
export function duToPx(dx: number, dy: number, region: RegionSpec, lineId: LineId): { x: number; y: number } {
  const half = halfRanges(lineId);
  return {
    x: region.cx + (dx / half.x) * region.halfW,
    y: region.cy - (dy / half.y) * region.halfH,
  };
}

/** 头捕位置 → CaptureLine.x/y（真身位置）。 */
export function mapHeadCapture(px: number, py: number, region: RegionSpec): CoordState {
  const { x, y } = pxToDu(px, py, region, "CaptureLine");
  return { CaptureLine: { x, y } };
}

/** 头部角（头线位置）→ HeadLine.x/y。 */
export function mapHeadAngle(px: number, py: number, region: RegionSpec): CoordState {
  const { x, y } = pxToDu(px, py, region, "HeadLine");
  return { HeadLine: { x, y } };
}

/** 视线位置 → EyeLine.x/y。 */
export function mapGaze(px: number, py: number, region: RegionSpec): CoordState {
  const { x, y } = pxToDu(px, py, region, "EyeLine");
  return { EyeLine: { x, y } };
}
