import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime, bodyCatalog } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import {
    SPIRIT_TRANSITION_NEAR_EYE_MS,
    classifySpiritDistance,
    computeSpiritTransitionFrame,
    transitionBlinkScale,
    type TransitionSnapshot,
} from "../../src/emotion-visual/body/forms/spirit-transition";

function fakeHost(): RuntimeHost {
    return { hasParam: () => true, writeParam: () => undefined };
}

const start: TransitionSnapshot = {
    head: { x: 0, y: 0 },
    eye: { x: 0, y: 0 },
    capture: { x: 0, y: 0 },
    eyelids: { left: 0, right: 0 },
};

function frame(overrides: Partial<Parameters<typeof computeSpiritTransitionFrame>[0]> = {}) {
    return computeSpiritTransitionFrame({
        elapsedMs: 0,
        totalMs: 1200,
        pNow: 0.5,
        start,
        headStatic: { x: 1, y: 0 },
        eyeStatic: { x: 1, y: 0 },
        headNear: true,
        eyeNear: true,
        profile: "anime",
        ...overrides,
    });
}

describe("换神过渡计算", () => {
    it("近距视线按普通移动节奏提前到位，不强制眨眼", () => {
        const mid = frame({ elapsedMs: SPIRIT_TRANSITION_NEAR_EYE_MS / 2, eyeNear: true });
        expect(mid.eye.x).toBeCloseTo(0.5, 5);
        expect(mid.blinkClosed).toBe(false);
        expect(mid.eyelids.left).toBe(0);

        const done = frame({ elapsedMs: SPIRIT_TRANSITION_NEAR_EYE_MS, eyeNear: true });
        expect(done.eye.x).toBeCloseTo(1, 5);
        expect(done.blinkClosed).toBe(false);
    });

    it("远距先闭眼，在闭合点切换视线，再按档案速度睁开", () => {
        const blinkMs = 140 * transitionBlinkScale("anime");
        const closed = frame({ elapsedMs: blinkMs / 2, eyeNear: false });
        expect(closed.eyelids.left).toBeCloseTo(-1, 5);
        expect(closed.blinkClosed).toBe(true);
        expect(closed.eye.x).toBeCloseTo(1, 5);

        const open = frame({ elapsedMs: blinkMs + 20, eyeNear: false });
        expect(open.eyelids.left).toBeCloseTo(0, 5);
        expect(open.blinkClosed).toBe(false);
        expect(open.eye.x).toBeCloseTo(1, 5);
    });

    it("近远阈值边界属于远距", () => {
        expect(classifySpiritDistance({ x: 0, y: 0 }, { x: 0.4, y: 0 })).toEqual({
            near: false,
            distance: 0.5,
        });
        expect(classifySpiritDistance({ x: 0, y: 0 }, { x: 0.39, y: 0 }).near).toBe(true);
    });

    it("头部目标始终按实时 p(t) 收缩，不锁定在 pTrigger", () => {
        const low = frame({ elapsedMs: 600, pNow: 0.2, headNear: false });
        const high = frame({ elapsedMs: 600, pNow: 0.6, headNear: false });
        expect(Math.abs(low.head.x)).toBeLessThanOrEqual(0.2 + 1e-9);
        expect(Math.abs(high.head.x)).toBeLessThanOrEqual(0.6 + 1e-9);
        expect(Math.abs(high.head.x)).toBeGreaterThan(Math.abs(low.head.x));
    });

    it("远距强制眨眼按档案速度分层：动漫档比拟真档更慢", () => {
        expect(transitionBlinkScale("realistic")).toBe(1);
        expect(transitionBlinkScale("streamer")).toBeGreaterThan(1);
        expect(transitionBlinkScale("anime")).toBeGreaterThan(transitionBlinkScale("streamer"));

        const realistic = frame({ elapsedMs: 160, eyeNear: false, profile: "realistic" });
        const anime = frame({ elapsedMs: 160, eyeNear: false, profile: "anime" });
        expect(realistic.eyelids.left).toBeCloseTo(0, 5);
        expect(anime.eyelids.left).toBeLessThan(-0.1);
    });

    it("形库无形模板的三段时长可覆盖旧硬编码", () => {
        const params = {
            totalMs: 1200,
            pNow: 1,
            start,
            headStatic: { x: 0, y: 1 },
            eyeStatic: { x: 0, y: 0 },
            headNear: false,
            eyeNear: true,
            profile: "streamer" as const,
            phaseEnterMs: 300,
            phaseStayMs: 600,
            phaseExitMs: 300,
        };
        expect(frame({ ...params, elapsedMs: 299 }).phase).toBe("enter");
        expect(frame({ ...params, elapsedMs: 300 }).phase).toBe("formless");
        expect(frame({ ...params, elapsedMs: 900 }).phase).toBe("exit");
    });

    it("三档捕线有效区间平均偏移符合档位平均值，且头部全幅时驱动身线肩线", () => {
        // 自动运行最高 p=0.8，因此满幅头线目标为归一化 0.8，捕线平均也按 0.8 缩放。
        const expected: Record<"realistic" | "anime" | "streamer", { x: number; y: number }> = {
            realistic: { x: (2 / 40) * 0.8, y: (4 / 20) * 0.8 },
            anime: { x: (3 / 40) * 0.8, y: (6 / 20) * 0.8 },
            streamer: { x: (4 / 40) * 0.8, y: (8 / 20) * 0.8 },
        };
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            const xs: number[] = [];
            const ys: number[] = [];
            for (let i = 1; i <= 99; i += 1) {
                const f = frame({
                    elapsedMs: (1200 * i) / 100,
                    pNow: 1,
                    headStatic: { x: 1, y: 1 },
                    headNear: false,
                    profile,
                });
                xs.push(Math.abs(f.capture.x));
                ys.push(Math.abs(f.capture.y));
            }
            const mean = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;
            expect(mean(xs)).toBeCloseTo(expected[profile].x, 2);
            expect(mean(ys)).toBeCloseTo(expected[profile].y, 2);
        }
        const mid = frame({
            elapsedMs: 600,
            pNow: 1,
            headStatic: { x: 1, y: 1 },
            headNear: false,
            profile: "anime",
        });
        expect(mid.coupled["BodyLine.x"]).toBeCloseTo(0.35 * 0.8, 6);
        expect(mid.coupled["BodyLine.y"]).toBeCloseTo(0.25 * 0.8, 6);
        expect(mid.coupled["ShoulderLine.y"]).toBeCloseTo(0.125 * 0.8, 6);
        expect(mid.coupled["HeadLine.x"]).toBeUndefined();
    });
});

