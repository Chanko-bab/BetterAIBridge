// #提线 · #动态拟真
/**
 * 动态拟真配置：加载 `tether/dynamics.json`，加载即校验。
 * 与 coordinate-system.json 同一原则：唯一事实源在 JSON，消费层只读。
 */

import raw from "../../../../../tether/dynamics.json";
import { cs } from "../core/coordinateSystem";
import { driverKindMap, parseCouplingSource } from "./couplings";
import type {
  BlinkLayerConfig,
  BlinkShape,
  DriverConfig,
  DriverKind,
  DynamicsConfig,
  HeadEmphasisConfig,
  HeadPerformanceConfig,
  MoodResponseConfig,
  MotionChainStageConfig,
  PerformanceProfileConfig,
  ProfileConfig,
  SmileLayerConfig,
  SpringTuning,
} from "./types";

const PROFILE_NAMES = ["realistic", "anime", "streamer"] as const;
const DRIVER_KINDS = new Set<DriverKind>(["breath", "blink", "gaze", "weight", "idle"]);
const BLINK_SHAPES = new Set<BlinkShape>(["blink", "soft", "squint"]);
const MOOD_COEFS = ["arousal", "energy", "tension", "warmth", "low", "dominance", "speech", "speaking"] as const;

export function allDofKeys(): string[] {
  return cs.lines.flatMap((line) => line.dofs.map((dof) => `${line.id}.${dof.key}`));
}

export function dofExists(key: string): boolean {
  const dot = key.indexOf(".");
  if (dot <= 0) return false;
  const lineId = key.slice(0, dot);
  const dofKey = key.slice(dot + 1);
  return cs.lines.some((line) => line.id === lineId && line.dofs.some((dof) => dof.key === dofKey));
}

export function lineExists(id: string): boolean {
  return cs.lines.some((line) => line.id === id);
}

function lineOfDof(key: string): string {
  return key.slice(0, key.indexOf("."));
}

function isRange(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    value[0] < value[1]
  );
}

function positive(value: unknown): boolean {
  return Number.isFinite(value) && (value as number) > 0;
}

