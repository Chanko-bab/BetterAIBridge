import { describe, expect, it } from "vitest";
import { cs, resolve, validate } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { CoordRuntime, DEFAULT_GAINS, DEFAULT_OFFSETS } from "../../src/emotion-visual/tether/runtime/runtime";

describe("FaceRedLine 提线层", () => {
    it("以提线层追加，不改十线几何框架", () => {
        expect(validate(cs)).toEqual([]);
        expect(cs.lines.length).toBe(14);
        expect(cs.lines.reduce((n, line) => n + line.dofs.length, 0)).toBe(27);
        const line = cs.lines.find((l) => l.id === "FaceRedLine");
        expect(line).toBeTruthy();
        expect(line!.dofs.map((d) => d.key)).toEqual(["red"]);
        expect(line!.dofs[0].param.std).toBe("ParamCheek");
        expect(line!.dofs[0].param.target).toBe("param");
        expect(line!.dofs[0].range).toEqual([-1, 1]);
    });

    it("几何 0 → ParamCheek 0，1 → 1（默认回退表）", () => {
        const at = (v: number) =>
            resolve({ FaceRedLine: { red: v } }, { gains: DEFAULT_GAINS, offsets: DEFAULT_OFFSETS })["ParamCheek"];
        expect(at(0)).toBeCloseTo(0, 6);
        expect(at(1)).toBeCloseTo(1, 6);
        // 负半段直接映射到负参数，是否钳到 0 由引擎/标定决定（与笑眼线同一约定）。
        expect(at(-1)).toBeCloseTo(-1, 6);
    });

    it("CoordRuntime 每帧写 ParamCheek；静止=0，红线拉满=1", () => {
        const writes = new Map<string, number>();
        const rt = new CoordRuntime({
            hasParam: (id) => id === "ParamCheek",
            writeParam: (id, v) => { writes.set(id, v); },
        });
        rt.tick();
        expect(writes.get("ParamCheek")).toBeCloseTo(0, 6);
        rt.setDof("FaceRedLine", "red", 1);
        rt.tick();
        expect(writes.get("ParamCheek")).toBeCloseTo(1, 6);
        rt.setDof("FaceRedLine", "red", 0.25);
        rt.tick();
        expect(writes.get("ParamCheek")).toBeCloseTo(0.25, 6);
    });
});
