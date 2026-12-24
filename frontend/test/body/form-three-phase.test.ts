import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime, bodyCatalog, validateBodyCatalog } from "../../src/emotion-visual/body";
import type { BodyCatalog, BodyDebugRestore } from "../../src/emotion-visual/body";
import { compileLibraryForm } from "../../src/emotion-visual/body/forms/form-library";

function fakeHost(): { host: RuntimeHost; values: Map<string, number> } {
    const values = new Map<string, number>();
    return {
        values,
        host: { hasParam: () => true, writeParam: (id, value) => { values.set(id, value); } },
    };
}

function partOf(key: string): { lineId: string; dofKey: string } {
    const dot = key.indexOf(".");
    return { lineId: key.slice(0, dot), dofKey: key.slice(dot + 1) };
}

function normOf(key: string, geom: number): number {
    const { lineId, dofKey } = partOf(key);
    const line = cs.lines.find((item) => item.id === lineId);
    const dof = line?.dofs.find((item) => item.key === dofKey);
    if (!dof) throw new Error(`unknown dof: ${key}`);
    const [lo, hi] = dof.range;
    return (geom - (lo + hi) / 2) / ((hi - lo) / 2);
}

function targetNorm(rt: CoordRuntime, key: string): number {
    const { lineId, dofKey } = partOf(key);
    const lineState = rt.targetState()[lineId as keyof ReturnType<CoordRuntime["targetState"]>] as Record<string, number> | undefined;
    return normOf(key, lineState?.[dofKey] ?? 0);
}

const catalog: BodyCatalog = {
    version: 1,
    spirits: [
        { id: "neutral", label: "自然", targets: {} },
        { id: "g1", label: "神一", targets: { "HeadLine.y": 0.5 } },
        { id: "g2", label: "神二", targets: { "HeadLine.y": -0.4 } },
    ],
    forms: [
        {
            id: "wave3", label: "三段挥手", mode: "absolute",
            enter: {
                from: { kind: "spirit", id: "g1" },
                how: { type: "spring", durationMs: 100 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0 }, { atMs: 100, value: 0.8 }] },
            },
            stay: {
                path: { "HeadLine.y": [{ atMs: 0, value: 0.8 }, { atMs: 200, value: 0.2 }] },
                durationMs: 200,
                loop: false,
            },
            exit: {
                to: { kind: "spirit", id: "g2" },
                how: { type: "curve", durationMs: 100 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 100, value: -0.6 }] },
            },
        },
        {
            id: "loop3", label: "循环三段", mode: "offset",
            enter: { from: { kind: "formless" }, how: { type: "cut" } },
            stay: {
                path: { "HeadLine.x": [{ atMs: 0, value: 0.1 }, { atMs: 100, value: 0.3 }] },
                durationMs: 100,
                loop: true,
            },
            exit: { to: { kind: "formless" }, how: { type: "spring", durationMs: 50 } },
        },
        {
            id: "enter3", label: "无形进入形", mode: "offset",
            enter: { from: { kind: "formless" }, how: { type: "cut" } },
            stay: {
                path: { "HeadLine.x": [{ atMs: 0, value: 0.2 }, { atMs: 100, value: 0.2 }] },
                durationMs: 100,
                loop: false,
            },
            exit: { to: { kind: "spirit", id: "g2" }, how: { type: "spring", durationMs: 50 } },
        },
        {
            id: "leave3", label: "离开到无形", mode: "offset",
            enter: { from: { kind: "spirit", id: "g1" }, how: { type: "cut" } },
            stay: {
                path: { "HeadLine.y": [{ atMs: 0, value: 0.1 }, { atMs: 100, value: 0.2 }] },
                durationMs: 100,
                loop: false,
            },
            exit: {
                to: { kind: "formless" },
                how: { type: "curve", durationMs: 50 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0.2 }, { atMs: 50, value: 0 }] },
            },
        },
    ],
    faces: [
        { id: "f1", label: "脸红", targets: { "FaceRedLine.red": 0.5 } },
    ],
};

