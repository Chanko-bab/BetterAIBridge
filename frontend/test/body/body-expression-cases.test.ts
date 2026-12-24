import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime, bodyCatalog, solveIntensity, validateBodyCatalog } from "../../src/emotion-visual/body";
import type { BodyCatalog } from "../../src/emotion-visual/body";

function fakeHost(): RuntimeHost {
    return {
        hasParam: () => true,
        writeParam: () => undefined,
    };
}

function normAt(rt: CoordRuntime, key: string): number {
    const dot = key.indexOf(".");
    const lineId = key.slice(0, dot);
    const dofKey = key.slice(dot + 1);
    const line = cs.lines.find((item) => item.id === lineId);
    const dof = line?.dofs.find((item) => item.key === dofKey);
    if (!dof) throw new Error(`unknown dof: ${key}`);
    const [lo, hi] = dof.range;
    const state = rt.state()[lineId as keyof ReturnType<CoordRuntime["state"]>] as Record<string, number> | undefined;
    return ((state?.[dofKey] ?? 0) - (lo + hi) / 2) / ((hi - lo) / 2);
}

const overlapCatalog: BodyCatalog = {
    version: 1,
    spirits: [
        {
            id: "posture", label: "姿态神", extremeCase: "p_ext",
            face: {
                "BrowLine.L": 0.9,
                "LeftEyeLine.y": -0.8,
                "MouthLine.open": 0.4,
                "EyeLine.x": 0.5,
            },
            cases: [
                {
                    id: "p_ext", label: "仰头", dimension: "posture",
                    head: { x: 0, y: 1 }, gaze: { x: 0.5, y: 1 },
                    targets: { "ShoulderLine.y": 0.3 },
                },
                {
                    id: "p_low", label: "低头", dimension: "posture",
                    head: { x: 0, y: -1 }, gaze: { x: 0, y: 0 },
                },
            ],
        },
        {
            id: "expr", label: "表情神", expressionLabel: "笑意", extremeCase: "e_ext",
            face: {
                "BrowLine.L": -0.5,
                "LeftEyeLine.y": -0.3,
                "MouthLine.open": 0.2,
                "EyeLine.x": -0.7,
                "MouthCornerLine.corner": 0.4,
            },
            cases: [
                {
                    id: "e_ext", label: "深笑", dimension: "expression",
                    targets: {
                        "BrowLine.L": 0.1,
                        "MouthCornerLine.corner": 0.8,
                        "SmileEyeLine.L": 0.6,
                        "FaceRedLine.red": 0.2,
                    },
                },
                {
                    id: "e_small", label: "浅笑", dimension: "expression",
                    targets: { "MouthCornerLine.corner": 0.3 },
                },
            ],
        },
    ],
    forms: [],
    faces: [{ id: "red", label: "红脸", targets: { "FaceRedLine.red": 0.6 } }],
};

function setup(): { body: BodyRuntime; rt: CoordRuntime } {
    const rt = new CoordRuntime(fakeHost(), undefined, undefined, {}, new DynamicsLayer());
    rt.setDynamicsEnabled(false);
    const body = new BodyRuntime(rt, { catalog: overlapCatalog });
    rt.tick(0);
    return { body, rt };
}

function step(body: BodyRuntime, rt: CoordRuntime, ms: number): void {
    body.tick(ms);
    rt.tick(0);
}

describe("expression 下位神与姿态神重叠", () => {
    it("目录允许 expression 情况，但只允许四类表情线", () => {
        expect(validateBodyCatalog(overlapCatalog)).toEqual([]);
        const bad = structuredClone(overlapCatalog) as BodyCatalog;
        (bad.spirits[1].cases![0].targets as Record<string, number>)["HeadLine.x"] = 0.1;
        expect(validateBodyCatalog(bad).join("\n")).toContain("不属于 expression");
    });

    it("姿态神 + 表情神同时生效：表情四线覆盖显式值，非四线面部只来自当前基座风格", () => {
        const { body, rt } = setup();
        expect(body.setSpirits([{ spiritId: "posture" }, { spiritId: "expr" }])).toBe(true);
        step(body, rt, 300);
        expect(body.snapshot().activeSpirits).toEqual([
            { spiritId: "posture", caseId: "p_ext", dimension: "posture" },
            { spiritId: "expr", caseId: "e_ext", dimension: "expression" },
        ]);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 5);
        expect(normAt(rt, "EyeLine.x")).toBeCloseTo(0.5, 5);
        expect(normAt(rt, "BrowLine.L")).toBeCloseTo(0.1, 5);
        expect(normAt(rt, "MouthCornerLine.corner")).toBeCloseTo(0.8, 5);
        expect(normAt(rt, "SmileEyeLine.L")).toBeCloseTo(0.6, 5);
        expect(normAt(rt, "FaceRedLine.red")).toBeCloseTo(0.2, 5);
        const s = solveIntensity(0, 0, "anime");
        expect(normAt(rt, "LeftEyeLine.y")).toBeCloseTo(-0.8 * s, 5);
        expect(normAt(rt, "MouthLine.open")).toBeCloseTo(0.4 * s, 5);
        expect(normAt(rt, "ShoulderLine.y")).toBeCloseTo(0.3, 5);
    });

    it("单独选中表情神保留其 EyeLine 等旧脸部基线，并叠加 expression 情况", () => {
        const { body, rt } = setup();
        expect(body.setSpirits([{ spiritId: "expr" }])).toBe(true);
        step(body, rt, 300);
        const s = solveIntensity(0, 0, "anime");
        expect(body.snapshot().activeSpirits).toEqual([{ spiritId: "expr", caseId: "e_ext", dimension: "expression" }]);
        expect(normAt(rt, "EyeLine.x")).toBeCloseTo(-0.7 * s, 5);
        expect(normAt(rt, "BrowLine.L")).toBeCloseTo(0.1, 5);
        expect(normAt(rt, "LeftEyeLine.y")).toBeCloseTo(-0.3 * s, 5);
    });

    it("取消表情神后恢复姿态神旧脸，四线受控值线性回落", () => {
        const { body, rt } = setup();
        body.setSpirits([{ spiritId: "posture" }, { spiritId: "expr" }]);
        step(body, rt, 300);
        expect(body.setSpirits([{ spiritId: "posture" }])).toBe(true);
        step(body, rt, 300);
        const s = solveIntensity(0, 0, "anime");
        expect(normAt(rt, "LeftEyeLine.y")).toBeCloseTo(-0.8 * s, 5);
        expect(normAt(rt, "MouthLine.open")).toBeCloseTo(0.4 * s, 5);
        expect(normAt(rt, "MouthCornerLine.corner")).toBeCloseTo(0, 5);
        expect(normAt(rt, "HeadLine.y")).toBeCloseTo(1, 5);
    });

    it("主目录每个神都有 expression 下位神，extremeCase 仍指向 posture", () => {
        expect(validateBodyCatalog(bodyCatalog)).toEqual([]);
        for (const spirit of bodyCatalog.spirits) {
            const cases = spirit.cases ?? [];
            const posture = cases.filter((c) => c.dimension === "posture");
            const expression = cases.filter((c) => c.dimension === "expression");
            expect(posture.length).toBeGreaterThan(0);
            expect(expression.length).toBeGreaterThanOrEqual(1);
            expect(expression.some((c) => c.id === `expr_${spirit.id}`)).toBe(true);
            expect(cases.find((c) => c.id === spirit.extremeCase)?.dimension).toBe("posture");
        }
    });
});
