import { describe, expect, it } from "vitest";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { dynamicsConfig } from "../../src/emotion-visual/tether/dynamics/config";
import type { DynamicsHeadBand } from "../../src/emotion-visual/tether/dynamics";
import type { DynamicsConfig } from "../../src/emotion-visual/tether/dynamics/types";

const DT = 1 / 60;

function freshConfig(): DynamicsConfig {
    return structuredClone(dynamicsConfig);
}

/** 保留 MotionChain，但清掉耦合与旧 gazeChain，只观察 MotionChain 头线/捕线。 */
function motionOnlyConfig(): DynamicsConfig {
    const cfg = freshConfig();
    cfg.couplings = [];
    delete cfg.gazeChain;
    return cfg;
}

describe("motionHeadGain 只缩放 MotionChain 头线", () => {
    it("gain=0 时头线残差恒为 0，gain=1 时头线有输出，且 CaptureLine.x 序列不受影响", () => {
        const cfg = motionOnlyConfig();
        const a = new DynamicsLayer(cfg, { seed: 7 });
        const b = new DynamicsLayer(cfg, { seed: 7 });
        let bMin = Infinity;
        let bMax = -Infinity;
        const captureA: number[] = [];
        const captureB: number[] = [];
        for (let i = 0; i < 180; i++) {
            const fa = a.step(DT, { targets: {}, drivers: true, motionChainGain: 1, motionHeadGain: 0 });
            const fb = b.step(DT, { targets: {}, drivers: true, motionChainGain: 1, motionHeadGain: 1 });
            expect(fa.residual["HeadLine.x"]).toBe(0);
            expect(fa.residual["HeadLine.y"]).toBe(0);
            bMin = Math.min(bMin, fb.residual["HeadLine.x"]);
            bMax = Math.max(bMax, fb.residual["HeadLine.x"]);
            captureA.push(fa.residual["CaptureLine.x"]);
            captureB.push(fb.residual["CaptureLine.x"]);
        }
        expect(bMax - bMin).toBeGreaterThan(0.002);
        expect(captureA).toEqual(captureB);
        // 捕线确有输出，序列相等不是两个全零序列的平凡相等
        expect(Math.max(...captureA.map(Math.abs))).toBeGreaterThan(0);
    });
});

