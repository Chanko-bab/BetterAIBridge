import { describe, expect, it } from "vitest";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";

const CONTINUITY_KEYS = cs.lines.flatMap((line) => line.dofs.map((dof) => `${line.id}.${dof.key}`))
    .filter((key) => !key.startsWith("EyeLine.") && !key.startsWith("LeftEyeLine.") && !key.startsWith("RightEyeLine."));

function normalizedState(rt: CoordRuntime): number[] {
    const state = rt.state() as unknown as Record<string, Record<string, number>>;
    return CONTINUITY_KEYS.map((key) => {
        const dot = key.indexOf(".");
        const lineId = key.slice(0, dot);
        const dofKey = key.slice(dot + 1);
        const line = cs.lines.find((item) => item.id === lineId);
        const dof = line?.dofs.find((item) => item.key === dofKey);
        if (!dof) return 0;
        const [lo, hi] = dof.range;
        const value = state[lineId]?.[dofKey] ?? 0;
        return ((value - (lo + hi) / 2) / ((hi - lo) / 2)) || 0;
    });
}

function step(body: BodyRuntime, rt: CoordRuntime, ms = 16): void {
    body.tick(ms);
    rt.tick(ms / 1000);
}

function maxDelta(a: number[], b: number[]): number {
    return a.reduce((max, value, index) => Math.max(max, Math.abs(value - (b[index] ?? 0))), 0);
}

function angerWithDynamic(profile: "realistic" | "anime" | "streamer" = "anime") {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { profile, formlessMs: 50, dynamicForms: true });
    const values = createDebugEmotionValues();
    values.anger = 10000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("anger", { priority: 0 })).toBe(true);
    for (let i = 0; i < 80; i += 1) step(body, rt);
    expect(body.snapshot().formKind).toBe("dynamic");
    expect(body.snapshot().formPhase).toBe("stay");
    return { body, rt };
}

describe("过渡基线", () => {
    it("从动态停留态直接进入形并回到动态形，非眼提线无跳变", () => {
        const { body, rt } = angerWithDynamic();
        const before = normalizedState(rt);
        expect(body.enterLibraryAction("chin_raise", { priority: 0, ignorePolicy: true })).toBe(true);
        step(body, rt);
        const first = normalizedState(rt);
        expect(maxDelta(before, first)).toBeLessThan(0.08);

        let prev = first;
        let max = 0;
        for (let i = 0; i < 500; i += 1) {
            step(body, rt);
            const next = normalizedState(rt);
            max = Math.max(max, maxDelta(prev, next));
            prev = next;
        }
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().formKind).toBe("dynamic");
        expect(max).toBeLessThan(0.08);
    });

    it("换神过渡不创建小动作叠加层", () => {
        const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, {
            profile: "anime",
            formlessMs: 50,
            dynamicForms: true,
            rng: () => 0.75,
        });
        const values = createDebugEmotionValues();
        values.joy = 10000;
        values.pride = 10000;
        body.setEmotions(values);
        body.setSpirit("neutral", { priority: 2 });
        expect(body.requestEmotionSpirit("joy", { priority: 2 })).toBe(true);
        expect(body.snapshot()).not.toHaveProperty("microAction");
        expect(body.debugState()).not.toHaveProperty("microAction");
    });
});
