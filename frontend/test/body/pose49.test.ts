import { describe, expect, it } from "vitest";
import { bodyCatalog, validateBodyCatalog } from "../../src/emotion-visual/body";
import type { BodyCatalog } from "../../src/emotion-visual/body";
import pose49Raw from "../../../tether/pose49.json";
import candidateRaw from "../../../tether/body-catalog.pose49.json";

interface Pose49Item {
    id: string;
    preset: string;
    label: string;
    head: { x: number; y: number };
    gaze: { x: number; y: number };
}
interface Pose49File {
    version: number;
    poses: Pose49Item[];
}

const STATE: Record<string, readonly [number, number]> = {
    C: [0, 0], N: [0, 1], NE: [1, 1], E: [1, 0], SE: [1, -1],
    S: [0, -1], SW: [-1, -1], W: [-1, 0], NW: [-1, 1],
};

const LABELS: Record<string, string> = {
    "C:C": "正视前方", "C:N": "头正·眼上", "C:NE": "头正·眼右上", "C:E": "头正·眼右",
    "C:SE": "头正·眼右下", "C:S": "头正·眼下", "C:SW": "头正·眼左下", "C:W": "头正·眼左", "C:NW": "头正·眼左上",
    "N:C": "头上·眼正", "N:N": "头上·眼上", "N:NE": "头上·眼右上", "N:E": "头上·眼右",
    "N:W": "头上·眼左", "N:NW": "头上·眼左上",
    "NE:C": "头右上·眼正", "NE:N": "头右上·眼上", "NE:NE": "头右上·眼右上", "NE:E": "头右上·眼右",
    "E:C": "头右·眼正", "E:N": "头右·眼上", "E:NE": "头右·眼右上", "E:E": "头右·眼右",
    "E:SE": "头右·眼右下", "E:S": "头右·眼下",
    "SE:C": "头右下·眼正", "SE:E": "头右下·眼右", "SE:S": "头右下·眼下", "SE:SE": "头右下·眼右下",
    "S:C": "头下·眼正", "S:E": "头下·眼右", "S:SE": "头下·眼右下", "S:S": "头下·眼下",
    "S:SW": "头下·眼左下", "S:W": "头下·眼左",
    "SW:C": "头左下·眼正", "SW:S": "头左下·眼下", "SW:SW": "头左下·眼左下", "SW:W": "头左下·眼左",
    "W:C": "头左·眼正", "W:N": "头左·眼上", "W:S": "头左·眼下", "W:W": "头左·眼左",
    "W:NW": "头左·眼左上", "W:SW": "头左·眼左下",
    "NW:C": "头左上·眼正", "NW:N": "头左上·眼上", "NW:W": "头左上·眼左", "NW:NW": "头左上·眼左上",
};

const pose49 = pose49Raw as Pose49File;
const candidate = candidateRaw as unknown as BodyCatalog;

describe("旧 49 姿态表映射", () => {
    it("49 条 id/label/方向与旧 poseActions 一一对应，且 |G-H|≤1", () => {
        expect(pose49.version).toBe(1);
        expect(pose49.poses).toHaveLength(49);
        expect(pose49.poses.map((p) => p.preset).sort()).toEqual(Object.keys(LABELS).sort());
        const ids = new Set<string>();
        for (const pose of pose49.poses) {
            const [h, e] = pose.preset.split(":");
            const [hx, hy] = STATE[h];
            const [ex, ey] = STATE[e];
            expect(pose.id).toBe(`pose_${h}_${e}`);
            expect(pose.label).toBe(LABELS[pose.preset]);
            expect(pose.head).toEqual({ x: hx, y: hy });
            expect(pose.gaze).toEqual({ x: ex, y: ey });
            expect(Math.abs(ex - hx)).toBeLessThanOrEqual(1);
            expect(Math.abs(ey - hy)).toBeLessThanOrEqual(1);
            expect(ids.has(pose.id)).toBe(false);
            ids.add(pose.id);
        }
        expect(pose49.poses.find((p) => p.id === "pose_C_C")).toMatchObject({ head: { x: 0, y: 0 }, gaze: { x: 0, y: 0 } });
    });

    it("候选目录通过校验：12 神、49 条 posture case、neutral 含中性 case、extremeCase 可解析", () => {
        expect(validateBodyCatalog(candidate)).toEqual([]);
        expect(candidate.spirits).toHaveLength(12);
        expect(candidate.forms).toEqual([]);
        expect(candidate.spirits.map((g) => g.id)).toEqual(bodyCatalog.spirits.map((g) => g.id));
        const allCases = candidate.spirits.flatMap((g) => g.cases ?? []);
        expect(allCases).toHaveLength(49);
        expect(new Set(allCases.map((c) => c.id)).size).toBe(49);
        const poseIds = new Set(pose49.poses.map((p) => p.id));
        for (const spirit of candidate.spirits) {
            expect(spirit.id in Object.fromEntries(bodyCatalog.spirits.map((g) => [g.id, true]))).toBe(true);
            expect((spirit.cases ?? []).length).toBeGreaterThan(0);
            expect(spirit.extremeCase).toBeTruthy();
            expect((spirit.cases ?? []).some((c) => c.id === spirit.extremeCase)).toBe(true);
            for (const c of spirit.cases ?? []) {
                expect(c.dimension).toBe("posture");
                expect(poseIds.has(c.id)).toBe(true);
                expect(c.targets).toBeUndefined();
            }
        }
        const neutral = candidate.spirits.find((g) => g.id === "neutral");
        expect(neutral?.cases).toEqual([
            { id: "pose_C_C", label: "正视前方", dimension: "posture", head: { x: 0, y: 0 }, gaze: { x: 0, y: 0 } },
        ]);
        expect(neutral?.extremeCase).toBe("pose_C_C");
    });

    it("主目录已合并 12 神/20 形/2 脸与 49 条下位神，每神 case 与候选一致", () => {
        expect(validateBodyCatalog(bodyCatalog)).toEqual([]);
        expect(bodyCatalog.spirits).toHaveLength(12);
        expect(bodyCatalog.forms).toHaveLength(32);
        expect(bodyCatalog.faces).toHaveLength(2);
        expect(bodyCatalog.spirits.flatMap((g) => g.cases ?? [])).toHaveLength(66);
        for (const spirit of bodyCatalog.spirits) {
            const cases = spirit.cases ?? [];
            expect(cases.filter((c) => c.dimension === "posture")).toEqual(candidate.spirits.find((g) => g.id === spirit.id)?.cases);
            expect(cases.filter((c) => c.dimension === "expression").length).toBeGreaterThanOrEqual(1);
        }
        expect(bodyCatalog.spirits.map((g) => g.extremeCase)).toEqual(candidate.spirits.map((g) => g.extremeCase));
        expect(JSON.stringify(bodyCatalog)).toContain("pose_C_C");
    });
});
