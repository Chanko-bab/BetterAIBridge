import { describe, expect, it, vi } from "vitest";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { allDofKeys, dynamicsConfig, validateDynamicsConfig } from "../../src/emotion-visual/tether/dynamics/config";
import { MotionChain } from "../../src/emotion-visual/tether/dynamics/motion-chain";
import { DRIVER_CHANNELS } from "../../src/emotion-visual/tether/dynamics/types";
import type {
    DynamicsConfig,
    DynamicsFrame,
    DynamicsMods,
    ProfileName,
} from "../../src/emotion-visual/tether/dynamics/types";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

/**
 * O-10 三档眨眼 / 头线差异回归。
 * 纯驱动 + DynamicsLayer 长跑指标；不依赖桌面、不做肉眼观感声明。
 */

const DT = 1 / 60;
const SEED = 20261222;
const PROFILES: ProfileName[] = ["realistic", "anime", "streamer"];
/** driver:blink.value 超过该值视为“大强调层”，否则是微动层（拟真旧单层眨眼峰值约 0.62）。 */
const BIG_DRIVER = 0.6;
/** 眼线值 <= 该值视为实际画面上的“完整闭合”（-0.9 时 ParamEyeLOpen≈0.05）。 */
const FULL_EYE = -0.8;

function freshConfig(): DynamicsConfig {
    return JSON.parse(JSON.stringify(dynamicsConfig)) as DynamicsConfig;
}

interface BlinkEvent {
    start: number;
    end: number;
    startIndex: number;
    endIndex: number;
    durationMs: number;
    peakDriver: number;
    peakEye: number;
}

interface RunStats {
    events: BlinkEvent[];
    small: BlinkEvent[];
    big: BlinkEvent[];
    full: BlinkEvent[];
    eyeMin: number;
    maxDriver: number;
    maxSmallDriver: number;
    smallPeakEyeAbs: number;
    bigPeakEyeAbs: number;
    smileDriverMax: number;
    smileEyeMax: number;
    tiltP2P: number;
    tiltResidualMaxAbs: number;
    headTV: number;
    headXP2P: number;
    headYP2P: number;
    headXRms: number;
    baselineFrac: number;
    maxAbsValue: number;
    maxResidualOverBudget: number;
    keysOk: boolean;
    eyeSeries: number[];
}

interface RunOptions {
    cfg?: DynamicsConfig;
    mods?: DynamicsMods;
    seed?: number;
}

