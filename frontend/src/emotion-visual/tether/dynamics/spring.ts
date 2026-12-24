// #提线 · #动态拟真
/**
 * 单个 DOF 的弹簧-阻尼（半隐式欧拉）。
 *
 * 这一层只负责「追目标」：目标可以来自神 / 形 / 自主残差，
 * 无论上层怎么切，最终都经过同一条物理曲线落到线上。
 */

import type { ProfileConfig, SpringConfig, SpringTuning } from "./types";

export interface SpringState {
  x: number;
  v: number;
}

const MAX_DT = 0.05;
const MAX_SUBSTEP = 0.008;

export function tuningFor(spring: SpringConfig, key: string): SpringTuning {
  const line = key.slice(0, key.indexOf("."));
  return spring.byDof?.[key] ?? spring.byLine?.[line] ?? spring.default;
}

/** 原地推进状态；dt 过大时截断并按 <=8ms 子步积分，保证稳定。 */
export function springStep(
  state: SpringState,
  target: number,
  tuning: SpringTuning,
  profile: ProfileConfig,
  dtSeconds: number,
): void {
  const total = Math.min(Math.max(dtSeconds, 0), MAX_DT);
  if (total <= 0) return;
  const omega = Math.max(tuning.omega * profile.omega, 0.01);
  const zeta = Math.max(tuning.zeta * profile.zeta, 0.01);
  const steps = Math.max(1, Math.ceil(total / MAX_SUBSTEP));
  const h = total / steps;
  for (let i = 0; i < steps; i++) {
    const accel = omega * omega * (target - state.x) - 2 * zeta * omega * state.v;
    state.v += accel * h;
    state.x += state.v * h;
  }
}
