// #提线 · #动态拟真
/**
 * 耦合矩阵：驱动源 / 提线运动 → 其它 DOF 的残差贡献。
 *
 * `from`：
 *   - `driver:<id>` 或 `driver:<id>.<channel>`（呼吸/重心一个 value；视线 x/y；眨眼 value/smile）
 *   - `line:<lineId>.<dofKey>`（默认取速率，可显式 type=position）
 *
 * 边可以带毫秒级延迟；延迟只作用在这一条边上，不拖慢整个层。
 */

import { clamp } from "./limits";
import { DRIVER_CHANNELS } from "./types";
import type { CouplingConfig, CouplingSourceType, DriverConfig, DriverKind } from "./types";

export type ParsedSource =
  | { kind: "driver"; id: string; channel: string }
  | { kind: "line"; dof: string; velocity: boolean; tauMs: number };

export interface ParsedSourceOk {
  ok: true;
  source: ParsedSource;
}

export interface ParsedSourceError {
  ok: false;
  error: string;
}

export type ParsedSourceResult = ParsedSourceOk | ParsedSourceError;

export function parseCouplingSource(
  from: string,
  type: CouplingSourceType | undefined,
  tauMs: number | undefined,
  driverKinds: ReadonlyMap<string, DriverKind>,
): ParsedSourceResult {
  if (from.startsWith("driver:")) {
    const rest = from.slice("driver:".length);
    const dot = rest.indexOf(".");
    const id = dot < 0 ? rest : rest.slice(0, dot);
    const channel = dot < 0 ? "value" : rest.slice(dot + 1);
    const kind = driverKinds.get(id);
    if (!kind) return { ok: false, error: `未知驱动源 "${id}"` };
    if (!DRIVER_CHANNELS[kind].includes(channel)) {
      return { ok: false, error: `驱动源 "${id}" 没有通道 "${channel}"` };
    }
    return { ok: true, source: { kind: "driver", id, channel } };
  }
  if (from.startsWith("line:")) {
    const dof = from.slice("line:".length);
    if (!dof.includes(".")) return { ok: false, error: `提线来源 "${from}" 缺少 DOF 键` };
    return {
      ok: true,
      source: { kind: "line", dof, velocity: (type ?? "velocity") !== "position", tauMs: Math.max(tauMs ?? 80, 1) },
    };
  }
  return { ok: false, error: `无法识别的来源 "${from}"` };
}

/** 单条边的毫秒延迟缓冲（线性插值）。 */
export class DelayBuffer {
  private readonly samples: Array<{ t: number; v: number }> = [];

  reset(): void {
    this.samples.length = 0;
  }

  push(t: number, value: number): void {
    this.samples.push({ t, v: value });
    const keepAfter = t - 2;
    while (this.samples.length > 2 && this.samples[0].t < keepAfter) this.samples.shift();
  }

  read(target: number): number {
    const n = this.samples.length;
    if (n === 0) return 0;
    if (target <= this.samples[0].t) return this.samples[0].v;
    if (target >= this.samples[n - 1].t) return this.samples[n - 1].v;
    for (let i = 1; i < n; i++) {
      const a = this.samples[i - 1];
      const b = this.samples[i];
      if (target <= b.t) {
        const span = b.t - a.t;
        return span <= 1e-9 ? b.v : a.v + ((b.v - a.v) * (target - a.t)) / span;
      }
    }
    return this.samples[n - 1].v;
  }
}

export interface CompiledCoupling {
  to: string;
  coef: number;
  cap: number;
  delayMs: number;
  tauMs: number;
  filtered: number;
  delay: DelayBuffer;
  source: ParsedSource;
}

export function driverKindMap(configs: DriverConfig[]): Map<string, DriverKind> {
  return new Map(configs.map((d) => [d.id, d.kind]));
}

export function compileCouplings(configs: CouplingConfig[], drivers: DriverConfig[]): CompiledCoupling[] {
  const kinds = driverKindMap(drivers);
  return configs.map((config) => {
    const parsed = parseCouplingSource(config.from, config.type, config.tauMs, kinds);
    if (!parsed.ok) throw new Error(`耦合 ${config.from} → ${config.to}：${parsed.error}`);
    return {
      to: config.to,
      coef: config.coef,
      cap: config.cap ?? 0.5,
      delayMs: config.delayMs ?? 0,
      tauMs: Math.max(
        config.tauMs ?? (parsed.source.kind === "line" ? parsed.source.tauMs : 0),
        0,
      ),
      filtered: 0,
      delay: new DelayBuffer(),
      source: parsed.source,
    };
  });
}

/** 供测试 / 调试：把一条耦合的当前源值转成 [-1,1]。 */
export function normalizeSource(value: number, refSpeed: number, velocity: boolean): number {
  return clamp(velocity ? value / Math.max(refSpeed, 0.01) : value, -1, 1);
}
