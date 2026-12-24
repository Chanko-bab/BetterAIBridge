// #提线 · #坐标系
/**
 * 冻结表的加载与查表（二维坐标系的"事实"半边）。
 * 事实源 = tether/coordinate-system.json（与 Go 外壳同一份）。
 * 见 提线底层二维坐标系-消费层-设计.md §1 / §7。
 *
 * 职责：加载 JSON → 校验 → 提供类型化内存形态与按 id 查表。
 * 不负责"几何值怎么变成 Live2D 参数"——那在 resolve.ts。
 */
import rawJson from "../../../../../tether/coordinate-system.json";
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


export function lineById(id: LineId): LineSpec | undefined {
  return cs.lines.find((line) => line.id === id);
}


export function dofByKey(lineId: LineId, dofKey: string): Dof | undefined {
  return lineById(lineId)?.dofs.find((dof) => dof.key === dofKey);
}


