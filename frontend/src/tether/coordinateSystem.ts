/**
 * 二维坐标系的消费层外壳（TS）。
 * 事实源 = tether/coordinate-system.json（与 Go 外壳同一份）。
 * 见 提线底层二维坐标系-消费层-设计.md §1 / §5 / §6.1 / §7。
 *
 * 职责：加载 JSON → 校验 → 提供类型化内存形态与派生助手，
 *       以及 CoordState → 参数值的解析管线（探测层 gain/offset 在外层注入）。
 */
import rawJson from "../../../tether/coordinate-system.json";
import type { Dof, FrameId, FrameSpec, LineId, LineSpec } from "./types";

export interface CoordSystem {
  version: number;
  unit: "du";
  origin: { x: number; y: number };
  frames: Record<FrameId, FrameSpec>;
  lines: LineSpec[];
}

/** JSON 原样形态（frame 已带 id，与 map 键一致；字符串字段待收窄）。 */
interface RawFrame {
  id: string;
  cn: string;
  center: { x: number; y: number };
  size: { x: number; y: number };
}
interface RawLine {
  id: string;
  cn: string;
  shape: LineSpec["shape"];
  size?: number | { x: number; y: number };
  container: string;
  dofs: Dof[];
}
interface RawSystem {
  version: number;
  unit: string;
  origin: { x: number; y: number };
  frames: Record<string, RawFrame>;
  lines: RawLine[];
}

function toCoordSystem(raw: RawSystem): CoordSystem {
  const frames = {} as Record<FrameId, FrameSpec>;
  for (const id of Object.keys(raw.frames)) {
    const frame = raw.frames[id];
    frames[id as FrameId] = { id: id as FrameId, cn: frame.cn, center: frame.center, size: frame.size };
  }
  const lines: LineSpec[] = raw.lines.map((line): LineSpec => {
    const spec: LineSpec = {
      id: line.id as LineId,
      cn: line.cn,
      shape: line.shape,
      container: line.container as FrameId | LineId,
      dofs: line.dofs,
    };
    if (line.size !== undefined) spec.size = line.size;
    return spec;
  });
  return { version: raw.version, unit: raw.unit as "du", origin: raw.origin, frames, lines };
}

const VALID_KIND = new Set(["position", "size", "angle", "slide"]);
const VALID_SHAPE = new Set(["circle", "rect", "dot", "bar", "arm-chain", "edge"]);
const VALID_TARGET = new Set(["stage", "param"]);

/** §7 加载即校验：失败即抛错，不静默降级。 */
export function validate(cs: CoordSystem): string[] {
  const errors: string[] = [];
  if (cs.version !== 1) errors.push(`version: 期望 1，实际 ${cs.version}`);
  if (cs.unit !== "du") errors.push(`unit: 期望 du，实际 ${cs.unit}`);
  const ids = new Set<string>([...Object.keys(cs.frames), ...cs.lines.map((line) => line.id)]);
  for (const line of cs.lines) {
    if (!VALID_SHAPE.has(line.shape)) errors.push(`${line.id}: shape "${line.shape}" 非法`);
    if (!ids.has(line.container)) errors.push(`${line.id}: container "${line.container}" 不存在`);
    if (line.dofs.length === 0) errors.push(`${line.id}: 自由度为空`);
    for (const dof of line.dofs) {
      const [lo, hi] = dof.range;
      if (!(lo < hi)) errors.push(`${line.id}.${dof.key}: range 非法 [${lo}, ${hi}]`);
      if (!VALID_KIND.has(dof.kind)) errors.push(`${line.id}.${dof.key}: kind "${dof.kind}" 非法`);
      if (!VALID_TARGET.has(dof.param.target)) {
        errors.push(`${line.id}.${dof.key}: target "${dof.param.target}" 必须是 param|stage`);
      }
      if (dof.param.target === "stage" && !/^translation\.[xy]$/.test(dof.param.std)) {
        errors.push(`${line.id}.${dof.key}: target=stage 但 std="${dof.param.std}" 不是 translation.x/y`);
      }
      if (dof.param.target === "param" && !dof.param.std) {
        errors.push(`${line.id}.${dof.key}: target=param 但 std 为空`);
      }
    }
  }
  return errors;
}

const raw = rawJson as unknown as RawSystem;
const normalized = toCoordSystem(raw);
const errors = validate(normalized);
if (errors.length > 0) {
  throw new Error(`coordinate-system.json 校验失败：\n${errors.join("\n")}`);
}

/** 唯一事实源的类型化内存形态。 */
export const cs: CoordSystem = normalized;

export function frameById(id: FrameId): FrameSpec {
  return cs.frames[id];
}

export function lineById(id: LineId): LineSpec | undefined {
  return cs.lines.find((line) => line.id === id);
}

export function lineIndexById(id: LineId): number {
  return cs.lines.findIndex((line) => line.id === id);
}

export function dofByKey(lineId: LineId, dofKey: string): Dof | undefined {
  return lineById(lineId)?.dofs.find((dof) => dof.key === dofKey);
}

export function dofIndex(lineId: LineId, dofKey: string): number {
  const line = lineById(lineId);
  return line ? line.dofs.findIndex((dof) => dof.key === dofKey) : -1;
}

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
