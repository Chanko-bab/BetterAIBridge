import { describe, expect, it } from "vitest";
import {
    advanceMicroAction,
    computeMicroDistance,
    createMicroAction,
    microActionActive,
    microActionDurationMs,
    microOffsets,
    selectMicroAction,
    type MicroDistance,
} from "../src/emotion-visual/body/micro-actions";

const before = {head: {x: 0, y: 0}, eye: {x: 0, y: 0}};
const after = {head: {x: 1, y: 1}, eye: {x: 1, y: 1}};
const fullDistance: MicroDistance = computeMicroDistance(before, after);
const allKeys = () => true;

describe("小动作距离与候选", () => {
    it("按 30/20 与 28/18 du 量程、9/7 du 死区换算强度与方向", () => {
        const below = computeMicroDistance(
            {head: {x: 0, y: 0}, eye: {x: 0, y: 0}},
            {head: {x: 0.3, y: 0}, eye: {x: 0.24, y: 0}},
        );
        expect(below.dH).toBe(9);
        expect(below.dE).toBe(6.72);
        expect(below.uH).toBe(0);
        expect(below.uE).toBe(0);
        expect(below.hasHorizontal).toBe(true);
        expect(below.horizontalDir).toBe(1);
        expect(below.horizontalStrength).toBe(0);

        const mid = computeMicroDistance(
            {head: {x: 0, y: 0}, eye: {x: 0, y: 0}},
            {head: {x: 0.6, y: 0}, eye: {x: 0.5, y: 0}},
        );
        expect(mid.dH).toBe(18);
        expect(mid.dE).toBe(14);
        expect(mid.uH).toBeCloseTo(9 / 21);
        expect(mid.uE).toBeCloseTo(7 / 17);
        expect(mid.dirH).toEqual({x: 1, y: 0});
        expect(mid.horizontalStrength).toBeCloseTo(9 / 21);

        const full = computeMicroDistance(
            {head: {x: -1, y: 0}, eye: {x: -1, y: 0}},
            {head: {x: 1, y: 0}, eye: {x: 1, y: 0}},
        );
        expect(full.uH).toBe(1);
        expect(full.uE).toBe(1);
    });

    it("exit 按权重只选一个，支持跳过缺失的线", () => {
        const at = (r: number, available: (k: string) => boolean = allKeys) =>
            selectMicroAction("exit", fullDistance, {rng: () => r, isAvailable: available});
        expect(at(0.1)).toBe("capture_arc");
        expect(at(0.5)).toBe("blink_cover");
        expect(at(0.99)).toBe("body_overlap");
        expect(at(0.99, (k) => k !== "BodyLine.x")).toBe("blink_cover");
        expect(at(0.5, (k) => !k.startsWith("CaptureLine."))).toBe("blink_cover");
        expect(at(0.99, (k) => !k.startsWith("CaptureLine.") && !k.startsWith("LeftEyeLine") && !k.startsWith("RightEyeLine"))).toBe("body_overlap");
        expect(at(0.99, () => false)).toBeNull();
    });

    it("enter 只选 head_rebound 而不选 exit 专属 body_overlap", () => {
        const at = (r: number, available: (k: string) => boolean = allKeys) =>
            selectMicroAction("enter", fullDistance, {rng: () => r, isAvailable: available});
        expect(at(0.1)).toBe("capture_arc");
        expect(at(0.5)).toBe("blink_cover");
        expect(at(0.99)).toBe("head_rebound");
        expect(at(0.99, (k) => !k.startsWith("HeadLine.") && !k.startsWith("CaptureLine."))).toBe("blink_cover");
    });

    it("显式眼睑或眼线不足时跳过眨眼；头线不足时 enter 不触发", () => {
        const eyeOnly = computeMicroDistance(before, {head: {x: 0, y: 0}, eye: {x: 1, y: 0}});
        expect(selectMicroAction("exit", eyeOnly, {rng: () => 0.5, isAvailable: allKeys})).toBe("blink_cover");
        expect(selectMicroAction("exit", eyeOnly, {
            rng: () => 0.5,
            isAvailable: allKeys,
            eyelidsExplicit: true,
        })).toBe("body_overlap");
        expect(selectMicroAction("enter", eyeOnly, {
            rng: () => 0.99,
            isAvailable: allKeys,
            eyelidsExplicit: true,
        })).toBeNull();
    });
});

