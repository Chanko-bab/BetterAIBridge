import {describe, expect, it} from "vitest";
import {
    emotionBarGeometry,
    formatSigned,
    rawToEmotionDisplay,
    seedToDisplay,
} from "../../src/emotion-visual/ui/emotion-display";

describe("情绪显示轴", () => {
    it("内部值转为中心化显示值", () => {
        expect(rawToEmotionDisplay(5000)).toBe(0);
        expect(rawToEmotionDisplay(7000)).toBe(40);
        expect(rawToEmotionDisplay(0)).toBe(-10);
        expect(rawToEmotionDisplay(10000)).toBe(100);
        expect(rawToEmotionDisplay(12345)).toBe(100);
    });

    it("正负值带符号，0 不带符号", () => {
        expect(formatSigned(20, 0)).toBe("+20");
        expect(formatSigned(0, 0)).toBe("0");
        expect(formatSigned(-4.25, 1)).toBe("-4.3");
        expect(formatSigned(2.5, 1)).toBe("+2.5");
        expect(formatSigned(0, 1)).toBe("0.0");
    });

    it("种子显示为相对中性的显示点", () => {
        expect(seedToDisplay(5000)).toBe(0);
        expect(seedToDisplay(6500)).toBe(30);
        expect(seedToDisplay(3500)).toBe(-3);
        expect(seedToDisplay(6750)).toBe(35);
    });

    it("进度条单向从左向右填充", () => {
        expect(emotionBarGeometry(-10)).toEqual({width: 0, dim: true});
        expect(emotionBarGeometry(-5)).toEqual({width: 500 / 110, dim: true});
        expect(emotionBarGeometry(0).width).toBeCloseTo(1000 / 110, 6);
        expect(emotionBarGeometry(0).dim).toBe(false);
        expect(emotionBarGeometry(20).width).toBeCloseTo(3000 / 110, 6);
        expect(emotionBarGeometry(80).width).toBeCloseTo(9000 / 110, 6);
        expect(emotionBarGeometry(50).width).toBeCloseTo(6000 / 110, 6);
        expect(emotionBarGeometry(100).width).toBeCloseTo(100, 6);
    });
});
