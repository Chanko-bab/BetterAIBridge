import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime, solveIntensity, validateBodyCatalog } from "../../src/emotion-visual/body";
import type { BodyCatalog, BodyRuntimeOptions } from "../../src/emotion-visual/body";

function fakeHost(hasParam: (id: string) => boolean = () => true): { host: RuntimeHost; values: Map<string, number> } {
    const values = new Map<string, number>();
    return {
        values,
        host: { hasParam, writeParam: (id, value) => { values.set(id, value); } },
    };
}

function partOf(key: string): { lineId: string; dofKey: string } {
    const dot = key.indexOf(".");
    return { lineId: key.slice(0, dot), dofKey: key.slice(dot + 1) };
}

function rangeOf(key: string): readonly [number, number] {
    const { lineId, dofKey } = partOf(key);
    const line = cs.lines.find((item) => item.id === lineId);
    const dof = line?.dofs.find((item) => item.key === dofKey);
    if (!dof) throw new Error(`unknown dof: ${key}`);
    return dof.range;
}

function normOf(key: string, geom: number): number {
    const [lo, hi] = rangeOf(key);
    return (geom - (lo + hi) / 2) / ((hi - lo) / 2);
}

function normAt(rt: CoordRuntime, key: string): number {
    const { lineId, dofKey } = partOf(key);
    const lineState = rt.state()[lineId as keyof ReturnType<CoordRuntime["state"]>] as Record<string, number> | undefined;
    return normOf(key, lineState?.[dofKey] ?? 0);
}

const caseCatalog: BodyCatalog = {
    version: 1,
    spirits: [
        { id: "neutral", label: "自然", targets: {} },
        { id: "legacy", label: "旧神", targets: { "HeadLine.y": 0.4 } },
        {
            id: "proud", label: "高傲", aliases: ["骄傲"], extremeCase: "p_extreme",
            cases: [
                {
                    id: "p_extreme", label: "仰头", dimension: "posture",
                    head: { x: 0, y: 1 }, gaze: { x: 0.5, y: 1 },
                    targets: { "BodyLine.x": 0.2 }, transitionMs: 300,
                    residualLock: ["HeadLine.x"],
                },
                {
                    id: "p_low", label: "低垂", aliases: ["低头"], dimension: "posture",
                    head: { x: 0, y: -1 }, gaze: { x: 0, y: -1 },
                    targets: { "BodyLine.x": -0.1 }, transitionMs: 300,
                },
            ],
        },
        {
            id: "smile", label: "笑意", extremeCase: "e_ext",
            cases: [
                {
                    id: "e_ext", label: "浅笑", dimension: "expression",
                    targets: { "MouthCornerLine.corner": 0.4, "SmileEyeLine.L": 0.2 }, transitionMs: 150,
                },
                {
                    id: "e_big", label: "大笑", aliases: ["笑"], dimension: "expression",
                    targets: { "MouthCornerLine.corner": 0.8, "SmileEyeLine.R": 0.4, "FaceRedLine.red": 0.3 },
                    transitionMs: 500,
                },
            ],
        },
    ],
    forms: [
        {
            id: "wave", label: "挥手", mode: "offset",
            enter: { fromSpirit: "legacy", how: { type: "spring" } },
            exit: { toSpirit: "neutral", how: { type: "spring" } },
            durationMs: 1000,
            curves: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 1000, value: 0.2 }] },
        },
        {
            id: "nod", label: "点头", mode: "offset",
            enter: { fromSpirit: "proud", how: { type: "spring" } },
            exit: { toSpirit: "proud", how: { type: "spring" } },
            durationMs: 1000,
            curves: { "HeadLine.x": [{ atMs: 0, value: 0.2 }, { atMs: 1000, value: 0.2 }] },
        },
    ],
    faces: [
        { id: "f1", label: "脸", targets: { "FaceRedLine.red": 0.5 } },
    ],
};

function setup(
    catalog: BodyCatalog = caseCatalog,
    options: BodyRuntimeOptions = {},
    hasParam: (id: string) => boolean = () => true,
): { body: BodyRuntime; rt: CoordRuntime } {
    const { host } = fakeHost(hasParam);
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    rt.setDynamicsEnabled(false);
    const body = new BodyRuntime(rt, { catalog, ...options });
    rt.tick(0);
    return { body, rt };
}

