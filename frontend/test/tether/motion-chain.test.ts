import { describe, expect, it } from "vitest";
import { dynamicsConfig, validateDynamicsConfig } from "../../src/emotion-visual/tether/dynamics/config";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { MotionChain } from "../../src/emotion-visual/tether/dynamics/motion-chain";
import type { DynamicsConfig, MotionChainConfig } from "../../src/emotion-visual/tether/dynamics/types";

function freshConfig(): DynamicsConfig {
    return JSON.parse(JSON.stringify(dynamicsConfig)) as DynamicsConfig;
}

const validMotionChain: MotionChainConfig = {
    attention: {
        driver: "gaze",
        threshold: 0.02,
        head: {
            x: { gain: 1.2, delayMs: 120, cap: 0.12 },
            y: { gain: 1, delayMs: 140, cap: 0.1 },
        },
        capture: {
            x: { gain: 0.32, delayMs: 260, cap: 0.04 },
            y: { gain: 0.28, delayMs: 300, cap: 0.03 },
            depth: { gain: 0.45, delayMs: 350, cap: 0.06 },
        },
    },
    sway: {
        driver: "weight",
        head: { x: { gain: 0.8, delayMs: 160, cap: 0.05 } },
        capture: { x: { gain: 0.7, delayMs: 420, cap: 0.04 } },
    },
};

describe("motionChain 配置校验", () => {
    it("默认 dynamics.json 通过校验", () => {
        expect(validateDynamicsConfig(dynamicsConfig)).toEqual([]);
    });

    it("合法的 motionChain 通过校验", () => {
        const cfg = freshConfig();
        cfg.motionChain = structuredClone(validMotionChain);
        expect(validateDynamicsConfig(cfg)).toEqual([]);
    });

    it("attention.driver 必须是 gaze 驱动", () => {
        const cfg = freshConfig();
        cfg.motionChain = structuredClone(validMotionChain);
        cfg.motionChain.attention.driver = "weight";
        expect(validateDynamicsConfig(cfg).some((e) => e.includes("motionChain.attention.driver"))).toBe(true);
    });

    it("attention.driver 指向不存在的驱动时拒绝", () => {
        const cfg = freshConfig();
        cfg.motionChain = structuredClone(validMotionChain);
        cfg.motionChain.attention.driver = "missing";
        expect(validateDynamicsConfig(cfg).some((e) => e.includes("motionChain.attention.driver"))).toBe(true);
    });

    it("threshold 必须在 [0, 1) 内", () => {
        const cfg = freshConfig();
        cfg.motionChain = structuredClone(validMotionChain);
        cfg.motionChain.attention.threshold = 1;
        expect(validateDynamicsConfig(cfg).some((e) => e.includes("motionChain.attention.threshold"))).toBe(true);
    });

    it("stage delayMs 不能为负", () => {
        const cfg = freshConfig();
        cfg.motionChain = structuredClone(validMotionChain);
        cfg.motionChain.attention.head.x.delayMs = -1;
        expect(validateDynamicsConfig(cfg).some((e) => e.includes("motionChain.attention.head.x.delayMs"))).toBe(true);
    });

    it("stage cap 必须为正数", () => {
        const cfg = freshConfig();
        cfg.motionChain = structuredClone(validMotionChain);
        cfg.motionChain.attention.capture.depth.cap = 0;
        expect(validateDynamicsConfig(cfg).some((e) => e.includes("motionChain.attention.capture.depth.cap"))).toBe(true);
    });

    it("sway.driver 必须是 weight 驱动", () => {
        const cfg = freshConfig();
        cfg.motionChain = structuredClone(validMotionChain);
        cfg.motionChain.sway.driver = "gaze";
        expect(validateDynamicsConfig(cfg).some((e) => e.includes("motionChain.sway.driver"))).toBe(true);
    });
});

