import { describe, expect, it } from "vitest";
import {
    HEAD_FACTOR_CEILING,
    HEAD_FACTOR_FLOOR,
    computeHeadBudget,
    dynamicFormHeadSpan,
    headAmplitudeFactor,
    isHeadLineKey,
} from "../src/live2d/body";
import type { FormSpec } from "../src/live2d/body";
import type { BehaviorProfile } from "../src/live2d/body/behavior";

function behavior(primaryValue: number): BehaviorProfile {
    return { primaryValue } as BehaviorProfile;
}

/** 与断言配套的动态形：stay 头线 x 峰峰值 0.2、y 峰峰值 0.1，pathScale.head=0.5。 */
function headForm(overrides: Partial<FormSpec> = {}): FormSpec {
    return {
        id: "head_budget_test",
        label: "头线预算测试动态形",
        kind: "dynamic",
        mode: "offset",
        basis: "transition",
        enter: {
            from: { kind: "god", id: "neutral" },
            how: { type: "curve", durationMs: 120 },
            path: {
                "HeadLine.x": [
                    { atMs: 0, value: -0.9 },
                    { atMs: 120, value: 0.9 },
                ],
                "HeadLine.y": [
                    { atMs: 0, value: -0.9 },
                    { atMs: 120, value: 0.9 },
                ],
            },
        },
        stay: {
            durationMs: 1000,
            loop: true,
            path: {
                "HeadLine.x": [
                    { atMs: 0, value: 0 },
                    { atMs: 500, value: 0.2 },
                    { atMs: 1000, value: 0 },
                ],
                "HeadLine.y": [
                    { atMs: 0, value: 0 },
                    { atMs: 500, value: 0.1 },
                    { atMs: 1000, value: 0 },
                ],
            },
        },
        exit: {
            to: { kind: "god", id: "neutral" },
            how: { type: "curve", durationMs: 120 },
            path: {
                "HeadLine.x": [
                    { atMs: 0, value: -0.9 },
                    { atMs: 120, value: 0.9 },
                ],
                "HeadLine.y": [
                    { atMs: 0, value: -0.9 },
                    { atMs: 120, value: 0.9 },
                ],
            },
        },
        motion: { pathScale: { head: 0.5 }, chainGain: 1 },
        ...overrides,
    };
}

describe("headAmplitudeFactor", () => {
    it("按锚点分段线性插值并夹在 0.12..0.80", () => {
        expect(headAmplitudeFactor(0)).toBeCloseTo(0.12, 12);
        expect(headAmplitudeFactor(5000)).toBeCloseTo(0.12, 12);
        expect(headAmplitudeFactor(5600)).toBeCloseTo(0.174, 12);
        expect(headAmplitudeFactor(6000)).toBeCloseTo(0.21, 12);
        expect(headAmplitudeFactor(7000)).toBeCloseTo(0.30, 12);
        expect(headAmplitudeFactor(7500)).toBeCloseTo(0.40, 12);
        expect(headAmplitudeFactor(8500)).toBeCloseTo(0.60, 12);
        expect(headAmplitudeFactor(10000)).toBeCloseTo(0.80, 12);
        expect(headAmplitudeFactor(12000)).toBeCloseTo(0.80, 12);
        expect(headAmplitudeFactor(Number.NaN)).toBeCloseTo(0.12, 12);
        expect(headAmplitudeFactor(-1)).toBeCloseTo(0.12, 12);
    });

    it("导出常量与曲线上下限一致", () => {
        expect(HEAD_FACTOR_FLOOR).toBe(0.12);
        expect(HEAD_FACTOR_CEILING).toBe(0.8);
        expect(headAmplitudeFactor(0)).toBe(HEAD_FACTOR_FLOOR);
        expect(headAmplitudeFactor(10000)).toBe(HEAD_FACTOR_CEILING);
    });
});

