// #提线 · #动态拟真
/**
 * 运动链：注意力（视线→头→捕捉）与重心（重心→头→捕捉）的前馈延迟链。
 *
 * 原有输出只写 HeadLine.x/y、CaptureLine.x/y/depth（不写 EyeLine、
 * BodyLine、CaptureLine.tilt，也不依赖提线反馈环）。
 *
 * 三档表演（O-10）：档位 `performance.head` 存在时，额外叠加
 *   - micro：常驻小幅头部微摆（x 左右 / y 点头，独立周期与幅度）；
 *   - emphasis：偶发较大手势（x 偏头 / y 点头 / tilt 歪头，缓起-保持-缓落）；
 *   - follow：头部表演带动 CaptureLine.x/depth 跟随；tilt 直接写 CaptureLine.tilt。
 * 表演层属于 MotionChain：受 motionChainGain 与 motionHeadGain（仅头线）缩放，
 * 且只在常驻驱动开启时推进；没有 `performance.head` 的档位（拟真）输出键与旧实现一致。
 */

import { DelayBuffer } from "./couplings";
import { clamp } from "./limits";
import { moodResponse, type MoodInput } from "./mood";
import { mulberry32, type Rng } from "./rng";
import type {
  DynamicsMods,
  HeadEmphasisConfig,
  HeadMicroAxisConfig,
  HeadPerformanceConfig,
  MotionChainConfig,
  MotionChainStageConfig,
  ProfileConfig,
  ProfileName,
} from "./types";

export interface MotionChainInput {
  gazeX: number;
  gazeY: number;
  sway: number;
  /** 当前档位；省略或该档无 performance.head 时不启用表演层。 */
  profile?: ProfileName;
  /** 是否推进常驻表演层（与 dynamics 的 drivers 开关一致）；省略 true。 */
  drivers?: boolean;
  /** 本帧 dt（秒）；省略时按相邻 timeMs 差推算并夹到 50ms。 */
  dt?: number;
  /** 情绪/语音调制（供 performance.head.reactivity 使用）；省略按中性。 */
  mods?: DynamicsMods;
}

interface MicroAxisState {
  amp: number;
  period: number;
  phase: number;
}

interface EmphasisState {
  nextAt: number;
  start: number;
  gesture: "x" | "y" | "tilt";
  peak: number;
  rise: number;
  hold: number;
  fall: number;
}

interface PerfSample {
  x: number;
  y: number;
  tilt: number;
  captureX: number;
  captureDepth: number;
}

const ZERO_PERF: PerfSample = { x: 0, y: 0, tilt: 0, captureX: 0, captureDepth: 0 };
const TAU = Math.PI * 2;

