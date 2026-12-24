import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, bodyCatalog } from "../../src/emotion-visual/body";
import { buildManagedDofs } from "../../src/emotion-visual/body/runtime/managed";
import { resolveCase } from "../../src/emotion-visual/body/forms/case-plan";
import { splitLowerTrackKeys, lowerTrackProgress } from "../../src/emotion-visual/body/forms/lower-tracks";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}
function advance(rt: CoordRuntime, body: BodyRuntime, ms: number): void {
    const chunks = Math.max(1, Math.ceil(ms / 16));
    for (let i = 0; i < chunks; i += 1) {
        const dt = ms / chunks;
        body.tick(dt);
        rt.tick(dt / 1000);
    }
}

describe("姿态与表情独立轨道", () => {
    it("每个叠加神的全部受管线恰好归属一条轨道", () => {
        const managed = buildManagedDofs().list;
        const lowers = new Map(bodyCatalog.lowerSpirits.map((l) => [l.id, l]));
        const spirits = new Map(bodyCatalog.spirits.map((s) => [s.id, s]));
        const stacks = bodyCatalog.stackSpirits ?? [];
        expect(stacks.length).toBeGreaterThan(0);
        for (const stack of stacks) {
            const posture = lowers.get(stack.postureId);
            const expression = lowers.get(stack.expressionId);
            const postureSpirit = posture ? spirits.get(posture.styleId) : undefined;
            const expressionSpirit = expression ? spirits.get(expression.styleId) : undefined;
            const postureCase = postureSpirit && posture ? resolveCase(postureSpirit, posture.caseId) : null;
            const expressionCase = expressionSpirit && expression ? resolveCase(expressionSpirit, expression.caseId) : null;
            const keys = splitLowerTrackKeys(
                managed,
                postureCase ?? undefined,
                expressionCase ?? undefined,
            );
            expect(keys.posture.length + keys.expression.length).toBe(managed.length);
            expect(new Set([...keys.posture, ...keys.expression]).size).toBe(managed.length);
        }
    });

    it("姿态从头线起步，表情在眼线落点后独立推进", () => {
        const progress = lowerTrackProgress({
            elapsedMs: 500,
            totalMs: 1200,
            eyeLandMs: 224,
            headLandMs: 1200,
        });
        expect(progress.posture).toBeGreaterThan(0);
        expect(progress.posture).toBeLessThan(1);
        expect(progress.expression).toBeGreaterThan(0);
        expect(progress.expression).toBeLessThan(progress.posture);

        const headDone = lowerTrackProgress({
            elapsedMs: 1200,
            totalMs: 1200,
            eyeLandMs: 224,
            headLandMs: 1200,
        });
        expect(headDone.posture).toBe(1);
        expect(headDone.expression).toBeLessThan(1);

        const both = lowerTrackProgress({
            elapsedMs: 1424,
            totalMs: 1200,
            eyeLandMs: 224,
            headLandMs: 1200,
        });
        expect(both.posture).toBe(1);
        expect(both.expression).toBe(1);
    });

    it("叠加神过渡时表情先动，头线到位后表情仍未完成也不阻止姿态生效", () => {
        const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, {
            profile: "anime",
            formlessMs: 50,
            dynamicForms: true,
            rng: () => 0,
        });
        const values = createDebugEmotionValues();
        values.joy = 10000;
        body.setEmotions(values);
        body.setSpirit("neutral", { priority: 2 });
        expect(body.requestEmotionSpirit("joy", { priority: 2 })).toBe(true);
        const target = body.debugState().transition;
        expect(target).not.toBeNull();
        expect(target?.eyeNear).toBe(false);

        advance(rt, body, 560);
        const at560 = rt.state();
        const headY560 = Math.abs(at560.HeadLine.y);
        const brow = Math.abs(at560.BrowLine.L);
        const headNotAtTarget = headY560 < 15.8;
        expect(brow).toBeGreaterThan(0.005);
        expect(body.debugState().transition?.progress?.expression ?? 0).toBeGreaterThan(0.2);
        expect(body.debugState().transition?.progress?.posture ?? 1).toBeLessThan(0.9);
        expect(headNotAtTarget).toBe(true);

        advance(rt, body, 660);
        expect(body.debugState().transition).not.toBeNull();
        expect(body.debugState().transition?.elapsedMs).toBeGreaterThanOrEqual(1200);
        const progress = body.debugState().transition?.progress;
        expect(progress?.posture).toBe(1);
        expect((progress?.expression ?? 1)).toBeLessThan(1);
        const at1200 = rt.state();
        expect(Math.abs(at1200.HeadLine.y)).toBeGreaterThan(headY560);

        advance(rt, body, 250);
        expect(body.debugState().transition).toBeNull();
        expect(body.snapshot().lowerSpirits).toEqual([
            "joy_pose_N_NW",
            "joy_expr_pleasing",
        ]);
    });
});