function runProfile(profile: ProfileName, seconds: number, options: RunOptions = {}): RunStats {
    const cfg = options.cfg ?? freshConfig();
    const budget = cfg.profiles[profile].budget;
    const layer = new DynamicsLayer(cfg, { seed: options.seed ?? SEED });
    const steps = Math.round(seconds / DT);
    const dofs = allDofKeys();
    const dofSet = [...dofs].sort();
    const events: BlinkEvent[] = [];
    const eyeSeries: number[] = [];
    const headX: number[] = [];
    const headY: number[] = [];
    const tilt: number[] = [];
    let inEvent = false;
    let evStart = 0;
    let evStartIndex = 0;
    let evPeakDriver = 0;
    let evPeakEye = 0;
    let eyeMin = 0;
    let maxDriver = 0;
    let smileDriverMax = 0;
    let smileEyeMax = 0;
    let tiltResidualMaxAbs = 0;
    let maxAbsValue = 0;
    let maxResidualOverBudget = -Infinity;
    let keysOk = true;
    let baseFrames = 0;

    for (let i = 0; i < steps; i++) {
        const frame: DynamicsFrame = layer.step(DT, { profile, mods: options.mods });
        const driver = frame.drivers["blink"]?.value ?? 0;
        const smileDriver = frame.drivers["blink"]?.smile ?? 0;
        const eye = frame.values["LeftEyeLine.y"];
        eyeSeries.push(eye);
        eyeMin = Math.min(eyeMin, eye);
        maxDriver = Math.max(maxDriver, driver);
        smileDriverMax = Math.max(smileDriverMax, smileDriver);
        smileEyeMax = Math.max(smileEyeMax, frame.residual["SmileEyeLine.L"] ?? 0);
        tiltResidualMaxAbs = Math.max(tiltResidualMaxAbs, Math.abs(frame.residual["CaptureLine.tilt"] ?? 0));
        headX.push(frame.values["HeadLine.x"]);
        headY.push(frame.values["HeadLine.y"]);
        tilt.push(frame.values["CaptureLine.tilt"] ?? 0);
        if (Math.abs(eye) < 0.05) baseFrames++;
        for (const key of dofs) {
            maxAbsValue = Math.max(maxAbsValue, Math.abs(frame.values[key] ?? 0));
            const allowed = (cfg.limits.budgets?.[key] ?? cfg.limits.defaultBudget) * budget;
            maxResidualOverBudget = Math.max(maxResidualOverBudget, Math.abs(frame.residual[key] ?? 0) - allowed);
        }
        if (i === 0 || i % 600 === 0) {
            const valueKeys = Object.keys(frame.values).sort();
            if (valueKeys.length !== dofSet.length || valueKeys.some((k, idx) => k !== dofSet[idx])) keysOk = false;
        }
        if (driver > 0.05) {
            if (!inEvent) {
                inEvent = true;
                evStart = i * DT;
                evStartIndex = i;
                evPeakDriver = driver;
                evPeakEye = eye;
            } else {
                evPeakDriver = Math.max(evPeakDriver, driver);
                evPeakEye = Math.min(evPeakEye, eye);
            }
        } else if (inEvent) {
            events.push({
                start: evStart,
                end: i * DT,
                startIndex: evStartIndex,
                endIndex: i - 1,
                durationMs: Math.round((i * DT - evStart) * 1000),
                peakDriver: evPeakDriver,
                peakEye: evPeakEye,
            });
            inEvent = false;
        }
    }
    if (inEvent) {
        events.push({
            start: evStart,
            end: steps * DT,
            startIndex: evStartIndex,
            endIndex: steps - 1,
            durationMs: Math.round((steps * DT - evStart) * 1000),
            peakDriver: evPeakDriver,
            peakEye: evPeakEye,
        });
    }

    const p2p = (a: number[]) => Math.max(...a) - Math.min(...a);
    const rms = (a: number[]) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
    const tv = (a: number[]) => a.slice(1).reduce((s, v, idx) => s + Math.abs(v - a[idx]), 0);
    const small = events.filter((e) => e.peakDriver < BIG_DRIVER);
    const big = events.filter((e) => e.peakDriver >= BIG_DRIVER);
    return {
        events,
        small,
        big,
        full: events.filter((e) => e.peakEye <= FULL_EYE),
        eyeMin,
        maxDriver,
        maxSmallDriver: Math.max(0, ...small.map((e) => e.peakDriver)),
        smallPeakEyeAbs: Math.max(0, ...small.map((e) => Math.abs(e.peakEye))),
        bigPeakEyeAbs: big.length ? big.reduce((s, e) => s + Math.abs(e.peakEye), 0) / big.length : 0,
        smileDriverMax,
        smileEyeMax,
        tiltP2P: p2p(tilt),
        tiltResidualMaxAbs,
        headTV: tv(headX) + tv(headY),
        headXP2P: p2p(headX),
        headYP2P: p2p(headY),
        headXRms: rms(headX),
        baselineFrac: baseFrames / steps,
        maxAbsValue,
        maxResidualOverBudget,
        keysOk,
        eyeSeries,
    };
}

const avg = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);

/** 事件结束后 0.7s 眼线是否已基本回正（避开连眨：连眨时下一轮已开始，跳过该事件）。 */
function recoveredAfter(stats: RunStats, event: BlinkEvent, skipMs = 700): boolean {
    const next = stats.events.find((e) => e.startIndex > event.endIndex);
    if (next && next.startIndex - event.endIndex < skipMs / 1000 / DT) return true; // 连眨中，不算“未回正”
    const idx = event.endIndex + Math.round(skipMs / 1000 / DT);
    if (idx >= stats.eyeSeries.length) return true;
    return stats.eyeSeries[idx] > -0.1;
}