function nonNegative(value: unknown): boolean {
  return Number.isFinite(value) && (value as number) >= 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 不改变已声明类型的对象检查（用于已强类型的配置字段；isObject 会把交叉类型属性收窄成 unknown）。 */
function notObject(value: unknown): boolean {
  return typeof value !== "object" || value === null || Array.isArray(value);
}

function validateMoodResponse(
  cfg: MoodResponseConfig | undefined,
  prefix: string,
  errors: string[],
  options: { allowZeroBase?: boolean } = {},
): void {
  if (cfg === undefined) return;
  if (notObject(cfg)) {
    errors.push(`${prefix}: 需要对象`);
    return;
  }
  if (!Number.isFinite(cfg.base)) errors.push(`${prefix}.base: 必须是有限数`);
  else if (options.allowZeroBase ? cfg.base < 0 : cfg.base <= 0) {
    errors.push(`${prefix}.base: 必须 ${options.allowZeroBase ? ">= 0" : "> 0"}`);
  }
  for (const key of MOOD_COEFS) {
    if (cfg[key] !== undefined && !Number.isFinite(cfg[key])) {
      errors.push(`${prefix}.${key}: 必须是有限数`);
    }
  }
  const min = cfg.min ?? 0.2;
  const max = cfg.max ?? 2.5;
  if (!Number.isFinite(min) || min < 0) errors.push(`${prefix}.min: 必须 >= 0`);
  if (!Number.isFinite(max) || max <= 0) errors.push(`${prefix}.max: 必须 > 0`);
  if (Number.isFinite(min) && Number.isFinite(max) && min > max) {
    errors.push(`${prefix}: min 不能大于 max`);
  }
}

function validateBlinkLayer(layer: BlinkLayerConfig | undefined, prefix: string, errors: string[]): void {
  if (layer === undefined) return;
  if (notObject(layer)) {
    errors.push(`${prefix}: 需要对象`);
    return;
  }
  if (!isRange(layer.interval) || layer.interval[0] <= 0) errors.push(`${prefix}.interval: 需要正的 [lo, hi]`);
  if (!isRange(layer.durationMs) || layer.durationMs[0] < 20) {
    errors.push(`${prefix}.durationMs: 需要 [lo, hi] 且 lo >= 20`);
  }
  if (!isRange(layer.amp) || layer.amp[0] <= 0 || layer.amp[1] > 2.5) {
    errors.push(`${prefix}.amp: 需要 (0, 2.5] 范围内的 [lo, hi]`);
  }
  if (layer.doubleProb !== undefined && !(layer.doubleProb >= 0 && layer.doubleProb <= 1)) {
    errors.push(`${prefix}.doubleProb: 需要 0..1`);
  }
  if (layer.doubleDelayMs !== undefined && !(Number.isFinite(layer.doubleDelayMs) && layer.doubleDelayMs >= 0)) {
    errors.push(`${prefix}.doubleDelayMs: 必须 >= 0`);
  }
  if (layer.firstDelay !== undefined && !(Number.isFinite(layer.firstDelay) && layer.firstDelay >= 0 && layer.firstDelay <= 3)) {
    errors.push(`${prefix}.firstDelay: 需要 0..3`);
  }
  if (layer.holdMs !== undefined && (!isRange(layer.holdMs) || layer.holdMs[0] < 0)) {
    errors.push(`${prefix}.holdMs: 需要非负的 [lo, hi]`);
  }
  if (layer.closeRatio !== undefined && !(Number.isFinite(layer.closeRatio) && layer.closeRatio >= 0.05 && layer.closeRatio <= 0.95)) {
    errors.push(`${prefix}.closeRatio: 需要 0.05..0.95`);
  }
  if (layer.shape !== undefined && !BLINK_SHAPES.has(layer.shape)) {
    errors.push(`${prefix}.shape: 只能是 blink / soft / squint`);
  }
  validateMoodResponse(layer.pace, `${prefix}.pace`, errors);
  validateMoodResponse(layer.gain, `${prefix}.gain`, errors, { allowZeroBase: true });
}

function validateSmileLayer(layer: SmileLayerConfig | undefined, prefix: string, errors: string[]): void {
  if (layer === undefined) return;
  if (notObject(layer)) {
    errors.push(`${prefix}: 需要对象`);
    return;
  }
  if (!isRange(layer.interval) || layer.interval[0] <= 0) errors.push(`${prefix}.interval: 需要正的 [lo, hi]`);
  if (!isRange(layer.amp) || layer.amp[0] <= 0 || layer.amp[1] > 1.5) {
    errors.push(`${prefix}.amp: 需要 (0, 1.5] 范围内的 [lo, hi]`);
  }
  if (!isRange(layer.riseMs) || layer.riseMs[0] <= 0) errors.push(`${prefix}.riseMs: 需要正的 [lo, hi]`);
  if (!isRange(layer.holdMs) || layer.holdMs[0] < 0) errors.push(`${prefix}.holdMs: 需要非负的 [lo, hi]`);
  if (!isRange(layer.fallMs) || layer.fallMs[0] <= 0) errors.push(`${prefix}.fallMs: 需要正的 [lo, hi]`);
  if (layer.firstDelay !== undefined && !(Number.isFinite(layer.firstDelay) && layer.firstDelay >= 0 && layer.firstDelay <= 3)) {
    errors.push(`${prefix}.firstDelay: 需要 0..3`);
  }
  validateMoodResponse(layer.pace, `${prefix}.pace`, errors);
  validateMoodResponse(layer.gain, `${prefix}.gain`, errors, { allowZeroBase: true });
}

function validateHeadPerformance(head: HeadPerformanceConfig | undefined, prefix: string, errors: string[]): void {
  if (head === undefined) return;
  if (notObject(head)) {
    errors.push(`${prefix}: 需要对象`);
    return;
  }
  if (head.micro !== undefined && notObject(head.micro)) {
    errors.push(`${prefix}.micro: 需要对象`);
  }
  for (const axis of ["x", "y"] as const) {
    const micro = head.micro?.[axis];
    if (micro === undefined) continue;
    const at = `${prefix}.micro.${axis}`;
    if (notObject(micro)) {
      errors.push(`${at}: 需要对象`);
      continue;
    }
    if (!isRange(micro.amp) || micro.amp[0] < 0 || micro.amp[1] > 0.3) {
      errors.push(`${at}.amp: 需要 [0, 0.3] 范围内的 [lo, hi]`);
    }
    if (!isRange(micro.period) || micro.period[0] < 0.5) {
      errors.push(`${at}.period: 需要 [lo, hi] 且 lo >= 0.5`);
    }
  }
  const em: HeadEmphasisConfig | undefined = head.emphasis;
  if (em !== undefined) {
    const at = `${prefix}.emphasis`;
    if (notObject(em)) {
      errors.push(`${at}: 需要对象`);
    } else {
      if (!isRange(em.interval) || em.interval[0] <= 0) errors.push(`${at}.interval: 需要正的 [lo, hi]`);
      if (!isRange(em.amp) || em.amp[0] <= 0 || em.amp[1] > 0.5) {
        errors.push(`${at}.amp: 需要 (0, 0.5] 范围内的 [lo, hi]`);
      }
      if (!isRange(em.riseMs) || em.riseMs[0] <= 0) errors.push(`${at}.riseMs: 需要正的 [lo, hi]`);
      if (!isRange(em.holdMs) || em.holdMs[0] < 0) errors.push(`${at}.holdMs: 需要非负的 [lo, hi]`);
      if (!isRange(em.fallMs) || em.fallMs[0] <= 0) errors.push(`${at}.fallMs: 需要正的 [lo, hi]`);
      if (em.tiltAmp !== undefined && (!isRange(em.tiltAmp) || em.tiltAmp[0] <= 0 || em.tiltAmp[1] > 0.5)) {
        errors.push(`${at}.tiltAmp: 需要 (0, 0.5] 范围内的 [lo, hi]`);
      }
      if (em.firstDelay !== undefined && !(Number.isFinite(em.firstDelay) && em.firstDelay >= 0 && em.firstDelay <= 3)) {
        errors.push(`${at}.firstDelay: 需要 0..3`);
      }
      if (notObject(em.gestures)) {
        errors.push(`${at}.gestures: 缺失`);
      } else {
        let sum = 0;
        let ok = true;
        for (const key of ["x", "y", "tilt"] as const) {
          const weight = em.gestures[key];
          if (!(Number.isFinite(weight) && weight >= 0 && weight <= 1)) {
            errors.push(`${at}.gestures.${key}: 需要 0..1`);
            ok = false;
          } else {
            sum += weight;
          }
        }
        if (ok && Math.abs(sum - 1) > 1e-6) errors.push(`${at}.gestures: x + y + tilt 必须等于 1`);
      }
    }
  }
  if (head.follow !== undefined) {
    if (notObject(head.follow)) {
      errors.push(`${prefix}.follow: 需要对象`);
    } else {
      for (const key of ["captureX", "captureDepth"] as const) {
        const value = head.follow[key];
        if (value !== undefined && !(Number.isFinite(value) && value >= 0 && value <= 1)) {
          errors.push(`${prefix}.follow.${key}: 需要 0..1`);
        }
      }
    }
  }
  if (head.reactivity !== undefined) {
    if (notObject(head.reactivity)) {
      errors.push(`${prefix}.reactivity: 需要对象`);
    } else {
      validateMoodResponse(head.reactivity.amp, `${prefix}.reactivity.amp`, errors, { allowZeroBase: true });
      validateMoodResponse(head.reactivity.pace, `${prefix}.reactivity.pace`, errors);
    }
  }
}

function validatePerformance(performance: PerformanceProfileConfig | undefined, prefix: string, errors: string[]): void {
  if (performance === undefined) return;
  if (notObject(performance)) {
    errors.push(`${prefix}: 需要对象`);
    return;
  }
  const blink = performance.blink;
  if (blink !== undefined) {
    if (notObject(blink)) {
      errors.push(`${prefix}.blink: 需要对象`);
    } else if (blink.micro === undefined && blink.macro === undefined) {
      errors.push(`${prefix}.blink: 至少需要 micro 或 macro 一层`);
    } else {
      validateBlinkLayer(blink.micro, `${prefix}.blink.micro`, errors);
      validateBlinkLayer(blink.macro, `${prefix}.blink.macro`, errors);
    }
  }
  if (performance.smile !== undefined) {
    validateSmileLayer(performance.smile, `${prefix}.smile`, errors);
    for (const key of ["SmileEyeLine.L", "SmileEyeLine.R"]) {
      if (!dofExists(key)) errors.push(`${prefix}.smile: 目标 DOF 不存在 ${key}`);
    }
  }
  if (performance.head !== undefined) {
    validateHeadPerformance(performance.head, `${prefix}.head`, errors);
    if (!dofExists("CaptureLine.tilt")) errors.push(`${prefix}.head: 目标 DOF 不存在 CaptureLine.tilt`);
  }
}

function validateProfile(name: string, profile: ProfileConfig | undefined, errors: string[]): void {
  if (!profile) {
    errors.push(`profiles.${name}: 缺失`);
    return;
  }
  for (const field of ["amplitude", "breathPeriod", "blinkInterval", "gazeActivity", "weight", "omega", "zeta", "budget", "rate"] as const) {
    if (!positive(profile[field])) errors.push(`profiles.${name}.${field}: 必须 > 0`);
  }
  for (const field of ["idle", "idlePeriod"] as const) {
    if (profile[field] !== undefined && !positive(profile[field])) errors.push(`profiles.${name}.${field}: 必须 > 0`);
  }
  validatePerformance(profile.performance, `profiles.${name}.performance`, errors);
}

function validateDriver(driver: DriverConfig, errors: string[]): void {
  const prefix = `drivers.${driver.id}`;
  if (!DRIVER_KINDS.has(driver.kind)) {
    errors.push(`${prefix}.kind: 未知类型`);
    return;
  }
  switch (driver.kind) {
    case "breath":
      if (!isRange(driver.period)) errors.push(`${prefix}.period: 需要 [lo, hi]`);
      if (!positive(driver.amp)) errors.push(`${prefix}.amp: 必须 > 0`);
      if (driver.jitter !== undefined && !(driver.jitter >= 0 && driver.jitter <= 1)) errors.push(`${prefix}.jitter: 需要 0..1`);
      break;
    case "blink":
      if (!isRange(driver.interval)) errors.push(`${prefix}.interval: 需要 [lo, hi]`);
      if (!positive(driver.durationMs)) errors.push(`${prefix}.durationMs: 必须 > 0`);
      if (!(driver.doubleProb >= 0 && driver.doubleProb <= 1)) errors.push(`${prefix}.doubleProb: 需要 0..1`);
      if (!positive(driver.amp)) errors.push(`${prefix}.amp: 必须 > 0`);
      break;
    case "gaze":
      if (!isRange(driver.interval)) errors.push(`${prefix}.interval: 需要 [lo, hi]`);
      if (!isRange(driver.amp)) errors.push(`${prefix}.amp: 需要 [lo, hi]`);
      if (!isRange(driver.drift)) errors.push(`${prefix}.drift: 需要 [lo, hi]`);
      if (!isRange(driver.driftPeriod)) errors.push(`${prefix}.driftPeriod: 需要 [lo, hi]`);
      if (!isRange(driver.saccadeMs) || driver.saccadeMs[0] <= 0) errors.push(`${prefix}.saccadeMs: 需要正的 [lo, hi]`);
      break;
    case "weight":
      if (!isRange(driver.period)) errors.push(`${prefix}.period: 需要 [lo, hi]`);
      if (!isRange(driver.amp)) errors.push(`${prefix}.amp: 需要 [lo, hi]`);
      if (driver.jitter !== undefined && !(driver.jitter >= 0 && driver.jitter <= 1)) errors.push(`${prefix}.jitter: 需要 0..1`);
      break;
    case "idle":
      if (!isRange(driver.period)) errors.push(`${prefix}.period: 需要 [lo, hi]`);
      if (!positive(driver.amp)) errors.push(`${prefix}.amp: 必须 > 0`);
      if (driver.jitter !== undefined && !(driver.jitter >= 0 && driver.jitter <= 1)) errors.push(`${prefix}.jitter: 需要 0..1`);
      if (!driver.event) {
        errors.push(`${prefix}.event: 缺失`);
        break;
      }
      if (!isRange(driver.event.interval) || driver.event.interval[0] <= 0) {
        errors.push(`${prefix}.event.interval: 需要正的 [lo, hi]`);
      }
      if (!isRange(driver.event.amp) || driver.event.amp[0] <= 0 || driver.event.amp[1] > 1) {
        errors.push(`${prefix}.event.amp: 需要 (0,1] 范围内的 [lo, hi]`);
      }
      for (const field of ["riseMs", "fallMs"] as const) {
        if (!isRange(driver.event[field]) || driver.event[field][0] <= 0) {
          errors.push(`${prefix}.event.${field}: 需要正的 [lo, hi]`);
        }
      }
      if (!isRange(driver.event.holdMs) || driver.event.holdMs[0] < 0) {
        errors.push(`${prefix}.event.holdMs: 需要非负的 [lo, hi]`);
      }
      if (!(driver.event.blinkProb >= 0 && driver.event.blinkProb <= 1)) {
        errors.push(`${prefix}.event.blinkProb: 需要 0..1`);
      }
      if (!isRange(driver.event.blinkDelayMs) || driver.event.blinkDelayMs[0] < 0) {
        errors.push(`${prefix}.event.blinkDelayMs: 需要非负的 [lo, hi]`);
      }
      for (const field of ["captureShift", "captureBack"] as const) {
        if (!(driver.event[field] >= 0 && driver.event[field] <= 1)) {
          errors.push(`${prefix}.event.${field}: 需要 0..1`);
        }
      }
      if (driver.event.verticalProb !== undefined && !(driver.event.verticalProb >= 0 && driver.event.verticalProb <= 1)) {
        errors.push(`${prefix}.event.verticalProb: 需要 0..1`);
      }
      if (
        driver.event.verticalAmp !== undefined &&
        (!isRange(driver.event.verticalAmp) || driver.event.verticalAmp[0] <= 0 || driver.event.verticalAmp[1] > 1)
      ) {
        errors.push(`${prefix}.event.verticalAmp: 需要 (0,1] 范围内的 [lo, hi]`);
      }
      if (driver.event.verticalBack !== undefined && !(driver.event.verticalBack >= 0 && driver.event.verticalBack <= 1)) {
        errors.push(`${prefix}.event.verticalBack: 需要 0..1`);
      }
      break;
  }
}

function findCycle(edges: Array<{ from: string; to: string }>): string | null {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const fromLine = lineOfDof(edge.from);
    const toLine = lineOfDof(edge.to);
    const list = adjacency.get(fromLine) ?? [];
    list.push(toLine);
    adjacency.set(fromLine, list);
  }
  const color = new Map<string, number>();
  const visit = (node: string): string | null => {
    color.set(node, 1);
    for (const next of adjacency.get(node) ?? []) {
      const state = color.get(next) ?? 0;
      if (state === 1) return `${node} → ${next}`;
      if (state === 0) {
        const found = visit(next);
        if (found) return found;
      }
    }
    color.set(node, 2);
    return null;
  };
  for (const node of adjacency.keys()) {
    if (!color.has(node)) {
      const found = visit(node);
      if (found) return found;
    }
  }
  return null;
}

