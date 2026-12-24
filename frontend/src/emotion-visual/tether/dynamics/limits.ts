// #提线 · #动态拟真
/**
 * 动态拟真的限制原语（纯函数）。
 *
 * 限制只作用在「被牵动的残差 / 目标」上，不反压驱动源：
 * 源该动多少还是动多少，只是它传到某个 DOF 的那一份被截住。
 */

export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** 软饱和：raw 小时近似线性，超过预算后渐近到 ±budget。 */
export function softLimit(raw: number, budget: number): number {
  if (!(budget > 0)) return 0;
  return budget * Math.tanh(raw / budget);
}

/** 每帧目标最多变化 rate*dt（按绝对速率限速），避免硬切。 */
export function rateLimit(previous: number, next: number, ratePerSecond: number, dtSeconds: number): number {
  if (!(ratePerSecond > 0) || !(dtSeconds > 0)) return next;
  const maxDelta = ratePerSecond * dtSeconds;
  return clamp(next, previous - maxDelta, previous + maxDelta);
}