describe("O-10 三档配方与旧配置兼容", () => {
    it("默认配置通过校验；三档配方结构独立，不是同一套标量", () => {
        expect(validateDynamicsConfig(dynamicsConfig)).toEqual([]);
        const realistic = dynamicsConfig.profiles.realistic;
        const anime = dynamicsConfig.profiles.anime;
        const streamer = dynamicsConfig.profiles.streamer;
        // 拟真不启用新表演层：完整保留旧单层眨眼与旧 MotionChain。
        expect(realistic.performance).toBeUndefined();
        // 动漫：微动层 + 大强调层，无笑眼。
        expect(anime.performance?.blink?.micro?.shape).toBe("soft");
        expect(anime.performance?.blink?.macro?.shape).toBe("blink");
        expect(anime.performance?.smile).toBeUndefined();
        // 主播：半眯微动（squint）+ 更易连眨的大眨眼 + 笑眼 + 头部表演。
        expect(streamer.performance?.blink?.micro?.shape).toBe("squint");
        expect(streamer.performance?.blink?.macro?.shape).toBe("blink");
        expect(streamer.performance?.smile).toBeDefined();
        expect(streamer.performance?.blink?.macro?.doubleProb).toBeGreaterThan(
            anime.performance?.blink?.macro?.doubleProb ?? 0,
        );
        expect(streamer.performance?.blink?.micro?.holdMs?.[0]).toBeGreaterThan(0);
        expect(anime.performance?.blink?.macro?.holdMs?.[0]).toBeGreaterThan(0);
        // 头部配方：主播微动周期更短、强调更频繁、歪头占比更高。
        const ac = anime.performance!.head!;
        const sc = streamer.performance!.head!;
        expect(avg(sc.micro!.x!.period)).toBeLessThan(avg(ac.micro!.x!.period));
        expect(avg(sc.micro!.y!.period)).toBeLessThan(avg(ac.micro!.y!.period));
        expect(avg(sc.emphasis!.interval)).toBeLessThan(avg(ac.emphasis!.interval));
        expect(sc.emphasis!.gestures.tilt).toBeGreaterThan(ac.emphasis!.gestures.tilt);
        expect(sc.emphasis!.tiltAmp![1]).toBeGreaterThan(ac.emphasis!.tiltAmp![1]);
        // 不是同一套配方乘标量：微动/强调两层相对强度不同（微动 amp 见后文行为断言）。
        const ratio = (p: typeof anime) =>
            (avg(p.performance!.blink!.micro!.amp) / avg(p.performance!.blink!.macro!.amp));
        expect(ratio(streamer)).toBeGreaterThan(ratio(anime) * 1.3);
    });

    it("旧配置（无 performance）仍合法；拟真档与旧配置逐帧完全一致", () => {
        const legacy = freshConfig();
        for (const name of PROFILES) delete legacy.profiles[name].performance;
        expect(validateDynamicsConfig(legacy)).toEqual([]);

        const a = new DynamicsLayer(freshConfig(), { seed: SEED });
        const b = new DynamicsLayer(legacy, { seed: SEED });
        for (let i = 0; i < 1200; i++) {
            const fa = a.step(DT, { profile: "realistic" });
            const fb = b.step(DT, { profile: "realistic" });
            for (const key of Object.keys(fa.values)) {
                expect(fa.values[key]).toBeCloseTo(fb.values[key], 12);
                expect(fa.residual[key]).toBeCloseTo(fb.residual[key], 12);
            }
        }
        // 旧配置的动漫/主播档也能跑（退回旧单层眨眼 + 旧 MotionChain，无表演层）。
        for (const name of PROFILES) {
            const layer = new DynamicsLayer(legacy, { seed: 7 });
            const frame = layer.step(DT, { profile: name });
            expect(Object.values(frame.values).every(Number.isFinite)).toBe(true);
        }
    });

    it("非法表演配置/坏通道/不存在 DOF 被校验拒绝，不静默产生坏节奏", () => {
        const cases: Array<{ label: string; mutate: (cfg: DynamicsConfig) => void; expect: string }> = [
            {
                label: "微动 amp 超上限",
                mutate: (cfg) => { cfg.profiles.anime.performance!.blink!.micro!.amp = [0.2, 3]; },
                expect: "amp",
            },
            {
                label: "大眨眼手势概率和不为 1",
                mutate: (cfg) => { cfg.profiles.streamer.performance!.head!.emphasis!.gestures = { x: 0.5, y: 0.5, tilt: 0.5 }; },
                expect: "gestures",
            },
            {
                label: "未知波形",
                mutate: (cfg) => { (cfg.profiles.anime.performance!.blink!.micro as { shape: string }).shape = "flutter"; },
                expect: "shape",
            },
            {
                label: "头部微动周期过短",
                mutate: (cfg) => { cfg.profiles.anime.performance!.head!.micro!.x!.period = [0.1, 1]; },
                expect: "period",
            },
            {
                label: "跟随系数越界",
                mutate: (cfg) => { cfg.profiles.streamer.performance!.head!.follow!.captureX = 2; },
                expect: "follow.captureX",
            },
            {
                label: "耦合到不存在的 DOF",
                mutate: (cfg) => { cfg.couplings.push({ from: "driver:blink.smile", to: "SmileEyeLine.Z", coef: 0.3, cap: 0.5 }); },
                expect: "目标 DOF 不存在",
            },
            {
                label: "不存在的驱动通道",
                mutate: (cfg) => { cfg.couplings.push({ from: "driver:blink.sparkle", to: "SmileEyeLine.L", coef: 0.3, cap: 0.5 }); },
                expect: "没有通道",
            },
        ];
        for (const item of cases) {
            const cfg = freshConfig();
            item.mutate(cfg);
            const errors = validateDynamicsConfig(cfg);
            expect(errors.some((e) => e.includes(item.expect)), `${item.label}: ${errors.join(" | ")}`).toBe(true);
        }
        // 笑眼是 blink 的声明通道；旧 value 通道仍在。
        expect(DRIVER_CHANNELS.blink).toEqual(["value", "smile"]);
    });
});

