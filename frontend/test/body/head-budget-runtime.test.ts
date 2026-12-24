import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import type { HeadBudget } from "../../src/emotion-visual/body/forms/head-budget";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

function joyValues(value: number) {
    const values = createDebugEmotionValues();
    values.joy = value;
    return values;
}

function headBudget(body: BodyRuntime): HeadBudget | null {
    return (body.debugState().headBudget ?? null) as HeadBudget | null;
}

function newBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, {
        profile: "anime",
        formlessMs: 50,
        initialSpirit: "joy",
        ...options,
    });
    return { body, rt };
}

function step(body: BodyRuntime, rt: CoordRuntime, ms: number, frame = 16): void {
    body.tick(frame);
    rt.tick(frame / 1000);
    if (ms > frame) {
        body.tick(ms - frame);
        rt.tick((ms - frame) / 1000);
    }
}

describe("BodyRuntime 头线物理幅度", () => {
    it("情绪主值 5000/5600/7000/7500/8500/10000 对应 0/.024/.30/.40/.60/.80", () => {
        const { body } = newBody();
        const cases: Array<[number, number]> = [
            [5000, 0], [5600, 0.024], [7000, 0.30],
            [7500, 0.40], [8500, 0.60], [10000, 0.80],
        ];
        for (const [value, factor] of cases) {
            body.setEmotions(joyValues(value));
            body.tick(16);
            const budget = headBudget(body);
            expect(budget, `budget@${value}`).not.toBeNull();
            expect(budget!.factor, `factor@${value}`).toBeCloseTo(factor, 6);
            expect(budget!.min.x).toBeCloseTo(-factor, 6);
            expect(budget!.max.x).toBeCloseTo(factor, 6);
            expect(budget!.degrees.x).toBeCloseTo(30 * factor, 6);
            expect(budget!.degrees.y).toBeCloseTo(20 * factor, 6);
        }
    });

    it("无 behavior 时预算为 null", () => {
        const { body, rt } = newBody();
        body.tick(16);
        rt.tick(16 / 1000);
        expect(headBudget(body)).toBeNull();
        expect(rt.debugDynamics()?.headBand ?? null).toBeNull();
    });

    it("动态形关闭与显式姿态走 ±p 带，显式动作形放开 p 头线预算", () => {
        const { body, rt } = newBody({ dynamicForms: false });
        body.setEmotions(joyValues(7000));
        body.setEmotionSpirit("joy");
        step(body, rt, 100);
        expect(headBudget(body)?.factor).toBeCloseTo(0.30, 6);
        expect(rt.debugDynamics()?.headBand?.x).toMatchObject({ min: -0.3, max: 0.3 });

        expect(body.setLowerSpirit("joy_pose_N_NW")).toBe(true);
        step(body, rt, 32);
        expect(headBudget(body)?.factor).toBeCloseTo(0.30, 6);
        expect(rt.debugDynamics()?.headBand?.x).toMatchObject({ min: -0.3, max: 0.3 });

        expect(body.clearLowerSpirit("posture")).toBe(true);
        expect(body.enterForm("wink", { priority: 0 })).toBe(true);
        step(body, rt, 32);
        expect(headBudget(body)).toBeNull();
        expect(rt.debugDynamics()?.headBand ?? null).toBeNull();
    });

    it("joy 7000 动态形 stay 连续采样均在 ±p 内且有实际头线运动", () => {
        const { body, rt } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionSpirit("joy");
        step(body, rt, 800);
        expect(body.snapshot().formPhase).toBe("stay");
        const budget = headBudget(body)!;
        expect(budget.factor).toBeCloseTo(0.30, 6);
        const xs: number[] = [];
        const ys: number[] = [];
        for (let i = 0; i < 240; i++) {
            body.tick(16);
            rt.tick(16 / 1000);
            const dbg = rt.debugDynamics()!;
            expect(dbg.values["HeadLine.x"]).toBeGreaterThanOrEqual(-0.30 - 1e-6);
            expect(dbg.values["HeadLine.x"]).toBeLessThanOrEqual(0.30 + 1e-6);
            expect(dbg.values["HeadLine.y"]).toBeGreaterThanOrEqual(-0.30 - 1e-6);
            expect(dbg.values["HeadLine.y"]).toBeLessThanOrEqual(0.30 + 1e-6);
            xs.push(dbg.values["HeadLine.x"]);
            ys.push(dbg.values["HeadLine.y"]);
        }
        expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(1e-5);
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(1e-5);
    });

    it("显式姿态也仍有头线运动（不钉在带边）", () => {
        const { body, rt } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionSpirit("joy");
        step(body, rt, 700);
        expect(body.setLowerSpirit("joy_pose_N_NW")).toBe(true);
        step(body, rt, 32);
        const xs: number[] = [];
        for (let i = 0; i < 120; i++) {
            body.tick(16);
            rt.tick(16 / 1000);
            const dbg = rt.debugDynamics()!;
            expect(dbg.values["HeadLine.x"]).toBeGreaterThanOrEqual(-0.30 - 1e-6);
            expect(dbg.values["HeadLine.x"]).toBeLessThanOrEqual(0.30 + 1e-6);
            xs.push(dbg.values["HeadLine.x"]);
        }
        expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(1e-4);
    });

    it("直写绕过 p 上限", () => {
        const { body, rt } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionSpirit("joy");
        step(body, rt, 800);
        const budget = headBudget(body)!;
        expect(0.9).toBeGreaterThan(budget.max.x);
        rt.setDirectNorms({ "HeadLine.x": 0.9 });
        rt.tick(16 / 1000);
        const dbg = rt.debugDynamics()!;
        expect(dbg.values["HeadLine.x"]).toBeCloseTo(0.9, 6);
        expect(dbg.values["HeadLine.x"]).toBeGreaterThan(dbg.headBand!.x!.max);
    });

    it("debugState 不再暴露已删除的调试预算字段", () => {
        const { body } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionSpirit("joy");
        body.tick(16);
        const dbg = body.debugState() as Record<string, unknown>;
        expect("debugHeadBudget" in dbg).toBe(false);
    });
});
