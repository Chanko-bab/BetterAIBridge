import { describe, expect, it } from "vitest";
import {
    HEAD_FACTOR_CEILING,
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
    it("5000 以下为 0，5000~7000 线性到 0.08，7000 起按锚点分段到 0.80", () => {
        expect(headAmplitudeFactor(0)).toBe(0);
        expect(headAmplitudeFactor(5000)).toBe(0);
        expect(headAmplitudeFactor(5600)).toBeCloseTo(0.024, 12);
        expect(headAmplitudeFactor(6000)).toBeCloseTo(0.04, 12);
        expect(headAmplitudeFactor(7000)).toBeCloseTo(0.30, 12);
        expect(headAmplitudeFactor(7500)).toBeCloseTo(0.40, 12);
        expect(headAmplitudeFactor(8500)).toBeCloseTo(0.60, 12);
        expect(headAmplitudeFactor(10000)).toBeCloseTo(0.80, 12);
        expect(headAmplitudeFactor(12000)).toBeCloseTo(0.80, 12);
        expect(headAmplitudeFactor(Number.NaN)).toBe(0);
        expect(headAmplitudeFactor(-1)).toBe(0);
    });

    it("导出常量与曲线上下限一致", () => {
        expect(HEAD_FACTOR_FLOOR).toBe(0);
        expect(HEAD_FACTOR_CEILING).toBe(0.8);
        expect(headAmplitudeFactor(0)).toBe(HEAD_FACTOR_FLOOR);
        expect(headAmplitudeFactor(10000)).toBe(HEAD_FACTOR_CEILING);
        expect(HEAD_PHYSICAL_LIMIT).toEqual({ x: 30, y: 20 });
    });
});

describe("computeHeadBudget", () => {
    it("只按情绪主值 p 计算归一化上限和物理角度", () => {
        const budget = computeHeadBudget(behavior(7000))!;
        expect(budget).not.toBeNull();
        expect(budget.factor).toBeCloseTo(0.30, 12);
        expect(budget.p).toBeCloseTo(0.30, 12);
        expect(budget.min).toEqual({ x: -budget.factor, y: -budget.factor });
        expect(budget.max).toEqual({ x: budget.factor, y: budget.factor });
        expect(budget.degrees.x).toBeCloseTo(9, 12);
        expect(budget.degrees.y).toBeCloseTo(6, 12);
    });

    it("随主值增长，上限 80% 对应 ±24° / ±16°", () => {
        const low = computeHeadBudget(behavior(6000))!;
        const high = computeHeadBudget(behavior(10000))!;
        expect(low.factor).toBeCloseTo(0.04, 12);
        expect(high.factor).toBeCloseTo(0.80, 12);
        expect(high.degrees.x).toBeCloseTo(24, 12);
        expect(high.degrees.y).toBeCloseTo(16, 12);
        expect(high.degrees.x).toBeGreaterThan(low.degrees.x);
    });

    it("无行为返回 null；无行为数据用 0 兜底", () => {
        expect(computeHeadBudget(null)).toBeNull();
        expect(computeHeadBudget(behavior(5000))).not.toBeNull();
        expect(computeHeadBudget(behavior(Number.NaN))?.factor).toBe(0);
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
