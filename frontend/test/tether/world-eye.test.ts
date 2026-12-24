import { describe, expect, it } from "vitest";
import {
    clampEyeWorld,
    clampHead,
    eyeLimits,
    eyeWorldLimits,
    eyeWorldOf,
    headLimits,
    solveEyeDrag,
    solveHeadDrag,
} from "../../src/emotion-visual/tether/core/worldEye";

describe("眼线几何范围", () => {
    it("头线活动 ±30/±20，眼线相对头线中心 ±28/±18，眼点世界范围 ±58/±38", () => {
        expect(headLimits()).toEqual({ x: [-30, 30], y: [-20, 20] });
        expect(eyeLimits()).toEqual({ x: [-28, 28], y: [-18, 18] });
        expect(eyeWorldLimits()).toEqual({ x: [-58, 58], y: [-38, 38] });
    });

    it("世界视线 G = 头线位置 H + 眼线相对眼位 E", () => {
        expect(eyeWorldOf({ x: 12, y: -7 }, { x: -4, y: 5 })).toEqual({ x: 8, y: -2 });
    });

    it("头和眼睛的世界位置都限制在边界内", () => {
        expect(clampHead({ x: 99, y: -99 })).toEqual({ x: 30, y: -20 });
        expect(clampEyeWorld({ x: -99, y: 99 })).toEqual({ x: -58, y: 38 });
    });
});

describe("拖头：保持眼线相对头线的偏移 E，眼线随头线平移", () => {
    it("头线移动时眼线相对位置不变，世界位置 G 跟着头线平移", () => {
        const s = solveHeadDrag({ x: 10, y: 5 }, { x: -4, y: 6 });
        expect(s.head).toEqual({ x: 10, y: 5 });
        expect(s.eye).toEqual({ x: -4, y: 6 });
        expect(s.world).toEqual({ x: 6, y: 11 });
    });

    it("头线和相对眼位都夹在各自范围，合成世界位置仍在活线内", () => {
        const s = solveHeadDrag({ x: 99, y: -99 }, { x: 99, y: -99 });
        expect(s.head).toEqual({ x: 30, y: -20 });
        expect(s.eye).toEqual({ x: 28, y: -18 });
        expect(s.world).toEqual({ x: 58, y: -38 });
    });
});

describe("拖眼：视线超出头线框时带动头线", () => {
    it("头线在原点时，眼线到 ±28/±18 为止，越界部分推着头线一起走", () => {
        const s = solveEyeDrag({ x: 0, y: 0 }, { x: 58, y: 38 });
        expect(s.head).toEqual({ x: 30, y: 20 });
        expect(s.eye).toEqual({ x: 28, y: 18 });
        expect(s.world).toEqual({ x: 58, y: 38 });
    });

    it("头线未顶到活动边界时保持头线不动，只改变眼线相对位置", () => {
        const s = solveEyeDrag({ x: 10, y: 5 }, { x: 0, y: 0 });
        expect(s.head).toEqual({ x: 10, y: 5 });
        expect(s.eye).toEqual({ x: -10, y: -5 });
        expect(s.world).toEqual({ x: 0, y: 0 });
    });

    it("世界视线限制在活线内，头线被推到允许的最远处", () => {
        const s = solveEyeDrag({ x: -10, y: 0 }, { x: 100, y: -100 });
        expect(s.world).toEqual({ x: 58, y: -38 });
        expect(s.head).toEqual({ x: 30, y: -20 });
        expect(s.eye).toEqual({ x: 28, y: -18 });
    });
});
