import { describe, expect, it } from "vitest";
import rawLibrary from "../../../tether/form-library.json";
import { compileLibraryDynamic, pathDurationMs } from "../../src/emotion-visual/body/forms/form-library";
import { sampleCurve } from "../../src/emotion-visual/body/shared/curve";
import {
    applyDynamicSample,
    RAW_DYNAMIC_LIMIT,
    sampleDynamicVariation,
} from "../../src/emotion-visual/body/forms/dynamic-sample";
import { mulberry32 } from "../../src/emotion-visual/tether/dynamics/rng";
import type { FormSpec } from "../../src/emotion-visual/body/shared/types";

const lib = rawLibrary as any;
const PROFILES = ["realistic", "anime", "streamer"] as const;
const SPIRITS: string[] = lib.spirits;
const ALLOWED = new Set([
    "BodyLine.x", "BodyLine.y", "HeadLine.x", "HeadLine.y",
    "CaptureLine.x", "CaptureLine.y", "CaptureLine.depth", "CaptureLine.tilt",
]);
const SHAPE_KEYS = [...ALLOWED].sort();

/**
 * 动态形只是当前姿态神之上的 ambient 动态层（2026-12-25 方向纠偏）：
 * 慢呼吸/重心/头捕微动，没有主事件/方向目标/偏头姿态/看弹幕。峰值预算远低于旧动作形的 0.32。
 */
const AMBIENT_PEAK_LIMIT = 0.06;
/** profile 只差幅度/节奏：全神同档同 stay 时长；拟真最慢、动漫居中、主播略活。 */
const STAY_MS: Record<typeof PROFILES[number], number> = { realistic: 26000, anime: 20000, streamer: 23200 };
/** 每通道一个 loop 内的主导慢周期数（2–3 个慢周期/通道）。 */
const SLOW_CYCLES: Record<typeof PROFILES[number], number> = { realistic: 2, anime: 2, streamer: 3 };

type CompiledDynamic = NonNullable<ReturnType<typeof compileLibraryDynamic>>;

// compileLibraryDynamic clones the whole stay path; cache the 39 compiled forms
// so the data tests do not re-clone them dozens of times under full-suite load.
const compiledCache = new Map<string, CompiledDynamic>();

function compiledEntry(spirit: string, profile: typeof PROFILES[number]): CompiledDynamic {
    const key = `${spirit}/${profile}`;
    let entry = compiledCache.get(key);
    if (!entry) {
        entry = compileLibraryDynamic(spirit, profile, spirit)!;
        compiledCache.set(key, entry);
    }
    return entry;
}

function compiled(spirit: string, profile: typeof PROFILES[number]): FormSpec {
    return compiledEntry(spirit, profile).form;
}

function rawCurve(spirit: string, profile: typeof PROFILES[number]): any {
    return lib.spiritRequirements[spirit].dynamic.profileCurves[profile];
}

function pathPeak(form: FormSpec): number {
    return Math.max(...Object.values(form.stay?.path ?? {}).flatMap((curve) => curve.map((k) => Math.abs(k.value))));
}

/** 把整段 stay 采样到统一的 96 点并 z-normalize；只看形状，不看幅度/时长。 */
function shapeVector(form: FormSpec, points = 96): number[] {
    const values: number[] = [];
    const duration = form.stay!.durationMs!;
    for (let i = 0; i < points; i += 1) {
        const t = duration * i / points;
        for (const key of SHAPE_KEYS) values.push(sampleCurve(form.stay!.path![key] ?? [], t));
    }
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length;
    const sd = Math.sqrt(variance) || 1;
    return values.map((v) => (v - mean) / sd);
}

/** 去掉重复的末帧（它等于首帧 0），让 loop 成为整周期，便于按周期数做 DFT。 */
function channelValues(form: FormSpec, key: string): number[] {
    return (form.stay!.path![key] ?? []).slice(0, -1).map((k) => k.value);
}

function dftMagnitude(values: number[], k: number): number {
    const n = values.length;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i += 1) {
        const a = 2 * Math.PI * k * i / n;
        re += values[i]! * Math.cos(a);
        im += values[i]! * Math.sin(a);
    }
    return Math.hypot(re, im);
}

/** 一个 loop 内的主导谐波次数（整数周期，1..6）。 */
function dominantCycles(values: number[]): number {
    let best = 1;
    let bestMag = -1;
    for (let k = 1; k <= 6; k += 1) {
        const mag = dftMagnitude(values, k);
        if (mag > bestMag) {
            bestMag = mag;
            best = k;
        }
    }
    return best;
}