function smoothStep(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

function moodFromMods(mods: DynamicsMods | undefined): MoodInput {
  const energy = clamp(mods?.energy ?? 0, -1, 1);
  const tension = clamp(mods?.tension ?? 0, -1, 1);
  const warmth = clamp(mods?.warmth ?? 0, -1, 1);
  const low = clamp(mods?.low ?? 0, -1, 1);
  const dominance = clamp(mods?.dominance ?? 0, -1, 1);
  const arousal = mods?.arousal !== undefined
    ? clamp(mods.arousal, 0, 1)
    : clamp(0.5 + 0.45 * energy + 0.35 * tension - 0.25 * low + 0.1 * warmth, 0, 1);
  return {
    arousal,
    energy,
    tension,
    warmth,
    low,
    dominance,
    speech: clamp(mods?.speech ?? 0, 0, 1),
    speaking: clamp(mods?.speaking ?? 0, 0, 1),
  };
}

/**
 * 头部表演器：独立随机源与状态；`init` 在进入某档时重排节奏，`reset` 回零。
 * 输出只进 MotionChain 的 HeadLine.x/y、CaptureLine.x/y/depth/tilt。
 */
class HeadPerformer {
  private rng: Rng;
  private microX: MicroAxisState | null = null;
  private microY: MicroAxisState | null = null;
  private emphasis: EmphasisState | null = null;

  constructor(private readonly seed: number) {
    this.rng = mulberry32(seed ^ 0x9e3779b9);
  }

  reset(): void {
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.microX = null;
    this.microY = null;
    this.emphasis = null;
  }

  init(cfg: HeadPerformanceConfig): void {
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    const micro = (axis: HeadMicroAxisConfig | undefined): MicroAxisState | null => {
      if (!axis) return null;
      return {
        amp: within(this.rng, axis.amp),
        period: Math.max(0.2, within(this.rng, axis.period)),
        phase: 0,
      };
    };
    this.microX = micro(cfg.micro?.x);
    this.microY = micro(cfg.micro?.y);
    const em = cfg.emphasis;
    this.emphasis = em
      ? {
          nextAt: within(this.rng, em.interval) * Math.max(0, em.firstDelay ?? 0.6),
          start: -1,
          gesture: "y",
          peak: 0,
          rise: 0.3,
          hold: 0.2,
          fall: 0.4,
        }
      : null;
  }

  sample(
    dt: number,
    time: number,
    cfg: HeadPerformanceConfig,
    ctx: MoodInput,
  ): PerfSample {
    const rng = this.rng;
    const ampResp = Math.max(0, moodResponse(cfg.reactivity?.amp, ctx, 1));
    const pace = Math.max(0.05, moodResponse(cfg.reactivity?.pace, ctx, 1));
    let x = 0;
    let y = 0;
    let tilt = 0;

    const stepMicro = (
      state: MicroAxisState | null,
      axis: HeadMicroAxisConfig | undefined,
    ): number => {
      if (!state || !axis) return 0;
      state.phase += (TAU * dt * pace) / Math.max(0.2, state.period);
      if (state.phase >= TAU) {
        state.phase -= TAU;
        state.amp = within(rng, axis.amp);
        state.period = Math.max(0.2, within(rng, axis.period));
      }
      return Math.sin(state.phase) * state.amp * ampResp;
    };
    x += stepMicro(this.microX, cfg.micro?.x);
    y += stepMicro(this.microY, cfg.micro?.y);

    const em = this.emphasis;
    const emCfg: HeadEmphasisConfig | undefined = cfg.emphasis;
    if (em && emCfg) {
      if (em.start < 0 && time >= em.nextAt) {
        const g = emCfg.gestures ?? { x: 1 / 3, y: 1 / 3, tilt: 1 / 3 };
        const total = Math.max(0, g.x) + Math.max(0, g.y) + Math.max(0, g.tilt);
        const roll = rng() * (total > 0 ? total : 1);
        const gx = Math.max(0, g.x);
        const gy = Math.max(0, g.y);
        em.gesture = roll < gx ? "x" : roll < gx + gy ? "y" : "tilt";
        const ampRange = em.gesture === "tilt" ? (emCfg.tiltAmp ?? emCfg.amp) : emCfg.amp;
        em.peak = (rng() < 0.5 ? -1 : 1) * within(rng, ampRange) * ampResp;
        em.rise = Math.max(0.04, within(rng, emCfg.riseMs) / 1000 / pace);
        em.hold = Math.max(0, within(rng, emCfg.holdMs) / 1000 / pace);
        em.fall = Math.max(0.04, within(rng, emCfg.fallMs) / 1000 / pace);
        em.start = time;
      }
      if (em.start >= 0) {
        const elapsed = time - em.start;
        let weight = 0;
        if (elapsed < em.rise) weight = smoothStep(elapsed / em.rise);
        else if (elapsed < em.rise + em.hold) weight = 1;
        else if (elapsed < em.rise + em.hold + em.fall) {
          weight = 1 - smoothStep((elapsed - em.rise - em.hold) / em.fall);
        } else {
          em.start = -1;
          em.nextAt = time + within(rng, emCfg.interval) / pace;
        }
        if (weight > 0) {
          const value = em.peak * weight;
          if (em.gesture === "x") x += value;
          else if (em.gesture === "y") y += value;
          else tilt += value;
        }
      }
    }

    const follow = cfg.follow ?? {};
    const captureX = x * clamp(follow.captureX ?? 0, 0, 1);
    const captureDepth = -y * clamp(follow.captureDepth ?? 0, 0, 1);
    return { x, y, tilt, captureX, captureDepth };
  }
}

function within(rng: Rng, range: [number, number]): number {
  return range[0] + rng() * (range[1] - range[0]);
}

export class MotionChain {
  private readonly headX = new DelayBuffer();
  private readonly headY = new DelayBuffer();
  private readonly capX = new DelayBuffer();
  private readonly capY = new DelayBuffer();
  private readonly capDepth = new DelayBuffer();
  private readonly swayHeadX = new DelayBuffer();
  private readonly swayCapX = new DelayBuffer();
  private readonly performer: HeadPerformer;
  private perfProfile: ProfileName | null = null;
  private lastTime: number | null = null;

  constructor(
    private readonly tuning: MotionChainConfig,
    /** 档位表；用于读取 performance.head。省略 = 不启用表演层（旧 MotionChain 行为）。 */
    private readonly profiles?: Partial<Record<ProfileName, ProfileConfig>>,
    seed = 20261214,
  ) {
    this.performer = new HeadPerformer(seed);
  }

  reset(): void {
    this.headX.reset();
    this.headY.reset();
    this.capX.reset();
    this.capY.reset();
    this.capDepth.reset();
    this.swayHeadX.reset();
    this.swayCapX.reset();
    this.performer.reset();
    this.perfProfile = null;
    this.lastTime = null;
  }

  step(timeMs: number, input: MotionChainInput): Record<string, number> {
    const t = timeMs / 1000;
    const attention = this.tuning.attention;
    const sway = this.tuning.sway;
    const threshold = clamp(attention.threshold, 0, 0.999);
    const excessX = softExcess(input.gazeX, threshold);
    const excessY = softExcess(input.gazeY, threshold);

    const rawHeadX = scaled(excessX, attention.head.x);
    const rawHeadY = scaled(excessY, attention.head.y);
    this.headX.push(t, rawHeadX);
    this.headY.push(t, rawHeadY);
    const headX = this.delayed(this.headX, t, attention.head.x.delayMs, 0);
    const headY = this.delayed(this.headY, t, attention.head.y.delayMs, 0);

    this.capX.push(t, headX);
    this.capY.push(t, headY);
    this.capDepth.push(t, headY);
    const capX = scaled(
      this.delayed(this.capX, t, attention.capture.x.delayMs, attention.head.x.delayMs),
      attention.capture.x,
    );
    const capY = scaled(
      this.delayed(this.capY, t, attention.capture.y.delayMs, attention.head.y.delayMs),
      attention.capture.y,
    );
    const depth = scaled(
      this.delayed(this.capDepth, t, attention.capture.depth.delayMs, attention.head.y.delayMs),
      attention.capture.depth,
    );

    const swayInput = clamp(input.sway, -1, 1);
    this.swayHeadX.push(t, swayInput);
    const swayHeadX = scaled(
      this.delayed(this.swayHeadX, t, sway.head.x.delayMs, 0),
      sway.head.x,
    );
    this.swayCapX.push(t, swayHeadX);
    const swayCapX = scaled(
      this.delayed(this.swayCapX, t, sway.capture.x.delayMs, sway.head.x.delayMs),
      sway.capture.x,
    );

    // ---- 档位表演层（performance.head） ----
    const profile = input.profile;
    const perfCfg = profile ? this.profiles?.[profile]?.performance?.head : undefined;
    const perfOn = !!perfCfg && input.drivers !== false;
    const rawDt = input.dt !== undefined
      ? input.dt
      : this.lastTime === null ? 0 : t - this.lastTime;
    const dt = clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, 0.05);
    this.lastTime = t;
    let perf = ZERO_PERF;
    if (perfOn && perfCfg && profile) {
      if (this.perfProfile !== profile) {
        this.performer.init(perfCfg);
        this.perfProfile = profile;
      }
      perf = this.performer.sample(dt, t, perfCfg, moodFromMods(input.mods));
    } else {
      this.perfProfile = null;
    }

    const out: Record<string, number> = {
      "HeadLine.x": clamp(headX + swayHeadX + perf.x, -1, 1),
      "HeadLine.y": clamp(headY + perf.y, -1, 1),
      "CaptureLine.x": clamp(capX + swayCapX + perf.captureX, -1, 1),
      "CaptureLine.y": clamp(capY, -1, 1),
      "CaptureLine.depth": clamp(-depth + perf.captureDepth, -1, 1),
    };
    if (perfOn) out["CaptureLine.tilt"] = clamp(perf.tilt, -1, 1);
    return out;
  }

  private delayed(buffer: DelayBuffer, time: number, delayMs: number, priorMs: number): number {
    const totalMs = priorMs + delayMs;
    if (totalMs <= 0) return buffer.read(time);
    if (time < totalMs / 1000) return 0;
    return buffer.read(time - delayMs / 1000);
  }
}

function scaled(value: number, stage: MotionChainStageConfig): number {
  return clamp(value * stage.gain, -stage.cap, stage.cap);
}

function softExcess(value: number, threshold: number): number {
  const mag = Math.abs(clamp(value, -1, 1));
  if (mag <= threshold) return 0;
  return Math.sign(value) * Math.min(1, (mag - threshold) / Math.max(1 - threshold, 1e-6));
}