describe("headBand 允许带", () => {
    it("HeadLine.x/y 的 values 与 desired 每帧都落在各自带内，非头线键保持 0", () => {
        const cfg = motionOnlyConfig();
        const band: DynamicsHeadBand = { x: { min: -0.2, max: 0.2 }, y: { min: -0.3, max: -0.1 } };
        const layer = new DynamicsLayer(cfg, { seed: 7 });
        let last = layer.step(DT, { targets: { "HeadLine.x": 1, "HeadLine.y": -1 }, drivers: false, headBand: band });
        for (let i = 0; i < 180; i++) {
            last = layer.step(DT, { targets: { "HeadLine.x": 1, "HeadLine.y": -1 }, drivers: false, headBand: band });
            expect(last.values["HeadLine.x"]).toBeGreaterThanOrEqual(-0.2 - 1e-9);
            expect(last.values["HeadLine.x"]).toBeLessThanOrEqual(0.2 + 1e-9);
            expect(last.values["HeadLine.y"]).toBeGreaterThanOrEqual(-0.3 - 1e-9);
            expect(last.values["HeadLine.y"]).toBeLessThanOrEqual(-0.1 + 1e-9);
            expect(last.desired["HeadLine.x"]).toBeGreaterThanOrEqual(-0.2 - 1e-9);
            expect(last.desired["HeadLine.x"]).toBeLessThanOrEqual(0.2 + 1e-9);
            expect(last.desired["HeadLine.y"]).toBeGreaterThanOrEqual(-0.3 - 1e-9);
            expect(last.desired["HeadLine.y"]).toBeLessThanOrEqual(-0.1 + 1e-9);
            expect(Math.abs(last.values["CaptureLine.x"])).toBeLessThan(1e-9);
        }
        // 收敛后贴到带边，不是被压成常量 0
        expect(last.values["HeadLine.x"]).toBeCloseTo(0.2, 3);
        expect(last.values["HeadLine.y"]).toBeCloseTo(-0.3, 3);
    });

    it("只裁剪对应轴与 HeadLine 键：其他键和无 band 的轴不受影响", () => {
        const cfg = motionOnlyConfig();
        const layer = new DynamicsLayer(cfg, { seed: 7 });
        let last = layer.step(DT, {
            targets: { "HeadLine.x": 1, "HeadLine.y": -1, "CaptureLine.x": 0.8, "BodyLine.x": 0.6 },
            drivers: false,
            headBand: { x: { min: -0.2, max: 0.2 } },
        });
        for (let i = 0; i < 180; i++) {
            last = layer.step(DT, {
                targets: { "HeadLine.x": 1, "HeadLine.y": -1, "CaptureLine.x": 0.8, "BodyLine.x": 0.6 },
                drivers: false,
                headBand: { x: { min: -0.2, max: 0.2 } },
            });
        }
        expect(last.values["HeadLine.x"]).toBeLessThanOrEqual(0.2 + 1e-9);
        expect(last.values["HeadLine.x"]).toBeGreaterThanOrEqual(0.2 - 1e-6);
        // y 轴没有 band，不被 x 带裁剪
        expect(last.values["HeadLine.y"]).toBeLessThan(-0.9);
        // 非头线键完全不被头带裁剪
        expect(last.values["CaptureLine.x"]).toBeGreaterThan(0.7);
        expect(last.values["BodyLine.x"]).toBeGreaterThan(0.5);
    });

    it("运行中收紧 band：当帧 values 立即收进带内（最终 clamp，不只 clamp desired）", () => {
        const cfg = motionOnlyConfig();
        const layer = new DynamicsLayer(cfg, { seed: 7 });
        let loose = 0;
        for (let i = 0; i < 120; i++) {
            loose = layer.step(DT, { targets: { "HeadLine.x": 1, "HeadLine.y": -1 }, drivers: false }).values["HeadLine.x"];
        }
        expect(loose).toBeGreaterThan(0.9);
        const frame = layer.step(DT, {
            targets: { "HeadLine.x": 1, "HeadLine.y": -1 },
            drivers: false,
            headBand: { x: { min: -0.2, max: 0.2 }, y: { min: -0.3, max: -0.1 } },
        });
        expect(frame.values["HeadLine.x"]).toBeGreaterThanOrEqual(0.2 - 1e-6);
        expect(frame.values["HeadLine.x"]).toBeLessThanOrEqual(0.2 + 1e-9);
        expect(frame.values["HeadLine.y"]).toBeGreaterThanOrEqual(-0.3 - 1e-6);
        expect(frame.values["HeadLine.y"]).toBeLessThanOrEqual(-0.1 + 1e-9);
        expect(frame.desired["HeadLine.x"]).toBeLessThanOrEqual(0.2 + 1e-9);
        expect(frame.desired["HeadLine.y"]).toBeGreaterThanOrEqual(-0.3 - 1e-9);
    });

    it("不传 motionHeadGain/headBand 时保持旧行为：不抛错、有限，且与显式默认值一致", () => {
        const legacy = new DynamicsLayer(freshConfig(), { seed: 7 });
        const explicit = new DynamicsLayer(freshConfig(), { seed: 7 });
        for (let i = 0; i < 180; i++) {
            const a = legacy.step(DT, { targets: {}, drivers: true, motionChainGain: 1 });
            const b = explicit.step(DT, { targets: {}, drivers: true, motionChainGain: 1, motionHeadGain: 1 });
            expect(Number.isFinite(a.values["HeadLine.x"])).toBe(true);
            expect(Number.isFinite(a.residual["HeadLine.x"])).toBe(true);
            expect(a.values["HeadLine.x"]).toBe(b.values["HeadLine.x"]);
            expect(a.residual["HeadLine.x"]).toBe(b.residual["HeadLine.x"]);
        }
    });
});

describe("snap 与 headBand", () => {
    it("snap 时头线被夹到带内，且下一帧不带 band 也不会弹回带外", () => {
        const cfg = motionOnlyConfig();
        const band: DynamicsHeadBand = { x: { min: -0.1, max: 0.1 } };
        const layer = new DynamicsLayer(cfg, { seed: 7 });
        layer.snap({ "HeadLine.x": 1, "HeadLine.y": -1 }, band);
        // 不带 band 推进一帧：若 snap 没套带，弹簧会从 1 附近起步，值应接近 1
        const frame = layer.step(DT, { targets: {}, drivers: false });
        expect(frame.values["HeadLine.x"]).toBeGreaterThanOrEqual(-0.1 - 1e-9);
        expect(frame.values["HeadLine.x"]).toBeLessThanOrEqual(0.1 + 1e-9);
        // y 没有 band，snap 到 -1 后仍接近 -1
        expect(frame.values["HeadLine.y"]).toBeLessThan(-0.9);
    });

    it("snap 带 band 后继续用带推进，最终值仍在带内", () => {
        const cfg = motionOnlyConfig();
        const band: DynamicsHeadBand = { x: { min: -0.1, max: 0.1 } };
        const layer = new DynamicsLayer(cfg, { seed: 7 });
        layer.snap({ "HeadLine.x": 1 }, band);
        for (let i = 0; i < 30; i++) {
            const frame = layer.step(DT, { targets: {}, drivers: false, headBand: band });
            expect(frame.values["HeadLine.x"]).toBeGreaterThanOrEqual(-0.1 - 1e-9);
            expect(frame.values["HeadLine.x"]).toBeLessThanOrEqual(0.1 + 1e-9);
            expect(frame.desired["HeadLine.x"]).toBeGreaterThanOrEqual(-0.1 - 1e-9);
            expect(frame.desired["HeadLine.x"]).toBeLessThanOrEqual(0.1 + 1e-9);
        }
    });

    it("不做带时 snap 到 1 仍接近 1", () => {
        const cfg = motionOnlyConfig();
        const layer = new DynamicsLayer(cfg, { seed: 7 });
        layer.snap({ "HeadLine.x": 1 });
        const frame = layer.step(DT, { targets: {}, drivers: false });
        expect(frame.values["HeadLine.x"]).toBeGreaterThan(0.9);
    });
});