function step(body: BodyRuntime, rt: CoordRuntime, ms: number): void {
    body.tick(ms);
    rt.tick(0);
}

describe("BodyRuntime case 模式", () => {
    it("校验目录并解析 posture 的 extremeCase，H/G 映射为 HeadLine/EyeLine 的线性过渡", () => {
        expect(validateBodyCatalog(caseCatalog)).toEqual([]);
        const { body, rt } = setup();
        expect(body.setSpirits([{ spiritId: "proud" }])).toBe(true);
        expect(body.snapshot().activeSpirits).toEqual([{ spiritId: "proud", caseId: "p_extreme", dimension: "posture" }]);
        expect(body.snapshot().spirit).toBe("proud");
        expect(rt.debugDynamics()?.authority["HeadLine.x"]).toBe(0);
        expect(body.debugState().exclusive).toContain("HeadLine.x");

        step(body, rt, 150);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(0.5, 5);
        expect(normAt(rt, "EyeLine.x")).toBeCloseTo(0.25, 5);
        expect(normAt(rt, "BodyLine.x")).toBeCloseTo(0.1, 5);

        step(body, rt, 150);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 5);
        expect(normAt(rt, "HeadLine.x")).toBeCloseTo(0, 5);
        expect(normAt(rt, "EyeLine.x")).toBeCloseTo(0.5, 5);
        expect(normAt(rt, "EyeLine.y")).toBeCloseTo(0, 5);
        expect(normAt(rt, "BodyLine.x")).toBeCloseTo(0.2, 5);
    });

    it("支持姿态+表情重叠，表情压制脸目标；同维冲突/超限/未知神整次拒绝且不改状态", () => {
        const { body, rt } = setup();
        body.setFace("f1");
        expect(body.setSpirits([{ spiritId: "proud" }, { spiritId: "smile", caseId: "笑" }])).toBe(true);
        expect(body.snapshot().activeSpirits).toHaveLength(2);
        expect(body.snapshot().spirit).toBe("proud");
        step(body, rt, 500);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 5);
        expect(normAt(rt, "MouthCornerLine.corner")).toBeCloseTo(0.8, 5);
        expect(normAt(rt, "SmileEyeLine.R")).toBeCloseTo(0.4, 5);
        expect(normAt(rt, "FaceRedLine.red")).toBeCloseTo(0.3, 5);

        const before = body.snapshot().activeSpirits;
        expect(body.setSpirits([{ spiritId: "proud" }, { spiritId: "proud", caseId: "p_low" }])).toBe(false);
        expect(body.setSpirits([{ spiritId: "proud" }, { spiritId: "smile" }, { spiritId: "legacy" }])).toBe(false);
        expect(body.setSpirits([{ spiritId: "nope" }])).toBe(false);
        expect(body.setSpirits([{ spiritId: "proud", caseId: "missing" }])).toBe(false);
        expect(body.snapshot().activeSpirits).toEqual(before);

        const onlyExpression = setup();
        expect(onlyExpression.body.setSpirits([{ spiritId: "smile" }])).toBe(true);
        expect(onlyExpression.body.snapshot().activeSpirits).toEqual([{ spiritId: "smile", caseId: "e_ext", dimension: "expression" }]);
        expect(onlyExpression.body.snapshot().spirit).toBe("smile");
    });

    it("setSpirit 对 case 神取 extremeCase；request 优先级门控；可进入本神形但不接受其他神形；空集清空回退", () => {
        const { body, rt } = setup();
        expect(body.setSpirit("骄傲", { priority: 0 })).toBe(true);
        expect(body.snapshot().activeSpirits).toEqual([{ spiritId: "proud", caseId: "p_extreme", dimension: "posture" }]);
        // 新语义：set* 直接写 basePriority（无门禁）；request* 才受基底门禁约束。
        // 当前基底 p0，低优先级 P1 的 requestSpirit 被拒且不改状态。
        expect(body.requestSpirit("smile", { priority: 1 })).toBe(false);
        expect(body.snapshot().activeSpirits?.[0].spiritId).toBe("proud");
        expect(body.enterForm("wave")).toBe(false);
        expect(body.enterForm("nod", { priority: 0 })).toBe(true);
        expect(body.snapshot().form).toBe("nod");
        expect(body.snapshot().activeSpirits?.[0].spiritId).toBe("proud");
        expect(body.setSpirits([], { priority: 0 })).toBe(true);
        expect(body.snapshot().activeSpirits).toBeUndefined();
        step(body, rt, 300);
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.debugState().caseState).toMatchObject({ tracks: {} });
    });

    it("下位神与形同时生效：形曲线叠加在下位神与神基线之上，形结束回到神默认下位神", () => {
        const { body, rt } = setup();
        body.setFace("f1");
        expect(body.setSpirit("proud")).toBe(true);
        expect(body.snapshot().activeSpirits?.[0].caseId).toBe("p_extreme");
        expect(body.enterForm("nod")).toBe(true);
        expect(body.snapshot().form).toBe("nod");
        step(body, rt, 100);
        const s = solveIntensity(0, 0, "anime");
        expect(normAt(rt, "HeadLine.x")).toBeCloseTo(0.2 * s, 5);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 5);
        expect(normAt(rt, "BodyLine.x")).toBeCloseTo(0.2, 5);
        step(body, rt, 900);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("proud");
        expect(body.snapshot().activeSpirits).toEqual([
            { spiritId: "proud", caseId: "p_extreme", dimension: "posture" },
        ]);
    });

    it("切换 case 从当前插值继续线性过渡，不重启也不过冲", () => {
        const { body, rt } = setup();
        body.setSpirits([{ spiritId: "proud" }]);
        step(body, rt, 150);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(0.5, 5);
        expect(body.setSpirits([{ spiritId: "proud", caseId: "p_low" }])).toBe(true);
        step(body, rt, 0);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(0.5, 5);
        step(body, rt, 150);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(-0.25, 5);
        step(body, rt, 150);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(-1, 5);
        expect(normAt(rt, "BodyLine.x")).toBeCloseTo(-0.1, 5);
    });

    it("取消 case 时受控 DOF 线性归零并交还动态；未列 DOF 不进入直接层", () => {
        const { body, rt } = setup();
        body.setSpirits([{ spiritId: "proud" }]);
        const tracks = (body.debugState().caseState as { tracks: Record<string, unknown> }).tracks;
        expect(Object.keys(tracks).sort()).toEqual(
            ["BodyLine.x", "EyeLine.x", "EyeLine.y", "HeadLine.x", "HeadLine.y"].sort(),
        );
        step(body, rt, 300);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 5);
        expect(rt.debugDynamics()?.authority["HeadLine.x"]).toBe(0);

        expect(body.cancelSpirits()).toBe(true);
        expect(body.snapshot().activeSpirits).toBeUndefined();
        expect((body.debugState().caseState as { tracks: Record<string, { releasing: boolean }> }).tracks["HeadLine.y"].releasing).toBe(true);
        step(body, rt, 150);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(0.5, 5);
        step(body, rt, 150);
        expect((body.debugState().caseState as { tracks: Record<string, unknown> }).tracks).toEqual({});
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(0, 5);
        expect(rt.debugDynamics()?.authority["HeadLine.x"]).toBe(1);
    });

    it("缺失 DOF 的 case 目标被跳过，其他受控 DOF 仍生效并出现在 missingDofs", () => {
        const { body, rt } = setup(caseCatalog, {}, (id) => id !== "ParamAngleY");
        expect(body.setSpirits([{ spiritId: "proud" }])).toBe(true);
        step(body, rt, 300);
        expect(body.snapshot().missingDofs).toContain("HeadLine.y");
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(0, 5);
        expect(normAt(rt, "EyeLine.x")).toBeCloseTo(0.5, 5);
        expect(normAt(rt, "BodyLine.x")).toBeCloseTo(0.2, 5);
    });

    it("legacy 神/形路径保持原行为，且 snapshot 不再带 activeSpirits", () => {
        const { body, rt } = setup();
        expect(body.setSpirit("legacy")).toBe(true);
        body.setFace("f1");
        expect(body.enterForm("wave")).toBe(true);
        expect(body.snapshot().form).toBe("wave");
        expect(body.snapshot().activeSpirits).toBeUndefined();
        const s = solveIntensity(0, 0, "anime");
        step(body, rt, 100);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo((0.4 + 0.2) * s, 5);
        expect(normAt(rt, "FaceRedLine.red")).toBeCloseTo(0.5 * s, 5);
        step(body, rt, 900);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("neutral");
    });
});
