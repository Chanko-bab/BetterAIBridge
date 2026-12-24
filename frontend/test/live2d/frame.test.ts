import { describe, expect, it } from "vitest";
import { createFrame, type FrameTasks } from "../../src/live2d/stage/frame";

const make = (probing = false) => {
    let before: (() => void) | null = null;
    let after: (() => void) | null = null;
    const order: string[] = [];
    const tasks: FrameTasks = {
        onBeforeUpdate(cb) { before = cb; },
        onUpdate(cb) { after = cb; },
        probing: () => probing,
        advance: () => { order.push("advance"); },
        reapply: () => { order.push("reapply"); },
    };
    const frame = createFrame(tasks);
    return { frame, order, runBefore: () => before?.(), runAfter: () => after?.(), setProbing: (v: boolean) => { probing = v; } };
};

describe("frame pipeline", () => {
    it("advances once before the engine update and reapplies after physics", () => {
        const f = make();
        f.runBefore();
        f.runAfter();
        expect(f.order).toEqual(["advance", "reapply"]);
    });

    it("does not advance layers again when only the post-physics hook runs", () => {
        const f = make();
        f.runBefore();
        f.runBefore();
        f.runAfter();
        expect(f.order).toEqual(["advance", "advance", "reapply"]);
    });

    it("stays out of the way while probing", () => {
        const f = make(true);
        f.runBefore();
        f.runAfter();
        expect(f.order).toEqual([]);
    });

    it("stops both phases after dispose", () => {
        const f = make();
        f.frame.stop();
        f.runBefore();
        f.runAfter();
        expect(f.order).toEqual([]);
    });
});
