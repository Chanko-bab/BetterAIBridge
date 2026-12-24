import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { listLibraryActions } from "../../src/emotion-visual/body/forms/form-library";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function makeBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, {
        initialSpirit: "joy",
        profile: "anime",
        dynamicForms: false,
        autoActionIntervalMs: [1000, 1000],
        rng: () => 0.5,
        ...options,
    });
    return { body, rt };
}

describe("非平静情绪神自动动作调度", () => {
    it("空闲达到间隔后进入允许的动作，不提前触发", () => {
        const body = new BodyRuntime(
            new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer()),
            {
                initialSpirit: "joy", profile: "anime", dynamicForms: false,
                autoActionIntervalMs: [1000, 1000],
                autoActionIds: ["small_nod", "nod_deep"],
                rng: () => 0.5,
            },
        );
        body.tick(999);
        expect(body.snapshot().libraryForm).toBeNull();
        body.tick(1);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "nod_deep", kind: "action" });
        expect(body.snapshot().emotionSpirit).toBe("joy");
    });

    it("过滤当前神不允许的动作，没有合法候选时不触发", () => {
        const disallowed = listLibraryActions("anime", "joy").filter((a) => !a.allowed);
        expect(disallowed.length).toBeGreaterThan(0);
        const body = new BodyRuntime(
            new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer()),
            {
                initialSpirit: "joy", profile: "anime", dynamicForms: false,
                autoActionIntervalMs: [100, 100],
                autoActionIds: disallowed.map((a) => a.id),
                rng: () => 0.5,
            },
        );
        body.tick(500);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().emotionSpirit).toBe("joy");
    });

    it("前景形期间暂停计时，释放后继续累计；说话叠加不阻塞自动动作", () => {
        const { body } = makeBody({ autoActionIds: ["small_nod", "nod_deep"] });
        body.tick(600);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.setSpeechActive(true)).toBe(true);
        body.tick(100);
        expect(body.snapshot().libraryForm?.kind).toBe("action");
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");
        expect(body.setSpeechActive(false)).toBe(true);
        body.tick(20_000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().speechOverlay).toBeUndefined();
    });

    it("连续触发不重复上一个动作，切神/低态清空记忆与计时", () => {
        const { body } = makeBody({
            autoActionIds: ["small_nod", "nod_deep"],
            autoActionIntervalMs: [100, 100],
            rng: () => 0.5,
        });
        body.tick(100);
        const first = body.snapshot().libraryForm?.templateId;
        expect(first).toMatch(/small_nod|nod_deep/);
        body.tick(20_000);
        body.tick(100);
        const second = body.snapshot().libraryForm?.templateId;
        expect(second).toMatch(/small_nod|nod_deep/);
        expect(second).not.toBe(first);

        expect(body.setEmotionSpirit("love", { priority: 0 })).toBe(true);
        body.tick(99);
        expect(body.snapshot().libraryForm).toBeNull();
        body.tick(1);
        expect(body.snapshot().libraryForm?.kind).toBe("action");

        const low = createDebugEmotionValues();
        for (const key of Object.keys(low) as (keyof typeof low)[]) low[key] = 4900;
        body.setEmotions(low);
        body.setAutoSpirit(true);
        body.tick(5000);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
    });

    it("切到平静时停止非平静计时，离开平静重新开始", () => {
        const { body } = makeBody({
            autoActionIds: ["small_nod", "nod_deep"],
            autoActionIntervalMs: [1000, 1000],
        });
        body.tick(900);
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        body.tick(5000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        body.tick(999);
        expect(body.snapshot().libraryForm).toBeNull();
        body.tick(1);
        expect(body.snapshot().libraryForm?.kind).toBe("action");
    });
});
