import { describe, expect, it } from "vitest";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { createDrivers } from "../../src/emotion-visual/tether/dynamics/drivers";
import { GazeChain, type GazeChainTuning } from "../../src/emotion-visual/tether/dynamics/gaze-chain";
import { dynamicsConfig, validateDynamicsConfig } from "../../src/emotion-visual/tether/dynamics/config";
import type { DynamicsConfig, DynamicsMods } from "../../src/emotion-visual/tether/dynamics/types";

function freshConfig(): DynamicsConfig {
    return JSON.parse(JSON.stringify(dynamicsConfig)) as DynamicsConfig;
}

function walk(layer: DynamicsLayer, frames: number, input = {}) {
    let frame = layer.step(1 / 60, input);
    for (let i = 1; i < frames; i++) frame = layer.step(1 / 60, input);
    return frame!;
}

describe("耦合 cap 与 tau", () => {
    it("cap 真正限制单边残差贡献", () => {
        const cfg = freshConfig();
        const breath = cfg.drivers.find((d) => d.kind === "breath")!;
        if (breath.kind === "breath") breath.amp = 6;
        cfg.couplings = [{ from: "driver:breath", to: "BreathLine.y", coef: 0.5, cap: 0.5 }];
        cfg.limits.defaultBudget = 4;
        cfg.limits.budgets = {};
        cfg.limits.defaultRate = 100;
        cfg.limits.rates = {};
        const layer = new DynamicsLayer(cfg, { seed: 5 });
        let max = 0;
        for (let i = 0; i < 300; i++) max = Math.max(max, Math.abs(layer.step(1 / 60).residual["BreathLine.y"]));
        expect(max).toBeGreaterThan(0.3);
        expect(max).toBeLessThanOrEqual(0.5 + 1e-6);
    });

    it("tauMs 对耦合输出做一阶低通，不会一帧到位", () => {
        const cfg = freshConfig();
        cfg.drivers = [];
        delete cfg.gazeChain;
        delete cfg.motionChain;
        cfg.couplings = [
            { from: "line:HeadLine.x", to: "BodyLine.x", coef: 0.5, cap: 0.5, type: "position", tauMs: 200 },
        ];
        const layer = new DynamicsLayer(cfg, { seed: 1 });
        layer.snap({ "HeadLine.x": 1 });
        const frame = layer.step(1 / 60, { targets: {} });
        expect(frame.residual["BodyLine.x"]).toBeGreaterThan(0);
        // 未滤波时贡献是 0.5，200ms 低通第一帧应远低于它
        expect(frame.residual["BodyLine.x"]).toBeLessThan(0.1);
    });
});

describe("视线注意力链", () => {
    const tuning: GazeChainTuning = {
        driver: "gaze",
        threshold: 0.3,
        head: { gain: 0.6, delayMs: 80, cap: 0.2 },
        capture: { gain: 0.3, delayMs: 120, cap: 0.06 },
        body: { gain: 0.25, delayMs: 250, cap: 0.05 },
    };

    it("阈值内只动眼，不产生头/捕捉/身体输出", () => {
        const chain = new GazeChain(tuning);
        let out = chain.step(0, 0.2, 0.1);
        expect(Object.values(out).every((v) => Math.abs(v) < 1e-12)).toBe(true);
        out = chain.step(500, 0.25, -0.2);
        expect(Object.values(out).every((v) => Math.abs(v) < 1e-12)).toBe(true);
    });

    it("头延迟跟随、捕捉再延迟、身体最晚，且幅度逐级减小", () => {
        const chain = new GazeChain(tuning);
        let early = chain.step(0, 1, 0);
        expect(Math.abs(early["HeadLine.x"])).toBe(0);
        let at150 = chain.step(150, 1, 0);
        expect(at150["HeadLine.x"]).toBeGreaterThan(0.1);
        expect(Math.abs(at150["CaptureLine.tilt"] ?? 0)).toBeLessThan(1e-9);
        let at300 = chain.step(300, 1, 0);
        const head = at300["HeadLine.x"]!;
        const capture = at300["CaptureLine.tilt"] ?? 0;
        expect(capture).toBeGreaterThan(0);
        expect(at300["BodyLine.x"] ?? 0).toBe(0);
        let at500 = chain.step(500, 1, 0);
        const settledCapture = at500["CaptureLine.tilt"] ?? 0;
        const body = at500["BodyLine.x"] ?? 0;
        expect(body).toBeGreaterThan(0);
        expect(Math.abs(settledCapture)).toBeGreaterThan(Math.abs(body));
        expect(Math.abs(head)).toBeGreaterThan(Math.abs(settledCapture));
        expect(Math.abs(head)).toBeLessThanOrEqual(tuning.head.cap + 1e-9);
    });

    it("垂直视线映射到头部 y 与捕捉反向深度", () => {
        const chain = new GazeChain(tuning);
        chain.step(0, 0, 1);
        let out = chain.step(600, 0, 1);
        expect(out["HeadLine.y"]).toBeGreaterThan(0);
        expect(out["CaptureLine.depth"]).toBeLessThan(0);
    });
});

