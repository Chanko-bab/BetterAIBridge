import { describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime, bodyCatalog, loadBodyCatalog, solveIntensity, validateBodyCatalog } from "../../src/emotion-visual/body";
import type { BodyCatalog } from "../../src/emotion-visual/body";

function fakeHost(hasParam: (id: string) => boolean = () => true): {
    host: RuntimeHost;
    values: Map<string, number>;
    writes: () => number;
} {
    const values = new Map<string, number>();
    let writes = 0;
    return {
        values,
        writes: () => writes,
        host: {
            hasParam,
            writeParam: (id, value) => {
                writes += 1;
                values.set(id, value);
            },
        },
    };
}

function rangeOf(key: string): readonly [number, number] {
    const dot = key.indexOf(".");
    const line = cs.lines.find((item) => item.id === key.slice(0, dot));
    const dof = line?.dofs.find((item) => item.key === key.slice(dot + 1));
    if (!dof) throw new Error(`unknown dof: ${key}`);
    return dof.range;
}

function normOf(key: string, geom: number): number {
    const [lo, hi] = rangeOf(key);
    const mid = (lo + hi) / 2;
    const half = (hi - lo) / 2;
    return (geom - mid) / half;
}

const miniCatalog: BodyCatalog = {
    version: 1,
    spirits: [
        { id: "g1", label: "一", targets: { "HeadLine.y": 0.4, "ShoulderLine.y": -0.2 } },
        { id: "g2", label: "二", targets: {} },
    ],
    forms: [
        {
            id: "off", label: "偏", mode: "offset",
            enter: { fromSpirit: "g1", how: { type: "spring" } },
            exit: { toSpirit: "g1", how: { type: "spring" } },
            durationMs: 1000,
            curves: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 1000, value: 0.2 }] },
        },
        {
            id: "abs", label: "绝", mode: "absolute",
            enter: { fromSpirit: "g1", how: { type: "spring" } },
            exit: { toSpirit: "g2", how: { type: "spring" } },
            durationMs: 1000,
            curves: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 1000, value: 0.2 }] },
        },
    ],
    faces: [
        { id: "f1", label: "脸", targets: { "FaceRedLine.red": 0.5 } },
    ],
};

describe("身体目录", () => {
    it("默认目录通过校验且包含 12 神、20 个旧形/三段形与 12 个默认动态形", () => {
        expect(validateBodyCatalog(bodyCatalog)).toEqual([]);
        expect(bodyCatalog.spirits).toHaveLength(12);
        expect(bodyCatalog.forms).toHaveLength(32);
        expect(bodyCatalog.forms.filter((f) => f.kind === "dynamic")).toHaveLength(12);
        expect(bodyCatalog.faces).toHaveLength(2);
        expect(loadBodyCatalog()).toEqual(bodyCatalog);
    });

    it("拒绝不存在的 DOF、越界值、错误的神引用以及脸部写头身", () => {
        const bad = structuredClone(miniCatalog) as BodyCatalog & { spirits: Array<Record<string, unknown>> };
        bad.spirits[0].targets = { "NoLine.x": 0.2 };
        expect(validateBodyCatalog(bad).some((e) => e.includes("NoLine.x"))).toBe(true);

        const badRange = structuredClone(miniCatalog);
        badRange.faces[0].targets["FaceRedLine.red"] = 2;
        expect(validateBodyCatalog(badRange).some((e) => e.includes("FaceRedLine.red"))).toBe(true);

        const badSpirit = structuredClone(miniCatalog);
        badSpirit.forms[0].enter.fromSpirit = "ghost";
        expect(validateBodyCatalog(badSpirit).some((e) => e.includes("ghost"))).toBe(true);

        const badFace = structuredClone(miniCatalog);
        badFace.faces[0].targets["HeadLine.y"] = 0.2;
        expect(validateBodyCatalog(badFace).some((e) => e.includes("HeadLine.y"))).toBe(true);

        const badAlias = structuredClone(miniCatalog);
        badAlias.spirits[0].aliases = ["二"];
        expect(validateBodyCatalog(badAlias).length).toBeGreaterThan(0);
    });
});

describe("强度解算", () => {
    it("s0 按 0.5 + 0.5E + 0.3T 计算并乘档位幅度", () => {
        expect(solveIntensity(0, 0, "anime")).toBeCloseTo(0.5 * 1.15, 6);
        expect(solveIntensity(1, 0, "anime")).toBeCloseTo(1.0 * 1.15, 6);
        expect(solveIntensity(0, 1, "anime")).toBeCloseTo(0.8 * 1.15, 6);
        expect(solveIntensity(1, 1, "anime")).toBeCloseTo(1.3 * 1.15, 6);
        expect(solveIntensity(0, -1, "anime")).toBeCloseTo(0.2 * 1.15, 6);
        expect(solveIntensity(0, 0, "realistic")).toBeCloseTo(0.5 * 0.75, 6);
        expect(solveIntensity(0, 0, "streamer")).toBeCloseTo(0.5 * 0.95, 6);
    });
});

