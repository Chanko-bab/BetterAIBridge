// #提线 · #坐标系
/**
 * 眼线的世界坐标换算。
 *
 * 内部 EyeLine 的几何值仍然是相对眼位 E（ParamEyeBallX/Y 的量纲），
 * 但在活线（ActiveFrame）上眼线的语义位置是 G = H + E。
 * 内部眼位是相对头线的 E：拖头时保持 E 不变，眼线随头线一起平移；
 * 拖眼时保持 G 跟手，E 到达相对边界后由头线补足剩余位移。
 */
import { cs, dofByKey } from "./coordinateSystem";
import type { LineId } from "./types";

export interface Vec2 {
  x: number;
  y: number;
}

export interface EyeWorldState {
  head: Vec2;
  eye: Vec2;
  world: Vec2;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function rangeOf(lineId: LineId, dofKey: "x" | "y"): [number, number] {
  const dof = dofByKey(lineId, dofKey);
  return dof ? dof.range : ([-60, 60] as [number, number]);
}

/** 头线的几何活动范围（±30 / ±20 du）。 */
export function headLimits(): { x: [number, number]; y: [number, number] } {
  return { x: rangeOf("HeadLine", "x"), y: rangeOf("HeadLine", "y") };
}

/** 眼睛相对头线中心的几何范围（头线框半宽/半高减眼点半径：±28 / ±18 du）。 */
export function eyeLimits(): { x: [number, number]; y: [number, number] } {
  return { x: rangeOf("EyeLine", "x"), y: rangeOf("EyeLine", "y") };
}

/** 眼睛灰点在活线中的世界范围：活线半宽/半高减眼点半径（±58 / ±38 du），
 * 亦即头线最大位移 ±30/±20 与眼线相对边界 ±28/±18 之和。 */
export function eyeWorldLimits(): { x: [number, number]; y: [number, number] } {
  const frame = cs.frames.ActiveFrame;
  const eye = cs.lines.find((l) => l.id === "EyeLine");
  const radius = typeof eye?.size === "number" ? eye.size : 2;
  const halfX = Math.max(0, frame.size.x / 2 - radius);
  const halfY = Math.max(0, frame.size.y / 2 - radius);
  return { x: [-halfX, halfX], y: [-halfY, halfY] };
}

export function eyeWorldOf(head: Vec2, eye: Vec2): Vec2 {
  return { x: head.x + eye.x, y: head.y + eye.y };
}

export function clampHead(head: Vec2): Vec2 {
  const lx = headLimits().x;
  const ly = headLimits().y;
  return { x: clamp(head.x, lx[0], lx[1]), y: clamp(head.y, ly[0], ly[1]) };
}

export function clampEyeWorld(world: Vec2): Vec2 {
  const lx = eyeWorldLimits().x;
  const ly = eyeWorldLimits().y;
  return { x: clamp(world.x, lx[0], lx[1]), y: clamp(world.y, ly[0], ly[1]) };
}

/** 拖头：头线在自身范围内平移，眼线保持相对头线的偏移 E 不变（随头线一起动）。 */
export function solveHeadDrag(head: Vec2, eye: Vec2): EyeWorldState {
    const h = clampHead(head);
    const ex = eyeLimits().x;
    const ey = eyeLimits().y;
    const e = {
        x: clamp(eye.x, ex[0], ex[1]),
        y: clamp(eye.y, ey[0], ey[1]),
    };
    return { head: h, eye: e, world: eyeWorldOf(h, e) };
}

/** 拖眼：保持世界视线 G；若 E 超界，则把头线推到刚好可达的位置。 */
export function solveEyeDrag(head: Vec2, world: Vec2): EyeWorldState {
  const w = clampEyeWorld(world);
  const h = clampHead(head);
  const hx = headLimits().x;
  const hy = headLimits().y;
  const ex = eyeLimits().x;
  const ey = eyeLimits().y;
  // 要求 w.x - eyeLo <= h.x <= w.x - eyeHi（y 同理），并与头线范围求交。
  const nx = clamp(h.x, Math.max(hx[0], w.x - ex[1]), Math.min(hx[1], w.x - ex[0]));
  const ny = clamp(h.y, Math.max(hy[0], w.y - ey[1]), Math.min(hy[1], w.y - ey[0]));
  const eh = { x: nx, y: ny };
  const e = { x: clamp(w.x - nx, ex[0], ex[1]), y: clamp(w.y - ny, ey[0], ey[1]) };
  return { head: eh, eye: e, world: eyeWorldOf(eh, e) };
}