function channelStats(form: FormSpec, key: string) {
    const values = channelValues(form, key);
    const peak = Math.max(...values.map((v) => Math.abs(v)));
    const rms = Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const curve = form.stay!.path![key]!;
    let maxStep = 0;
    for (let i = 0; i < curve.length - 1; i += 1) {
        maxStep = Math.max(maxStep, Math.abs(curve[i + 1]!.value - curve[i]!.value));
    }
    let peakIndex = 0;
    for (let i = 1; i < curve.length; i += 1) {
        if (Math.abs(curve[i]!.value) > Math.abs(curve[peakIndex]!.value)) peakIndex = i;
    }
    const duration = form.stay!.durationMs!;
    return { peak, rms, mean, min, max, maxStep, peakTime: curve[peakIndex]!.atMs / duration };
}

describe("13 神 × 3 档动态形 = 纯 ambient 动态层", () => {
    it("39 套全部存在、8 通道白名单内、首尾归零、峰值远低于旧动作预算、39 形状唯一", {timeout: 20000}, () => {
        expect(SPIRITS).toHaveLength(13);
        expect(PROFILES).toHaveLength(3);
        const signatures = new Set<string>();
        let count = 0;
        for (const spirit of SPIRITS) {
            for (const profile of PROFILES) {
                const c = compiledEntry(spirit, profile);
                expect(c, `${profile}/${spirit}`).not.toBeNull();
                const form = c!.form;
                count += 1;
                expect(form.kind).toBe("dynamic");
                expect(form.layer).toBe("base");
                expect(form.mode).toBe("offset");
                expect(form.basis).toBe("transition");
                expect(form.stay?.loop).toBe(true);
                expect(form.stay?.durationMs).toBe(STAY_MS[profile]);
                expect(pathDurationMs(form.enter.path)).toBe(form.enter.how.durationMs);
                expect(pathDurationMs(form.stay?.path)).toBe(form.stay?.durationMs);
                expect(pathDurationMs(form.exit.path)).toBe(form.exit.how.durationMs);
                const keys = Object.keys(form.stay?.path ?? {});
                // ambient 层同时使用 8 条 DOF：没有一条是“主通道/姿态线”。
                expect([...keys].sort(), `${profile}/${spirit}`).toEqual(SHAPE_KEYS);
                for (const key of [...keys, ...Object.keys(form.enter.path ?? {}), ...Object.keys(form.exit.path ?? {})]) {
                    expect(ALLOWED.has(key), `${profile}/${spirit}: ${key}`).toBe(true);
                }
                for (const [key, curve] of Object.entries(form.stay?.path ?? {})) {
                    expect(curve.length, `${profile}/${spirit}/${key}`).toBeGreaterThan(50);
                    expect(curve[0]!.atMs, `${profile}/${spirit}/${key}`).toBe(0);
                    expect(curve.at(-1)!.atMs, `${profile}/${spirit}/${key}`).toBe(form.stay!.durationMs);
                    expect(curve[0]!.value, `${profile}/${spirit}/${key}: start`).toBe(0);
                    expect(curve.at(-1)!.value, `${profile}/${spirit}/${key}: end`).toBe(0);
                    for (const k of curve) {
                        expect(Math.abs(k.value), `${profile}/${spirit}/${key}`).toBeLessThanOrEqual(AMBIENT_PEAK_LIMIT + 1e-9);
                        expect(Math.abs(k.value), `${profile}/${spirit}/${key}`).toBeLessThanOrEqual(RAW_DYNAMIC_LIMIT + 1e-9);
                    }
                }
                expect(pathPeak(form), `${profile}/${spirit}: ambient peak`).toBeLessThanOrEqual(AMBIENT_PEAK_LIMIT);
                const sig = shapeVector(form).map((v) => v.toFixed(4)).join(",");
                expect(signatures.has(sig), `duplicate shape ${profile}/${spirit}`).toBe(false);
                signatures.add(sig);
                expect(c!.variation).toBeDefined();
            }
        }
        expect(count).toBe(39);
        expect(signatures.size).toBe(39);
    });

    it("profile 只差幅度与 pacing：拟真最小最慢、动漫中等、主播略明显但仍是层", () => {
        for (const spirit of SPIRITS) {
            const r = compiled(spirit, "realistic");
            const a = compiled(spirit, "anime");
            const s = compiled(spirit, "streamer");
            const pr = pathPeak(r);
            const pa = pathPeak(a);
            const ps = pathPeak(s);
            expect(pr, `${spirit} realistic < anime`).toBeLessThan(pa);
            expect(pa, `${spirit} anime < streamer`).toBeLessThan(ps);
            expect(ps, `${spirit} streamer ambient budget`).toBeLessThanOrEqual(AMBIENT_PEAK_LIMIT);
            // 运行时 profileGain 还会乘 0.75/1.15/0.95：主播 raw 按 0.95 折算仍大于动漫按 1.15 折算。
            expect(ps * 0.95, `${spirit} effective streamer > anime`).toBeGreaterThan(pa * 1.15);
            // 拟真 stay 最长；动漫最短；主播介于两者之间。三档时长各不相同。
            expect(r.stay!.durationMs!).toBeGreaterThan(s.stay!.durationMs!);
            expect(s.stay!.durationMs!).toBeGreaterThan(a.stay!.durationMs!);
            // pacing = 主导慢周期频率（周期数 / 秒）：拟真 < 动漫 < 主播。
            const pace = (form: FormSpec) => dominantCycles(channelValues(form, "HeadLine.y")) * 1000 / form.stay!.durationMs!;
            expect(pace(r), `${spirit} pacing realistic`).toBeLessThan(pace(a));
            expect(pace(a), `${spirit} pacing anime`).toBeLessThan(pace(s));
            expect(pace(r)).toBeLessThan(0.09);
            expect(pace(s)).toBeLessThan(0.14); // 仍是慢周期，不是快抖
        }
    });

    it("ambient 形态：2–3 个慢周期/通道、相位错开、零均值、无主事件脉冲/无单向姿态保持", () => {
        for (const spirit of SPIRITS) {
            for (const profile of PROFILES) {
                const form = compiled(spirit, profile);
                const path = form.stay!.path!;
                const globalPeak = pathPeak(form);
                const peakTimes: number[] = [];
                const peaks: number[] = [];
                for (const key of SHAPE_KEYS) {
                    const st = channelStats(form, key);
                    const where = `${spirit}/${profile}/${key}`;
                    // 每个通道都有 2–3 个慢周期：主导整数周期数由档位决定，不是单频一周期。
                    expect(dominantCycles(channelValues(form, key)), `${where}: slow cycles`).toBe(SLOW_CYCLES[profile]);
                    // 无孤立主事件：波峰/均方根 < 2.8（姿态事件会远超这个比例）。
                    expect(st.peak / st.rms, `${where}: peak/rms`).toBeLessThanOrEqual(2.8);
                    // 零均值：没有恒定方向/姿态偏移（不“看向某处”或“偏着头”）。
                    expect(Math.abs(st.mean), `${where}: mean`).toBeLessThanOrEqual(0.01 * st.peak);
                    // 双向轻摆：正负两侧都至少到峰值的 15%，不是单向姿态保持。
                    expect(st.max, `${where}: positive swing`).toBeGreaterThanOrEqual(0.15 * st.peak);
                    expect(-st.min, `${where}: negative swing`).toBeGreaterThanOrEqual(0.15 * st.peak);
                    // 帧间步进很小：没有突然起势/定格/回弹的事件边沿。
                    expect(st.maxStep, `${where}: max step`).toBeLessThanOrEqual(0.08 * st.peak);
                    expect(st.maxStep, `${where}: absolute step`).toBeLessThanOrEqual(0.003);
                    peaks.push(st.peak);
                    peakTimes.push(st.peakTime);
                }
                // 8 通道都参与；至少 4 条通道达到全局峰值的 25%，没有单一“主通道”姿态。
                expect(Math.min(...peaks), `${spirit}/${profile}: min channel peak`).toBeGreaterThanOrEqual(0.08 * globalPeak);
                expect(peaks.filter((p) => p >= 0.25 * globalPeak).length, `${spirit}/${profile}: spread channels`).toBeGreaterThanOrEqual(4);
                // 相位错开：各通道峰值不同时出现（时间跨度 ≥ 8% loop，至少 3 个 5% 时间桶）。
                expect(Math.max(...peakTimes) - Math.min(...peakTimes), `${spirit}/${profile}: phase spread`).toBeGreaterThanOrEqual(0.08);
                expect(new Set(peakTimes.map((t) => Math.round(t * 20))).size, `${spirit}/${profile}: phase buckets`).toBeGreaterThanOrEqual(3);
            }
        }
    });

    it("数据里没有 cycleTargets / 主事件 / 看弹幕姿态字段；编译后也不携带 cycleTargets", () => {
        for (const spirit of SPIRITS) {
            for (const profile of PROFILES) {
                const raw = rawCurve(spirit, profile);
                expect(raw, `${profile}/${spirit}`).toBeDefined();
                expect(raw).not.toHaveProperty("cycleTargets");
                expect(raw).not.toHaveProperty("events");
                expect(raw.stay).not.toHaveProperty("events");
                expect(raw.stay).not.toHaveProperty("cycleTargets");
                expect(JSON.stringify(raw)).not.toContain("cycleTargets");
                expect(compiled(spirit, profile).cycleTargets, `${profile}/${spirit}`).toBeUndefined();
            }
        }
        const allCurves = Object.fromEntries(
            SPIRITS.map((spirit) => [spirit, lib.spiritRequirements[spirit].dynamic.profileCurves]),
        );
        expect(JSON.stringify(allCurves)).not.toContain("cycleTargets");
        expect(JSON.stringify(allCurves)).not.toContain("\"events\"");
    });

    it("calm 不特殊：与其他 12 神同结构、同时长、同幅度区间、同节奏；per-god 只有轻微相位/幅度差", () => {
        for (const profile of PROFILES) {
            const calm = compiled("calm", profile);
            const calmRaw = rawCurve("calm", profile);
            expect(Object.keys(calmRaw).sort()).toEqual(Object.keys(rawCurve("joy", profile)).sort());
            const others = SPIRITS.filter((s) => s !== "calm").map((s) => compiled(s, profile));
            for (const other of others) {
                // 同档全神同时长（calm 不设专属长停/安顿）。
                expect(calm.stay!.durationMs, `${profile}: calm duration`).toBe(other.stay!.durationMs);
                // 同结构：8 通道、同白名单、同主导慢周期数。
                expect(Object.keys(calm.stay!.path!).sort()).toEqual(Object.keys(other.stay!.path!).sort());
            }
            for (const key of SHAPE_KEYS) {
                expect(dominantCycles(channelValues(calm, key)), `${profile}/calm/${key}`).toBe(SLOW_CYCLES[profile]);
            }
            // calm 的峰值落在其他 12 神的区间内：没有 calm 专属的“更平静/更小”姿态。
            const calmPeak = pathPeak(calm);
            const otherPeaks = others.map(pathPeak);
            expect(calmPeak, `${profile}: calm peak range`).toBeGreaterThanOrEqual(Math.min(...otherPeaks));
            expect(calmPeak, `${profile}: calm peak range`).toBeLessThanOrEqual(Math.max(...otherPeaks));
            // 13 神同档幅度差 < 1.2×：只是轻微幅度差，不是 13 种情绪表演幅度。
            const allPeaks = SPIRITS.map((s) => pathPeak(compiled(s, profile)));
            expect(Math.max(...allPeaks) / Math.min(...allPeaks), `${profile}: per-god amplitude jitter`).toBeLessThan(1.2);
        }
    });
});

