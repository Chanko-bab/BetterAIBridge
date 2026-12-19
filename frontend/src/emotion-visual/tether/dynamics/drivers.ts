/**
 * 常驻驱动源：呼吸、眨眼、视线、重心、身线事件。
 *
 * 每个驱动源只产出「它自己该动的量」（归一化），
 * 具体牵动哪条线、牵多少，由 couplings.json 的矩阵决定。
 */

import { mulberry32, type Rng } from "./rng";
import type {
  BlinkDriverConfig,
  BreathDriverConfig,
  DriverConfig,
  GazeDriverConfig,
  IdleDriverConfig,
  ProfileConfig,
  WeightDriverConfig,
} from "./types";

export interface DriverContext {
  dt: number;
  time: number;
  profile: ProfileConfig;
  arousal: number;
  energy: number;
  tension: number;
  warmth: number;
  low: number;
  dominance: number;
}

export interface DriverRuntime {
  readonly id: string;
  sample(ctx: DriverContext): Record<string, number>;
}

function within(rng: Rng, range: [number, number]): number {
  return range[0] + rng() * (range[1] - range[0]);
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function createBreath(cfg: BreathDriverConfig, rng: Rng): DriverRuntime {
  let period = within(rng, cfg.period);
  let phase = rng() * Math.PI * 2;
  return {
    id: cfg.id,
    sample(ctx) {
      const speed = clamp(0.85 + 0.4 * ctx.arousal + 0.25 * ctx.energy - 0.2 * ctx.low, 0.3, 2.2);
      const current = (period * ctx.profile.breathPeriod) / speed;
      phase += (Math.PI * 2 * ctx.dt) / current;
      if (phase >= Math.PI * 2) {
        phase -= Math.PI * 2;
        const jitter = 1 + (rng() * 2 - 1) * (cfg.jitter ?? 0.1);
        period = within(rng, cfg.period) * jitter;
      }
      const ampFactor = clamp(0.85 + 0.3 * ctx.arousal + 0.15 * ctx.warmth - 0.2 * ctx.tension - 0.1 * ctx.low, 0.2, 1.6);
      const amp = cfg.amp * ctx.profile.amplitude * ampFactor;
      return { value: amp * Math.sin(phase) };
    },
  };
}

function createBlink(cfg: BlinkDriverConfig, rng: Rng): DriverRuntime {
  let nextAt = within(rng, cfg.interval) * 0.6;
  let start = -1;
  let doublePending = false;
  const duration = Math.max(cfg.durationMs, 1) / 1000;
  return {
    id: cfg.id,
    sample(ctx) {
      if (start < 0 && ctx.time >= nextAt) {
        start = ctx.time;
        doublePending = rng() < cfg.doubleProb;
      }
      let value = 0;
      if (start >= 0) {
        const progress = (ctx.time - start) / duration;
        if (progress >= 1) {
          start = -1;
          if (doublePending) {
            doublePending = false;
            nextAt = ctx.time + 0.12;
          } else {
            const activity = clamp(0.8 + 0.5 * ctx.arousal + 0.2 * ctx.tension + 0.15 * ctx.energy, 0.3, 2.5);
            const scale = ctx.profile.blinkInterval / activity;
            nextAt = ctx.time + within(rng, cfg.interval) * scale;
          }
        } else {
          value = progress < 0.35 ? progress / 0.35 : 1 - (progress - 0.35) / 0.65;
        }
      }
      const amp = clamp(0.85 + 0.15 * ctx.arousal + 0.1 * ctx.dominance, 0.4, 1.3);
      return { value: clamp(value, 0, 1) * cfg.amp * ctx.profile.amplitude * amp };
    },
  };
}

function createGaze(cfg: GazeDriverConfig, rng: Rng): DriverRuntime {
  let x = (rng() * 2 - 1) * 0.1;
  let y = (rng() * 2 - 1) * 0.05;
  let targetX = x;
  let targetY = y;
  let nextAt = within(rng, cfg.interval) * 0.5;
  let tau = within(rng, cfg.saccadeMs) / 1000;
  const driftAmpX = within(rng, cfg.drift);
  const driftAmpY = within(rng, cfg.drift) * 0.6;
  const driftPeriodX = within(rng, cfg.driftPeriod);
  const driftPeriodY = within(rng, cfg.driftPeriod);
  const phaseX = rng() * Math.PI * 2;
  const phaseY = rng() * Math.PI * 2;
  return {
    id: cfg.id,
    sample(ctx) {
      if (ctx.time >= nextAt) {
        const amp = within(rng, cfg.amp);
        targetX = (rng() * 2 - 1) * amp;
        targetY = (rng() * 2 - 1) * amp * 0.7;
        nextAt = ctx.time + within(rng, cfg.interval);
        tau = within(rng, cfg.saccadeMs) / 1000;
      }
      const k = 1 - Math.exp(-ctx.dt / Math.max(tau, 0.016));
      x += (targetX - x) * k;
      y += (targetY - y) * k;
      const driftX = driftAmpX * Math.sin((Math.PI * 2 * ctx.time) / driftPeriodX + phaseX);
      const driftY = driftAmpY * Math.sin((Math.PI * 2 * ctx.time) / driftPeriodY + phaseY);
      const activity = ctx.profile.gazeActivity
        * clamp(0.7 + 0.6 * ctx.arousal + 0.25 * ctx.energy + 0.2 * ctx.tension - 0.15 * ctx.low + 0.12 * ctx.dominance, 0.2, 2.5);
      return {
        x: clamp((x + driftX) * activity, -1, 1),
        y: clamp((y + driftY) * activity, -1, 1),
      };
    },
  };
}

function createWeight(cfg: WeightDriverConfig, rng: Rng): DriverRuntime {
  let period = within(rng, cfg.period);
  let amplitude = within(rng, cfg.amp);
  let phase = rng() * Math.PI * 2;
  return {
    id: cfg.id,
    sample(ctx) {
      const speed = clamp(1 + 0.15 * ctx.energy - 0.1 * ctx.low + 0.1 * ctx.tension, 0.5, 2);
      phase += (Math.PI * 2 * ctx.dt * speed) / period;
      if (phase >= Math.PI * 2) {
        phase -= Math.PI * 2;
        const jitter = 1 + (rng() * 2 - 1) * (cfg.jitter ?? 0.15);
        period = within(rng, cfg.period) * jitter;
        amplitude = within(rng, cfg.amp);
      }
      const gain = ctx.profile.weight
        * clamp(0.85 + 0.25 * ctx.arousal + 0.1 * ctx.energy - 0.15 * ctx.tension + 0.12 * ctx.dominance, 0.2, 2);
      return { value: amplitude * gain * Math.sin(phase) };
    },
  };
}

type IdleEventMode = "rest" | "rise" | "hold" | "fall";

function smoothStep(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * 常驻身线-捕线事件：
 * - 纯时间驱动，不看情绪/语义/外部事件；
 * - 一条缓慢连续的 bodyX 基线；
 * - 随机等待后选方向、轴（横向/竖向）、幅度、上升/保持/回落时长，叠加一个位移事件；
 * - 可选在事件开始时附带一次眨眼脉冲；
 * - 捕线横向与身线同向，深度按 |bodyX| 后仰；
 * - 竖向事件带符号：上移时头部微仰、身体后仰，下移时全部反向。
 */
function createIdle(cfg: IdleDriverConfig, rng: Rng): DriverRuntime {
  const TAU = Math.PI * 2;
  const event = cfg.event;
  let period = within(rng, cfg.period);
  let phase = rng() * TAU;
  let phase2 = rng() * TAU;
  let mode: IdleEventMode = "rest";
  let nextAt = within(rng, event.interval) * 0.7;
  let eventStart = 0;
  let eventPeak = 0;
  let eventRise = 0.5;
  let eventHold = 0.5;
  let eventFall = 0.5;
  let eventAxis: "lateral" | "vertical" = "lateral";
  let blinkAt = -1;
  let blinkStart = -1;
  return {
    id: cfg.id,
    sample(ctx) {
      const pace = Math.max(0.2, ctx.profile.idlePeriod ?? 1);
      const periodNow = Math.max(0.2, period * pace);
      phase += (TAU * ctx.dt) / periodNow;
      phase2 += (TAU * ctx.dt) / Math.max(0.2, periodNow * 1.83);
      if (phase >= TAU) {
        phase -= TAU;
        const jitter = 1 + (rng() * 2 - 1) * (cfg.jitter ?? 0.1);
        period = within(rng, cfg.period) * jitter;
      }
      if (phase2 >= TAU) phase2 -= TAU;

      if (mode === "rest" && ctx.time >= nextAt) {
        mode = "rise";
        eventStart = ctx.time;
        eventAxis = rng() < (event.verticalProb ?? 0.45) ? "vertical" : "lateral";
        const eventAmp = eventAxis === "vertical" ? (event.verticalAmp ?? event.amp) : event.amp;
        eventPeak = (rng() < 0.5 ? -1 : 1) * within(rng, eventAmp);
        eventRise = Math.max(0.05, (within(rng, event.riseMs) / 1000) * pace);
        eventHold = Math.max(0, (within(rng, event.holdMs) / 1000) * pace);
        eventFall = Math.max(0.05, (within(rng, event.fallMs) / 1000) * pace);
        blinkAt = rng() < event.blinkProb
          ? ctx.time + within(rng, event.blinkDelayMs) / 1000
          : -1;
      }

      let eventValue = 0;
      if (mode !== "rest") {
        const t = Math.max(0, ctx.time - eventStart);
        if (mode === "rise") {
          eventValue = eventPeak * smoothStep(t / eventRise);
          if (t >= eventRise) mode = "hold";
        } else if (mode === "hold") {
          eventValue = eventPeak;
          if (t >= eventRise + eventHold) mode = "fall";
        } else {
          const p = clamp((t - eventRise - eventHold) / eventFall, 0, 1);
          eventValue = eventPeak * (1 - smoothStep(p));
          if (p >= 1) {
            mode = "rest";
            eventValue = 0;
            nextAt = ctx.time + within(rng, event.interval) * pace;
          }
        }
      }

      if (blinkAt >= 0 && ctx.time >= blinkAt) {
        blinkAt = -1;
        blinkStart = ctx.time;
      }
      let blink = 0;
      if (blinkStart >= 0) {
        const bt = ctx.time - blinkStart;
        blink = bt < 0.045 ? bt / 0.045 : clamp(1 - (bt - 0.045) / 0.095, 0, 1);
        if (bt >= 0.14) blinkStart = -1;
      }

      const gain = (ctx.profile.idle ?? 1);
      const base = cfg.amp * (0.72 * Math.sin(phase) + 0.28 * Math.sin(phase2));
      const lateralEvent = eventAxis === "lateral" ? eventValue : 0;
      const verticalEvent = eventAxis === "vertical" ? eventValue : 0;
      const bodyX = clamp((base + lateralEvent) * gain, -1, 1);
      const bodyY = clamp(verticalEvent * gain, -1, 1);
      return {
        bodyX,
        bodyY,
        captureDepth: clamp(
          -Math.abs(bodyX) * event.captureBack - bodyY * (event.verticalBack ?? 0.45),
          -1,
          1,
        ),
        blink,
      };
    },
  };
}

function createOne(cfg: DriverConfig, rng: Rng): DriverRuntime {
  switch (cfg.kind) {
    case "breath":
      return createBreath(cfg, rng);
    case "blink":
      return createBlink(cfg, rng);
    case "gaze":
      return createGaze(cfg, rng);
    case "weight":
      return createWeight(cfg, rng);
    case "idle":
      return createIdle(cfg, rng);
  }
}

export function createDrivers(configs: DriverConfig[], seed: number): Record<string, DriverRuntime> {
  const rng = mulberry32(seed);
  const out: Record<string, DriverRuntime> = {};
  for (const cfg of configs) out[cfg.id] = createOne(cfg, rng);
  return out;
}