describe("拟真档：保留平静眨眼基准", () => {
    it("仍是原有轻、自然、低存在感的单层眨眼；不变频繁、不变夸张、不带头部表演", () => {
        const r = runProfile("realistic", 120);
        // 旧公式：间隔 [2.5,6.5]×1.25，140ms，连眨 15%，峰值≈0.9×0.75×0.925≈0.62。
        expect(r.events.length).toBeGreaterThanOrEqual(14);
        expect(r.events.length).toBeLessThanOrEqual(36);
        expect(r.small.length).toBe(0);
        expect(r.big.length).toBe(r.events.length);
        expect(r.maxDriver).toBeGreaterThan(0.55);
        expect(r.maxDriver).toBeLessThan(0.68);
        // 旧眼线受 8/s 限速与弹簧拖累，实际是很浅的轻眨（约 -0.19），没有完整闭眼。
        expect(r.eyeMin).toBeGreaterThan(-0.35);
        expect(r.eyeMin).toBeLessThan(-0.1);
        expect(r.full.length).toBe(0);
        const durations = r.events.map((e) => e.durationMs);
        expect(avg(durations)).toBeGreaterThan(90);
        expect(avg(durations)).toBeLessThan(180);
        // 不产生新的笑眼/歪头层。
        expect(r.smileDriverMax).toBe(0);
        expect(r.smileEyeMax).toBe(0);
        expect(r.tiltP2P).toBe(0);
        expect(r.tiltResidualMaxAbs).toBe(0);
        // 绝大部分时间在睁眼常态。
        expect(r.baselineFrac).toBeGreaterThan(0.85);
        expect(r.keysOk).toBe(true);
    });
});