describe("MotionChain 行为", () => {
    const tuning: MotionChainConfig = {
        attention: {
            driver: "gaze",
            threshold: 0.2,
            head: {
                x: { gain: 1, delayMs: 100, cap: 0.2 },
                y: { gain: 1, delayMs: 100, cap: 0.2 },
            },
            capture: {
                x: { gain: 0.5, delayMs: 150, cap: 0.05 },
                y: { gain: 0.5, delayMs: 150, cap: 0.05 },
                depth: { gain: 0.5, delayMs: 150, cap: 0.05 },
            },
        },
        sway: {
            driver: "weight",
            head: { x: { gain: 1, delayMs: 80, cap: 0.05 } },
            capture: { x: { gain: 0.5, delayMs: 120, cap: 0.03 } },
        },
    };

    it("阈值内无输出；超过阈值后头先动、捕捉尚未跟上", () => {
        const chain = new MotionChain(tuning);
        const quiet = chain.step(0, { gazeX: 0.1, gazeY: 0, sway: 0 });
        expect(Object.values(quiet).every((v) => Math.abs(v) < 1e-9)).toBe(true);
        chain.step(50, { gazeX: 0.1, gazeY: 0, sway: 0 });
        chain.step(100, { gazeX: 1, gazeY: 0, sway: 0 });
        const out = chain.step(210, { gazeX: 1, gazeY: 0, sway: 0 });
        expect(out["HeadLine.x"]).toBeGreaterThan(0);
        expect(out["CaptureLine.x"]).toBe(0);
    });

    it("推进到捕捉延迟之后，捕捉幅度小于头幅度", () => {
        const chain = new MotionChain(tuning);
        chain.step(0, { gazeX: 1, gazeY: 0, sway: 0 });
        const out = chain.step(260, { gazeX: 1, gazeY: 0, sway: 0 });
        expect(out["CaptureLine.x"]).toBeGreaterThan(0);
        expect(Math.abs(out["CaptureLine.x"])).toBeLessThan(Math.abs(out["HeadLine.x"]));
    });

    it("垂直输入驱动头、捕捉与负深度", () => {
        const chain = new MotionChain(tuning);
        chain.step(0, { gazeX: 0, gazeY: 1, sway: 0 });
        chain.step(120, { gazeX: 0, gazeY: 1, sway: 0 });
        const out = chain.step(260, { gazeX: 0, gazeY: 1, sway: 0 });
        expect(out["HeadLine.y"]).toBeGreaterThan(0);
        expect(out["CaptureLine.y"]).toBeGreaterThan(0);
        expect(out["CaptureLine.depth"]).toBeLessThan(0);
    });

    it("重心延迟传递到头与捕捉", () => {
        const chain = new MotionChain(tuning);
        chain.step(0, { gazeX: 0, gazeY: 0, sway: 1 });
        const early = chain.step(70, { gazeX: 0, gazeY: 0, sway: 1 });
        expect(early["HeadLine.x"]).toBe(0);
        const head = chain.step(90, { gazeX: 0, gazeY: 0, sway: 1 });
        expect(head["HeadLine.x"]).toBeGreaterThan(0);
        const capture = chain.step(210, { gazeX: 0, gazeY: 0, sway: 1 });
        expect(capture["CaptureLine.x"]).toBeGreaterThan(0);
    });

    it("输出键固定，不写身体、眼线或倾斜", () => {
        const chain = new MotionChain(tuning);
        const out = chain.step(0, { gazeX: 1, gazeY: 1, sway: 1 });
        expect(Object.keys(out).sort()).toEqual([
            "CaptureLine.depth",
            "CaptureLine.x",
            "CaptureLine.y",
            "HeadLine.x",
            "HeadLine.y",
        ]);
        expect(out).not.toHaveProperty("CaptureLine.tilt");
        expect(out).not.toHaveProperty("BodyLine.x");
        expect(out).not.toHaveProperty("EyeLine.x");
    });

    it("reset 后重新从零开始", () => {
        const chain = new MotionChain(tuning);
        chain.step(0, { gazeX: 1, gazeY: 0, sway: 0 });
        chain.step(300, { gazeX: 1, gazeY: 0, sway: 0 });
        chain.reset();
        const out = chain.step(0, { gazeX: 1, gazeY: 0, sway: 0 });
        expect(Object.values(out).every((v) => Math.abs(v) < 1e-9)).toBe(true);
    });
});

describe("MotionChain 与 DynamicsLayer 集成", () => {
    function chainConfig(): DynamicsConfig {
        const cfg = freshConfig();
        cfg.motionChain = structuredClone(validMotionChain);
        return cfg;
    }

    function headPeakToPeak(cfg: DynamicsConfig, gain: number): number {
        const layer = new DynamicsLayer(cfg, { seed: 7 });
        let min = Infinity;
        let max = -Infinity;
        for (let i = 0; i < 180; i++) {
            const frame = layer.step(1 / 60, { motionChainGain: gain });
            const value = frame.residual["HeadLine.x"];
            min = Math.min(min, value);
            max = Math.max(max, value);
        }
        return max - min;
    }

    it("默认 dynamics.json 含 motionChain 并通过校验", () => {
        expect(validateDynamicsConfig(dynamicsConfig)).toEqual([]);
        expect(dynamicsConfig.motionChain).toBeDefined();
    });

    it("链贡献随 motionChainGain 缩放，0 时几乎无残差", () => {
        const cfg = chainConfig();
        const full = headPeakToPeak(cfg, 1);
        expect(full).toBeGreaterThan(0.002);
        expect(headPeakToPeak(cfg, 0)).toBeLessThan(1e-6);
        const half = headPeakToPeak(cfg, 0.5);
        expect(half).toBeGreaterThan(full * 0.45);
        expect(half).toBeLessThan(full * 0.55);
    });

    it("关闭驱动后链残差回到 0，不留历史输出", () => {
        const cfg = chainConfig();
        const layer = new DynamicsLayer(cfg, { seed: 7 });
        for (let i = 0; i < 180; i++) layer.step(1 / 60, { motionChainGain: 1 });
        let last = 1;
        for (let i = 0; i < 300; i++) {
            last = layer.step(1 / 60, { motionChainGain: 1, drivers: false }).residual["HeadLine.x"];
        }
        expect(Math.abs(last)).toBeLessThan(1e-6);
    });
});