describe("小动作曲线", () => {
    it("capture_arc 在中点达到峰值，按方向与强度给 x/y 与后仰深度", () => {
        const d: MicroDistance = {
            ...fullDistance,
            dirH: {x: 0, y: 1},
            uH: 1,
        };
        const action = createMicroAction("capture_arc", "exit", d);
        expect(action.durationMs).toBe(800);
        advanceMicroAction(action, 400);
        const offsets = microOffsets(action);
        expect(offsets["CaptureLine.y"]).toBeCloseTo(7 / 20);
        expect(offsets["CaptureLine.x"]).toBe(0);
        expect(offsets["CaptureLine.depth"]).toBeCloseTo(-0.16);
        advanceMicroAction(action, 400);
        expect(microActionActive(action)).toBe(false);
        expect(microOffsets(action)).toEqual({});
    });

    it("blink_cover 先闭后开、两眼睑同一深度并在结束时归零", () => {
        const action = createMicroAction("blink_cover", "exit", fullDistance);
        expect(action.durationMs).toBe(200);
        advanceMicroAction(action, 60);
        expect(microOffsets(action)["LeftEyeLine.y"]).toBeCloseTo(-0.9);
        expect(microOffsets(action)["RightEyeLine.y"]).toBeCloseTo(-0.9);
        advanceMicroAction(action, 140);
        expect(microOffsets(action)).toEqual({});
    });

    it("head_rebound 仅小幅回弹，body_overlap 先反向留一下再回正", () => {
        const head = createMicroAction("head_rebound", "enter", {
            ...fullDistance,
            dirH: {x: 1, y: 0},
            uH: 0,
        });
        expect(head.durationMs).toBe(280);
        advanceMicroAction(head, 140);
        expect(microOffsets(head)["HeadLine.x"]).toBeCloseTo(1.5 / 30);
        expect(microOffsets(head)["HeadLine.y"]).toBe(0);

        const body = createMicroAction("body_overlap", "exit", {
            ...fullDistance,
            horizontalDir: 1,
            horizontalStrength: 1,
        });
        expect(body.durationMs).toBe(520);
        advanceMicroAction(body, 520 * 0.3);
        expect(microOffsets(body)["BodyLine.x"]).toBeCloseTo(-0.16);
        advanceMicroAction(body, 520 * 0.3);
        const falling = microOffsets(body)["BodyLine.x"];
        expect(falling).toBeLessThan(0);
        expect(Math.abs(falling)).toBeLessThan(0.16);
        advanceMicroAction(body, 520 * 0.4);
        expect(microOffsets(body)).toEqual({});
    });

    it("每个动作的时长随对应距离线性增长，首尾增量为零", () => {
        const near: MicroDistance = {
            ...fullDistance,
            uH: 0,
            uE: 0,
            horizontalStrength: 0,
        };
        expect(microActionDurationMs("capture_arc", near)).toBe(480);
        expect(microActionDurationMs("capture_arc", fullDistance)).toBe(800);
        expect(microActionDurationMs("blink_cover", near)).toBe(120);
        expect(microActionDurationMs("blink_cover", fullDistance)).toBe(200);
        expect(microActionDurationMs("head_rebound", near)).toBe(280);
        expect(microActionDurationMs("head_rebound", fullDistance)).toBe(460);
        expect(microActionDurationMs("body_overlap", near)).toBe(320);
        expect(microActionDurationMs("body_overlap", fullDistance)).toBe(520);
        for (const id of ["capture_arc", "blink_cover", "head_rebound", "body_overlap"] as const) {
            const action = createMicroAction(id, id === "head_rebound" ? "enter" : "exit", fullDistance);
            expect(Object.values(microOffsets(action)).every((value) => value === 0)).toBe(true);
        }
    });
});