describe("换神运行时", () => {
    it("按 pTrigger×H_static 分级；p=30% 的姿态槽 1.2s 到位，表情槽完成后交棒且不跳头", () => {
        const values = createDebugEmotionValues();
        values.joy = 7000;
        values.pride = 7000;
        const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, {
            profile: "anime", formlessMs: 50, dynamicForms: true,
            // 固定抽到姿态类（0.75）中的 N_C（第一项）：HeadLine.y=+1、眼线居中。
            rng: (() => { const seq = [0.75, 0]; let i = 0; return () => seq[i++] ?? 0; })(),
        });
        body.setEmotions(values);
        body.setSpirit("neutral", { priority: 2 });
        expect(body.debugState().headBudget?.factor).toBeCloseTo(0.3, 6);

        // 固定的自豪 N_C 姿态是 HeadLine.y=+1、眼线居中。若没有按 pTrigger 缩放，3/0.8=1.25 会被判为远距。
        expect(body.requestEmotionSpirit("pride", { priority: 2 })).toBe(true);
        const panel = body.debugState();
        expect(panel.transition).toMatchObject({ targetEmotionId: "pride", headNear: true, pTrigger: 0.3 });
        expect(body.snapshot()).toMatchObject({ spirit: "formless", switchTo: "pride" });

        body.tick(300);
        rt.tick(0.3);
        const midY = rt.debugDynamics()?.values["HeadLine.y"] ?? 0;
        body.tick(300);
        rt.tick(0.3);
        const laterY = rt.debugDynamics()?.values["HeadLine.y"] ?? 0;
        expect(Math.abs(laterY)).toBeLessThanOrEqual(0.3 + 1e-6);
        expect(laterY).toBeGreaterThan(midY);

        body.tick(610);
        rt.tick(0.61);
        // 表情槽在眼线落点后才起步，独立完成后再结束整段换神。
        expect(body.debugState().transition).not.toBeNull();
        // 完结前后逐帧检查头线连续：交棒给默认动态形时不应出现瞬跳。
        let beforeFinishY = rt.debugDynamics()?.values["HeadLine.y"] ?? 0;
        for (let i = 0; i < 40 && body.debugState().transition; i += 1) {
            beforeFinishY = rt.debugDynamics()?.values["HeadLine.y"] ?? 0;
            body.tick(16);
            rt.tick(0.016);
        }
        expect(body.debugState().transition).toBeNull();
        expect(body.snapshot()).toMatchObject({
            spirit: "pride",
            style: "confident",
            lowerSpirits: ["pride_pose_N_C", "pride_expr_confident"],
        });
        // 结束时默认动态形从当前位置 capture 起步，不重放静息 enter。
        expect(Math.abs((rt.debugDynamics()?.values["HeadLine.y"] ?? 0) - beforeFinishY)).toBeLessThan(0.05);
        expect(bodyCatalog.emotionSpirits?.find((e) => e.id === "pride")?.defaultPosture).toBe("pride_pose_N_C");
    });

    it("近距换神保留常驻眨眼驱动，远距才锁定眼睑由控制器强制眨眼", () => {
        const values = createDebugEmotionValues();
        values.joy = 7000;
        values.pride = 7000;
        const mk = (rolls: number[]) => {
            const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
            const body = new BodyRuntime(rt, {
                profile: "anime", formlessMs: 50, dynamicForms: true,
                rng: (() => { let i = 0; return () => rolls[i++] ?? 0; })(),
            });
            body.setEmotions(values);
            body.setSpirit("neutral", { priority: 2 });
            return { rt, body };
        };

        // 自然→喜悦：头/眼相对位置都接近，眼线走近距。
        // 固定抽到 joy_pose_NE_NE（姿态类第 2 项：头=眼=右上，相对眼线=0）。
        const near = mk([0.80, 0.20]);
        expect(near.body.requestEmotionSpirit("joy", { priority: 2 })).toBe(true);
        near.rt.tick(0.016);
        const nearDyn = near.rt.debugDynamics()!;
        expect(near.body.debugState().transition?.eyeNear).toBe(true);
        expect(nearDyn.authority["LeftEyeLine.y"]).toBe(1);
        expect(nearDyn.authority["RightEyeLine.y"]).toBe(1);
        expect(nearDyn.drivers.blink).toBeDefined();
        expect(nearDyn.authority["HeadLine.x"]).toBe(0);
        expect(nearDyn.authority["EyeLine.x"]).toBe(0);

        // 自然→爱意：眼线目标从中心拉到 +1，属于远距，必须锁眼睑强制眨眼。
        const far = mk([0, 0]);
        expect(far.body.requestEmotionSpirit("love", { priority: 2 })).toBe(true);
        far.rt.tick(0.016);
        const farDyn = far.rt.debugDynamics()!;
        expect(far.body.debugState().transition?.eyeNear).toBe(false);
        expect(farDyn.authority["LeftEyeLine.y"]).toBe(0);
        expect(farDyn.authority["RightEyeLine.y"]).toBe(0);
        expect(farDyn.drivers.blink).toBeDefined();
        // 强制眨眼直接覆盖输出，不因动态层 140ms 级弹簧/限速而只闭一半。
        far.body.tick(112);
        far.rt.tick(0.112);
        expect(far.rt.debugDynamics()!.values["LeftEyeLine.y"]).toBeLessThan(-0.95);
        expect(far.rt.debugDynamics()!.values["RightEyeLine.y"]).toBeLessThan(-0.95);

        far.body.tick(1200);
        far.rt.tick(1.2);
        expect(far.body.debugState().transition).not.toBeNull();
        far.body.tick(250);
        far.rt.tick(0.25);
        expect(far.body.debugState().transition).toBeNull();
        expect(far.rt.debugDynamics()!.authority["LeftEyeLine.y"]).toBe(1);
        expect(far.rt.debugDynamics()!.authority["RightEyeLine.y"]).toBe(1);
    });

});
