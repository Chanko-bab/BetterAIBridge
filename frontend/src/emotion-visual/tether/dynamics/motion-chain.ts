/**
 * 运动链：注意力（视线→头→捕捉）与重心（重心→头→捕捉）的前馈延迟链。
 *
 * 所有输出只写 HeadLine.x/y、CaptureLine.x/y/depth；不写 EyeLine、
 * BodyLine、CaptureLine.tilt，也不依赖提线反馈环。
 */

import { DelayBuffer } from "./couplings";
import { clamp } from "./limits";
import type { MotionChainConfig, MotionChainStageConfig } from "./types";

export interface MotionChainInput {
  gazeX: number;
  gazeY: number;
  sway: number;
}

export class MotionChain {
  private readonly headX = new DelayBuffer();
  private readonly headY = new DelayBuffer();
  private readonly capX = new DelayBuffer();
  private readonly capY = new DelayBuffer();
  private readonly capDepth = new DelayBuffer();
  private readonly swayHeadX = new DelayBuffer();
  private readonly swayCapX = new DelayBuffer();

  constructor(private readonly tuning: MotionChainConfig) {}

  reset(): void {
    this.headX.reset();
    this.headY.reset();
    this.capX.reset();
    this.capY.reset();
    this.capDepth.reset();
    this.swayHeadX.reset();
    this.swayCapX.reset();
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

    return {
      "HeadLine.x": clamp(headX + swayHeadX, -1, 1),
      "HeadLine.y": clamp(headY, -1, 1),
      "CaptureLine.x": clamp(capX + swayCapX, -1, 1),
      "CaptureLine.y": clamp(capY, -1, 1),
      "CaptureLine.depth": clamp(-depth, -1, 1),
    };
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
