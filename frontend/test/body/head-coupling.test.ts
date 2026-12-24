import { describe, expect, it } from "vitest";
import {
    CAPTURE_HALF,
    CAPTURE_MEAN_BY_PROFILE,
    HEAD_COUPLING_LINKS,
    captureArc,
    headCouplingOffsets,
} from "../../src/emotion-visual/body/forms/head-coupling";
import type { ProfileName } from "../../src/emotion-visual/tether/dynamics";

const profiles: ProfileName[] = ["realistic", "anime", "streamer"];

describe("头线联动纯计算", () => {
    it("三档捕线平均绝对值等于档位表，峰值/平均约 1.5", () => {
        for (const profile of profiles) {
            for (const axis of ["x", "y"] as const) {
                const delta = axis === "x" ? { x: 1, y: 0 } : { x: 0, y: 1 };
                const values = Array.from({ length: 101 }, (_, i) => {
                    return captureArc({ x: 0, y: 0 }, delta, i / 100, profile)[axis];
                });
                const mean = values.reduce((s, v) => s + Math.abs(v), 0) / values.length;
                const peak = Math.max(...values.map(Math.abs));
                expect(mean).toBeCloseTo(CAPTURE_MEAN_BY_PROFILE[profile][axis] / CAPTURE_HALF[axis], 2);
                expect(Math.abs(peak / mean - 1.5)).toBeLessThan(0.02);
            }
        }
    });

    it("捕线首帧保留当前显示值，尾帧归零", () => {
        const start = { x: 0.37, y: -0.42 };
        expect(captureArc(start, { x: 0.8, y: -0.5 }, 0, "anime")).toEqual(start);
        const end = captureArc(start, { x: 0.8, y: -0.5 }, 1, "anime");
        expect(end.x).toBeCloseTo(0, 10);
        expect(end.y).toBeCloseTo(0, 10);
    });

    it("捕线结果始终限制在物理半量程内", () => {
        for (const profile of profiles) {
            for (let i = 0; i <= 100; i += 1) {
                const arc = captureArc({ x: 1, y: 1 }, { x: 1, y: 1 }, i / 100, profile);
                expect(Math.abs(arc.x)).toBeLessThanOrEqual(1);
                expect(Math.abs(arc.y)).toBeLessThanOrEqual(1);
            }
        }
    });

    it("身线与肩线按链比例参与，首尾归零", () => {
        const mid = headCouplingOffsets({ x: 1, y: 1 }, 0.5);
        for (const link of HEAD_COUPLING_LINKS) {
            if (link.key === "BodyLine.x") expect(mid[link.key]).toBeCloseTo(0.35, 6);
            if (link.key === "BodyLine.y") expect(mid[link.key]).toBeCloseTo(0.25, 6);
            if (link.key === "ShoulderLine.y") expect(mid[link.key]).toBeCloseTo(0.125, 6);
        }
        for (const u of [0, 1]) {
            const offs = headCouplingOffsets({ x: 1, y: 1 }, u);
            for (const v of Object.values(offs)) expect(v).toBeCloseTo(0, 10);
        }
    });
});