describe("band 与 gain 的输入校验", () => {
    it("min>max、NaN、Infinity 的带按无 band 处理", () => {
        const badBands: DynamicsHeadBand[] = [
            { x: { min: 0.2, max: -0.2 } },
            { x: { min: Number.NaN, max: 0.2 } },
            { x: { min: -0.2, max: Number.POSITIVE_INFINITY } },
            { y: { min: -0.1, max: Number.NaN } },
        ];
        for (const band of badBands) {
            const layer = new DynamicsLayer(motionOnlyConfig(), { seed: 7 });
            let last = layer.step(DT, { targets: { "HeadLine.x": 1, "HeadLine.y": -1 }, drivers: false, headBand: band });
            for (let i = 0; i < 180; i++) {
                last = layer.step(DT, { targets: { "HeadLine.x": 1, "HeadLine.y": -1 }, drivers: false, headBand: band });
            }
            expect(last.values["HeadLine.x"]).toBeGreaterThan(0.9);
            expect(last.values["HeadLine.y"]).toBeLessThan(-0.9);
        }
    });

    it("非法轴不影响另一条有效轴", () => {
        const layer = new DynamicsLayer(motionOnlyConfig(), { seed: 7 });
        let last = layer.step(DT, {
            targets: { "HeadLine.x": 1, "HeadLine.y": -1 },
            drivers: false,
            headBand: { x: { min: -0.2, max: 0.2 }, y: { min: Number.NaN, max: 0.2 } },
        });
        for (let i = 0; i < 180; i++) {
            last = layer.step(DT, {
                targets: { "HeadLine.x": 1, "HeadLine.y": -1 },
                drivers: false,
                headBand: { x: { min: -0.2, max: 0.2 }, y: { min: Number.NaN, max: 0.2 } },
            });
        }
        expect(last.values["HeadLine.x"]).toBeLessThanOrEqual(0.2 + 1e-9);
        expect(last.values["HeadLine.x"]).toBeGreaterThanOrEqual(0.2 - 1e-6);
        expect(last.values["HeadLine.y"]).toBeLessThan(-0.9);
    });

    it("motionHeadGain 被 clamp 到 0..1，NaN 按 1 处理，且始终不影响 CaptureLine.x", () => {
        function run(input: { motionHeadGain?: number }) {
            const layer = new DynamicsLayer(motionOnlyConfig(), { seed: 7 });
            let min = Infinity;
            let max = -Infinity;
            const capture: number[] = [];
            for (let i = 0; i < 180; i++) {
                const frame = layer.step(DT, { targets: {}, drivers: true, motionChainGain: 1, ...input });
                min = Math.min(min, frame.residual["HeadLine.x"]);
                max = Math.max(max, frame.residual["HeadLine.x"]);
                capture.push(frame.residual["CaptureLine.x"]);
            }
            return { headPeakToPeak: max - min, capture };
        }

        const full = run({ motionHeadGain: 1 });
        const high = run({ motionHeadGain: 9 });
        const nan = run({ motionHeadGain: Number.NaN });
        const omitted = run({});
        const zero = run({ motionHeadGain: 0 });
        const negative = run({ motionHeadGain: -3 });
        expect(full.headPeakToPeak).toBeGreaterThan(0.002);
        for (const other of [high, nan, omitted]) {
            expect(other.headPeakToPeak).toBeCloseTo(full.headPeakToPeak, 9);
            expect(other.capture).toEqual(full.capture);
        }
        expect(zero.headPeakToPeak).toBe(0);
        expect(negative.headPeakToPeak).toBe(0);
        expect(zero.capture).toEqual(full.capture);
        expect(negative.capture).toEqual(full.capture);
    });
});

