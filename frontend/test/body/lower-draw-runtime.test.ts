import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues, type DebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function newBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: false, ...options });
    return { body, rt };
}

function joyValues(joy: number): DebugEmotionValues {
    const values = createDebugEmotionValues();
    for (const key of Object.keys(values) as (keyof DebugEmotionValues)[]) values[key] = 5000;
    values.joy = joy;
    return values;
}

describe("下位抽取的进入事件与类内记忆", () => {
    it("进入神只抽一次，停留不按时间重抽；同神重复进入保留类内不放回记忆", () => {
        const { body } = newBody({ initialSpirit: "joy", rng: () => 0.9 });
        // 0.9 → 表情类；joy 两个表情中按目录序取第二个（俏皮）。
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_playful"]);
        body.tick(5000);
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_playful"]);

        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_pleasing"]);
        body.tick(5000);
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_pleasing"]);

        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_playful"]);
    });

    it("切神清空上一位神的记忆；新神的首次抽取不受旧神影响", () => {
        const { body } = newBody({ initialSpirit: "joy", rng: () => 0.9 });
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_playful"]);

        expect(body.setEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.snapshot().emotionSpirit).toBe("love");
        expect(body.snapshot().lowerSpirits?.[1]).toBe("love_expr_intimate");

        // 若 joy 的记忆跨神保留，这里会因排除 playful 而抽到 pleasing。
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_playful"]);
    });

    it("低态清空记忆且抽签只发生在重新进入情绪神时", () => {
        const { body } = newBody({ initialSpirit: "joy", rng: () => 0.9 });
        expect(body.snapshot().lowerSpirits?.[1]).toBe("joy_expr_playful");

        const low = createDebugEmotionValues();
        for (const key of Object.keys(low) as (keyof DebugEmotionValues)[]) low[key] = 4900;
        body.setEmotions(low);
        body.setAutoSpirit(true);
        expect(body.snapshot().lowState).toBe(true);
        expect(body.snapshot().lowerSpirits).toBeUndefined();

        body.setEmotions(joyValues(7000));
        body.tick(2000);
        expect(body.snapshot().lowState).toBeFalsy();
        expect(body.snapshot().emotionSpirit).toBe("joy");
        // 低态已清空旧记忆，所以重新抽仍取俏皮；若记忆未清，则只会取 pleasing。
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_playful"]);
    });

    it("换神请求只在请求时抽一次；同目标重复请求不重抽，完成前不提交到当前态", () => {
        let calls = 0;
        const { body } = newBody({
            rng: () => { calls += 1; return 0.9; },
        });
        body.setEmotions(joyValues(7000));
        expect(body.requestEmotionSpirit("joy", { priority: 2 })).toBe(true);
        expect(calls).toBe(2);
        expect(body.snapshot().emotionSpirit).toBeUndefined();
        expect(body.snapshot().lowerSpirits).toBeUndefined();

        expect(body.requestEmotionSpirit("joy", { priority: 2 })).toBe(true);
        expect(calls).toBe(2);

        body.tick(2000);
        expect(body.snapshot().emotionSpirit).toBe("joy");
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_playful"]);
        expect(calls).toBe(2);
    });

    it("前景形退出归位时也算一次进入事件，按记忆重抽", () => {
        const { body } = newBody({ initialSpirit: "joy", rng: () => 0.9 });
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_playful"]);

        expect(body.enterLibraryAction("small_nod", { priority: 0 })).toBe(true);
        body.tick(20_000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().emotionSpirit).toBe("joy");
        expect(body.snapshot().lowerSpirits).toEqual(["joy_pose_NE_NE", "joy_expr_pleasing"]);
    });
});
