import {describe, expect, it} from "vitest";
import {
    debugClock,
    debugSourceLabel,
    kindLabel,
    sparkRange,
} from "../../src/emotion-visual/ui/emotion-debug-view";
import {renderRecentChanges} from "../../src/panel/settings/detail-debug-render";

describe("情绪调试视图板", () => {
    it("小图按该情绪自己的变化范围缩放，不把远端阈值塞进来", () => {
        const samples = [
            {at: 1, reason: 0, values: {joy: 5000}},
            {at: 2, reason: 0, values: {joy: 5050}},
        ];
        const r = sparkRange(samples, "joy", 5000, [7000, 7500, 8500]);
        expect(r.lo).toBeGreaterThan(4900);
        expect(r.hi).toBeLessThan(5200);
        expect(r.thresholds).toEqual([]);
        expect(r.hi - r.lo).toBeGreaterThanOrEqual(50);
    });

    it("靠近阈值时才把阈值纳入小图范围", () => {
        const samples = [
            {at: 1, reason: 0, values: {anger: 5900}},
            {at: 2, reason: 0, values: {anger: 6950}},
        ];
        const r = sparkRange(samples, "anger", 5000, [7000, 7500, 8500]);
        expect(r.thresholds).toContain(7000);
        expect(r.thresholds).not.toContain(8500);
        expect(r.hi).toBeGreaterThan(7000);
    });

    it("来源、种类与时间格式化", () => {
        expect(debugSourceLabel("braineval")).toBe("小脑判断");
        expect(debugSourceLabel("rule")).toBe("规则");
        expect(kindLabel("main")).toBe("主情绪");
        expect(kindLabel("push")).toBe("推动");
        expect(kindLabel("suppress")).toBe("压制");
        expect(debugClock(new Date(2026, 11, 24, 9, 8, 7).getTime())).toBe("09:08:07");
    });

    it("最近变化明细同时给出前后值、变化量、推动目标和内部值", () => {
        const html = renderRecentChanges([{
            at: new Date(2026, 11, 24, 22, 58, 30).getTime(),
            source: "braineval",
            why: "被直接否定",
            mainEmotion: "anger",
            reasonBefore: 12,
            reasonAfter: 10,
            changes: [
                {key: "anger", name: "愤怒", kind: "main", before: 5400, after: 5550, delta: 150, displayBefore: 8, displayAfter: 11, displayDelta: 3},
                {key: "anxiety", name: "焦虑", kind: "suppress", before: 5400, after: 5270, delta: -130, displayBefore: 8, displayAfter: 5.4, displayDelta: -2.6},
            ],
        }]);
        expect(html).toContain("22:58:30");
        expect(html).toContain("小脑判断");
        expect(html).toContain("被直接否定");
        expect(html).toContain("主情绪");
        expect(html).toContain("压制");
        expect(html).toContain("+8.0 → +11.0");
        expect(html).toContain("+3.0");
        expect(html).toContain("内部 5400 → 5550");
        expect(html).toContain("理智 +12.0 → +10.0");
    });
});
