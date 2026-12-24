import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function newBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, {
        initialSpirit: "calm",
        profile: "anime",
        dynamicForms: false,
        calmActionIntervalMs: [100, 100],
        calmActionIds: ["small_nod"],
        rng: () => 0.5,
        ...options,
    });
    return { body, rt };
}

describe("平静专属动作调度", () => {
    it("只在平静空闲达到间隔后触发，动作结束后重新计时", () => {
        const { body } = newBody();
        body.tick(99);
        expect(body.snapshot().libraryForm).toBeNull();

        body.tick(1);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod", kind: "action" });

        body.tick(20_000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().emotionSpirit).toBe("calm");
        body.tick(99);
        expect(body.snapshot().libraryForm).toBeNull();
        body.tick(1);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod", kind: "action" });
    });

    it("前景形期间暂停计时，结束后继续累计；说话叠加不阻塞", () => {
        const { body } = newBody();
        body.tick(60);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        // small_nod 加强后三段为 340 + 1200 + 320 = 1860ms。
        body.tick(2200);
        expect(body.snapshot().libraryForm).toBeNull();

        expect(body.setSpeechActive(true)).toBe(true);
        body.tick(39);
        expect(body.snapshot().libraryForm).toBeNull();
        body.tick(1);
        expect(body.snapshot().libraryForm).toMatchObject({ templateId: "small_nod", kind: "action" });
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");
        expect(body.setSpeechActive(false)).toBe(true);
    });

    it("离开平静会清空调度计时，低态不触发", () => {
        const { body } = newBody();
        body.tick(80);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        body.tick(500);
        expect(body.setEmotionSpirit("calm", { priority: 0 })).toBe(true);
        body.tick(99);
        expect(body.snapshot().libraryForm).toBeNull();
        body.tick(1);
        expect(body.snapshot().libraryForm?.templateId).toBe("small_nod");

        const low = createDebugEmotionValues();
        for (const key of Object.keys(low) as (keyof typeof low)[]) low[key] = 4900;
        body.setEmotions(low);
        body.setAutoSpirit(true);
        body.tick(5000);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
    });

    it("相邻两次自动动作优先不重复", () => {
        const { body } = newBody({ calmActionIds: ["small_nod", "nod_and_smile"], rng: () => 0 });
        body.tick(100);
        const first = body.snapshot().libraryForm?.templateId;
        expect(first).toMatch(/small_nod|nod_and_smile/);
        body.tick(20_000);
        body.tick(100);
        const second = body.snapshot().libraryForm?.templateId;
        expect(second).toMatch(/small_nod|nod_and_smile/);
        expect(second).not.toBe(first);
    });
});