export function validateDynamicsConfig(config: DynamicsConfig): string[] {
  const errors: string[] = [];
  if (config.version !== 1) errors.push(`version: 期望 1，实际 ${config.version}`);
  if (!PROFILE_NAMES.includes(config.defaultProfile)) errors.push(`defaultProfile: 未知档位 "${config.defaultProfile}"`);
  for (const name of PROFILE_NAMES) validateProfile(name, config.profiles?.[name], errors);

  const ids = new Set<string>();
  for (const driver of config.drivers ?? []) {
    if (ids.has(driver.id)) errors.push(`drivers.${driver.id}: id 重复`);
    ids.add(driver.id);
    validateDriver(driver, errors);
  }
  const kinds = driverKindMap(config.drivers ?? []);

  const lineEdges: Array<{ from: string; to: string }> = [];
  for (const coupling of config.couplings ?? []) {
    const label = `couplings ${coupling.from} → ${coupling.to}`;
    if (!dofExists(coupling.to)) errors.push(`${label}: 目标 DOF 不存在`);
    if (!Number.isFinite(coupling.coef) || coupling.coef === 0) errors.push(`${label}: coef 必须是非零有限数`);
    const cap = coupling.cap ?? 0.5;
    if (!positive(cap)) errors.push(`${label}: cap 必须 > 0`);
    if (Number.isFinite(coupling.coef) && Math.abs(coupling.coef) > cap) errors.push(`${label}: |coef| 超过 cap`);
    if ((coupling.delayMs ?? 0) < 0) errors.push(`${label}: delayMs 不能为负`);
    if (coupling.type !== undefined && coupling.type !== "velocity" && coupling.type !== "position") {
      errors.push(`${label}: type 只能是 velocity / position`);
    }
    if (coupling.tauMs !== undefined && !positive(coupling.tauMs)) errors.push(`${label}: tauMs 必须 > 0`);
    const parsed = parseCouplingSource(coupling.from, coupling.type, coupling.tauMs, kinds);
    if (!parsed.ok) {
      errors.push(`${label}: ${parsed.error}`);
      continue;
    }
    if (parsed.source.kind === "line") {
      if (!dofExists(parsed.source.dof)) errors.push(`${label}: 来源 DOF 不存在`);
      else lineEdges.push({ from: parsed.source.dof, to: coupling.to });
    }
  }
  const cycle = findCycle(lineEdges);
  if (cycle) errors.push(`couplings: 提线来源存在环（${cycle}），v1 要求 DAG`);

  const gazeChain = config.gazeChain;
  if (gazeChain) {
    if (kinds.get(gazeChain.driver) !== "gaze") {
      errors.push(`gazeChain.driver: 必须是 gaze 驱动`);
    }
    if (!(gazeChain.threshold >= 0 && gazeChain.threshold < 1)) {
      errors.push(`gazeChain.threshold: 需要 [0, 1)`);
    }
    for (const [name, stage] of [
      ["head", gazeChain.head],
      ["capture", gazeChain.capture],
      ["body", gazeChain.body],
    ] as const) {
      if (!positive(stage.gain)) errors.push(`gazeChain.${name}.gain: 必须 > 0`);
      if (!(stage.delayMs >= 0)) errors.push(`gazeChain.${name}.delayMs: 不能为负`);
      if (!positive(stage.cap)) errors.push(`gazeChain.${name}.cap: 必须 > 0`);
    }
    for (const key of ["HeadLine.x", "HeadLine.y", "CaptureLine.tilt", "CaptureLine.depth", "BodyLine.x"]) {
      if (!dofExists(key)) errors.push(`gazeChain: 目标 DOF 不存在 ${key}`);
    }
  }

  const motionChain = config.motionChain;
  if (motionChain) {
    const checkStage = (stage: MotionChainStageConfig | undefined, prefix: string): void => {
      if (!isObject(stage)) {
        errors.push(`${prefix}: 缺失`);
        return;
      }
      if (!positive(stage.gain)) errors.push(`${prefix}.gain: 必须 > 0`);
      if (!nonNegative(stage.delayMs)) errors.push(`${prefix}.delayMs: 不能为负`);
      if (!positive(stage.cap)) errors.push(`${prefix}.cap: 必须 > 0`);
    };
    const attention = motionChain.attention;
    if (!isObject(attention)) {
      errors.push("motionChain.attention: 缺失");
    } else {
      if (kinds.get(attention.driver) !== "gaze") {
        errors.push("motionChain.attention.driver: 必须是 gaze 驱动");
      }
      if (!(attention.threshold >= 0 && attention.threshold < 1)) {
        errors.push("motionChain.attention.threshold: 需要 [0, 1)");
      }
      checkStage(attention.head?.x, "motionChain.attention.head.x");
      checkStage(attention.head?.y, "motionChain.attention.head.y");
      checkStage(attention.capture?.x, "motionChain.attention.capture.x");
      checkStage(attention.capture?.y, "motionChain.attention.capture.y");
      checkStage(attention.capture?.depth, "motionChain.attention.capture.depth");
    }
    const sway = motionChain.sway;
    if (!isObject(sway)) {
      errors.push("motionChain.sway: 缺失");
    } else {
      if (kinds.get(sway.driver) !== "weight") {
        errors.push("motionChain.sway.driver: 必须是 weight 驱动");
      }
      checkStage(sway.head?.x, "motionChain.sway.head.x");
      checkStage(sway.capture?.x, "motionChain.sway.capture.x");
    }
    for (const key of ["HeadLine.x", "HeadLine.y", "CaptureLine.x", "CaptureLine.y", "CaptureLine.depth"]) {
      if (!dofExists(key)) errors.push(`motionChain: 目标 DOF 不存在 ${key}`);
    }
  }

  const limits = config.limits;
  if (!limits || !(limits.defaultBudget >= 0)) errors.push("limits.defaultBudget: 必须 >= 0");
  if (!limits || !positive(limits.defaultRate)) errors.push("limits.defaultRate: 必须 > 0");
  if (!limits || !positive(limits.refSpeed)) errors.push("limits.refSpeed: 必须 > 0");
  for (const key of Object.keys(limits?.budgets ?? {})) {
    if (!dofExists(key)) errors.push(`limits.budgets.${key}: DOF 不存在`);
    if (!(limits.budgets![key] >= 0)) errors.push(`limits.budgets.${key}: 必须 >= 0`);
  }
  for (const key of Object.keys(limits?.rates ?? {})) {
    if (!dofExists(key)) errors.push(`limits.rates.${key}: DOF 不存在`);
    if (!positive(limits.rates![key])) errors.push(`limits.rates.${key}: 必须 > 0`);
  }

  const spring = config.spring;
  if (!spring || !positive(spring.default?.omega) || !positive(spring.default?.zeta)) {
    errors.push("spring.default: omega / zeta 必须 > 0");
  }
  for (const [lineId, tuning] of Object.entries(spring?.byLine ?? {})) {
    if (!lineExists(lineId)) errors.push(`spring.byLine.${lineId}: 线不存在`);
    const row = tuning as SpringTuning;
    if (!positive(row.omega) || !positive(row.zeta)) errors.push(`spring.byLine.${lineId}: omega / zeta 必须 > 0`);
  }
  for (const [key, tuning] of Object.entries(spring?.byDof ?? {})) {
    if (!dofExists(key)) errors.push(`spring.byDof.${key}: DOF 不存在`);
    const row = tuning as SpringTuning;
    if (!positive(row.omega) || !positive(row.zeta)) errors.push(`spring.byDof.${key}: omega / zeta 必须 > 0`);
  }

  if (!positive(config.velocityTauMs)) errors.push("velocityTauMs: 必须 > 0");
  return errors;
}

export const dynamicsConfig = raw as unknown as DynamicsConfig;
const loadErrors = validateDynamicsConfig(dynamicsConfig);
if (loadErrors.length > 0) throw new Error(`dynamics.json 校验失败：${loadErrors.join("；")}`);
