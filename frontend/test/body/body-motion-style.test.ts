import { describe, expect, it, vi } from "vitest";
import { BodyRuntime, bodyCatalog, validateBodyCatalog } from "../../src/emotion-visual/body";
import { applyFormPath, motionPathScale } from "../../src/emotion-visual/body/forms/form-plan";
import { buildSpiritBaseNorms } from "../../src/emotion-visual/body/forms/legacy-plan";
import { buildManagedDofs } from "../../src/emotion-visual/body/runtime/managed";
import type { BodyCatalog, FaceSpec, FormSpec, SpiritSpec } from "../../src/emotion-visual/body";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";

function dynamicForm(catalog: BodyCatalog): FormSpec {
    return catalog.forms.find((form) => form.kind === "dynamic" && form.default)!;
}

describe("动态形 motion 风格校验", () => {
    it("合法的 motion 风格通过校验", () => {
        const catalog = structuredClone(bodyCatalog);
        dynamicForm(catalog).motion = {
            pathScale: { head: 0.5, capture: 0.5, body: 0.75 },
            chainGain: 1,
        };
        expect(validateBodyCatalog(catalog)).toEqual([]);
    });

    it("非动态形不允许出现 motion", () => {
        const catalog = structuredClone(bodyCatalog);
        const action = catalog.forms.find((form) => form.id === "look_away")!;
        action.motion = { chainGain: 1 };
        expect(validateBodyCatalog(catalog).some((e) => e.includes("motion"))).toBe(true);
    });

    it("chainGain 必须在 [0, 2] 内", () => {
        const catalog = structuredClone(bodyCatalog);
        dynamicForm(catalog).motion = { chainGain: 3 };
        expect(validateBodyCatalog(catalog).some((e) => e.includes("motion") && e.includes("chainGain"))).toBe(true);
    });

    it("pathScale 不允许负值", () => {
        const catalog = structuredClone(bodyCatalog);
        dynamicForm(catalog).motion = { pathScale: { head: -1 } };
        expect(validateBodyCatalog(catalog).some((e) => e.includes("motion") && e.includes("head"))).toBe(true);
    });

    it("pathScale 不允许未知分组", () => {
        const catalog = structuredClone(bodyCatalog);
        const form = dynamicForm(catalog) as FormSpec & { motion?: { pathScale?: Record<string, number> } };
        form.motion = { pathScale: { torso: 1 } };
        expect(validateBodyCatalog(catalog).some((e) => e.includes("motion"))).toBe(true);
    });

    it("默认目录通过校验", () => {
        expect(validateBodyCatalog(bodyCatalog)).toEqual([]);
    });
});

