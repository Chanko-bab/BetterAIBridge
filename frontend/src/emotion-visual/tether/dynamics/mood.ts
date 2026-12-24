// #提线 · #动态拟真
/**
 * 表演层的情绪/语音响应求值（驱动与 MotionChain 共用）。
 *
 * 只读已归一化的输入；不产生新链路：情绪潜变量来自既有 DynamicsMods，
 * 语音能量/说话态来自既有 TTS / 预览说话叠加层（由 body runtime 同步进来）。
 */

import type { MoodResponseConfig } from "./types";

export interface MoodInput {
  arousal: number;
  energy: number;
  tension: number;
  warmth: number;
  low: number;
  dominance: number;
  speech: number;
  speaking: number;
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/**
 * value = clamp(base + Σ coef × 输入, min, max)。
 * 未提供配置时返回 fallback（节奏/幅度默认倍率 1）；省略的系数按 0。
 */
export function moodResponse(cfg: MoodResponseConfig | undefined, ctx: MoodInput, fallback: number): number {
  if (!cfg) return fallback;
  const raw = cfg.base
    + (cfg.arousal ?? 0) * ctx.arousal
    + (cfg.energy ?? 0) * ctx.energy
    + (cfg.tension ?? 0) * ctx.tension
    + (cfg.warmth ?? 0) * ctx.warmth
    + (cfg.low ?? 0) * ctx.low
    + (cfg.dominance ?? 0) * ctx.dominance
    + (cfg.speech ?? 0) * (ctx.speech ?? 0)
    + (cfg.speaking ?? 0) * (ctx.speaking ?? 0);
  return clamp(raw, cfg.min ?? 0.2, cfg.max ?? 2.5);
}
