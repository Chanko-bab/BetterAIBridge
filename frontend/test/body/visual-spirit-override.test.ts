import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

describe("形库 visualSpirit 覆盖", () => {
    it("形内 visualSpirit 覆盖视觉神与头线 p，逻辑神不动，结束后按最新逻辑神归位", () => {
        const rt = fakeRuntime();
        const body = new BodyRuntime(rt, { profile: "realistic", formlessMs: 50, dynamicForms: true });
        const values = createDebugEmotionValues();
        values.joy = 8000;
        body.setEmotions(values);
        body.setAutoSpirit(false);
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        const duration = body.libraryActionList({ ignorePolicy: true })
            .find((a) => a.id === "laugh_big")!.durationMs;
        expect(body.enterLibraryAction("laugh_big", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().emotionSpirit).toBe("calm");
        expect(body.snapshot().visualEmotionSpirit).toBe("joy");
        // spec §8.3：覆盖期 visualSpirit 是当前视觉神，自动预算不得套用到显式动作/说话形；
        // 显式动作 headBudget=null、motionHeadGain=1、无头带。
        expect(body.debugState().headBudget).toBeNull();
        expect(rt.debugDynamics()?.motionHeadGain).toBe(1);
        expect(rt.debugDynamics()?.headBand ?? null).toBeNull();
        body.tick(duration + 1);
        body.tick(10_000);
        expect(body.snapshot().emotionSpirit).toBe("calm");
        expect(body.snapshot().visualEmotionSpirit).toBe("calm");
        expect(body.snapshot().libraryForm).toBeNull();
        // 覆盖清除、动作结束且归位落定后：预算按逻辑神 p 恢复（joy 值 8000 → p 0.5），头带恢复。
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.debugState().transition).toBeNull();
        expect(body.debugState().headBudget?.p).toBeCloseTo(0.5, 2);
        expect(rt.debugDynamics()?.motionHeadGain).toBeCloseTo(0.5, 2);
        expect(rt.debugDynamics()?.headBand ?? null).not.toBeNull();
    });

    it("覆盖期间逻辑神变化，前景结束后归位到最新逻辑神", () => {
        const body = new BodyRuntime(fakeRuntime(), { profile: "realistic", formlessMs: 50, dynamicForms: true });
        const values = createDebugEmotionValues();
        values.joy = 8000;
        body.setEmotions(values);
        body.setAutoSpirit(false);
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        const duration = body.libraryActionList({ ignorePolicy: true })
            .find((a) => a.id === "laugh_big")!.durationMs;
        expect(body.enterLibraryAction("laugh_big", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.requestEmotionSpirit("pride", { priority: 0 })).toBe(true);
        body.tick(duration + 1);
        body.tick(10_000);
        expect(body.snapshot().emotionSpirit).toBe("pride");
        expect(body.snapshot().visualEmotionSpirit).toBe("pride");
    });
});
