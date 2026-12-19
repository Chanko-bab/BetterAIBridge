import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../src/emotion-visual/tether/runtime";
import { DynamicsLayer } from "../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../src/emotion-visual/body";
import { createDebugEmotionValues } from "../src/emotion-visual/body/debug-emotion";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function makeBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    rt.setDynamicsEnabled(false);
    const body = new BodyRuntime(rt, {
        profile: "anime",
        formlessMs: 50,
        dynamicForms: true,
        ...options,
    });
    rt.tick(0);
    return { body, rt };
}

function joyValues() {
    const values = createDebugEmotionValues();
    values.joy = 10000;
    values.pride = 10000;
    return values;
}

function startTransition() {
    const { body, rt } = makeBody({
        rng: () => 0.75,
        microRng: () => 0,
    });
    body.setEmotions(joyValues());
    body.setSpirit("neutral", { priority: 2 });
    expect(body.requestEmotionSpirit("joy", { priority: 2 })).toBe(true);
    return { body, rt };
}

describe("小动作运行时", () => {
    it("换神 exit 产生小动作，完成进入目标神后再给 enter 小动作", () => {
        const { body } = startTransition();
        expect(body.snapshot().microAction).toMatchObject({ id: "capture_arc", boundary: "exit" });
        const totalMs = Number((body.debugState().transition as { totalMs: number } | null)?.totalMs ?? 0);
        expect(totalMs).toBeGreaterThan(0);

        body.tick(totalMs + 1);
        expect(body.debugState().transition).toBeNull();
        expect(body.snapshot().microAction).toMatchObject({ id: "capture_arc", boundary: "enter" });
    });

    it("小动作与说话叠加共存，且使用独立随机流不消耗下位神抽签", () => {
        const drawRng = () => 0.75;
        let microDraws = 0;
        const { body } = makeBody({
            rng: drawRng,
            microRng: () => {
                microDraws += 1;
                return 0;
            },
        });
        body.setEmotions(joyValues());
        body.setSpirit("neutral", { priority: 2 });
        const lowerBefore = body.snapshot().lowerSpirits ?? [];
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.requestEmotionSpirit("joy", { priority: 2 })).toBe(true);
        expect(microDraws).toBeGreaterThan(0);
        expect(body.snapshot().microAction).toBeDefined();
        expect(body.snapshot().speechOverlay).toBeDefined();
        expect(lowerBefore).toEqual([]);
    });

    it("暂停/接管/直接切神会清掉当前小动作", () => {
        const paused = startTransition();
        paused.body.setPaused(true);
        expect(paused.body.snapshot().microAction).toBeUndefined();
        paused.body.setPaused(false);

        const takeover = startTransition();
        takeover.body.setTakeover("manual");
        expect(takeover.body.snapshot().microAction).toBeUndefined();

        const direct = startTransition();
        expect(direct.body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(direct.body.snapshot().microAction).toBeUndefined();
    });

    it("取消前景形会清掉小动作，完成退出后不会补 enter 小动作", () => {
        const { body } = makeBody({ microRng: () => 0 });
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        expect(body.enterLibraryAction("bow", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().microAction).toMatchObject({ boundary: "exit" });
        expect(body.cancelForm()).toBe(true);
        expect(body.snapshot().microAction).toBeUndefined();
        for (let i = 0; i < 20; i += 1) body.tick(200);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().microAction).toBeUndefined();
    });
});
