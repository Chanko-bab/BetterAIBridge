// #提线 · #动态拟真
/**
 * 动态拟真层（逐帧执行）。
 *
 * 每一步：
 *   1. 驱动源采样（呼吸 / 眨眼 / 视线 / 重心）
 *   2. 耦合矩阵把驱动值与提线运动折成每个 DOF 的残差 P_raw
 *   3. 预算软限 + authority → P*
 *   4. 总目标 S = 语义目标 + P*，经限速后交给弹簧-阻尼
 *   5. 输出归一化 DOF 值（供 resolve 写参数；本层不直接碰 Live2D）
 *
 * 它不知道神/形/自动机，只执行「这一帧各 DOF 应该在哪」；
 * 谁来设定 targets / authority，是上层状态机的事。
 */

import { allDofKeys, dynamicsConfig, validateDynamicsConfig } from "./config";
import { compileCouplings, normalizeSource, type CompiledCoupling } from "./couplings";
import { createDrivers, type DriverRuntime } from "./drivers";
import { GazeChain } from "./gaze-chain";
import { MotionChain } from "./motion-chain";
import { clamp, clamp01, rateLimit, softLimit } from "./limits";
import { springStep, tuningFor, type SpringState } from "./spring";
import { DRIVER_CHANNELS } from "./types";
import type {
  DriverKind,
  DynamicsConfig,
  DynamicsFrame,
  DynamicsHeadBand,
  DynamicsHeadBandAxis,
  DynamicsInput,
  ProfileName,
} from "./types";

export interface DynamicsOptions {
  /** 固定种子：同一种子 + 同一 dt 序列 = 同一段呼吸/眨眼。 */
  seed?: number;
}

const DEFAULT_SEED = 20261214;

/**
 * 把头线允许带的单轴规整为可裁剪范围：
 * 非有限或 min>max 按无带处理；有效带先与 DOF 自身的 [-1,1] 量程求交集（不改变 DOF 量程）；
 * 与量程完全无交集的带（如 [1.2,2]）钉到最近的可达边界（±1），而不是退化成无带。
 */
function resolveHeadBandAxis(axis: DynamicsHeadBandAxis | undefined): DynamicsHeadBandAxis | null {
  if (!axis || !Number.isFinite(axis.min) || !Number.isFinite(axis.max) || axis.min > axis.max) return null;
  const min = Math.max(axis.min, -1);
  const max = Math.min(axis.max, 1);
  if (min > max) {
    const bound = clamp(axis.min, -1, 1);
    return { min: bound, max: bound };
  }
  return { min, max };
}

export class DynamicsLayer {
  private readonly config: DynamicsConfig;
  private readonly seed: number;
  private readonly dofKeys: readonly string[];
  private readonly states: Record<string, SpringState> = {};
  private readonly previousFinal: Record<string, number> = {};
  private readonly previousVelocity: Record<string, number> = {};
  private readonly previousDesired: Record<string, number> = {};
  private readonly driverChannels: Record<string, readonly string[]>;
  private drivers: Record<string, DriverRuntime>;
  private edges: CompiledCoupling[];
  private readonly gazeChain: GazeChain | null;
  private readonly motionChain: MotionChain | null;
  private elapsed = 0;

  constructor(config: DynamicsConfig = dynamicsConfig, options: DynamicsOptions = {}) {
    const errors = validateDynamicsConfig(config);
    if (errors.length > 0) throw new Error(`动态拟真配置无效：${errors.join("；")}`);
    this.config = config;
    this.seed = options.seed ?? DEFAULT_SEED;
    this.dofKeys = allDofKeys();
    for (const key of this.dofKeys) {
      this.states[key] = { x: 0, v: 0 };
      this.previousFinal[key] = 0;
      this.previousVelocity[key] = 0;
      this.previousDesired[key] = 0;
    }
    this.driverChannels = Object.fromEntries(
      config.drivers.map((d) => [d.id, DRIVER_CHANNELS[d.kind as DriverKind] ?? ["value"]]),
    );
    this.drivers = createDrivers(config.drivers, this.seed);
    this.edges = compileCouplings(config.couplings, config.drivers);
    this.gazeChain = config.gazeChain ? new GazeChain(config.gazeChain) : null;
    this.motionChain = config.motionChain
      ? new MotionChain(config.motionChain, config.profiles, this.seed)
      : null;
  }