describe("BodyRuntime", () => {
    it("默认从 neutral 开始；神切换只改目标，由动态层弹簧平滑", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt);
        expect(body.snapshot().spirit).toBe("neutral");

        body.setFace("blush");
        // 默认动态形进入时带连续性过渡，先让其把捕获态渐变到目标态。
        body.tick(900);
        const target = normOf("FaceRedLine.red", rt.targetState().FaceRedLine.red);
        expect(target).toBeGreaterThan(0.1);
        rt.tick(1 / 60);
        const first = normOf("FaceRedLine.red", rt.state().FaceRedLine.red);
        expect(first).toBeGreaterThan(0);
        expect(first).toBeLessThan(target * 0.5);
        for (let i = 0; i < 180; i++) {
            body.tick(1000 / 60);
            rt.tick(1 / 60);
        }
        expect(normOf("FaceRedLine.red", rt.state().FaceRedLine.red)).toBeCloseTo(target, 1);
        expect(rt.debugDynamics()?.residual["FaceRedLine.red"] ?? 0).toBe(0);
        expect(Number.isFinite(rt.state().FaceRedLine.red)).toBe(true);
    });

    it("旧动作形别名进入形库前景，播完后保持逻辑神", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { dynamicForms: false });
        expect(body.enterForm("look_away")).toBe(true);
        expect(body.snapshot().form).toBe("lib_action_glance_left");
        body.tick(100);
        expect(body.snapshot().formElapsedMs).toBeCloseTo(100, 3);
        body.tick(10000);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().spirit).toBe("neutral");
    });

    it("未知 id 被拒绝；旧动作别名走形库；自定义形仍校验 enter.fromSpirit", () => {
        const rt = new CoordRuntime(fakeHost().host);
        const body = new BodyRuntime(rt, { dynamicForms: false });
        expect(body.setSpirit("ghost")).toBe(false);
        expect(body.enterForm("ghost")).toBe(false);
        expect(body.setFace("ghost")).toBe(false);
        expect(body.enterForm("stand_tall")).toBe(true);
        expect(body.snapshot().form).toBe("lib_action_stand_tall");
        expect(body.cancelLibraryForeground()).toBe(true);
        body.tick(1200);
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.snapshot().form).toBeNull();
        expect(rt.targetState().HeadLine.y).toBeCloseTo(0, 6);

        const rt2 = new CoordRuntime(fakeHost().host);
        const custom = new BodyRuntime(rt2, { catalog: miniCatalog, initialSpirit: "g2", dynamicForms: false });
        expect(custom.enterForm("off")).toBe(false);
        expect(custom.snapshot().spirit).toBe("g2");
    });

    it("offset 叠神基线，absolute 覆盖基线，表情叠加也按强度缩放", () => {
        const rt = new CoordRuntime(fakeHost().host);
        const body = new BodyRuntime(rt, { catalog: miniCatalog, initialSpirit: "g1" });
        const s = solveIntensity(0, 0, "anime");
        expect(normOf("HeadLine.y", rt.targetState().HeadLine.y)).toBeCloseTo(0.4 * s, 6);
        // 未在 miniCatalog 里给出的 DOF 也回到静止（不是留在上次的值）
        expect(normOf("ShoulderLine.y", rt.targetState().ShoulderLine.y)).toBeCloseTo(-0.2 * s, 6);

        expect(body.enterForm("off")).toBe(true);
        expect(normOf("HeadLine.y", rt.targetState().HeadLine.y)).toBeCloseTo((0.4 + 0.2) * s, 6);

        body.setSpirit("g1");
        expect(body.enterForm("abs")).toBe(true);
        expect(normOf("HeadLine.y", rt.targetState().HeadLine.y)).toBeCloseTo(0.2 * s, 6);

        body.setFace("f1");
        expect(normOf("FaceRedLine.red", rt.targetState().FaceRedLine.red)).toBeCloseTo(0.5 * s, 6);
        body.setIntensity(1, 0);
        expect(normOf("FaceRedLine.red", rt.targetState().FaceRedLine.red)).toBeCloseTo(0.5 * solveIntensity(1, 0, "anime"), 6);
        body.setProfile("realistic");
        expect(body.snapshot().profile).toBe("realistic");
        expect(normOf("FaceRedLine.red", rt.state().FaceRedLine.red)).not.toBeNaN();
    });

    it("只调用 CoordRuntime.setTargets，不直接写参、不调 setDof", () => {
        const { host, writes } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const setTargets = vi.spyOn(rt, "setTargets");
        const setDof = vi.spyOn(rt, "setDof");
        const body = new BodyRuntime(rt);
        body.setSpirit("confident");
        body.setFace("soft_smile");
        body.tick(16);
        expect(setTargets).toHaveBeenCalled();
        expect(setDof).not.toHaveBeenCalled();
        expect(writes()).toBe(0);
    });

    it("关闭动态层时（直写模式）目标仍直接兼容输出", () => {
        const { host, values } = fakeHost();
        const rt = new CoordRuntime(host);
        const body = new BodyRuntime(rt);
        body.setFace("blush");
        body.tick(100);
        rt.tick();
        expect(values.get("ParamCheek") ?? 0).toBeGreaterThan(0);
        expect(Number.isFinite(values.get("ParamCheek") ?? 0)).toBe(true);
    });

    it("residualLock 进入独占清单（authority=0）；缺资源的 DOF 被降级跳过", () => {
        const locked: BodyCatalog = structuredClone(miniCatalog);
        locked.spirits[0].residualLock = ["HeadLine.x"];
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, {catalog: locked, initialSpirit: "g1"});
        expect(rt.debugDynamics()?.authority["HeadLine.x"]).toBe(0);

        const { host: host2 } = fakeHost();
        const rt2 = new CoordRuntime(host2, undefined, undefined, {}, new DynamicsLayer());
        const degraded = new BodyRuntime(rt2, {
            initialSpirit: "confident",
            dynamicForms: false,
            isDofAvailable: (key) => key !== "ShoulderLine.y",
        });
        expect(normOf("HeadLine.y", rt2.targetState().HeadLine.y)).toBeGreaterThan(0.05);
        expect(normOf("ShoulderLine.y", rt2.targetState().ShoulderLine.y)).toBeCloseTo(0, 6);
        expect(degraded.snapshot().spirit).toBe("confident");
    });

    it("接管冻结时不推进自定义形时间、不重设目标；恢复后继续", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { catalog: miniCatalog, initialSpirit: "g1", dynamicForms: false });
        expect(body.enterForm("off")).toBe(true);
        body.setPaused(true);
        body.setTakeover("manual");
        body.tick(5000);
        expect(body.snapshot().form).toBe("off");
        expect(body.snapshot().formElapsedMs).toBe(0);
        expect(body.snapshot().takeover).toBe("manual");
        body.setPaused(false);
        body.setTakeover("none");
        body.tick(100);
        expect(body.snapshot().formElapsedMs).toBeCloseTo(100, 3);
        body.tick(1400);
        expect(body.snapshot().spirit).toBe("g1");
    });

    it("自定义形完成/取消不污染神的优先级，结束后神切换仍可用", () => {
        const rt = new CoordRuntime(fakeHost().host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { catalog: miniCatalog, initialSpirit: "g1", dynamicForms: false });
        expect(body.enterForm("off", { priority: 0 })).toBe(true);
        body.tick(1500);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("g1");
        expect(body.setSpirit("g2")).toBe(true);

        expect(body.setSpirit("g1")).toBe(true);
        expect(body.enterForm("off", { priority: 0 })).toBe(true);
        expect(body.cancelForm()).toBe(true);
        expect(body.setSpirit("g2")).toBe(true);
    });

    it("自定义形的 residualLock 在形结束/取消后释放，authority 恢复为 1", () => {
        const rt = new CoordRuntime(fakeHost().host, undefined, undefined, {}, new DynamicsLayer());
        const catalog = structuredClone(miniCatalog);
        catalog.forms[0].residualLock = ["CaptureLine.tilt"];
        const body = new BodyRuntime(rt, { catalog, initialSpirit: "g1", dynamicForms: false });
        expect(body.enterForm("off")).toBe(true);
        expect(rt.debugDynamics()?.authority["CaptureLine.tilt"]).toBe(0);

        expect(body.cancelForm()).toBe(true);
        expect(rt.debugDynamics()?.authority["CaptureLine.tilt"]).toBe(1);

        expect(body.enterForm("off")).toBe(true);
        body.tick(1400);
        expect(body.snapshot().form).toBeNull();
        expect(rt.debugDynamics()?.authority["CaptureLine.tilt"]).toBe(1);
    });
});