describe("动态形 motion 路径与链增益", () => {
    const style = { pathScale: { head: 0.35, capture: 0.5, body: 0.75 } };

    it("motionPathScale 按线组缩放，其余保持 1", () => {
        expect(motionPathScale(undefined, "HeadLine.x")).toBe(1);
        expect(motionPathScale(style, "HeadLine.x")).toBe(0.35);
        expect(motionPathScale(style, "CaptureLine.y")).toBe(0.5);
        expect(motionPathScale(style, "BodyLine.x")).toBe(0.75);
        expect(motionPathScale(style, "EyeLine.x")).toBe(1);
        expect(motionPathScale(style, "MouthLine.open")).toBe(1);
    });

    it("applyFormPath 的 absolute 与 offset 模式都应用 keyScale", () => {
        const managed = buildManagedDofs().list;
        const path = {
            "HeadLine.x": [{ atMs: 0, value: 1 }],
            "CaptureLine.y": [{ atMs: 0, value: 1 }],
            "BodyLine.x": [{ atMs: 0, value: 1 }],
            "EyeLine.x": [{ atMs: 0, value: 1 }],
        };
        const absolute = new Map(managed.map((item) => [item.key, item.restNorm]));
        applyFormPath(absolute, managed, path, "absolute", 1, 0, (key) => motionPathScale(style, key));
        expect(absolute.get("HeadLine.x")).toBeCloseTo(0.35, 6);
        expect(absolute.get("CaptureLine.y")).toBeCloseTo(0.5, 6);
        expect(absolute.get("BodyLine.x")).toBeCloseTo(0.75, 6);
        expect(absolute.get("EyeLine.x")).toBeCloseTo(1, 6);

        const offset = new Map(managed.map((item) => [item.key, 0]));
        applyFormPath(offset, managed, path, "offset", 1, 0, (key) => motionPathScale(style, key));
        expect(offset.get("HeadLine.x")).toBeCloseTo(0.35, 6);
        expect(offset.get("EyeLine.x")).toBeCloseTo(1, 6);
    });

    it("applyFormPath 的 scaleForKey 覆盖 HeadLine 缩放且保留 keyScale", () => {
        const managed = buildManagedDofs().list;
        const path = {
            "HeadLine.x": [{ atMs: 0, value: 1 }],
            "HeadLine.y": [{ atMs: 0, value: 1 }],
            "BodyLine.x": [{ atMs: 0, value: 1 }],
        };
        const absolute = new Map(managed.map((item) => [item.key, item.restNorm]));
        applyFormPath(
            absolute,
            managed,
            path,
            "absolute",
            0.8,
            0,
            (key) => key === "HeadLine.x" ? 0.5 : 1,
            (key) => key === "HeadLine.x" ? 0.2 : 0.8,
        );
        expect(absolute.get("HeadLine.x")).toBeCloseTo(0.1, 6);
        expect(absolute.get("HeadLine.y")).toBeCloseTo(0.8, 6);
        expect(absolute.get("BodyLine.x")).toBeCloseTo(0.8, 6);

        const legacy = new Map(managed.map((item) => [item.key, item.restNorm]));
        applyFormPath(
            legacy,
            managed,
            path,
            "absolute",
            0.8,
            0,
            (key) => key === "HeadLine.x" ? 0.5 : 1,
        );
        expect(legacy.get("HeadLine.x")).toBeCloseTo(0.4, 6);
        expect(legacy.get("BodyLine.x")).toBeCloseTo(0.8, 6);
    });

    it("buildSpiritBaseNorms 用 headScale 缩放头线目标，其他目标与脸仍用 scale", () => {
        const managed = buildManagedDofs().list;
        const spirit: SpiritSpec = {
            id: "test",
            label: "测试",
            targets: {
                "HeadLine.x": 0.5,
                "BodyLine.x": 0.25,
                "FaceRedLine.red": 0.4,
            },
        };
        const face: FaceSpec = {
            id: "test-face",
            label: "测试脸",
            targets: { "FaceRedLine.red": 0.6 },
        };
        const norms = buildSpiritBaseNorms({
            managed,
            spirit,
            face,
            scale: 0.8,
            headScale: 0.2,
        });
        expect(norms.get("HeadLine.x")).toBeCloseTo(0.1, 6);
        expect(norms.get("BodyLine.x")).toBeCloseTo(0.2, 6);
        expect(norms.get("FaceRedLine.red")).toBeCloseTo(0.48, 6);
    });

    it("目录中只有 natural_flow 带 motion 风格", () => {
        const natural = bodyCatalog.forms.find((form) => form.id === "natural_flow")!;
        expect(natural.motion).toEqual({
            pathScale: { head: 0.2, capture: 0.25, body: 0.75 },
            chainGain: 1,
        });
        for (const form of bodyCatalog.forms) {
            if (form.kind === "dynamic" && form.id !== "natural_flow") {
                expect(form.motion, form.id).toBeUndefined();
            }
        }
    });

    it("BodyRuntime 由形库挂载动态形，并在切神/显式形后同步运动链增益", () => {
        const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
        const runtime = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const spy = vi.spyOn(runtime, "setDynamicsMotionGain");
        const body = new BodyRuntime(runtime, { catalog: bodyCatalog });
        expect(body.snapshot().form).toBe("natural_flow");
        expect(body.snapshot().formKind).toBe("dynamic");
        expect(spy).toHaveBeenLastCalledWith(1);
        body.requestSpirit("confident", { priority: 2 });
        body.tick(4000);
        body.tick(4000);
        expect(body.snapshot().form).toBe("firm_breath");
        expect(spy).toHaveBeenLastCalledWith(1);
        expect(body.enterForm("chin_raise")).toBe(true);
        expect(spy).toHaveBeenLastCalledWith(1);
    });
});
