// #提线 · #坐标系
/**
 * 几何值 → Live2D 参数的解析（二维坐标系的"换算"半边）。
 * 输入是 CoordState（每条线每个 DOF 的几何值，已归一到该 DOF 的 range），
 * 输出是 Live2D 参数名 → 值（stage 目标写 translation.x/y）。
 *
 * 两条路径：有标定走分段仿射（映射.txt 的 e/f/g），无标定回退单仿射（pol/gain/offset）。
 * 见 提线底层二维坐标系-消费层-设计.md §5 / §6.1。
 */
import { cs } from "./schema";

/** 运行时状态：每条线的每个 DOF 的几何值（已归一到该 DOF 的 range）。 */
export type CoordState = Record<string, Record<string, number>>;
/** 解析输出：Live2D 参数名 → 值（stage 目标写 translation.x/y）。 */
export type ParamOutputs = Record<string, number>;

export interface ResolveOptions {
  /** 探测层按「lineId.dofKey」注入的增益，缺省 1（单仿射回退用）。 */
  gains?: Record<string, number>;
  /** 探测层按「lineId.dofKey」注入的偏移，缺省 0（单仿射回退用）。 */
  offsets?: Record<string, number>;
  /** 标定表：lineId.dofKey → {e,f,g,pol}。有则走分段仿射（映射.txt）；无则回退单仿射。 */
  calib?: Record<string, DofCalib>;
}

/** 标定表一行：对方参数范围 [e,g] + 定义点 f（默认值）+ 方向 pol。 */
export interface DofCalib {
  e: number;
  f: number;
  g: number;
  pol?: 1 | -1;
  /** 人工接线选定的实际参数名（缺省 = 冻结表的 std）。 */
  param?: string;
}

export function coordStateKey(lineId: string, dofKey: string): string {
  return `${lineId}.${dofKey}`;
}

/** 逐 DOF：有标定 → 分段仿射（几何中点→定义点 f）；无标定 → 单仿射（pol 绕 0.5 → ×gain+offset）。 */
export function resolve(state: CoordState, options: ResolveOptions = {}): ParamOutputs {
  const out: ParamOutputs = {};
  for (const line of cs.lines) {
    const values = state[line.id];
    if (!values) continue;
    for (const dof of line.dofs) {
      const geometric = values[dof.key];
      if (geometric === undefined || !Number.isFinite(geometric)) continue;
      const [lo, hi] = dof.range;
      const normalized = hi > lo ? (geometric - lo) / (hi - lo) : 0;
      // 输出钳制：越界几何值钳到 [0,1]（有意策略，与叠层拖拽钳制双重防护）。
      const unit = normalized < 0 ? 0 : normalized > 1 ? 1 : normalized;
      const key = coordStateKey(line.id, dof.key);
      const calib = options.calib?.[key];
      let value: number;
      if (calib) {
        // 分段仿射（映射.txt）：[a,b]→[e,f]、[b,c]→[f,g]；f=中点时退化为单仿射。
        const pol = calib.pol ?? (dof.param.pol ?? 1);
        const u = pol < 0 ? 1 - unit : unit;
        value =
          u <= 0.5
            ? calib.e + 2 * u * (calib.f - calib.e)
            : calib.f + 2 * (u - 0.5) * (calib.g - calib.f);
      } else {
        // pol：绕 0.5 翻转归一化值（不是绕 0 翻最终值），默认 +1，标定后按需 -1。
        const pol = dof.param.pol ?? 1;
        const directed = pol < 0 ? 1 - unit : unit;
        value = directed * (options.gains?.[key] ?? 1) + (options.offsets?.[key] ?? 0);
      }
      out[dof.param.std] = value;
      if (dof.param.pair) out[dof.param.pair] = value;
    }
  }
  return out;
}

/** 序列化键 = lineId + "." + dofKey（§7）。 */
export function serializeCoordState(state: CoordState): Record<string, number> {
  const flat: Record<string, number> = {};
  for (const [lineId, values] of Object.entries(state)) {
    for (const [dofKey, value] of Object.entries(values)) {
      flat[coordStateKey(lineId, dofKey)] = value;
    }
  }
  return flat;
}

export function deserializeCoordState(flat: Record<string, number>): CoordState {
  const state: CoordState = {};
  for (const [key, value] of Object.entries(flat)) {
    const dot = key.indexOf(".");
    if (dot <= 0) continue;
    const lineId = key.slice(0, dot);
    const dofKey = key.slice(dot + 1);
    (state[lineId] ??= {})[dofKey] = value;
  }
  return state;
}
