import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { ACTION_HEAD_CAP_FACTOR, actionHeadCapBudget, type HeadBudget } from "../../src/emotion-visual/body/forms/head-budget";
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
    it("动漫档：情绪主值 5000/5600/7000/7500/8500/10000 对应 0/.024/.30/.40/.60/.60", () => {
        const { body } = newBody();
        const cases: Array<[number, number]> = [
            [5000, 0], [5600, 0.024], [7000, 0.30],
            [7500, 0.40], [8500, 0.60], [10000, 0.60],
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

    it("情绪神自动头线按档位封顶：拟真 .50（±15°/±10°）、动漫 .60（±18°/±12°）、主播 .80（±24°/±16°）", () => {
        const expected = {
            realistic: { factor: 0.50, x: 15, y: 10 },
            anime: { factor: 0.60, x: 18, y: 12 },
            streamer: { factor: 0.80, x: 24, y: 16 },
        } as const;
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            const { body, rt } = newBody({ profile, dynamicForms: false });
            body.setEmotions(joyValues(10000));
            body.setEmotionSpirit("joy");
            body.tick(16);
            rt.tick(0.016);
            const budget = headBudget(body)!;
            expect(budget.factor, profile).toBeCloseTo(expected[profile].factor, 6);
            expect(budget.degrees.x, profile).toBeCloseTo(expected[profile].x, 6);
            expect(budget.degrees.y, profile).toBeCloseTo(expected[profile].y, 6);
            expect(rt.debugDynamics()?.motionHeadGain, profile).toBeCloseTo(expected[profile].factor, 6);
            expect(rt.debugDynamics()?.headBand?.x, profile).toMatchObject({
                min: -expected[profile].factor, max: expected[profile].factor,
            });
        }
    });

    it("换神过渡的分级 pTrigger 与实时 pNow 同样按档位封顶（拟真高情绪不越过 .50）", () => {
        const { body, rt } = newBody({ profile: "realistic", dynamicForms: false, initialSpirit: "neutral" });
        body.setEmotions(joyValues(10000));
        body.setSpirit("neutral", { priority: 2 });
        expect(body.requestEmotionSpirit("joy", { priority: 2 })).toBe(true);
        expect(body.debugState().transition).toMatchObject({ targetEmotionId: "joy", pTrigger: 0.50 });
        let maxTargetX = 0;
        let maxTargetY = 0;
        for (let i = 0; i < 160; i += 1) {
            body.tick(16);
            rt.tick(0.016);
            // desired 是动态层本帧要追的归一化目标（p=.5 即 ±.5），不含弹簧的瞬时过冲。
            const desired = rt.debugDynamics()?.desired ?? {};
            maxTargetX = Math.max(maxTargetX, Math.abs(desired["HeadLine.x"] ?? 0));
            maxTargetY = Math.max(maxTargetY, Math.abs(desired["HeadLine.y"] ?? 0));
        }
        expect(maxTargetX).toBeLessThanOrEqual(0.50 + 1e-5);
        expect(maxTargetY).toBeLessThanOrEqual(0.50 + 1e-5);
        expect(body.debugState().transition).toBeNull();
        expect(headBudget(body)?.factor).toBeCloseTo(0.50, 6);
        expect(rt.debugDynamics()?.motionHeadGain).toBeCloseTo(0.50, 6);
    });

    it("无 behavior 时预算为 null", () => {
        const { body, rt } = newBody();
        body.tick(16);
        rt.tick(16 / 1000);
        expect(headBudget(body)).toBeNull();
        expect(rt.debugDynamics()?.headBand ?? null).toBeNull();
    });

    it("动态形关闭与显式姿态走 ±p 带；显式动作形改走固定 7500 头线上限", () => {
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
        expect(headBudget(body)?.factor).toBeCloseTo(0.40, 6);
        expect(headBudget(body)?.degrees).toEqual({x: 12, y: 8});
        expect(rt.debugDynamics()?.motionHeadGain).toBeCloseTo(0.40, 6);
        expect(rt.debugDynamics()?.headBand ?? null).not.toBeNull();
    });

    it("动作头线上限常量 = 7500 对应值 0.40，动作播放期间头线不超过 ±0.40 且仍有运动", () => {
        expect(ACTION_HEAD_CAP_FACTOR).toBeCloseTo(0.40, 6);
        expect(actionHeadCapBudget().degrees).toEqual({x: 12, y: 8});
        const { body, rt } = newBody({ dynamicForms: false });
        body.setEmotions(joyValues(5000));
        body.setEmotionSpirit("joy");
        body.tick(16);
        rt.tick(0.016);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.debugState().headBudget).toMatchObject({factor: 0.40});
        const ys: number[] = [];
        for (let i = 0; i < 160; i += 1) {
            body.tick(16);
            rt.tick(0.016);
            const v = rt.debugDynamics()?.values ?? {};
            ys.push(v["HeadLine.y"] ?? 0);
            expect(Math.abs(v["HeadLine.x"] ?? 0)).toBeLessThanOrEqual(0.40 + 1e-5);
            expect(Math.abs(v["HeadLine.y"] ?? 0)).toBeLessThanOrEqual(0.40 + 1e-5);
        }
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.15);
    });

    it("高情绪（joy 10000，动漫档自动 p=.60）时动作头线也会在入场后收进 0.40；动作结束恢复自动预算", () => {
        const { body, rt } = newBody({ dynamicForms: false });
        body.setEmotions(joyValues(10000));
        body.setEmotionSpirit("joy");
        step(body, rt, 120);
        expect(headBudget(body)?.factor).toBeCloseTo(0.60, 6);
        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        const during: number[] = [];
        for (let i = 0; i < 160; i += 1) {
            body.tick(16);
            rt.tick(0.016);
            if (!body.snapshot().libraryForm) break;
            const v = rt.debugDynamics()?.values ?? {};
            during.push(Math.max(Math.abs(v["HeadLine.x"] ?? 0), Math.abs(v["HeadLine.y"] ?? 0)));
            expect(body.debugState().headBudget?.factor).toBeCloseTo(0.40, 6);
        }
        expect(during.length).toBeGreaterThan(60);
        // 从既有自动姿态平滑收束：跳过入场前几帧，动作播放后段必须回到 ±0.40。
        expect(Math.max(...during.slice(30))).toBeLessThanOrEqual(0.40 + 1e-5);
        body.tick(5000);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(headBudget(body)?.factor).toBeCloseTo(0.60, 6);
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
