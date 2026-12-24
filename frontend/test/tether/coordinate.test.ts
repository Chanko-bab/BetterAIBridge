import {describe, expect, it} from "vitest";
import {
    coordStateKey,
    cs,
    deserializeCoordState,
    resolve,
    serializeCoordState,
    validate,
} from "../../src/emotion-visual/tether/core/coordinateSystem";
import type {CoordState, DofCalib} from "../../src/emotion-visual/tether/core/coordinateSystem";

const pickDof = (() => {
    const line = cs.lines.find((l) => l.dofs.some((d) => d.param.target !== "stage"))!;
    const dof = line.dofs.find((d) => d.param.target !== "stage")!;
    return {line, dof};
})();

const {line, dof} = pickDof;
const [lo, hi] = dof.range;

describe("cs 定义", () => {
    it("默认坐标系通过校验", () => {
        expect(validate(cs)).toEqual([]);
    });

    it("坐标状态键 = lineId.dofKey", () => {
        expect(coordStateKey(line.id, dof.key)).toBe(`${line.id}.${dof.key}`);
    });
});

describe("resolve", () => {
    it("无标定：几何低点→0、高点→1（pol 决定是否绕 0.5 翻转）", () => {
        const at = (v: number) => resolve({[line.id]: {[dof.key]: v}})[dof.param.std];
        const pol = dof.param.pol ?? 1;
        const low = at(lo);
        const high = at(hi);
        if (pol > 0) {
            expect(low).toBeCloseTo(0, 6);
            expect(high).toBeCloseTo(1, 6);
        } else {
            expect(low).toBeCloseTo(1, 6);
            expect(high).toBeCloseTo(0, 6);
        }
    });

    it("越界几何值钳到 [0,1]", () => {
        const pol = dof.param.pol ?? 1;
        const at = (v: number) => resolve({[line.id]: {[dof.key]: v}})[dof.param.std];
        // 上越界钳到 1、下越界钳到 0；pol<0 时输出再绕 0.5 翻转。
        expect(at(hi + (hi - lo))).toBeCloseTo(pol > 0 ? 1 : 0, 6);
        expect(at(lo - (hi - lo))).toBeCloseTo(pol > 0 ? 0 : 1, 6);
    });

    it("标定后走分段仿射：端点落 e/g、中点落 f", () => {
        const calib: DofCalib = {e: 0.2, f: 0.5, g: 0.9, pol: 1};
        const key = coordStateKey(line.id, dof.key);
        const at = (v: number) => resolve({[line.id]: {[dof.key]: v}}, {calib: {[key]: calib}})[dof.param.std];
        expect(at(lo)).toBeCloseTo(0.2, 6);
        expect(at((lo + hi) / 2)).toBeCloseTo(0.5, 6);
        expect(at(hi)).toBeCloseTo(0.9, 6);
    });

    it("缺失的线或非有限值直接跳过", () => {
        expect(resolve({})).toEqual({});
        expect(resolve({[line.id]: {[dof.key]: Number.NaN}})).toEqual({});
    });
});

describe("序列化往返", () => {
    it("serialize → deserialize 还原状态", () => {
        const state: CoordState = {[line.id]: {[dof.key]: (lo + hi) / 2}};
        const flat = serializeCoordState(state);
        expect(flat[coordStateKey(line.id, dof.key)]).toBeCloseTo((lo + hi) / 2, 6);
        expect(deserializeCoordState(flat)).toEqual(state);
    });

    it("坏键被忽略", () => {
        expect(deserializeCoordState({".x": 1, "noDot": 2})).toEqual({});
    });
});