  /**
   * 直接把状态钉到给定目标（不产生过渡），用于启动 / 切模型 / 重开动态层：
   * 快照当前语义目标 S，弹簧与延迟缓冲都从 S 开始，不会先跳回 0 再弹回来。
   */
  snap(targets: Record<string, number> = {}, headBand?: DynamicsHeadBand): void {
    const headBandX = resolveHeadBandAxis(headBand?.x);
    const headBandY = resolveHeadBandAxis(headBand?.y);
    for (const key of this.dofKeys) {
      let target = clamp(targets[key] ?? 0, -1, 1);
      const band = key === "HeadLine.x" ? headBandX : key === "HeadLine.y" ? headBandY : null;
      if (band) target = clamp(target, band.min, band.max);
      this.states[key] = { x: target, v: 0 };
      this.previousFinal[key] = target;
      this.previousVelocity[key] = 0;
      this.previousDesired[key] = target;
    }
    this.edges = compileCouplings(this.config.couplings, this.config.drivers);
    this.gazeChain?.reset();
    this.motionChain?.reset();
  }

  /** 只钉住一个 DOF（人工滑条直写时用），不动其余 DOF 与延迟缓冲。 */
  snapDof(key: string, value: number): void {
    if (!(key in this.states)) return;
    const v = clamp(value, -1, 1);
    this.states[key] = { x: v, v: 0 };
    this.previousFinal[key] = v;
    this.previousVelocity[key] = 0;
    this.previousDesired[key] = v;
  }

  /** 默认档位（配置里写明的），运行时初始化/调试快照用。 */
  get defaultProfile(): ProfileName {
    return this.config.defaultProfile;
  }

