// #提线 · #动态拟真
/**
 * 视线注意力链：眼先动 → 头延迟跟随 → 捕捉轻倾 → 身体配重。
 *
 * 视线驱动超过眼线舒适阈值后，超出部分依次经延迟/衰减传递到下一级；
 * 每级幅度受独立 cap 限制。该链是前馈 DAG，不依赖提线反馈环。
 */

import { DelayBuffer } from "./couplings";
import { clamp } from "./limits";
import type { GazeChainConfig } from "./types";

export type GazeChainTuning = GazeChainConfig;

export class GazeChain {
  private readonly headX = new DelayBuffer();
  private readonly headY = new DelayBuffer();
  private readonly captureX = new DelayBuffer();
  private readonly captureY = new DelayBuffer();
  private readonly bodyX = new DelayBuffer();

  constructor(private readonly tuning: GazeChainTuning) {}

  reset(): void {
    this.headX.reset();
    this.headY.reset();
    this.captureX.reset();
    this.captureY.reset();
    this.bodyX.reset();
  }

  step(timeMs: number, gazeX: number, gazeY: number): Record<string, number> {
    const t = timeMs / 1000;
    const threshold = clamp(this.tuning.threshold, 0, 0.999);
    const excessX = softExcess(gazeX, threshold);
    const excessY = softExcess(gazeY, threshold);
    const head = this.tuning.head;
    const capture = this.tuning.capture;
    const body = this.tuning.body;

    const rawHeadX = clamp(excessX * head.gain, -head.cap, head.cap);
    const rawHeadY = clamp(excessY * head.gain, -head.cap, head.cap);
    this.headX.push(t, rawHeadX);
    this.headY.push(t, rawHeadY);
    const headX = this.delayed(this.headX, t, head.delayMs);
    const headY = this.delayed(this.headY, t, head.delayMs);

    this.captureX.push(t, headX);
    this.captureY.push(t, headY);
    const capBaseX = this.delayed(this.captureX, t, head.delayMs + capture.delayMs);
    const capBaseY = this.delayed(this.captureY, t, head.delayMs + capture.delayMs);
    const captureX = clamp(capBaseX * capture.gain, -capture.cap, capture.cap);
    const captureY = clamp(capBaseY * capture.gain, -capture.cap, capture.cap);

    this.bodyX.push(t, headX);
    const bodyBaseX = this.delayed(this.bodyX, t, head.delayMs + body.delayMs);
    const bodyX = clamp(bodyBaseX * body.gain, -body.cap, body.cap);

    return {
      "HeadLine.x": headX,
      "HeadLine.y": headY,
      "CaptureLine.tilt": captureX,
      "CaptureLine.depth": -captureY,
      "BodyLine.x": bodyX,
    };
  }

  private delayed(buffer: DelayBuffer, time: number, delayMs: number): number {
    if (delayMs <= 0) return buffer.read(time);
    if (time < delayMs / 1000) return 0;
    return buffer.read(time - delayMs / 1000);
  }
}

function softExcess(value: number, threshold: number): number {
  const mag = Math.abs(clamp(value, -1, 1));
  if (mag <= threshold) return 0;
  return Math.sign(value) * Math.min(1, (mag - threshold) / Math.max(1 - threshold, 1e-6));
}
