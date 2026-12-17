import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../src/tether/runtime";
import { DynamicsLayer } from "../src/tether/dynamics";
import { BodyRuntime } from "../src/live2d/body";
import type { HeadBudget } from "../src/live2d/body/head-budget";
import { createDebugEmotionValues } from "../src/live2d/body/debug-emotion";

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
        initialGod: "joy",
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

describe("BodyRuntime 头线预算", () => {
    it("情绪主值 5000/5600/7000/7500/8500/10000 对应 .12/.174/.30/.40/.60/.80，band 宽等于 p*R", () => {
        const { body } = newBody();
        const cases: Array<[number, number]> = [
            [5000, 0.12],
            [5600, 0.174],
            [7000, 0.30],
            [7500, 0.40],
            [8500, 0.60],
            [10000, 0.80],
        ];
        for (const [value, factor] of cases) {
            body.setEmotions(joyValues(value));
            body.tick(16);
            const budget = headBudget(body);
            expect(budget, `budget@${value}`).not.toBeNull();
            expect(budget!.factor, `factor@${value}`).toBeCloseTo(factor, 6);
            expect(budget!.band.x.max - budget!.band.x.min).toBeCloseTo(factor * budget!.span.x, 6);
            expect(budget!.band.y.max - budget!.band.y.min).toBeCloseTo(factor * budget!.span.y, 6);
        }
    });

    it("5500 自动选神已切到 joy，7000 只影响因子", () => {
        const { body, rt } = newBody({ initialGod: "calm" });
        body.setEmotions(joyValues(5600));
        body.setAutoGod(true);
        for (let i = 0; i < 80; i++) {
            body.tick(100);
            rt.tick(0.1);
            if (body.snapshot().emotionGod === "joy" && !body.snapshot().formless) break;
        }
        expect(body.snapshot().emotionGod).toBe("joy");
        expect(body.snapshot().form).toBe("bouncy_sway");
        expect(headBudget(body)?.factor).toBeCloseTo(0.174, 6);
    });

    it("joy 7000 动态形 stay 连续采样均在 band 内，且有实际头线运动", () => {
        const { body, rt } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionGod("joy");
        step(body, rt, 800);
        expect(body.snapshot().formPhase).toBe("stay");
        const budget = headBudget(body);
        expect(budget).not.toBeNull();
        const xs: number[] = [];
        const ys: number[] = [];
        for (let i = 0; i < 240; i++) {
            body.tick(16);
            rt.tick(16 / 1000);
            const dbg = rt.debugDynamics()!;
            const band = dbg.headBand!;
            expect(band.x, `frame ${i}`).toBeDefined();
            expect(dbg.values["HeadLine.x"]).toBeGreaterThanOrEqual(band.x!.min - 1e-6);
            expect(dbg.values["HeadLine.x"]).toBeLessThanOrEqual(band.x!.max + 1e-6);
            expect(dbg.values["HeadLine.y"]).toBeGreaterThanOrEqual(band.y!.min - 1e-6);
            expect(dbg.values["HeadLine.y"]).toBeLessThanOrEqual(band.y!.max + 1e-6);
            xs.push(dbg.values["HeadLine.x"]);
            ys.push(dbg.values["HeadLine.y"]);
        }
        expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(1e-5);
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(1e-5);
    });

    it("无 behavior 时预算为 null，旧输出兼容", () => {
        const { body, rt } = newBody();
        body.tick(16);
        rt.tick(16 / 1000);
        expect(headBudget(body)).toBeNull();
        expect(rt.debugDynamics()?.headBand ?? null).toBeNull();
    });

    it("显式 posture 豁免，清除后恢复预算带", () => {
        const { body, rt } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionGod("joy");
        step(body, rt, 700);
        expect(headBudget(body)).not.toBeNull();
        expect(body.setLowerGod("joy_pose_N_NW")).toBe(true);
        step(body, rt, 32);
        expect(headBudget(body)).toBeNull();
        expect(rt.debugDynamics()?.headBand ?? null).toBeNull();
        expect(body.clearLowerGod("posture")).toBe(true);
        step(body, rt, 32);
        expect(headBudget(body)).not.toBeNull();
        expect(rt.debugDynamics()?.headBand ?? null).not.toBeNull();
    });

    it("动作形与 formless 期间预算为 null，结束后恢复", () => {
        const { body, rt } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionGod("pride");
        step(body, rt, 900);
        expect(headBudget(body)).not.toBeNull();

        expect(body.enterForm("chin_raise")).toBe(true);
        body.tick(16);
        expect(headBudget(body)).toBeNull();

        // 等动作形走完回到 pride 动态形
        for (let i = 0; i < 12; i++) {
            body.tick(150);
            rt.tick(0.15);
        }
        expect(body.snapshot().form).toBe("firm_breath");
        expect(headBudget(body)).not.toBeNull();

        expect(body.requestEmotionGod("joy")).toBe(true);
        step(body, rt, 1000);
        expect(body.snapshot().formless).toBe(true);
        expect(headBudget(body)).toBeNull();
        expect(rt.debugDynamics()?.headBand ?? null).toBeNull();
        body.tick(100);
        rt.tick(0.1);
        expect(body.snapshot().emotionGod).toBe("joy");
        expect(headBudget(body)).not.toBeNull();
    });

    it("直写绕过预算带", () => {
        const { body, rt } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionGod("joy");
        step(body, rt, 800);
        const budget = headBudget(body)!;
        expect(0.9).toBeGreaterThan(budget.band.x.max);
        rt.setDirectNorms({ "HeadLine.x": 0.9 });
        rt.tick(16 / 1000);
        const dbg = rt.debugDynamics()!;
        expect(dbg.values["HeadLine.x"]).toBeCloseTo(0.9, 6);
        expect(dbg.values["HeadLine.x"]).toBeGreaterThan(dbg.headBand!.x!.max);
    });

    it("profile 基准按 .75/1.15/.95 比例改变 span 与带宽度", () => {
        const { body } = newBody();
        body.setEmotions(joyValues(7000));
        body.setEmotionGod("joy");
        const anime = headBudget(body)!;
        body.setProfile("realistic");
        const realistic = headBudget(body)!;
        body.setProfile("streamer");
        const streamer = headBudget(body)!;
        expect(realistic.span.x / anime.span.x).toBeCloseTo(0.75 / 1.15, 5);
        expect(streamer.span.x / anime.span.x).toBeCloseTo(0.95 / 1.15, 5);
        expect(realistic.band.x.max - realistic.band.x.min)
            .toBeCloseTo(realistic.factor * realistic.span.x, 6);
    });

    it("dynamicForms:false 时即使有 behavior 也没有预算", () => {
        const { body } = newBody({ dynamicForms: false });
        body.setEmotions(joyValues(7000));
        body.tick(16);
        expect(headBudget(body)).toBeNull();
    });
});
