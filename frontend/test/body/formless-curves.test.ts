import { describe, expect, it } from "vitest";
import {
    SPIRIT_TRANSITION_NEAR_EYE_MS,
    computeSpiritTransitionFrame,
    type TransitionSnapshot,
} from "../../src/emotion-visual/body/forms/spirit-transition";
import { libraryFormlessConfig } from "../../src/emotion-visual/body/forms/form-library";

const start: TransitionSnapshot = {
    head: { x: 0, y: 0 },
    eye: { x: 0, y: 0 },
    capture: { x: 0, y: 0 },
    eyelids: { left: 0, right: 0 },
};

function frame(overrides: Partial<Parameters<typeof computeSpiritTransitionFrame>[0]> = {}) {
    return computeSpiritTransitionFrame({
        elapsedMs: 0,
        totalMs: 1200,
        pNow: 0.5,
        start,
        headStatic: { x: 1, y: 0 },
        eyeStatic: { x: 1, y: 0 },
        headNear: true,
        eyeNear: true,
        profile: "anime",
        ...overrides,
    });
}

describe("通用无形曲线", () => {
    it("无形头线进度由模板曲线驱动，默认曲线保持原行为", () => {
        const cfg = libraryFormlessConfig("anime")!;
        const noHead = {
            phaseEnterMs: 300,
            phaseStayMs: 600,
            phaseExitMs: 300,
            curves: {
                ...cfg.curves,
                head: { kind: "piecewise" as const, points: [[0, 0], [0.5, 0], [1, 1]] as Array<[number, number]> },
            },
        };
        const mid = frame({ ...noHead, elapsedMs: 600, totalMs: 1200 });
        const end = frame({ ...noHead, elapsedMs: 1200, totalMs: 1200 });
        expect(mid.head.x).toBeCloseTo(0, 6);
        expect(end.head.x).toBeCloseTo(0.5, 5);

        const defaultMid = frame({ elapsedMs: 600, totalMs: 1200 });
        expect(defaultMid.head.x).toBeCloseTo(0.25, 5);
    });

    it("默认曲线下 nearEyeMs 与近距视线节奏保持一致", () => {
        const cfg = libraryFormlessConfig("anime")!;
        expect(cfg.nearEyeMs).toBe(SPIRIT_TRANSITION_NEAR_EYE_MS);
        const half = frame({ elapsedMs: SPIRIT_TRANSITION_NEAR_EYE_MS / 2, eyeNear: true });
        expect(half.eye.x).toBeCloseTo(0.5, 5);
    });
});
