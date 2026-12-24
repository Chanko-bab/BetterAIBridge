import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime, bodyCatalog } from "../../src/emotion-visual/body";
import { caseTargetsForScale, resolveCase } from "../../src/emotion-visual/body/forms/case-plan";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import type { SpiritSpec } from "../../src/emotion-visual/body";

function fakeHost(): { host: RuntimeHost; values: Map<string, number> } {
    const values = new Map<string, number>();
    return {
        values,
        host: { hasParam: () => true, writeParam: (id, value) => { values.set(id, value); } },
    };
}

function normOf(key: string, geom: number): number {
    const dot = key.indexOf(".");
    const lineId = key.slice(0, dot);
    const dofKey = key.slice(dot + 1);
    const line = cs.lines.find((item) => item.id === lineId);
    const dof = line?.dofs.find((item) => item.key === dofKey);
    if (!dof) throw new Error(`unknown dof: ${key}`);
    const [lo, hi] = dof.range;
    return (geom - (lo + hi) / 2) / ((hi - lo) / 2);
}

function normAt(rt: CoordRuntime, key: string): number {
    const dot = key.indexOf(".");
    const lineId = key.slice(0, dot);
    const dofKey = key.slice(dot + 1);
    const lineState = rt.state()[lineId as keyof ReturnType<CoordRuntime["state"]>] as Record<string, number> | undefined;
    return normOf(key, lineState?.[dofKey] ?? 0);
}

function makeBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    rt.setDynamicsEnabled(false);
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, ...options });
    rt.tick(0);
    return { body, rt };
}

function makeDynamicsBody(options: ConstructorParameters<typeof BodyRuntime>[1] = {}) {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, ...options });
    rt.tick(0);
    return { body, rt };
}

function step(body: BodyRuntime, rt: CoordRuntime, ms: number): void {
    body.tick(ms);
    rt.tick(0);
}