describe("动漫档：微动为主 + 低频完整大眨眼", () => {
    it("大眨眼低频且完整闭合、再回正；小眼睑微动常驻且明显小于大眨眼", () => {
        const a = runProfile("anime", 120);
        // 低频大眨眼：约 5 次/分钟（含连眨后约 10 次/2 分钟）。
        expect(a.big.length).toBeGreaterThanOrEqual(6);
        expect(a.big.length).toBeLessThanOrEqual(16);
        expect(a.full.length).toBe(a.big.length);
        for (const e of a.big) {
            expect(e.peakDriver).toBeGreaterThan(1.3);
            // 实际眼线接近全闭（不是只乘一个更大的标量）。
            expect(e.peakEye).toBeLessThanOrEqual(-0.9);
            expect(e.durationMs).toBeGreaterThanOrEqual(280);
        }
        expect(avg(a.big.map((e) => e.durationMs))).toBeGreaterThan(320);
        expect(avg(a.big.map((e) => e.durationMs))).toBeLessThan(520);
        expect(a.eyeMin).toBeLessThanOrEqual(-0.9);

        // 微动为主：次数明显多于大眨眼、峰值克制（眼线约 -0.12～-0.25）。
        expect(a.small.length).toBeGreaterThanOrEqual(20);
        expect(a.small.length).toBeGreaterThan(a.big.length * 1.5);
        expect(a.maxSmallDriver).toBeGreaterThan(0.12);
        expect(a.maxSmallDriver).toBeLessThan(0.45);
        expect(a.smallPeakEyeAbs).toBeGreaterThan(0.12);
        expect(a.smallPeakEyeAbs).toBeLessThan(0.35);
        expect(avg(a.small.map((e) => e.durationMs))).toBeLessThan(avg(a.big.map((e) => e.durationMs)));
        expect(avg(a.small.map((e) => e.durationMs))).toBeGreaterThanOrEqual(140);

        // 回正：每个大眨眼之后眼线回到常态；大部分时间保持睁眼微动基线。
        for (const e of a.big) expect(recoveredAfter(a, e), `blink@${e.start.toFixed(1)}s 应回正`).toBe(true);
        expect(a.baselineFrac).toBeGreaterThan(0.78);
        // 本档没有笑眼层。
        expect(a.smileEyeMax).toBe(0);
    });

    it("微动层与大强调层配置独立、互不挤占：去掉/改小一层不影响另一层的节奏", () => {
        const base = runProfile("anime", 120);

        const noMacroCfg = freshConfig();
        delete noMacroCfg.profiles.anime.performance!.blink!.macro;
        const noMacro = runProfile("anime", 120, { cfg: noMacroCfg });
        expect(noMacro.big.length).toBe(0);
        expect(noMacro.full.length).toBe(0);
        expect(noMacro.eyeMin).toBeGreaterThan(-0.4);
        // 微动层的随机流不被大强调层移除影响（差异只来自重叠事件合并）。
        expect(Math.abs(noMacro.small.length - base.small.length)).toBeLessThanOrEqual(2);
        expect(noMacro.small.length).toBeGreaterThanOrEqual(20);

        const noMicroCfg = freshConfig();
        delete noMicroCfg.profiles.anime.performance!.blink!.micro;
        const noMicro = runProfile("anime", 120, { cfg: noMicroCfg });
        expect(noMicro.small.length).toBe(0);
        // 大强调层的次数不被微动层移除影响。
        expect(noMicro.big.length).toBe(base.big.length);
        expect(noMicro.full.length).toBe(noMicro.big.length);
        expect(noMicro.eyeMin).toBeLessThanOrEqual(-0.9);

        // 只把微动层调小：微动变浅，大眨眼次数不变。
        const quietMicroCfg = freshConfig();
        quietMicroCfg.profiles.anime.performance!.blink!.micro!.amp = [0.04, 0.06];
        const quietMicro = runProfile("anime", 120, { cfg: quietMicroCfg });
        expect(quietMicro.smallPeakEyeAbs).toBeLessThan(base.smallPeakEyeAbs * 0.7);
        expect(quietMicro.big.length).toBe(base.big.length);
        expect(quietMicro.full.length).toBe(quietMicro.big.length);
    });
});