describe("dynamicFormHeadSpan", () => {
    it("只统计 stay 路径的峰峰值，并乘 pathScale 与 profileGain", () => {
        const form = headForm();
        const anime = dynamicFormHeadSpan(form, "anime");
        expect(anime.x).toBeCloseTo(0.2 * 0.5 * 1.15, 12);
        expect(anime.y).toBeCloseTo(0.1 * 0.5 * 1.15, 12);

        const realistic = dynamicFormHeadSpan(form, "realistic");
        expect(realistic.x).toBeCloseTo(0.2 * 0.5 * 0.75, 12);
        expect(realistic.y).toBeCloseTo(0.1 * 0.5 * 0.75, 12);
        expect(realistic.x).toBeCloseTo(anime.x * (0.75 / 1.15), 12);
        expect(realistic.y).toBeCloseTo(anime.y * (0.75 / 1.15), 12);
    });

    it("只取 [0, stayDurationMs] 内的头线曲线值", () => {
        const form = headForm({
            stay: {
                durationMs: 1000,
                loop: true,
                path: {
                    "HeadLine.x": [
                        { atMs: 0, value: 0 },
                        { atMs: 500, value: 0.2 },
                        { atMs: 1000, value: 0 },
                        { atMs: 2000, value: 5 },
                    ],
                },
            },
        });
        const span = dynamicFormHeadSpan(form, "anime");
        expect(span.x).toBeCloseTo(0.2 * 0.5 * 1.15, 12);
        expect(span.y).toBe(0);
    });

    it("非动态形与空输入返回零跨度", () => {
        expect(dynamicFormHeadSpan(null, "anime")).toEqual({ x: 0, y: 0 });
        expect(dynamicFormHeadSpan(undefined, "anime")).toEqual({ x: 0, y: 0 });
        expect(dynamicFormHeadSpan(headForm({ kind: undefined }), "anime")).toEqual({ x: 0, y: 0 });
        expect(dynamicFormHeadSpan(headForm({ kind: "action" }), "anime")).toEqual({ x: 0, y: 0 });
    });
});

