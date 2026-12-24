import { describe, expect, it } from "vitest";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { dynamicsConfig, validateDynamicsConfig } from "../../src/emotion-visual/tether/dynamics/config";
import { softLimit } from "../../src/emotion-visual/tether/dynamics/limits";
import type { DynamicsConfig, DynamicsFrame } from "../../src/emotion-visual/tether/dynamics/types";

function freshConfig(): DynamicsConfig {
    return JSON.parse(JSON.stringify(dynamicsConfig)) as DynamicsConfig;
}

function run(layer: DynamicsLayer, seconds: number, dt = 1 / 60, input = {}): DynamicsFrame {
    let frame: DynamicsFrame | undefined;
    const steps = Math.ceil(seconds / dt);
    for (let i = 0; i < steps; i++) frame = layer.step(dt, input);
    return frame!;
}

describe("动态拟真配置", () => {
    it("默认 dynamics.json 通过校验", () => {
        expect(validateDynamicsConfig(dynamicsConfig)).toEqual([]);
    });

    it("提线来源成环时拒绝", () => {
        const cfg = freshConfig();
        cfg.couplings.push(
            { from: "line:HeadLine.x", to: "EyeLine.x", coef: 0.1, cap: 0.2, type: "velocity" },
            { from: "line:EyeLine.x", to: "HeadLine.x", coef: 0.1, cap: 0.2, type: "velocity" },
        );
        const errors = validateDynamicsConfig(cfg);
        expect(errors.some((e) => e.includes("环"))).toBe(true);
    });

    it("单边系数超过上限时拒绝", () => {
        const cfg = freshConfig();
        cfg.couplings.push({ from: "driver:weight", to: "HeadLine.y", coef: 0.9, cap: 0.5 });
        expect(validateDynamicsConfig(cfg).some((e) => e.includes("cap"))).toBe(true);
    });
});

describe("动态拟真层", () => {
    it("没有语义目标时也持续活动（常驻）", () => {
        const layer = new DynamicsLayer(dynamicsConfig, { seed: 7 });
        let maxAbs = 0;
        for (let i = 0; i < 300; i++) {
            const frame = layer.step(1 / 60);
            for (const value of Object.values(frame.values)) maxAbs = Math.max(maxAbs, Math.abs(value));
        }
        expect(maxAbs).toBeGreaterThan(0.02);
    });

    it("同一种子 + 同一 dt 序列结果一致", () => {
        const a = new DynamicsLayer(dynamicsConfig, { seed: 42 });
        const b = new DynamicsLayer(dynamicsConfig, { seed: 42 });
        let lastA: DynamicsFrame | undefined;
        let lastB: DynamicsFrame | undefined;
        for (let i = 0; i < 240; i++) {
            lastA = a.step(1 / 60);
            lastB = b.step(1 / 60);
        }
        for (const key of Object.keys(lastA!.values)) {
            expect(lastA!.values[key]).toBeCloseTo(lastB!.values[key], 9);
        }
    });

    it("目标变化经过弹簧平滑，不会一帧跳到位", () => {
        const layer = new DynamicsLayer(dynamicsConfig, { seed: 1 });
        const first = layer.step(1 / 60, { targets: { "HeadLine.x": 0.9 } });
        expect(first.values["HeadLine.x"]).toBeLessThan(0.1);
        const settled = run(layer, 2, 1 / 60, { targets: { "HeadLine.x": 0.9 } });
        expect(Math.abs(settled.values["HeadLine.x"] - 0.9)).toBeLessThan(0.08);
    });

    it("authority=0 时自主残差为 0", () => {
        const layer = new DynamicsLayer(dynamicsConfig, { seed: 3 });
        const frame = layer.step(1 / 60, { authority: { "BreathLine.y": 0 } });
        expect(frame.residual["BreathLine.y"]).toBe(0);
        expect(frame.authority["BreathLine.y"]).toBe(0);
    });

    it("自主残差受软预算限制", () => {
        const cfg = freshConfig();
        const breath = cfg.drivers.find((d) => d.kind === "breath")!;
        if (breath.kind === "breath") breath.amp = 2;
        cfg.couplings = [{ from: "driver:breath", to: "BreathLine.y", coef: 1, cap: 1 }];
        cfg.limits.budgets = {};
        cfg.limits.defaultBudget = 0.1;
        const layer = new DynamicsLayer(cfg, { seed: 5 });
        const frame = run(layer, 3);
        expect(Math.abs(frame.residual["BreathLine.y"])).toBeLessThanOrEqual(0.1 * cfg.profiles.anime.budget + 1e-6);
    });

    it("faceRedLine 不被常驻驱动（只由语义/手动写）", () => {
        const layer = new DynamicsLayer(dynamicsConfig, { seed: 6 });
        const frame = run(layer, 3);
        expect(Math.abs(frame.residual["FaceRedLine.red"])).toBeLessThan(1e-12);
        expect(Math.abs(frame.values["FaceRedLine.red"])).toBeLessThan(1e-12);
    });

    it("变 dt 时不产生 NaN / 越界", () => {
        const layer = new DynamicsLayer(dynamicsConfig, { seed: 9 });
        let last: DynamicsFrame | undefined;
        for (let i = 0; i < 800; i++) {
            const dt = 0.005 + ((i * 37) % 100) * 0.0004;
            last = layer.step(dt);
        }
        for (const value of Object.values(last!.values)) {
            expect(Number.isFinite(value)).toBe(true);
            expect(Math.abs(value)).toBeLessThanOrEqual(1 + 1e-9);
        }
    });
});

describe("限制原语", () => {
    it("softLimit 单调且不超过预算", () => {
        expect(softLimit(0.1, 0.25)).toBeGreaterThan(softLimit(-0.1, 0.25));
        expect(softLimit(2, 0.25)).toBeLessThan(0.25);
        expect(softLimit(2, 0.25)).toBeGreaterThan(0.249);
    });
});