describe("主播档：更活跃、分层表演，且不是统一乘标量", () => {
    it("眨眼更密、微动更强、头部节律更丰富；大眨眼仍完整闭合", () => {
        const r = runProfile("realistic", 120);
        const a = runProfile("anime", 120);
        const s = runProfile("streamer", 120);

        // 整体 + 各层都比动漫更活跃（不是只加大眨眼）。
        expect(s.events.length).toBeGreaterThan(a.events.length * 1.4);
        expect(s.small.length).toBeGreaterThan(a.small.length * 1.35);
        expect(s.big.length).toBeGreaterThan(a.big.length * 1.5);
        expect(s.smallPeakEyeAbs).toBeGreaterThan(a.smallPeakEyeAbs * 1.35);
        expect(s.smallPeakEyeAbs).toBeLessThan(0.55); // 半眯/微动仍克制，不抢大眨眼
        // 大部分大眨眼完整闭合（眼线 <= -0.8；实测约 -0.87～-0.92）。
        expect(s.full.length).toBeGreaterThanOrEqual(s.big.length - 1);
        expect(s.eyeMin).toBeLessThanOrEqual(-0.8);

        // 头部节律：整体活动量、x/y 摆幅、歪头都显著高于动漫；动漫又高于拟真。
        expect(a.headTV).toBeGreaterThan(r.headTV * 1.3);
        expect(s.headTV).toBeGreaterThan(a.headTV * 1.4);
        expect(s.headXP2P).toBeGreaterThan(a.headXP2P * 1.25);
        expect(s.headYP2P).toBeGreaterThan(a.headYP2P * 1.25);
        expect(a.tiltP2P).toBeGreaterThan(0.01);
        expect(s.tiltP2P).toBeGreaterThan(a.tiltP2P * 2.5);
        expect(r.tiltP2P).toBe(0);
        // 笑眼只在主播档出现，且确实作用到 SmileEyeLine 残差。
        expect(s.smileEyeMax).toBeGreaterThan(0.06);
        expect(a.smileEyeMax).toBe(0);
        expect(r.smileEyeMax).toBe(0);
        expect(s.smileDriverMax).toBeGreaterThan(0.15);

        // 回正与时间占比：主播仍以睁眼常态为主，不一直眯着。
        expect(s.baselineFrac).toBeGreaterThan(0.65);
        for (const e of s.big.slice(0, 8)) expect(recoveredAfter(s, e), `blink@${e.start.toFixed(1)}s 应回正`).toBe(true);
    });

    it("三档差异不是同一套配方乘标量：微动/大眨眼/歪头/频率的变化比例各不相同", () => {
        const a = runProfile("anime", 120);
        const s = runProfile("streamer", 120);
        const eventRatio = s.events.length / a.events.length;
        const microPeakRatio = s.smallPeakEyeAbs / a.smallPeakEyeAbs;
        const bigPeakRatio = s.bigPeakEyeAbs / a.bigPeakEyeAbs;
        const headRatio = s.headTV / a.headTV;
        const tiltRatio = s.tiltP2P / a.tiltP2P;
        // 若只是统一幅度标量，这些比例应相同；实际微动明显变强、大眨眼反而更浅（更接近自然眨眼），
        // 歪头只在主播档成规模出现，笑眼在动漫档为 0。
        expect(microPeakRatio).toBeGreaterThan(1.3);
        expect(bigPeakRatio).toBeLessThan(1.0);
        expect(microPeakRatio - bigPeakRatio).toBeGreaterThan(0.5);
        expect(tiltRatio).toBeGreaterThan(eventRatio * 1.5);
        expect(headRatio).toBeGreaterThan(eventRatio * 1.05);
        // 频率与时长各自变化，而非等比例缩放。
        const smallDurRatio = avg(s.small.map((e) => e.durationMs)) / avg(a.small.map((e) => e.durationMs));
        expect(smallDurRatio).toBeGreaterThan(1.05);
        expect(smallDurRatio).toBeLessThan(eventRatio * 0.9);
        // 形状本身不同：动漫是缓起缓落轻波，主播是快压-保持-缓放的半眯，且主播连眨概率更高。
        expect(dynamicsConfig.profiles.anime.performance!.blink!.micro!.shape).toBe("soft");
        expect(dynamicsConfig.profiles.streamer.performance!.blink!.micro!.shape).toBe("squint");
        expect(dynamicsConfig.profiles.streamer.performance!.blink!.micro!.holdMs![1]).toBeGreaterThan(0);
        expect(dynamicsConfig.profiles.streamer.performance!.smile).toBeDefined();
    });

    it("情绪/语音能量调制主播档：说话更活跃、暖更爱笑、低态收敛；动漫不因说话改变", () => {
        const tail = { arousal: 0.8 };
        const rest = runProfile("streamer", 60, { mods: tail });
        const talk = runProfile("streamer", 60, { mods: { ...tail, speech: 0.9, speaking: 1 } });
        expect(talk.events.length).toBeGreaterThan(rest.events.length * 1.08);
        expect(talk.headTV).toBeGreaterThan(rest.headTV * 1.1);

        const warm = runProfile("streamer", 60, { mods: { ...tail, warmth: 1 } });
        const cold = runProfile("streamer", 60, { mods: { ...tail, warmth: -1 } });
        expect(warm.smileEyeMax).toBeGreaterThan(cold.smileEyeMax * 1.4);

        const low = runProfile("streamer", 60, { mods: { arousal: 0.2, low: 1 } });
        expect(low.headTV).toBeLessThan(rest.headTV * 0.75);
        expect(low.events.length).toBeLessThan(rest.events.length * 0.95);

        // 动漫配方没有引用 speech/speaking：同一 arousal 下说话与否逐项一致。
        const animeRest = runProfile("anime", 60, { mods: tail });
        const animeTalk = runProfile("anime", 60, { mods: { ...tail, speech: 1, speaking: 1 } });
        expect(animeTalk.events.length).toBe(animeRest.events.length);
        expect(animeTalk.headTV).toBeCloseTo(animeRest.headTV, 9);
        expect(animeTalk.smileEyeMax).toBe(0);
    });
});