describe("姿态语义缩放与静态提线核对", () => {
    it("语义 case 缩放时用 G-H 重算眼线，头部乘 p 不会带偏世界视线", () => {
        const spirit: SpiritSpec = {
            id: "g", label: "g",
            cases: [{
                id: "pose_N_NW", label: "头正·眼左上", dimension: "posture",
                head: { x: 0, y: 1 }, gaze: { x: -1, y: 1 },
            }],
        };
        const resolved = resolveCase(spirit, "pose_N_NW")!;
        expect(resolved.semantic).toBeDefined();
        const scaled = caseTargetsForScale(resolved, (_c, key) =>
            key === "HeadLine.x" || key === "HeadLine.y" ? 0.3 : 0.8);
        expect(scaled["HeadLine.y"]).toBeCloseTo(0.3, 6);
        expect(scaled["EyeLine.x"]).toBeCloseTo(-0.8, 6);
        expect(scaled["EyeLine.y"]).toBeCloseTo(0.5, 6);
        // 世界视线 = H' + E'，必须等于 G×幅度，而不是被头部的 0.3 带跑。
        expect(scaled["HeadLine.x"] + scaled["EyeLine.x"]).toBeCloseTo(-0.8, 6);
        expect(scaled["HeadLine.y"] + scaled["EyeLine.y"]).toBeCloseTo(0.8, 6);
    });

    it("完整范围下：静态选中姿态后暂停动态形/自动选神，头线不再被 5000 值的 p=0 压成 0", () => {
        const values = createDebugEmotionValues();
        for (const key of Object.keys(values) as Array<keyof typeof values>) values[key] = 5000;
        const { body, rt } = makeBody({
            initialSpirit: "calm",
            emotions: values,
            autoSpirit: true,
            dynamicForms: true,
        });
        step(body, rt, 100);
        expect(body.snapshot().autoSpirit).toBe(true);
        expect(body.snapshot().form).not.toBeNull();

        expect(body.setLowerSpirit("disgust_pose_NW_C", { priority: 0, staticPose: true })).toBe(true);
        step(body, rt, 300);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(body.snapshot().autoSpirit).toBe(false);
        expect(body.snapshot().form).toBeNull();
        expect(body.debugState().headBudget).toBeNull();
        // H=(-1,1), G=(0,0) → H 满幅 (-1,1)，E=G-H=(1,-1)。
        expect(normAt(rt, "HeadLine.x")).toBeCloseTo(-1, 4);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 4);
        expect(normAt(rt, "EyeLine.x")).toBeCloseTo(1, 4);
        expect(normAt(rt, "EyeLine.y")).toBeCloseTo(-1, 4);
        // 参数面板显示的世界视线 = H+E = G。
        expect(normAt(rt, "HeadLine.x") + normAt(rt, "EyeLine.x")).toBeCloseTo(0, 4);
        expect(normAt(rt, "HeadLine.y") + normAt(rt, "EyeLine.y")).toBeCloseTo(0, 4);

        const expression = body.catalog.lowerSpirits!.find((l) =>
            l.emotionId === "disgust" && l.technicalDimension === "expression")!;
        expect(body.setLowerSpirit(expression.id, { priority: 0, staticPose: true })).toBe(true);
        step(body, rt, 300);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().lowerSpirits).toContain("disgust_pose_NW_C");
        expect(normAt(rt, "HeadLine.x")).toBeCloseTo(-1, 4);

        expect(body.releaseInspectHold()).toBe(true);
        step(body, rt, 100);
        expect(body.snapshot().inspectHold).toBeFalsy();
        expect(body.snapshot().form).not.toBeNull();
    });

    it("自动运行仍是头线乘 p、视线 G 只乘行为幅度，眼线不跟着头部缩水", () => {
        const values = createDebugEmotionValues();
        for (const key of Object.keys(values) as Array<keyof typeof values>) values[key] = 5000;
        values.joy = 7000;
        const { body, rt } = makeBody({ emotions: values, dynamicForms: false });
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.setLowerSpirit("joy_pose_N_NW", { priority: 0 })).toBe(true);
        step(body, rt, 300);
        expect(body.snapshot().inspectHold).toBeFalsy();
        expect(body.debugState().headBudget?.factor).toBeCloseTo(0.3, 6);
        const headY = normAt(rt, "HeadLine.y");
        const eyeX = normAt(rt, "EyeLine.x");
        const eyeY = normAt(rt, "EyeLine.y");
        expect(headY).toBeCloseTo(0.3, 4);
        expect(eyeX).toBeLessThan(-0.5);
        // H=(0,1), G=(-1,1)：世界 G.y = H'.y + E.y 应等于 G.x 的幅度（-eyeX）。
        expect(headY + eyeY).toBeCloseTo(-eyeX, 4);
        expect(bodyCatalog.lowerSpirits?.length).toBe(61);
    });

    it("动态层开启时静态核对仍精确显示 H/G，不叠加动态残差", () => {
        const values = createDebugEmotionValues();
        for (const key of Object.keys(values) as Array<keyof typeof values>) values[key] = 5000;
        const { body, rt } = makeDynamicsBody({ initialSpirit: "calm", emotions: values, autoSpirit: false });
        body.tick(16);
        rt.tick(0.016);
        expect(body.setLowerSpirit("disgust_pose_NW_C", { priority: 0, staticPose: true })).toBe(true);
        for (let i = 0; i < 25; i += 1) {
            body.tick(16);
            rt.tick(0.016);
        }
        expect(body.snapshot().inspectHold).toBe(true);
        expect(normAt(rt, "HeadLine.x")).toBeCloseTo(-1, 4);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 4);
        expect(normAt(rt, "EyeLine.x")).toBeCloseTo(1, 4);
        expect(normAt(rt, "EyeLine.y")).toBeCloseTo(-1, 4);
        expect(normAt(rt, "HeadLine.x") + normAt(rt, "EyeLine.x")).toBeCloseTo(0, 4);
        expect(normAt(rt, "HeadLine.y") + normAt(rt, "EyeLine.y")).toBeCloseTo(0, 4);
    });

    it("只看姿态时头线不乘情绪 p；5000 值也被单层独显保留", () => {
        const values = createDebugEmotionValues();
        const { body, rt } = makeBody({ initialSpirit: "joy", emotions: values, autoSpirit: false, dynamicForms: false });
        body.setEmotions(values);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.setLowerSpirit("joy_pose_N_NW", { priority: 0 })).toBe(true);
        expect(body.setSoloLayer("posture")).toBe(true);
        step(body, rt, 300);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 4);
    });

    it("暂停期间切到静态姿态，恢复播放后必须立即提交目标而不是卡在旧姿势", () => {
        const values = createDebugEmotionValues();
        const { body, rt } = makeDynamicsBody({ initialSpirit: "calm", emotions: values, autoSpirit: false });
        body.setPaused(true);
        expect(body.setLowerSpirit("disgust_pose_NW_C", { priority: 0, staticPose: true })).toBe(true);
        body.setPaused(false);
        for (let i = 0; i < 30; i += 1) {
            body.tick(16);
            rt.tick(0.016);
        }
        expect(normAt(rt, "HeadLine.x")).toBeCloseTo(-1, 4);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 4);
    });
});
