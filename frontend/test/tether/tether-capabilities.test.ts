import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";

const DAFEIYU_MISSING_KEYS = [
    "ShoulderLine.y",
    "ArmLine.elbowL",
    "ArmLine.wristL",
    "ArmLine.handL",
    "ArmLine.elbowR",
    "ArmLine.wristR",
    "ArmLine.handR",
    "SmileEyeLine.L",
    "SmileEyeLine.R",
    "FaceRedLine.red",
];

const DAFEIYU_MISSING_PARAMS = [
    "ParamShoulderY",
    "ParamArmLA",
    "ParamArmLB",
    "ParamHandL",
    "ParamArmRA",
    "ParamArmRB",
    "ParamHandR",
    "ParamEyeLSmile",
    "ParamEyeRSmile",
    "ParamCheek",
];

function allParamIds(): string[] {
    return cs.lines.flatMap((line) =>
        line.dofs
            .filter((dof) => dof.param.target === "param")
            .map((dof) => dof.param.std),
    );
}

function hostFor(present: Iterable<string>, written?: Map<string, number>): RuntimeHost {
    const set = new Set(present);
    return {
        hasParam: (id) => set.has(id),
        writeParam: (id, value) => {
            written?.set(id, value);
        },
    };
}

describe("提线能力与别名", () => {
    it("标准名缺失但别名存在时判为可用，写入实际参数名", () => {
        const present = new Set(allParamIds());
        present.delete("ParamShoulderY");
        present.add("ParamShoulder");
        present.delete("ParamMouthOpenY");
        present.add("ParamMouthOpen");
        const written = new Map<string, number>();
        const rt = new CoordRuntime(hostFor(present, written));

        const caps = rt.dofCapabilities();
        const shoulder = caps.find((item) => item.key === "ShoulderLine.y");
        expect(shoulder).toMatchObject({
            std: "ParamShoulderY",
            paramId: "ParamShoulder",
            available: true,
            source: "alias",
        });
        expect(rt.isDofAvailable("MouthLine.open")).toBe(true);
        expect(rt.mappedAliases()).toEqual(
            expect.arrayContaining([
                { key: "ShoulderLine.y", std: "ParamShoulderY", param: "ParamShoulder" },
                { key: "MouthLine.open", std: "ParamMouthOpenY", param: "ParamMouthOpen" },
            ]),
        );

        rt.setDof("ShoulderLine", "y", 20);
        rt.tick();
        expect(written.has("ParamShoulderY")).toBe(false);
        expect(written.get("ParamShoulder")).toBeGreaterThan(0);
    });

    it("显式标定 param 优先于标准名与别名", () => {
        const present = new Set([...allParamIds(), "ParamShoulder"]);
        const written = new Map<string, number>();
        const rt = new CoordRuntime(
            hostFor(present, written),
            undefined,
            undefined,
            { "ShoulderLine.y": { e: -1, f: 0, g: 1, pol: 1, param: "ParamShoulder" } },
        );

        expect(rt.dofCapabilities().find((item) => item.key === "ShoulderLine.y")).toMatchObject({
            paramId: "ParamShoulder",
            source: "alias",
            available: true,
        });
        rt.setDof("ShoulderLine", "y", 20);
        rt.tick();
        expect(written.has("ParamShoulder")).toBe(true);
        expect(written.has("ParamShoulderY")).toBe(false);
    });

    it("大肥鱼式缺参：10 个 DOF 判为 missing，能力表可解释且不写入", () => {
        const present = new Set(allParamIds());
        for (const param of DAFEIYU_MISSING_PARAMS) present.delete(param);
        const written = new Map<string, number>();
        const rt = new CoordRuntime(hostFor(present, written));

        expect(rt.missingDofs().slice().sort()).toEqual(DAFEIYU_MISSING_KEYS.slice().sort());
        expect(rt.isDofAvailable("HeadLine.y")).toBe(true);
        expect(rt.isDofAvailable("FaceRedLine.red")).toBe(false);
        expect(rt.dofCapabilities().find((item) => item.key === "ArmLine.elbowL")).toMatchObject({
            available: false,
            source: "missing",
            paramId: "ParamArmLA",
        });
        rt.tick();
        expect(written.has("ParamArmLA")).toBe(false);
        expect(written.has("ParamCheek")).toBe(false);
        expect(written.has("ParamEyeLSmile")).toBe(false);
    });

    it("BodyRuntime 自动采用运行时能力，并在调试快照暴露缺参与别名", () => {
        const present = new Set(allParamIds());
        for (const param of DAFEIYU_MISSING_PARAMS) present.delete(param);
        const rt = new CoordRuntime(hostFor(present));
        const body = new BodyRuntime(rt, { initialSpirit: "confident" });

        expect(body.debugState().missingDofs).toEqual(expect.arrayContaining(DAFEIYU_MISSING_KEYS));
        expect((body.debugState().missingDofs as string[]).length).toBe(10);
        const snap = body.snapshot() as unknown as { missingDofs?: string[] };
        expect(snap.missingDofs).toEqual(expect.arrayContaining(DAFEIYU_MISSING_KEYS));
        // 大肥鱼没有 FaceRedLine.red：设 blush 不应产生该目标写入
        body.setFace("blush");
        expect(rt.targetState().FaceRedLine.red).toBeCloseTo(0, 6);
    });

    it("BodyRuntime 自动采用别名；debugState 给出 mappedAliases", () => {
        const present = new Set(allParamIds());
        present.delete("ParamShoulderY");
        present.add("ParamShoulder");
        const rt = new CoordRuntime(hostFor(present));
        const body = new BodyRuntime(rt, { initialSpirit: "confident" });
        expect(body.debugState().mappedAliases).toContainEqual({
            key: "ShoulderLine.y",
            std: "ParamShoulderY",
            param: "ParamShoulder",
        });
    });
});