describe("节奏不产生不存在的 DOF / 不越界 / 不破坏既有优先级输入", () => {
    it("三档长跑 + 抖动的 dt + 语音/情绪输入：只写坐标系 27 DOF，值在 [-1,1]，残差不超过软预算", () => {
        const dofs = allDofKeys();
        const dofSet = [...dofs].sort();
        for (const profile of PROFILES) {
            const cfg = freshConfig();
            const budget = cfg.profiles[profile].budget;
            const layer = new DynamicsLayer(cfg, { seed: 4242 });
            let last: DynamicsFrame | undefined;
            for (let i = 0; i < 5400; i++) {
                const dt = 0.008 + ((i * 31) % 23) * 0.001; // 8ms..30ms 抖动
                last = layer.step(dt, {
                    profile,
                    drivers: i % 997 > 40,
                    mods: { arousal: 0.7, energy: 0.4, warmth: 0.5, tension: 0.2, speech: 0.6, speaking: 1 },
                });
                if (i % 90 === 0) {
                    expect(Object.keys(last.values).sort()).toEqual(dofSet);
                    expect(Object.keys(last.residual).sort()).toEqual(dofSet);
                    for (const key of dofs) {
                        expect(Number.isFinite(last.values[key]), `${profile} ${key} finite`).toBe(true);
                        expect(Math.abs(last.values[key]), `${profile} ${key} in range`).toBeLessThanOrEqual(1 + 1e-9);
                        expect(Number.isFinite(last.residual[key]), `${profile} ${key} residual finite`).toBe(true);
                        const allowed = (cfg.limits.budgets?.[key] ?? cfg.limits.defaultBudget) * budget;
                        expect(Math.abs(last.residual[key]), `${profile} ${key} residual budget`).toBeLessThanOrEqual(allowed + 1e-9);
                    }
                }
            }
            expect(last).toBeDefined();
            // 表演层只写既有键：没有新增的“头/眼假 DOF”，全量键仍与坐标系一致。
            expect(Object.keys(last!.values).sort()).toEqual(dofSet);
        }
    });

    it("MotionChain 表演层输出键均来自坐标系；拟真不出现 tilt，动漫/主播才出现", () => {
        const dofs = new Set(allDofKeys());
        const chain = new MotionChain(dynamicsConfig.motionChain!, dynamicsConfig.profiles, 11);
        const oldKeys = ["CaptureLine.depth", "CaptureLine.x", "CaptureLine.y", "HeadLine.x", "HeadLine.y"].sort();
        for (const profile of PROFILES) {
            const layer = new DynamicsLayer(freshConfig(), { seed: 11 });
            layer.snap({});
            const c = new MotionChain(dynamicsConfig.motionChain!, dynamicsConfig.profiles, 11);
            let out: Record<string, number> = {};
            for (let i = 0; i < 600; i++) {
                out = c.step((i * 1000) / 60, {
                    gazeX: 0.7 * Math.sin(i / 31),
                    gazeY: 0.4 * Math.sin(i / 23),
                    sway: 0.5 * Math.sin(i / 47),
                    profile,
                    dt: 1 / 60,
                    mods: { arousal: 0.7, energy: 0.5, warmth: 0.6, speech: 0.5, speaking: 1 },
                });
                for (const key of Object.keys(out)) expect(dofs.has(key), `${profile} chain key ${key}`).toBe(true);
                expect(Object.keys(out)).not.toContain("BodyLine.x");
                expect(Object.keys(out)).not.toContain("EyeLine.x");
            }
            if (profile === "realistic") {
                expect(Object.keys(out).sort()).toEqual(oldKeys);
                expect(out).not.toHaveProperty("CaptureLine.tilt");
            } else {
                expect(out).toHaveProperty("CaptureLine.tilt");
                expect(Object.keys(out).sort()).toEqual([...oldKeys, "CaptureLine.tilt"].sort());
            }
        }
        void chain;
    });

    it("优先级/残差通道不回归：drivers 关闭时表演层归零；authority=0 锁住对应残差", () => {
        // drivers=false：所有常驻驱动（含表演层）输出 0，不推进相位/节奏。
        const off = new DynamicsLayer(freshConfig(), { seed: 3 });
        let frame = off.step(DT, { profile: "streamer", drivers: false });
        for (let i = 0; i < 240; i++) {
            frame = off.step(DT, { profile: "streamer", drivers: false });
            for (const value of Object.values(frame.residual)) expect(Math.abs(value)).toBeLessThan(1e-9);
        }
        expect(frame.drivers["blink"]).toEqual({ value: 0, smile: 0 });
        expect(frame.values["LeftEyeLine.y"]).toBe(0);
        expect(frame.values["HeadLine.x"]).toBe(0);
        expect(frame.values["SmileEyeLine.L"]).toBe(0);
        expect(frame.values["CaptureLine.tilt"]).toBe(0);

        // authority=0 仍由上层锁住对应 DOF 的自主残差（眨眼/笑眼/头线），其它链不变。
        const locked = new DynamicsLayer(freshConfig(), { seed: 3 });
        const authority = { "LeftEyeLine.y": 0, "SmileEyeLine.L": 0, "HeadLine.x": 0 };
        let sawOther = false;
        let lastLocked: DynamicsFrame | undefined;
        for (let i = 0; i < 600; i++) {
            lastLocked = locked.step(DT, {
                profile: "streamer",
                authority,
                mods: { arousal: 0.8, warmth: 1, speech: 0.8, speaking: 1 },
            });
            expect(Math.abs(lastLocked.residual["LeftEyeLine.y"])).toBe(0);
            expect(Math.abs(lastLocked.residual["SmileEyeLine.L"])).toBe(0);
            expect(Math.abs(lastLocked.residual["HeadLine.x"])).toBe(0);
            if (Math.abs(lastLocked.residual["RightEyeLine.y"] ?? 0) > 0.01) sawOther = true;
            if (Math.abs(lastLocked.residual["CaptureLine.tilt"] ?? 0) > 0.005) sawOther = true;
        }
        expect(lastLocked).toBeDefined();
        expect(sawOther).toBe(true);
    });
});