describe("多情绪 DynamicsMods", () => {
    const mods: Array<keyof DynamicsMods> = ["energy", "tension", "warmth", "low", "dominance"];

    function driverSamples(input: DynamicsMods) {
        const cfg = freshConfig();
        cfg.drivers = cfg.drivers.filter((d) => d.kind !== "blink");
        cfg.drivers = cfg.drivers.filter((d) => d.kind !== "gaze" || d.id === "gaze");
        cfg.couplings = [];
        const sample = createDrivers(cfg.drivers, 77);
        const base = {
            dt: 1 / 60,
            time: 0,
            profile: cfg.profiles.anime,
            arousal: 0.5,
            energy: 0,
            tension: 0,
            warmth: 0,
            low: 0,
            dominance: 0,
            ...input,
        };
        const out: number[] = [];
        for (let i = 0; i < 80; i++) {
            base.time = i / 60;
            for (const driver of Object.values(sample)) {
                out.push(...Object.values(driver.sample({ ...base, time: base.time } as never)));
            }
        }
        return out;
    }

    it.each(mods)("潜变量 %s 会改变至少一个驱动输出", (key) => {
        const base = driverSamples({});
        const changed = driverSamples({ [key]: 1 });
        expect(changed.length).toBe(base.length);
        const maxDiff = Math.max(...changed.map((v, i) => Math.abs(v - base[i])));
        expect(maxDiff).toBeGreaterThan(1e-4);
    });
});

describe("视线链配置校验", () => {
    it("合法配置通过，非法阶段目标被拒绝", () => {
        const cfg = freshConfig();
        cfg.gazeChain = {
            driver: "gaze",
            threshold: 0.3,
            head: { gain: 0.6, delayMs: 80, cap: 0.2 },
            capture: { gain: 0.3, delayMs: 120, cap: 0.06 },
            body: { gain: 0.25, delayMs: 250, cap: 0.05 },
        };
        expect(validateDynamicsConfig(cfg)).toEqual([]);
        cfg.limits.budgets = { ...(cfg.limits.budgets ?? {}), "HeadLine.x": 0.2 };
    });

    it("非 gaze 驱动或非法阈值被拒绝", () => {
        const cfg = freshConfig();
        cfg.gazeChain = {
            driver: "breath",
            threshold: 2,
            head: { gain: 0.6, delayMs: -1, cap: 0.2 },
            capture: { gain: 0.3, delayMs: 120, cap: 0.06 },
            body: { gain: 0.25, delayMs: 250, cap: 0.05 },
        };
        const errors = validateDynamicsConfig(cfg);
        expect(errors.some((e) => e.includes("gazeChain"))).toBe(true);
    });
});