describe("computeHeadBudget", () => {
    it("按 p 与 profileGain 收缩基座偏置和动态形头线摆动", () => {
        const budget = computeHeadBudget({
            form: headForm(),
            behavior: behavior(7000),
            profile: "anime",
            explicitPosture: false,
            baseHead: { x: 0.1, y: -0.2 },
        });
        expect(budget).not.toBeNull();
        const b = budget!;

        expect(b.factor).toBeCloseTo(0.30, 12);
        expect(b.span.x).toBeCloseTo(0.115, 12);
        expect(b.span.y).toBeCloseTo(0.1 * 0.5 * 1.15, 12);
        expect(b.half.x).toBeCloseTo(0.01725, 12);
        expect(b.half.y).toBeCloseTo((0.3 * 0.1 * 0.5 * 1.15) / 2, 12);
        expect(b.center.x).toBeCloseTo(0.3 * 1.15 * (0.1 + 0.1 * 0.5), 12);
        expect(b.center.y).toBeCloseTo(0.3 * 1.15 * (-0.2 + 0.05 * 0.5), 12);

        expect(b.band.x.min).toBeCloseTo(b.center.x - b.half.x, 12);
        expect(b.band.x.max).toBeCloseTo(b.center.x + b.half.x, 12);
        expect(b.band.y.min).toBeCloseTo(b.center.y - b.half.y, 12);
        expect(b.band.y.max).toBeCloseTo(b.center.y + b.half.y, 12);
        expect(b.band.x.max - b.band.x.min).toBeCloseTo(b.factor * b.span.x, 12);
        expect(b.band.y.max - b.band.y.min).toBeCloseTo(b.factor * b.span.y, 12);
        // 允许带围绕“基座 + 路径中点”的中心，不能退化成以 0 为中心的绝对带。
        expect(b.band.x.min).toBeGreaterThan(0);
    });

    it("profile 的 profileGain 同时作用于 span 与中心", () => {
        const input = {
            form: headForm(),
            behavior: behavior(7000),
            explicitPosture: false,
            baseHead: { x: 0.1, y: -0.2 },
        };
        const anime = computeHeadBudget({ ...input, profile: "anime" })!;
        const realistic = computeHeadBudget({ ...input, profile: "realistic" })!;
        expect(realistic.factor).toBeCloseTo(anime.factor, 12);
        expect(realistic.span.x).toBeCloseTo(0.2 * 0.5 * 0.75, 12);
        expect(realistic.center.x).toBeCloseTo(0.3 * 0.75 * (0.1 + 0.1 * 0.5), 12);
        expect(realistic.center.y).toBeCloseTo(0.3 * 0.75 * (-0.2 + 0.05 * 0.5), 12);
        expect(realistic.half.x).toBeCloseTo((0.3 * realistic.span.x) / 2, 12);
    });

    it("显式姿态、无行为、非动态形、空形均不启用预算", () => {
        const base = {
            form: headForm(),
            behavior: behavior(7000),
            profile: "anime" as const,
            explicitPosture: false,
            baseHead: { x: 0.1, y: -0.2 },
        };
        expect(computeHeadBudget({ ...base, explicitPosture: true })).toBeNull();
        expect(computeHeadBudget({ ...base, behavior: null })).toBeNull();
        expect(computeHeadBudget({ ...base, form: headForm({ kind: "action" }) })).toBeNull();
        expect(computeHeadBudget({ ...base, form: null })).toBeNull();
        expect(computeHeadBudget({ ...base, form: undefined })).toBeNull();
    });

    it("缺少某轴头线曲线时该轴预算宽度为零", () => {
        const form = headForm({
            stay: {
                durationMs: 1000,
                loop: true,
                path: {
                    "HeadLine.y": [
                        { atMs: 0, value: 0 },
                        { atMs: 500, value: 0.1 },
                        { atMs: 1000, value: 0 },
                    ],
                },
            },
        });
        const budget = computeHeadBudget({
            form,
            behavior: behavior(7000),
            profile: "anime",
            explicitPosture: false,
            baseHead: { x: 0.1, y: -0.2 },
        });
        expect(budget).not.toBeNull();
        const b = budget!;
        expect(b.span.x).toBe(0);
        expect(b.half.x).toBe(0);
        expect(b.band.x.min).toBe(b.band.x.max);
        expect(b.center.x).toBeCloseTo(0.3 * 1.15 * 0.1, 12);
        expect(b.span.y).toBeCloseTo(0.1 * 0.5 * 1.15, 12);
        expect(b.center.y).toBeCloseTo(0.3 * 1.15 * (-0.2 + 0.05 * 0.5), 12);
    });

    it("动态形没有 stay 路径时两轴都按零跨度处理", () => {
        const budget = computeHeadBudget({
            form: headForm({ stay: undefined }),
            behavior: behavior(7000),
            profile: "anime",
            explicitPosture: false,
            baseHead: { x: 0.1, y: -0.2 },
        });
        expect(budget).not.toBeNull();
        const b = budget!;
        expect(b.span.x).toBe(0);
        expect(b.span.y).toBe(0);
        expect(b.half.x).toBe(0);
        expect(b.half.y).toBe(0);
        expect(b.band.x.min).toBe(b.band.x.max);
        expect(b.band.y.min).toBe(b.band.y.max);
        expect(b.center.x).toBeCloseTo(0.3 * 1.15 * 0.1, 12);
        expect(b.center.y).toBeCloseTo(0.3 * 1.15 * -0.2, 12);
    });
});

describe("isHeadLineKey", () => {
    it("只对 HeadLine.x 与 HeadLine.y 返回 true", () => {
        expect(isHeadLineKey("HeadLine.x")).toBe(true);
        expect(isHeadLineKey("HeadLine.y")).toBe(true);
        for (const key of [
            "",
            "HeadLine",
            "HeadLine.z",
            "headline.x",
            "HeadLine.X",
            "HeadLine.x ",
            " HeadLine.x",
            "HeadLine.x.extra",
            "CaptureLine.x",
            "BodyLine.x",
            "EyeLine.x",
            "MouthLine.open",
        ]) {
            expect(isHeadLineKey(key), key).toBe(false);
        }
    });
});