describe("说话/语音能量接线：BodyRuntime → DynamicsMods", () => {
    function fakeRuntime(): CoordRuntime {
        const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
        return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    }
    function fakeAnalyser(amplitude: number): AnalyserNode {
        return {
            fftSize: 256,
            getFloatTimeDomainData(arr: Float32Array) {
                arr.fill(amplitude);
            },
        } as unknown as AnalyserNode;
    }
    function speakingBody() {
        const rt = fakeRuntime();
        const body = new BodyRuntime(rt, {
            profile: "streamer",
            formlessMs: 50,
            dynamicForms: true,
            rng: () => 0.5,
        });
        const values = createDebugEmotionValues();
        values.joy = 8000;
        body.setEmotions(values);
        body.setAutoSpirit(false);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        return { body, rt };
    }

    it("现有 TTS/预览说话的能量与说话态被同步进 DynamicsMods；结束后归零；其它情绪字段保留", () => {
        const { body, rt } = speakingBody();
        const spy = vi.spyOn(rt, "setDynamicsMods");
        body.tick(16);
        const idle = spy.mock.calls.at(-1)?.[0] as DynamicsMods;
        expect(idle.speaking).toBe(0);
        expect(idle.speech).toBe(0);
        // 既有情绪字段仍在。
        expect(typeof idle.arousal).toBe("number");
        expect(typeof idle.energy).toBe("number");
        expect(typeof idle.warmth).toBe("number");

        expect(body.setSpeechAudio(fakeAnalyser(0.5), true)).toBe(true);
        body.tick(16);
        body.tick(16);
        const talk = spy.mock.calls.at(-1)?.[0] as DynamicsMods;
        expect(body.debugState().speechActive).toBe(true);
        expect(talk.speaking).toBe(1);
        expect(talk.speech).toBeGreaterThan(0);
        expect(talk.speech).toBeLessThanOrEqual(1);
        expect(typeof talk.arousal).toBe("number");

        body.setSpeechAudio(null, false);
        body.tick(16);
        const after = spy.mock.calls.at(-1)?.[0] as DynamicsMods;
        expect(after.speaking).toBe(0);
        expect(after.speech).toBe(0);
    });
});