describe("band 与 DOF 量程 [-1,1] 的交集", () => {
    it("部分重叠的带按与 [-1,1] 的交集裁剪，输出永不超过 1", () => {
        const layer = new DynamicsLayer(motionOnlyConfig(), { seed: 7 });
        let minValue = Infinity;
        let maxValue = -Infinity;
        let minDesired = Infinity;
        let maxDesired = -Infinity;
        for (let i = 0; i < 180; i++) {
            const frame = layer.step(DT, {
                targets: { "HeadLine.x": 1 },
                drivers: true,
                motionChainGain: 1,
                headBand: { x: { min: 0.5, max: 2 } },
            });
            minValue = Math.min(minValue, frame.values["HeadLine.x"]);
            maxValue = Math.max(maxValue, frame.values["HeadLine.x"]);
            minDesired = Math.min(minDesired, frame.desired["HeadLine.x"]);
            maxDesired = Math.max(maxDesired, frame.desired["HeadLine.x"]);
        }
        expect(minValue).toBeGreaterThanOrEqual(0.5 - 1e-9);
        expect(minDesired).toBeGreaterThanOrEqual(0.5 - 1e-9);
        expect(maxValue).toBeLessThanOrEqual(1 + 1e-9);
        expect(maxDesired).toBeLessThanOrEqual(1 + 1e-9);
        expect(maxValue).toBeGreaterThan(0.9);

        // 交集下界也生效：目标 -0.5 被抬到 0.5。
        const lower = new DynamicsLayer(motionOnlyConfig(), { seed: 7 });
        let last = lower.step(DT, { targets: { "HeadLine.x": -0.5 }, drivers: false, headBand: { x: { min: 0.5, max: 2 } } });
        for (let i = 0; i < 180; i++) {
            last = lower.step(DT, { targets: { "HeadLine.x": -0.5 }, drivers: false, headBand: { x: { min: 0.5, max: 2 } } });
        }
        expect(last.values["HeadLine.x"]).toBeCloseTo(0.5, 3);
        expect(last.desired["HeadLine.x"]).toBeCloseTo(0.5, 9);
    });

    it("完全落在量程外的带钉在最近的可达边界", () => {
        const positive = new DynamicsLayer(motionOnlyConfig(), { seed: 7 });
        let last = positive.step(DT, {
            targets: { "HeadLine.x": 0 },
            drivers: true,
            motionChainGain: 1,
            headBand: { x: { min: 1.2, max: 2 } },
        });
        expect(last.values["HeadLine.x"]).toBe(1);
        for (let i = 0; i < 180; i++) {
            last = positive.step(DT, {
                targets: { "HeadLine.x": 0 },
                drivers: true,
                motionChainGain: 1,
                headBand: { x: { min: 1.2, max: 2 } },
            });
            expect(last.values["HeadLine.x"]).toBe(1);
            expect(last.desired["HeadLine.x"]).toBeLessThanOrEqual(1 + 1e-9);
        }
        expect(last.desired["HeadLine.x"]).toBeCloseTo(1, 9);

        const negative = new DynamicsLayer(motionOnlyConfig(), { seed: 7 });
        last = negative.step(DT, {
            targets: { "HeadLine.x": 0 },
            drivers: true,
            motionChainGain: 1,
            headBand: { x: { min: -2, max: -1.2 } },
        });
        expect(last.values["HeadLine.x"]).toBe(-1);
        for (let i = 0; i < 180; i++) {
            last = negative.step(DT, {
                targets: { "HeadLine.x": 0 },
                drivers: true,
                motionChainGain: 1,
                headBand: { x: { min: -2, max: -1.2 } },
            });
            expect(last.values["HeadLine.x"]).toBe(-1);
            expect(last.desired["HeadLine.x"]).toBeGreaterThanOrEqual(-1 - 1e-9);
        }
        expect(last.desired["HeadLine.x"]).toBeCloseTo(-1, 9);
    });

    it("snap 对完全落在量程外的带同样钉在最近边界", () => {
        const layer = new DynamicsLayer(motionOnlyConfig(), { seed: 7 });
        layer.snap({ "HeadLine.x": -1, "HeadLine.y": -1 }, { x: { min: 1.2, max: 2 } });
        const frame = layer.step(DT, {
            targets: { "HeadLine.x": -1, "HeadLine.y": -1 },
            drivers: false,
            headBand: { x: { min: 1.2, max: 2 } },
        });
        expect(frame.values["HeadLine.x"]).toBe(1);
        expect(frame.desired["HeadLine.x"]).toBe(1);
        expect(frame.values["HeadLine.y"]).toBe(-1);
        expect(frame.desired["HeadLine.y"]).toBe(-1);
    });
});
