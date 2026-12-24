import { describe, expect, it } from "vitest";
import rawLibrary from "../../../tether/form-library.json";
import { compileLibraryDynamic, pathDurationMs } from "../../src/emotion-visual/body/forms/form-library";
import { sampleCurve } from "../../src/emotion-visual/body/shared/curve";
import {
    applyDynamicCycleTargets,
    applyDynamicSample,
    RAW_DYNAMIC_LIMIT,
    sampleDynamicCycle,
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

function compiled(spirit: string, profile: typeof PROFILES[number]): FormSpec {
    return compileLibraryDynamic(spirit, profile, spirit)!.form;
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

function shapeDistance(a: FormSpec, b: FormSpec): number {
    const va = shapeVector(a);
    const vb = shapeVector(b);
    return Math.sqrt(va.reduce((sum, v, i) => sum + (v - vb[i]!) ** 2, 0) / va.length);
}

describe("13 神 × 3 档动态形数据", () => {
    it("39 套全部存在、白名单内、首尾归零、原始幅值不越界", () => {
        expect(SPIRITS).toHaveLength(13);
        expect(PROFILES).toHaveLength(3);
        const signatures = new Set<string>();
        let count = 0;
        for (const spirit of SPIRITS) {
            for (const profile of PROFILES) {
                const c = compileLibraryDynamic(spirit, profile, spirit);
                expect(c, `${profile}/${spirit}`).not.toBeNull();
                const form = c!.form;
                count += 1;
                expect(form.kind).toBe("dynamic");
                expect(form.layer).toBe("base");
                expect(form.mode).toBe("offset");
                expect(form.basis).toBe("transition");
                expect(form.stay?.loop).toBe(true);
                expect(form.stay?.durationMs).toBeGreaterThan(1000);
                expect(pathDurationMs(form.enter.path)).toBe(form.enter.how.durationMs);
                expect(pathDurationMs(form.stay?.path)).toBe(form.stay?.durationMs);
                expect(pathDurationMs(form.exit.path)).toBe(form.exit.how.durationMs);
                const keys = Object.keys(form.stay?.path ?? {});
                expect(keys.length, `${profile}/${spirit}`).toBeGreaterThanOrEqual(7);
                for (const key of [...keys, ...Object.keys(form.enter.path ?? {}), ...Object.keys(form.exit.path ?? {})]) {
                    expect(ALLOWED.has(key), `${profile}/${spirit}: ${key}`).toBe(true);
                }
                for (const [key, curve] of Object.entries(form.stay?.path ?? {})) {
                    expect(ALLOWED.has(key), `${profile}/${spirit}: ${key}`).toBe(true);
                    expect(curve.length, `${profile}/${spirit}/${key}`).toBeGreaterThan(50);
                    expect(curve[0]!.value).toBe(0);
                    expect(curve.at(-1)!.value).toBe(0);
                    for (const k of curve) expect(Math.abs(k.value), `${profile}/${spirit}/${key}`).toBeLessThanOrEqual(0.32 + 1e-9);
                }
                const sig = shapeVector(form).map((v) => v.toFixed(4)).join(",");
                expect(signatures.has(sig), `duplicate shape ${profile}/${spirit}`).toBe(false);
                signatures.add(sig);
                expect(c!.variation).toBeDefined();
            }
        }
        expect(count).toBe(39);
        expect(signatures.size).toBe(39);
    });

    it("同神三档不是幅度/时长的缩放：形状距离过阈值", () => {
        for (const spirit of SPIRITS) {
            const r = compiled(spirit, "realistic");
            const a = compiled(spirit, "anime");
            const s = compiled(spirit, "streamer");
            expect(shapeDistance(r, a), `${spirit} realistic-anime`).toBeGreaterThan(0.15);
            expect(shapeDistance(a, s), `${spirit} anime-streamer`).toBeGreaterThan(0.15);
            expect(shapeDistance(r, s), `${spirit} realistic-streamer`).toBeGreaterThan(0.15);
        }
    });

    it("三档幅度与时序方向：拟真<动漫<主播(raw) 且各档 stay 时长各异", () => {
        for (const spirit of SPIRITS) {
            const r = compiled(spirit, "realistic");
            const a = compiled(spirit, "anime");
            const s = compiled(spirit, "streamer");
            expect(pathPeak(a), `${spirit} anime > realistic`).toBeGreaterThan(pathPeak(r));
            expect(pathPeak(s), `${spirit} streamer > anime`).toBeGreaterThan(pathPeak(a));
            expect(pathPeak(a)).toBeLessThanOrEqual(0.32);
            expect(pathPeak(s)).toBeLessThanOrEqual(0.32);
            expect(r.stay!.durationMs!).toBeGreaterThan(a.stay!.durationMs!);
            expect(s.stay!.durationMs!).toBeGreaterThan(a.stay!.durationMs!);
            // 运行时 profileGain 还会乘 0.95/1.15；直播 raw 要预补偿，有效值仍更大。
            expect(pathPeak(s) * 0.95, `${spirit} effective streamer > anime`).toBeGreaterThan(pathPeak(a) * 1.15);
        }
    });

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

    it("每循环目标点范围齐全：距离 + 通道方向区间，sign 保留母题方向", () => {
        for (const spirit of SPIRITS) {
            for (const profile of PROFILES) {
                const form = compiled(spirit, profile);
                const ct = form.cycleTargets;
                expect(ct, `${profile}/${spirit}`).toBeDefined();
                expect(ct!.distance).toEqual([expect.any(Number), expect.any(Number)]);
                expect(ct!.distance![0]).toBeGreaterThan(0);
                expect(ct!.distance![0]).toBeLessThanOrEqual(ct!.distance![1]);
                expect(new Set(Object.keys(ct!.channels ?? {}))).toEqual(new Set(Object.keys(form.stay!.path!)));
                for (const [key, range] of Object.entries(ct!.channels ?? {})) {
                    expect(ALLOWED.has(key), `${profile}/${spirit}/${key}`).toBe(true);
                    expect(form.stay!.path![key], `${profile}/${spirit}/${key}: stay path`).toBeDefined();
                    expect(range).toHaveLength(2);
                    // 方向比例永远是正倍率；符号由 raw 曲线自身携带，不能把负向通道反号。
                    expect(range[0], `${profile}/${spirit}/${key}: positive factor`).toBeGreaterThan(0);
                    expect(range[0]).toBeLessThanOrEqual(range[1]);
                }
            }
        }
    });
});

describe("动态形进入时自然随机（无失误/救赎逻辑）", () => {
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

    it("applyDynamicSample：幅度封顶 0.35、tempo 改全部相位、hold 只延长 stay 尾部", () => {
        const form = compiled("joy", "streamer");
        const peakBefore = pathPeak(form);
        const base = {amplitude: 1.15, tempo: 1.08, hold: 1.25};
        const {form: next, sample} = applyDynamicSample(form, base);
        expect(sample!.amplitude).toBeLessThan(1.15);
        expect(pathPeak(next)).toBeLessThanOrEqual(0.35 + 1e-9);
        expect(pathPeak(next)).toBeCloseTo(0.35, 5);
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
    });

    it("缺省 variation 不抽样、不改 form（旧兜底路径）", () => {
        const form = compiled("joy", "anime");
        expect(sampleDynamicVariation(undefined, mulberry32(1))).toBeUndefined();
        expect(sampleDynamicVariation({}, mulberry32(1))).toBeUndefined();
        expect(applyDynamicSample(form, undefined)).toEqual({form, sample: undefined});
    });
});

describe("每循环目标点重采样（方向范围内走一段，回 0 后重找点）", () => {
    it("同一 seed 复现；不同 seed / 不同循环得到不同目标点；值落在范围内", () => {
        const spec = compiled("joy", "streamer").cycleTargets!;
        const a = sampleDynamicCycle(spec, mulberry32(11), 0)!;
        const b = sampleDynamicCycle(spec, mulberry32(11), 0)!;
        const c = sampleDynamicCycle(spec, mulberry32(12), 0)!;
        const next = sampleDynamicCycle(spec, mulberry32(11), 1)!;
        expect(a).toEqual(b);
        expect(a).not.toEqual(c);
        expect(a.index).toBe(0);
        expect(next.index).toBe(1);
        expect(a.distance).toBeGreaterThanOrEqual(spec.distance![0]);
        expect(a.distance).toBeLessThanOrEqual(spec.distance![1]);
        for (const [key, range] of Object.entries(spec.channels!)) {
            expect(a.channels[key]).toBeGreaterThanOrEqual(range[0] * spec.distance![0] - 1e-9);
            expect(a.channels[key]).toBeLessThanOrEqual(range[1] * spec.distance![1] + 1e-9);
        }
    });

    it("apply 只改 stay 通道值：方向/距离生效、首尾仍为 0、整体不超 0.35", () => {
        for (const spirit of SPIRITS) {
            for (const profile of PROFILES) {
                const form = compiled(spirit, profile);
                const sample = sampleDynamicCycle(form.cycleTargets, mulberry32(21 + spirit.length), 0)!;
                const applied = applyDynamicCycleTargets(form, sample);
                const stay = applied.form.stay!;
                expect(stay.durationMs).toBe(form.stay!.durationMs);
                expect(pathPeak(applied.form)).toBeLessThanOrEqual(RAW_DYNAMIC_LIMIT + 1e-9);
                for (const key of Object.keys(stay.path!)) {
                    expect(stay.path![key]!.at(-1)!.value).toBe(0);
                    expect(stay.path![key]!.at(0)!.atMs).toBe(0);
                    // 应用后每通道的有符号峰值方向必须与 raw 相同（正倍率不反号）。
                    const rawCurve = form.stay!.path![key]!;
                    const rawPeak = [...rawCurve].sort((a, b) => Math.abs(b.value) - Math.abs(a.value))[0]!;
                    if (rawPeak.value !== 0) {
                        const appliedAt = stay.path![key]!.find((k) => k.atMs === rawPeak.atMs)!;
                        expect(Math.sign(appliedAt.value), `${spirit}/${profile}/${key}`).toBe(Math.sign(rawPeak.value));
                    }
                }
                expect(applied.form.enter).toEqual(form.enter);
                expect(applied.form.exit).toEqual(form.exit);
                expect(applied.sample!.index).toBe(0);
            }
        }
    });

    it("超过 0.35 时等比封顶并回写实际 sample；不污染原 form", () => {
        const form = compiled("joy", "streamer");
        const before = JSON.stringify(form.stay!.path);
        const keys = Object.keys(form.stay!.path!);
        const sample = {index: 0, distance: 2, channels: Object.fromEntries(keys.map((k) => [k, 2]))};
        const applied = applyDynamicCycleTargets(form, sample);
        expect(JSON.stringify(form.stay!.path)).toBe(before);
        expect(pathPeak(applied.form)).toBeCloseTo(RAW_DYNAMIC_LIMIT, 8);
        expect(applied.sample!.distance).toBeLessThan(sample.distance);
        const cap = applied.sample!.distance / sample.distance;
        for (const key of keys) expect(applied.sample!.channels[key]).toBeCloseTo(2 * cap, 8);
        for (const curve of Object.values(applied.form.stay!.path!)) {
            expect(curve.at(-1)!.value).toBe(0);
        }
        const noop = applyDynamicCycleTargets(form, undefined);
        expect(noop.form).toBe(form);
        expect(noop.sample).toBeUndefined();
    });

    it("给定目标点可复现：不同目标点产生不同的 stay 路径", () => {
        const form = compiled("shame", "anime");
        const s1 = sampleDynamicCycle(form.cycleTargets, mulberry32(1), 0)!;
        const s2 = sampleDynamicCycle(form.cycleTargets, mulberry32(2), 0)!;
        const a1 = applyDynamicCycleTargets(form, s1).form;
        const a2 = applyDynamicCycleTargets(form, s2).form;
        expect(a1.stay!.path).not.toEqual(a2.stay!.path);
        const p1 = a1.stay!.path!["HeadLine.x"]!.map((k) => k.value);
        const p2 = a2.stay!.path!["HeadLine.x"]!.map((k) => k.value);
        expect(p1).not.toEqual(p2);
    });
});
