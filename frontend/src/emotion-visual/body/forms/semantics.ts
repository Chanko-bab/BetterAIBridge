// #身体 · #神形
/**
 * 姿态神的 H/G 语义层：对外只暴露头朝向与视线中心，不暴露内部相对眼位。
 * H 与 G 均以 [-1,1] 归一化；内部主动线仍写 HeadLine 与 EyeLine（E=G-H）。
 * 头部可被不可达的视线拉动，但视线中心 G 不被头部拖动改变（见 pullGazeByHead）。
 */
export interface HeadGaze {
  x: number;
  y: number;
}

export interface ResolvedHeadGaze {
  head: HeadGaze;
  gaze: HeadGaze;
  eye: HeadGaze;
}

function clamp(v: number): number {
  return Math.max(-1, Math.min(1, v));
}

function resolveAxis(head: number, gaze: number) {
  const g = clamp(gaze);
  let h = clamp(head);
  if (g - h > 1) h = g - 1;
  else if (g - h < -1) h = g + 1;
  return { head: h, gaze: g, eye: clamp(g - h) };
}

/** 解析 H/G：视线超出眼相对可达范围时拉动头部（按轴独立），最终 E 保持 [-1,1]。 */
export function resolveHeadGaze(head: HeadGaze, gaze: HeadGaze): ResolvedHeadGaze {
  const rx = resolveAxis(head.x, gaze.x);
  const ry = resolveAxis(head.y, gaze.y);
  return {
    head: { x: rx.head, y: ry.head },
    gaze: { x: rx.gaze, y: ry.gaze },
    eye: { x: rx.eye, y: ry.eye },
  };
}

/**
 * 拖动头部时的语义：保持头部值，G 若落在当前头部的眼可达范围内则不动；
 * 越界时把 G 拉到可达边界（等价于 G 被头部拖动）。返回的 head 保持输入值。
 */
export function pullGazeByHead(head: HeadGaze, gaze: HeadGaze): ResolvedHeadGaze {
  const hx = clamp(head.x);
  const hy = clamp(head.y);
  const gx = Math.max(hx - 1, Math.min(hx + 1, clamp(gaze.x)));
  const gy = Math.max(hy - 1, Math.min(hy + 1, clamp(gaze.y)));
  return {
    head: { x: hx, y: hy },
    gaze: { x: gx, y: gy },
    eye: { x: clamp(gx - hx), y: clamp(gy - hy) },
  };
}

/** 把语义结果转为框架两条主动线的归一化目标。 */
export function semanticDofTargets(r: ResolvedHeadGaze): Record<string, number> {
  return {
    'HeadLine.x': r.head.x,
    'HeadLine.y': r.head.y,
    'EyeLine.x': r.eye.x,
    'EyeLine.y': r.eye.y,
  };
}
