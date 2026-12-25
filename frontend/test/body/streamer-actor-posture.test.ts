import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function target(rt: CoordRuntime, line: string, dof: string): number {
    const state = rt.targetState()[line as keyof ReturnType<CoordRuntime["targetState"]>] as Record<string, number> | undefined;
    return state?.[dof] ?? 0;
}

function makeBody(profile: "streamer" | "anime", dynamicForms: boolean) {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, { profile, formlessMs: 50, dynamicForms, rng: () => 0.5 });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    values.sadness = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    return { body, rt };
}

function settle(body: BodyRuntime, ms = 6000) {
    for (let i = 0; i < Math.ceil(ms / 50); i += 1) body.tick(50);
    return body.snapshot();
}

describe("主播演员固定姿态（不跟情绪神走）", () => {
    it("主播档 joy/sadness：activeCases 只保留 expression，无 posture；姿态通道目标一致；表情仍不同", () => {
        const { body, rt } = makeBody("streamer", false);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        const joy = settle(body);
        const joyPosture = {
            hy: target(rt, "HeadLine", "y"),
            hx: target(rt, "HeadLine", "x"),
            bx: target(rt, "BodyLine", "x"),
            by: target(rt, "BodyLine", "y"),
            cy: target(rt, "CaptureLine", "y"),
        };
        expect(joy.emotionSpirit).toBe("joy");
        expect(joy.activeSpirits?.map((s) => s.dimension)).toEqual(["expression"]);
        const joyExpr = joy.activeSpirits?.[0]?.caseId;

        expect(body.setEmotionSpirit("sadness", { priority: 0 })).toBe(true);
        const sad = settle(body);
        const sadPosture = {
            hy: target(rt, "HeadLine", "y"),
            hx: target(rt, "HeadLine", "x"),
            bx: target(rt, "BodyLine", "x"),
            by: target(rt, "BodyLine", "y"),
            cy: target(rt, "CaptureLine", "y"),
        };
        expect(sad.emotionSpirit).toBe("sadness");
        expect(sad.activeSpirits?.map((s) => s.dimension)).toEqual(["expression"]);
        expect(sad.activeSpirits?.[0]?.caseId).not.toBe(joyExpr);
        for (const key of Object.keys(joyPosture) as Array<keyof typeof joyPosture>) {
            expect(sadPosture[key], key).toBeCloseTo(joyPosture[key], 4);
        }
    });

    it("主播档动态逻辑固定 calm，不随 joy/sadness 换模式；切出主播档恢复该神 posture case", () => {
        const { body, rt } = makeBody("streamer", true);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        const joy = settle(body);
        const joyPosture = {
            hy: target(rt, "HeadLine", "y"),
            hx: target(rt, "HeadLine", "x"),
            bx: target(rt, "BodyLine", "x"),
            cy: target(rt, "CaptureLine", "y"),
        };
        expect(joy.dynamicMode).toMatchObject({ spiritId: "calm" });
        expect(joy.activeSpirits?.some((s) => s.dimension === "posture")).toBe(false);

        expect(body.setEmotionSpirit("sadness", { priority: 0 })).toBe(true);
        const sad = settle(body);
        expect(sad.dynamicMode).toMatchObject({ spiritId: "calm" });
        expect(sad.activeSpirits?.some((s) => s.dimension === "posture")).toBe(false);
        for (const key of Object.keys(joyPosture) as Array<keyof typeof joyPosture>) {
            const value = key === "hy" ? target(rt, "HeadLine", "y")
                : key === "hx" ? target(rt, "HeadLine", "x")
                    : key === "bx" ? target(rt, "BodyLine", "x")
                        : target(rt, "CaptureLine", "y");
            // 动态层仍会微动（固定 calm 逻辑，幅度受层预算约束）；不应出现 sadness posture case 的大幅姿态差。
            expect(Math.abs(value - joyPosture[key]), key).toBeLessThan(1.5);
        }

        // 切出主播档：恢复当前情绪神的 posture 下位 case。
        expect(body.setProfile("anime")).toBe(true);
        const anime = settle(body, 1500);
        expect(anime.activeSpirits?.some((s) => s.dimension === "posture")).toBe(true);
        expect(anime.dynamicMode).toMatchObject({ spiritId: "sadness" });
    });
});