  /** 推进一帧。dt 是秒；超过 50ms 时物理积分内部截断。 */
  step(dt: number, input: DynamicsInput = {}): DynamicsFrame {
    const dtEff = Math.min(Math.max(dt, 0), 0.05);
    this.elapsed += dtEff;
    const profileName: ProfileName = input.profile ?? this.config.defaultProfile;
    const profile = this.config.profiles[profileName];
    const energy = clamp(input.mods?.energy ?? 0, -1, 1);
    const tension = clamp(input.mods?.tension ?? 0, -1, 1);
    const warmth = clamp(input.mods?.warmth ?? 0, -1, 1);
    const low = clamp(input.mods?.low ?? 0, -1, 1);
    const dominance = clamp(input.mods?.dominance ?? 0, -1, 1);
    const arousal = input.mods?.arousal !== undefined
      ? clamp01(input.mods.arousal)
      : clamp01(0.5 + 0.45 * energy + 0.35 * tension - 0.25 * low + 0.1 * warmth);
    // 语音能量 / 说话态：只由既有 TTS / 预览说话叠加层同步进来；缺省 0，旧输入完全兼容。
    const speech = Number.isFinite(input.mods?.speech) ? clamp01(input.mods!.speech as number) : 0;
    const speaking = Number.isFinite(input.mods?.speaking) ? clamp01(input.mods!.speaking as number) : 0;

    const driverSamples: Record<string, Record<string, number>> = {};
    const driversOn = input.drivers !== false;
    for (const [id, driver] of Object.entries(this.drivers)) {
      if (driversOn) {
        driverSamples[id] = driver.sample({
          dt: dtEff,
          time: this.elapsed,
          profile,
          arousal,
          energy,
          tension,
          warmth,
          low,
          dominance,
          speech,
          speaking,
        });
      } else {
        // 驱动关掉时不推进相位：只产出 0，弹簧会把线收回语义目标 S
        driverSamples[id] = Object.fromEntries((this.driverChannels[id] ?? ["value"]).map((ch) => [ch, 0]));
      }
    }

    const rawP: Record<string, number> = {};
    for (const key of this.dofKeys) rawP[key] = 0;
    for (const edge of this.edges) {
      let value: number;
      if (edge.source.kind === "driver") {
        value = driverSamples[edge.source.id]?.[edge.source.channel] ?? 0;
      } else if (edge.source.velocity) {
        value = normalizeSource(this.previousVelocity[edge.source.dof] ?? 0, this.config.limits.refSpeed, true);
      } else {
        value = clamp(this.previousFinal[edge.source.dof] ?? 0, -1, 1);
      }
      edge.delay.push(this.elapsed, value);
      const delayed = edge.delay.read(this.elapsed - edge.delayMs / 1000);
      let contribution = clamp(edge.coef * delayed, -edge.cap, edge.cap);
      if (edge.tauMs > 0) {
        const alpha = dtEff > 0 ? 1 - Math.exp(-dtEff / (edge.tauMs / 1000)) : 0;
        edge.filtered += (contribution - edge.filtered) * alpha;
        contribution = edge.filtered;
      } else {
        edge.filtered = contribution;
      }
      rawP[edge.to] += contribution;
    }
    if (this.gazeChain && this.config.gazeChain) {
      const gaze = driverSamples[this.config.gazeChain.driver] ?? {};
      const chain = this.gazeChain.step(this.elapsed * 1000, gaze.x ?? 0, gaze.y ?? 0);
      for (const [key, value] of Object.entries(chain)) rawP[key] += value;
    }
    if (this.motionChain && this.config.motionChain) {
      const att = driverSamples[this.config.motionChain.attention.driver] ?? {};
      const sw = driverSamples[this.config.motionChain.sway.driver] ?? {};
      const chain = this.motionChain.step(this.elapsed * 1000, {
        gazeX: att.x ?? 0,
        gazeY: att.y ?? 0,
        sway: sw.value ?? 0,
        profile: profileName,
        drivers: driversOn,
        dt: dtEff,
        mods: {
          arousal,
          valence: input.mods?.valence,
          energy,
          tension,
          warmth,
          low,
          dominance,
          speech,
          speaking,
        },
      });
      const chainGain = clamp(input.motionChainGain ?? 1, 0, 2);
      const headGain = Number.isFinite(input.motionHeadGain) ? clamp(input.motionHeadGain!, 0, 1) : 1;
      for (const [key, value] of Object.entries(chain)) {
        const isHead = key === "HeadLine.x" || key === "HeadLine.y";
        rawP[key] += value * chainGain * (isHead ? headGain : 1);
      }
    }

    const headBandX = resolveHeadBandAxis(input.headBand?.x);
    const headBandY = resolveHeadBandAxis(input.headBand?.y);
    const values: Record<string, number> = {};
    const residual: Record<string, number> = {};
    const desiredMap: Record<string, number> = {};
    const authorityMap: Record<string, number> = {};
    for (const key of this.dofKeys) {
      const band = key === "HeadLine.x" ? headBandX : key === "HeadLine.y" ? headBandY : null;
      const target = clamp(input.targets?.[key] ?? 0, -1, 1);
      const authority = clamp01(input.authority?.[key] ?? 1);
      const budget = (this.config.limits.budgets?.[key] ?? this.config.limits.defaultBudget) * profile.budget;
      const applied = softLimit(rawP[key], budget) * authority;
      residual[key] = applied;
      authorityMap[key] = authority;

      const rate = (this.config.limits.rates?.[key] ?? this.config.limits.defaultRate) * profile.rate;
      let combined = clamp(target + applied, -1, 1);
      if (band) combined = clamp(combined, band.min, band.max);
      let desired = rateLimit(this.previousDesired[key], combined, rate, dtEff);
      if (band) desired = clamp(desired, band.min, band.max);
      this.previousDesired[key] = desired;
      desiredMap[key] = desired;

      const state = this.states[key];
      springStep(state, desired, tuningFor(this.config.spring, key), profile, dtEff);
      let out = clamp(state.x, -1, 1);
      if (band) {
        const clamped = clamp(out, band.min, band.max);
        // 最终输出必须不越带：改写了弹簧状态就写回，避免下一帧从带外继续弹。
        if (clamped !== state.x) state.x = clamped;
        out = clamped;
        // 贴带且速度仍指向带外时清零，防止继续积累过冲。
        if ((out >= band.max && state.v > 0) || (out <= band.min && state.v < 0)) state.v = 0;
      }
      values[key] = out;
    }

    this.updateVelocity(values, dtEff);
    Object.assign(this.previousFinal, values);
    return {
      values,
      residual,
      desired: desiredMap,
      authority: authorityMap,
      drivers: driverSamples,
      profile: profileName,
      time: this.elapsed,
    };
  }

  /** 重新播种并回到静止（切模型 / 重启时用）。 */
  reset(): void {
    this.elapsed = 0;
    for (const key of this.dofKeys) {
      this.states[key] = { x: 0, v: 0 };
      this.previousFinal[key] = 0;
      this.previousVelocity[key] = 0;
      this.previousDesired[key] = 0;
    }
    this.drivers = createDrivers(this.config.drivers, this.seed);
    this.edges = compileCouplings(this.config.couplings, this.config.drivers);
    this.gazeChain?.reset();
    this.motionChain?.reset();
  }

  /** 调试用：当前所有 DOF 键。 */
  get dofs(): readonly string[] {
    return this.dofKeys;
  }

  private updateVelocity(values: Record<string, number>, dt: number): void {
    if (!(dt > 0)) return;
    const tau = Math.max(this.config.velocityTauMs, 1) / 1000;
    const alpha = 1 - Math.exp(-dt / tau);
    for (const key of this.dofKeys) {
      const raw = (values[key] - this.previousFinal[key]) / dt;
      this.previousVelocity[key] += (raw - this.previousVelocity[key]) * alpha;
    }
  }
}