function setup(options: { formlessMs?: number } = {}): { body: BodyRuntime; rt: CoordRuntime } {
    const { host } = fakeHost();
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { catalog, initialSpirit: "g1", ...options });
    return { body, rt };
}

function step(body: BodyRuntime, rt: CoordRuntime, ms: number): void {
    body.tick(ms);
    rt.tick(0);
}

describe("形三段与无形切换", () => {
    it("目录接受三段形与旧形并校验端点", () => {
        expect(validateBodyCatalog(catalog)).toEqual([]);
        const bad = structuredClone(catalog);
        bad.forms[0].enter.from = { kind: "spirit", id: "ghost" };
        expect(validateBodyCatalog(bad).some((e) => e.includes("ghost"))).toBe(true);
    });

    it("形按 enter→stay→exit 推进并在 exit 后抵达目标神", () => {
        const { body, rt } = setup();
        expect(body.enterForm("wave3")).toBe(true);
        expect(body.snapshot().formPhase).toBe("enter");
        step(body, rt, 50);
        expect(body.snapshot().formPhase).toBe("enter");
        expect(body.snapshot().formElapsedMs).toBeCloseTo(50, 3);
        step(body, rt, 50);
        expect(body.snapshot().formPhase).toBe("stay");
        expect(body.snapshot().formElapsedMs).toBeCloseTo(100, 3);
        step(body, rt, 100);
        expect(body.snapshot().formPhase).toBe("stay");
        const scale = body.snapshot().scale;
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0.5 * scale, 4);
        step(body, rt, 100);
        expect(body.snapshot().formPhase).toBe("exit");
        step(body, rt, 100);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("g2");
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(-0.4 * scale, 4);
    });

    it("requestSpirit 经过无形；无形期间没有神目标、表情为空且不持有活跃神", () => {
        const { body, rt } = setup({ formlessMs: 220 });
        body.setFace("f1");
        expect(body.requestSpirit("g2")).toBe(true);
        expect(body.snapshot().spirit).toBe("formless");
        expect(body.snapshot().formless).toBe(true);
        expect(body.snapshot().activeSpirits).toBeUndefined();
        expect(body.snapshot().face).toBeNull();
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0, 4);
        expect(targetNorm(rt, "FaceRedLine.red")).toBeCloseTo(0, 4);

        step(body, rt, 100);
        expect(body.snapshot().spirit).toBe("formless");
        expect(body.snapshot().switchTo).toBe("g2");
        step(body, rt, 150);
        expect(body.snapshot().spirit).toBe("g2");
        expect(body.snapshot().formless).toBe(false);
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(-0.4 * body.snapshot().scale, 4);
    });

    it("形中途 requestSpirit 先走 exit、再经无形，最后到目标神，不提前切入", () => {
        const { body, rt } = setup({ formlessMs: 220 });
        expect(body.enterForm("wave3")).toBe(true);
        step(body, rt, 150);
        expect(body.snapshot().formPhase).toBe("stay");
        expect(body.requestSpirit("g2")).toBe(true);
        expect(body.snapshot().formPhase).toBe("exit");
        expect(body.snapshot().spirit).toBe("g1");
        step(body, rt, 50);
        expect(body.snapshot().form).toBe("wave3");
        expect(body.snapshot().spirit).toBe("g1");
        step(body, rt, 50);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("formless");
        step(body, rt, 100);
        expect(body.snapshot().spirit).toBe("formless");
        step(body, rt, 150);
        expect(body.snapshot().spirit).toBe("g2");
        expect(body.snapshot().formless).toBe(false);
    });

    it("cancelForm 只从当前阶段开始走 exit，不瞬移；exit 完成后按端点神/无形结束", () => {
        const { body, rt } = setup();
        expect(body.enterForm("wave3")).toBe(true);
        step(body, rt, 100);
        expect(body.cancelForm()).toBe(true);
        expect(body.snapshot().form).toBe("wave3");
        expect(body.snapshot().formPhase).toBe("exit");
        expect(body.snapshot().spirit).toBe("g1");
        step(body, rt, 99);
        expect(body.snapshot().form).toBe("wave3");
        step(body, rt, 1);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("g2");
    });

    it("loop 停留段可一直播放，也可被离开/请求神打断", () => {
        const { body, rt } = setup({ formlessMs: 100 });
        expect(body.requestSpirit("g2")).toBe(true);
        step(body, rt, 100);
        expect(body.snapshot().spirit).toBe("g2");
        // 进入无形并验证可从此处进入 from=formless 的三段形
        expect(body.requestSpirit("neutral")).toBe(true);
        expect(body.snapshot().spirit).toBe("formless");
        expect(body.enterForm("loop3")).toBe(true);
        step(body, rt, 0);
        expect(body.snapshot().formPhase).toBe("stay");
        step(body, rt, 350);
        expect(body.snapshot().form).toBe("loop3");
        expect(body.snapshot().formPhase).toBe("stay");
        expect(body.snapshot().formElapsedMs).toBeCloseTo(350, 3);
        expect(body.cancelForm()).toBe(true);
        expect(body.snapshot().formPhase).toBe("exit");
        step(body, rt, 50);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("formless");
        expect(body.snapshot().formless).toBe(true);
        expect(body.snapshot().switchTo).toBeUndefined();
        expect(body.snapshot().activeSpirits).toBeUndefined();
    });

    it("形正常结束于无形端点时保持在无形，随后可由无形切往目标神", () => {
        const { body, rt } = setup({ formlessMs: 220 });
        body.setFace("f1");
        expect(body.enterForm("leave3")).toBe(true);
        step(body, rt, 0);
        expect(body.snapshot().formPhase).toBe("stay");
        step(body, rt, 100);
        expect(body.snapshot().formPhase).toBe("exit");
        step(body, rt, 50);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("formless");
        expect(body.snapshot().formless).toBe(true);
        expect(body.snapshot().switchTo).toBeUndefined();
        expect(body.snapshot().activeSpirits).toBeUndefined();
        expect(body.snapshot().face).toBeNull();
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0, 4);
        expect(body.requestSpirit("g2")).toBe(true);
        expect(body.snapshot().spirit).toBe("formless");
        expect(body.snapshot().formless).toBe(true);
        expect(body.snapshot().switchTo).toBe("g2");
        step(body, rt, 100);
        expect(body.snapshot().spirit).toBe("formless");
        step(body, rt, 150);
        expect(body.snapshot().spirit).toBe("g2");
        expect(body.snapshot().formless).toBe(false);
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(-0.4 * body.snapshot().scale, 4);
    });

    it("cut 进入阶段立即推进，无形进入形在 exit 后抵达目标神", () => {
        const { body, rt } = setup({ formlessMs: 100 });
        expect(body.requestSpirit("neutral")).toBe(true);
        step(body, rt, 100);
        expect(body.snapshot().spirit).toBe("neutral");
        expect(body.requestSpirit("neutral", { priority: 2 })).toBe(true);
        // 已处于 neutral 且没有形/无形时请求同神不重建循环
        expect(body.snapshot().spirit).toBe("neutral");
        // 直接构造无形：通过 loop3 离开到 formless
        expect(body.enterForm("loop3")).toBe(true);
        expect(body.cancelForm()).toBe(true);
        step(body, rt, 50);
        expect(body.snapshot().spirit).toBe("formless");
        expect(body.enterForm("enter3")).toBe(true);
        step(body, rt, 0);
        expect(body.snapshot().formPhase).toBe("stay");
        step(body, rt, 100);
        expect(body.snapshot().formPhase).toBe("exit");
        step(body, rt, 50);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("g2");
    });

    it("生产目录 chin_raise 旧 ID 进入形库动作，并按 enter→stay→exit 播完", () => {
        const form = bodyCatalog.forms.find((f) => f.id === "chin_raise");
        expect(form?.enter.from).toEqual({ kind: "spirit", id: "confident" });
        expect(form?.exit.to).toEqual({ kind: "spirit", id: "confident" });
        expect(form?.enter.path).toBeDefined();
        expect(form?.stay?.durationMs).toBe(600);
        expect(form?.exit.path).toBeDefined();

        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        const body = new BodyRuntime(rt, { initialSpirit: "confident" });
        const compiled = compileLibraryForm("action", "chin_raise", body.snapshot().profile, "confident");
        expect(compiled).not.toBeNull();
        expect(body.enterForm("chin_raise")).toBe(true);
        expect(body.snapshot().form).toBe("lib_action_chin_raise");
        expect(body.snapshot().formPhase).toBe("enter");
        body.tick((compiled!.form.enter.how.durationMs ?? 0) + 1);
        expect(body.snapshot().formPhase).toBe("stay");
        body.tick((compiled!.form.stay?.durationMs ?? 0) + 1);
        expect(body.snapshot().formPhase).toBe("exit");
        body.tick((compiled!.form.exit.how.durationMs ?? 0) + 1);
        expect(body.snapshot().form).toBe("firm_breath");
        expect(body.snapshot().formPhase).toBe("enter");
        expect(body.snapshot().spirit).toBe("confident");
    });

    it("关闭调试时 debugRestore 可恢复三段形并重新从 enter 开始", () => {
        const { body, rt } = setup();
        expect(body.enterForm("wave3")).toBe(true);
        step(body, rt, 150);
        const restore: BodyDebugRestore = {
            spirit: "g1", spiritPriority: 2, form: "wave3", formPriority: 0, face: null,
        };
        expect(body.debugRestore(restore)).toBe(true);
        expect(body.snapshot().form).toBe("wave3");
        expect(body.snapshot().formPhase).toBe("enter");
        expect(body.snapshot().formElapsedMs).toBe(0);
    });

    it("transition 形从当前实际值起跑，不从路径首帧跳变", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host);
        const body = new BodyRuntime(rt, { catalog, initialSpirit: "g1" });
        const s = body.snapshot().scale;
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0.5 * s, 4);
        expect(body.enterForm("wave3")).toBe(true);
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0.5 * s, 4);
        step(body, rt, 50);
        const at50 = targetNorm(rt, "HeadLine.y");
        expect(at50).toBeGreaterThan(0.5 * s);
        expect(at50).toBeLessThan(0.8 * s);
        step(body, rt, 50);
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0.8 * s, 4);
    });

    it("形中途 cancelForm 从当前值连续退出，不跳到 exit 首帧", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host);
        const body = new BodyRuntime(rt, { catalog, initialSpirit: "g1" });
        const s = body.snapshot().scale;
        expect(body.enterForm("wave3")).toBe(true);
        step(body, rt, 100);
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0.8 * s, 4);
        expect(body.cancelForm()).toBe(true);
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0.8 * s, 4);
        step(body, rt, 50);
        expect(targetNorm(rt, "HeadLine.y")).toBeGreaterThan(-0.4 * s);
        expect(targetNorm(rt, "HeadLine.y")).toBeLessThan(0.8 * s);
        step(body, rt, 50);
        expect(body.snapshot().form).toBeNull();
        expect(body.snapshot().spirit).toBe("g2");
    });

    it("形中途 requestSpirit 同样经过 exit 捕获，不瞬移", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host);
        const body = new BodyRuntime(rt, { catalog, initialSpirit: "g1" });
        const s = body.snapshot().scale;
        expect(body.enterForm("wave3")).toBe(true);
        step(body, rt, 100);
        expect(body.requestSpirit("g2")).toBe(true);
        expect(targetNorm(rt, "HeadLine.y")).toBeCloseTo(0.8 * s, 4);
    });
});
