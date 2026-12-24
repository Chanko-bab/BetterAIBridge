import {describe, expect, it} from "vitest";
import {AI_ADOPT_CONFIDENCE, mergeWiringRows, parseWiringResult} from "../../src/emotion-visual/tether/wiring/merge";
import type {WiringRow} from "../../src/emotion-visual/tether/wiring/merge";
import type {WiringManifest} from "../../src/emotion-visual/tether/wiring/manifest";
import type {ProbeRow} from "../../src/emotion-visual/tether/probe/index";

const manifest = {
    params: [{id: "ParamAngleX"}, {id: "ParamBodyAngleZ"}],
    dofs: [{index: 0}, {index: 1}, {index: 2}],
} as unknown as WiringManifest;

const row = (patch: Partial<ProbeRow> = {}): ProbeRow => ({
    key: "top.x",
    lineId: "top",
    dofKey: "x",
    cn: "提线·x",
    std: "ParamAngleX",
    actual: "ParamAngleX",
    status: "ok",
    target: "param",
    e: -30,
    f: 0,
    g: 30,
    range: [-30, 30],
    pol: 1,
    polSource: "design",
    vis: 0.2,
    note: "",
    ...patch,
});

describe("parseWiringResult", () => {
    it("从代码块里取 JSON，并保留合法行", () => {
        const text = '好的，结果如下：\n```json\n{"rows":[{"index":0,"param":"ParamAngleX","negate":true,"confidence":0.9}]}\n```';
        const {rows, rejected} = parseWiringResult(text, manifest);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({index: 0, param: "ParamAngleX", negate: true, confidence: 0.9});
        expect(rejected).toHaveLength(0);
    });

    it("清单外的行、模型里没有的参数都被拒绝", () => {
        const text = JSON.stringify({
            rows: [
                {index: 9, param: "ParamAngleX", confidence: 1},
                {index: 0, param: "ParamNope", confidence: 1},
                {index: 1, param: "ParamBodyAngleZ", confidence: 2},
            ],
        });
        const {rows, rejected} = parseWiringResult(text, manifest);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({index: 1, param: "ParamBodyAngleZ", confidence: 1});
        expect(rejected.map((r) => r.index)).toEqual([9, 0]);
    });

    it("非 JSON 文本返回空结果", () => {
        expect(parseWiringResult("完全不是 JSON", manifest)).toEqual({rows: [], rejected: []});
    });
});

describe("mergeWiringRows", () => {
    const ai = (patch: Partial<WiringRow>): WiringRow => ({
        index: 0,
        param: "ParamAngleX",
        negate: false,
        confidence: 0.9,
        evidence: "看图",
        doubt: "",
        ...patch,
    });

    it("高置信建议被采纳：改参数/符号/来源，量程不动", () => {
        const merged = mergeWiringRows([row()], [ai({negate: true})]);
        expect(merged[0]).toMatchObject({actual: "ParamAngleX", pol: -1, polSource: "ai", e: -30, g: 30});
        expect(merged[0].note).toContain("AI 90%");
    });

    it("低置信建议只留备注", () => {
        const merged = mergeWiringRows([row()], [ai({confidence: AI_ADOPT_CONFIDENCE - 0.1})]);
        expect(merged[0].polSource).toBe("design");
        expect(merged[0].note).toContain("置信不足");
    });

    it("与实测相反时保留实测", () => {
        const seed = row({pol: 1, polSource: "measured"});
        const merged = mergeWiringRows([seed], [ai({negate: true})]);
        expect(merged[0].polSource).toBe("measured");
        expect(merged[0].pol).toBe(1);
        expect(merged[0].note).toContain("保留实测");
    });

    it("舞台行不接线，只记录疑虑", () => {
        const seed = row({status: "stage", target: "stage"});
        const merged = mergeWiringRows([seed], [ai({doubt: "把握不大"})]);
        expect(merged[0].polSource).toBe("design");
        expect(merged[0].note).toBe("把握不大");
    });

    it("没有 AI 行的行原样返回", () => {
        const seed = row();
        expect(mergeWiringRows([seed], [])).toEqual([seed]);
    });
});
