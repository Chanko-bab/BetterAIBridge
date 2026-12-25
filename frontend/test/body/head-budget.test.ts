import { describe, expect, it } from "vitest";
import {
    HEAD_FACTOR_CEILING,
    HEAD_FACTOR_CEILINGS,
    HEAD_FACTOR_FLOOR,
    HEAD_PHYSICAL_LIMIT,
    computeHeadBudget,
    headAmplitudeFactor,
    isHeadLineKey,
} from "../../src/emotion-visual/body";
import type { BehaviorProfile } from "../../src/emotion-visual/body/forms/behavior";

function behavior(primaryValue: number): BehaviorProfile {
    return { primaryValue } as BehaviorProfile;
}

describe("headAmplitudeFactor", () => {
    it("主播档走完整基准折线：5000 以下为 0，5000~7000 线性到 0.08，7000 起按锚点到 0.80", () => {
        expect(headAmplitudeFactor(0, "streamer")).toBe(0);
        expect(headAmplitudeFactor(5000, "streamer")).toBe(0);
        expect(headAmplitudeFactor(5600, "streamer")).toBeCloseTo(0.024, 12);
        expect(headAmplitudeFactor(6000, "streamer")).toBeCloseTo(0.04, 12);
        expect(headAmplitudeFactor(7000, "streamer")).toBeCloseTo(0.30, 12);
        expect(headAmplitudeFactor(7500, "streamer")).toBeCloseTo(0.40, 12);
        expect(headAmplitudeFactor(8500, "streamer")).toBeCloseTo(0.60, 12);
        expect(headAmplitudeFactor(10000, "streamer")).toBeCloseTo(0.80, 12);
        expect(headAmplitudeFactor(12000, "streamer")).toBeCloseTo(0.80, 12);
        expect(headAmplitudeFactor(Number.NaN, "streamer")).toBe(0);
        expect(headAmplitudeFactor(-1, "streamer")).toBe(0);
    });

    it("三档封顶：拟真 0.50、动漫 0.60、主播 0.80；低位锚点三档一致", () => {
        expect(HEAD_FACTOR_CEILINGS).toEqual({ realistic: 0.5, anime: 0.6, streamer: 0.8 });
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            expect(headAmplitudeFactor(5000, profile)).toBe(0);
            expect(headAmplitudeFactor(6000, profile)).toBeCloseTo(0.04, 12);
            expect(headAmplitudeFactor(7000, profile)).toBeCloseTo(0.30, 12);
            expect(headAmplitudeFactor(7500, profile)).toBeCloseTo(0.40, 12);
        }
        expect(headAmplitudeFactor(8000, "realistic")).toBeCloseTo(0.50, 12);
        expect(headAmplitudeFactor(8500, "realistic")).toBeCloseTo(0.50, 12);
        expect(headAmplitudeFactor(10000, "realistic")).toBeCloseTo(0.50, 12);
        expect(headAmplitudeFactor(12000, "realistic")).toBeCloseTo(0.50, 12);

        expect(headAmplitudeFactor(8250, "anime")).toBeCloseTo(0.55, 12);
        expect(headAmplitudeFactor(8500, "anime")).toBeCloseTo(0.60, 12);
        expect(headAmplitudeFactor(10000, "anime")).toBeCloseTo(0.60, 12);
        expect(headAmplitudeFactor(12000, "anime")).toBeCloseTo(0.60, 12);
    });

    it("导出常量与最高档基准曲线一致", () => {
        expect(HEAD_FACTOR_FLOOR).toBe(0);
        expect(HEAD_FACTOR_CEILING).toBe(0.8);
        expect(headAmplitudeFactor(0, "streamer")).toBe(HEAD_FACTOR_FLOOR);
        expect(headAmplitudeFactor(10000, "streamer")).toBe(HEAD_FACTOR_CEILING);
        expect(HEAD_FACTOR_CEILINGS.streamer).toBe(HEAD_FACTOR_CEILING);
        expect(HEAD_PHYSICAL_LIMIT).toEqual({ x: 30, y: 20 });
    });
});

describe("computeHeadBudget", () => {
    it("按情绪主值与档位 p 计算归一化上限和物理角度", () => {
        const budget = computeHeadBudget(behavior(7000), "anime")!;
        expect(budget).not.toBeNull();
        expect(budget.factor).toBeCloseTo(0.30, 12);
        expect(budget.p).toBeCloseTo(0.30, 12);
        expect(budget.min).toEqual({ x: -budget.factor, y: -budget.factor });
        expect(budget.max).toEqual({ x: budget.factor, y: budget.factor });
        expect(budget.degrees.x).toBeCloseTo(9, 12);
        expect(budget.degrees.y).toBeCloseTo(6, 12);
    });

    it("随主值增长后按档位封顶：拟真 ±15°/±10°，动漫 ±18°/±12°，主播 ±24°/±16°", () => {
        const low = computeHeadBudget(behavior(6000), "anime")!;
        const expected = {
            realistic: { factor: 0.50, x: 15, y: 10 },
            anime: { factor: 0.60, x: 18, y: 12 },
            streamer: { factor: 0.80, x: 24, y: 16 },
        } as const;
        expect(low.factor).toBeCloseTo(0.04, 12);
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            const high = computeHeadBudget(behavior(10000), profile)!;
            expect(high.factor, profile).toBeCloseTo(expected[profile].factor, 12);
            expect(high.degrees.x, profile).toBeCloseTo(expected[profile].x, 12);
            expect(high.degrees.y, profile).toBeCloseTo(expected[profile].y, 12);
            expect(high.degrees.x, profile).toBeGreaterThan(low.degrees.x);
        }
    });

    it("无行为返回 null；无行为数据用 0 兜底", () => {
        expect(computeHeadBudget(null, "anime")).toBeNull();
        expect(computeHeadBudget(behavior(5000), "anime")).not.toBeNull();
        expect(computeHeadBudget(behavior(Number.NaN), "anime")?.factor).toBe(0);
    });
});

describe("isHeadLineKey", () => {
    it("只对 HeadLine.x 与 HeadLine.y 返回 true", () => {
        expect(isHeadLineKey("HeadLine.x")).toBe(true);
        expect(isHeadLineKey("HeadLine.y")).toBe(true);
        for (const key of [
            "", "HeadLine", "HeadLine.z", "headline.x", "HeadLine.X", "HeadLine.x ",
            " HeadLine.x", "HeadLine.x.extra", "CaptureLine.x", "BodyLine.x",
            "EyeLine.x", "MouthLine.open",
        ]) {
            expect(isHeadLineKey(key), key).toBe(false);
        }
    });
});