describe("动态形进入时自然随机（无失误/救赎逻辑）", () => {
    it("三档 variation 区间齐全，来源于数据而非常量", () => {
        for (const profile of PROFILES) {
            const v = lib.profileModifiers[profile].dynamic.variation;
            expect(v.amplitude).toHaveLength(2);
            expect(v.tempo).toHaveLength(2);
            expect(v.hold).toHaveLength(2);
            expect(v.hold[0]).toBeGreaterThanOrEqual(1);
            expect(v.hold[0]).toBeLessThanOrEqual(v.hold[1]);
            for (const spirit of SPIRITS) {
                expect(compileLibraryDynamic(spirit, profile, spirit)!.variation).toEqual(v);
            }
        }
        expect(lib.profileModifiers.streamer.dynamic.variation.amplitude[1])
            .toBeGreaterThan(lib.profileModifiers.realistic.dynamic.variation.amplitude[1]);
    });

    it("同一 seed 复现同一采样；不同 seed 改变幅度/节奏但值总在区间", () => {
        const spec = lib.profileModifiers.streamer.dynamic.variation;
        const s1 = sampleDynamicVariation(spec, mulberry32(7))!;
        const s2 = sampleDynamicVariation(spec, mulberry32(7))!;
        const s3 = sampleDynamicVariation(spec, mulberry32(8))!;
        expect(s1).toEqual(s2);
        expect(s1).not.toEqual(s3);
        for (const s of [s1, s3]) {
            expect(s.amplitude).toBeGreaterThanOrEqual(spec.amplitude[0]);
            expect(s.amplitude).toBeLessThanOrEqual(spec.amplitude[1]);
            expect(s.tempo).toBeGreaterThanOrEqual(spec.tempo[0]);
            expect(s.tempo).toBeLessThanOrEqual(spec.tempo[1]);
            expect(s.hold).toBeGreaterThanOrEqual(1);
            expect(s.hold).toBeLessThanOrEqual(spec.hold[1]);
        }
    });

    it("applyDynamicSample：ambient 幅度远离 0.35 不触发封顶；tempo 改全部相位、hold 只延长 stay 尾部；超限才等比封顶", () => {
        const form = compiled("joy", "streamer");
        const peakBefore = pathPeak(form);
        const base = {amplitude: 1.15, tempo: 1.08, hold: 1.25};
        const {form: next, sample} = applyDynamicSample(form, base);
        // 新数据峰值 ~0.05：×1.15 仍远低于 0.35，抽到的幅度原样生效。
        expect(sample!.amplitude).toBeCloseTo(1.15, 10);
        expect(sample!.tempo).toBeCloseTo(1.08, 10);
        expect(sample!.hold).toBeCloseTo(1.25, 10);
        expect(pathPeak(next)).toBeCloseTo(peakBefore * 1.15, 5);
        expect(pathPeak(next)).toBeLessThanOrEqual(0.08);
        expect(pathPeak(next)).toBeLessThanOrEqual(RAW_DYNAMIC_LIMIT + 1e-9);
        expect(next.enter.how.durationMs).toBe(Math.round(form.enter.how.durationMs! * 1.08));
        expect(next.stay!.durationMs).toBe(Math.round(Math.round(form.stay!.durationMs! * 1.08) * 1.25));
        expect(pathDurationMs(next.enter.path)).toBe(next.enter.how.durationMs);
        expect(pathDurationMs(next.stay!.path)).toBe(Math.round(form.stay!.durationMs! * 1.08));
        expect(pathDurationMs(next.exit.path)).toBe(next.exit.how.durationMs);
        // last keyframe is zero, so an extended tail is a quiet hold and still closes.
        expect(next.stay!.path!["HeadLine.y"]!.at(-1)!.value).toBe(0);
        expect(next.stay!.path!["HeadLine.y"]!.at(-1)!.atMs).toBeLessThan(next.stay!.durationMs!);
        expect(peakBefore).toBeGreaterThan(0);
        // hold<1 is not allowed to truncate the path; it is treated as 1.
        const shrunk = applyDynamicSample(form, {amplitude: 1, tempo: 1, hold: 0.5});
        expect(shrunk.sample!.hold).toBe(1);
        expect(shrunk.form.stay!.durationMs).toBe(form.stay!.durationMs);

        // 封顶分支仍保留：把 stay 峰等比放大到 0.32 后再抽 1.15，会压回 RAW_DYNAMIC_LIMIT 并回写实际幅度。
        const heavy = {
            ...form,
            stay: {
                ...form.stay!,
                path: Object.fromEntries(Object.entries(form.stay!.path!).map(([key, curve]) => [
                    key,
                    curve.map((f) => ({...f, value: f.value * (0.32 / peakBefore)})),
                ])),
            },
        };
        expect(pathPeak(heavy)).toBeCloseTo(0.32, 6);
        const capped = applyDynamicSample(heavy, {amplitude: 1.15, tempo: 1, hold: 1});
        expect(capped.sample!.amplitude).toBeCloseTo(RAW_DYNAMIC_LIMIT / 0.32, 6);
        expect(capped.sample!.amplitude).toBeLessThan(1.15);
        expect(pathPeak(capped.form)).toBeCloseTo(RAW_DYNAMIC_LIMIT, 6);
    });

    it("缺省 variation 不抽样、不改 form（旧兜底路径）", () => {
        const form = compiled("joy", "anime");
        expect(sampleDynamicVariation(undefined, mulberry32(1))).toBeUndefined();
        expect(sampleDynamicVariation({}, mulberry32(1))).toBeUndefined();
        expect(applyDynamicSample(form, undefined)).toEqual({form, sample: undefined});
    });
});
