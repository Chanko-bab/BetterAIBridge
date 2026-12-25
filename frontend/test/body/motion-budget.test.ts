import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime, bodyCatalog } from "../../src/emotion-visual/body";
import type { BodyCatalog } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function fakeAnalyser(amplitude: number): AnalyserNode {
    return {
        fftSize: 256,
        getFloatTimeDomainData(arr: Float32Array) {
            arr.fill(amplitude);
        },
    } as unknown as AnalyserNode;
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

function actualNorm(rt: CoordRuntime, key: string): number {
    const { lineId, dofKey } = partOf(key);
    const lineState = rt.state()[lineId as keyof ReturnType<CoordRuntime["state"]>] as Record<string, number> | undefined;
    return normOf(key, lineState?.[dofKey] ?? 0);
}

function speakingBody() {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true, rng: () => 0.5 });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return { body, rt };
}

/** 真实帧管线：body 与 tether 同帧推进。 */
function advance(body: BodyRuntime, rt: CoordRuntime, ms: number, frameMs = 16): void {
    let left = ms;
    while (left > 0) {
        const dt = Math.min(frameMs, left);
        body.tick(dt);
        rt.tick(dt / 1000);
        left -= dt;
    }
}

describe("过渡/头带扣说话（motion budget × speech）", () => {
    it("换神首帧捕获扣说话：过渡第一帧目标与无说话对照一致，过渡期间暂停说话叠加且头带释放", () => {
        const { body: a, rt: rtA } = speakingBody();
        const { body: b, rt: rtB } = speakingBody();
        expect(a.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        // 给足 3s 让动力层弹簧与说话覆盖都接近稳态，再起换神。
        advance(a, rtA, 3008);
        advance(b, rtB, 3008);
        expect(a.debugState().speechBodyGain).toBe(1);
        const preA = targetNorm(rtA, "HeadLine.y");
        const preB = targetNorm(rtB, "HeadLine.y");
        // 说话使头线目标显著偏移（增量本身远大于下面允许的残差）。
        expect(Math.abs(preA - preB)).toBeGreaterThan(0.02);

        expect(a.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(b.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(a.debugState().transition).not.toBeNull();
        expect(a.debugState().speechBodyGain).toBe(0);
        // spec §8.3：换神过渡由过渡接管，预算为空、无头带、无叠加。
        expect(a.debugState().headBudget).toBeNull();
        expect(a.debugState().heldHead).toBeNull();

        a.tick(16);
        rtA.tick(0.016);
        b.tick(16);
        rtB.tick(0.016);
        // debugDynamics() 在动态层开启时返回上一帧快照；推进一帧后 headBand/motionHeadGain 才反映释放结果。
        expect(rtA.debugDynamics()?.headBand ?? null).toBeNull();
        expect(rtA.debugDynamics()?.motionHeadGain).toBe(1);
        const firstA = targetNorm(rtA, "HeadLine.y");
        const firstB = targetNorm(rtB, "HeadLine.y");
        // 过渡起点用 displayedNorms()（state - overlay*gain）捕获：第一帧目标应贴近无说话对照。
        // 动力层弹簧对说话覆盖有滞后，捕获会带残差；按神动态逻辑的幅度比旧 ambient 大，
        // 首帧残差约 0.019（旧实现直接读实际输出会把说话偏移烘进起点，差值在 0.04 量级）。
        expect(Math.abs(firstA - firstB)).toBeLessThan(0.03);
        expect(a.snapshot().form).toBeNull();
    });

    it("重复换神无漂移：结束落定后的头线回到与无说话对照相同的目标，头带外沿扣说话", () => {
        const { body: a, rt: rtA } = speakingBody();
        const { body: c, rt: rtC } = speakingBody();
        expect(a.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advance(a, rtA, 224);
        advance(c, rtC, 224);
        expect(a.debugState().speechBodyGain).toBe(1);

        // 说话叠加期间的 headBudget 与 heldHead/headBand 一致：heldHead 是头带外沿（含当前显示的绝对值）。
        const budget = a.debugState().headBudget as { p: number; factor: number; max: { x: number; y: number } } | null;
        const held = a.debugState().heldHead as { x: number; y: number } | null;
        const band = rtA.debugDynamics()?.headBand ?? null;
        expect(budget).not.toBeNull();
        expect(budget!.p).toBeCloseTo(0.5, 2);
        expect(held).not.toBeNull();
        expect(band).not.toBeNull();
        expect(held!.x).toBeCloseTo(band!.x.max, 6);
        expect(held!.y).toBeCloseTo(band!.y.max, 6);
        expect(held!.x).toBeGreaterThanOrEqual(budget!.max.x - 1e-9);
        expect(held!.y).toBeGreaterThanOrEqual(budget!.max.y - 1e-9);
        expect(rtA.debugDynamics()?.motionHeadGain).toBeCloseTo(budget!.factor, 6);

        for (let round = 0; round < 3; round += 1) {
            for (const target of ["love", "joy"] as const) {
                expect(a.requestEmotionSpirit(target, { priority: 0 })).toBe(true);
                expect(c.requestEmotionSpirit(target, { priority: 0 })).toBe(true);
                expect(a.debugState().transition).not.toBeNull();
                // 过渡中：预算释放、说话叠加暂停；头带为空。
                expect(a.debugState().headBudget).toBeNull();
                expect(a.debugState().heldHead).toBeNull();
                expect(a.debugState().speechBodyGain).toBe(0);
                a.tick(16);
                rtA.tick(0.016);
                c.tick(16);
                rtC.tick(0.016);
                expect(rtA.debugDynamics()?.headBand ?? null).toBeNull();
                expect(rtA.debugDynamics()?.motionHeadGain).toBe(1);
                advance(a, rtA, 1684);
                advance(c, rtC, 1684);
                expect(a.debugState().transition).toBeNull();
                expect(c.debugState().transition).toBeNull();
            }
        }
        // 最终落到 joy：说话恢复叠加（gain 1），带内预算按当前 p 恢复。
        expect(a.debugState().speechBodyGain).toBe(1);
        const endBudget = a.debugState().headBudget as { p: number; factor: number } | null;
        expect(endBudget).not.toBeNull();
        expect(endBudget!.p).toBeCloseTo(0.5, 2);
        expect(Math.abs(targetNorm(rtA, "HeadLine.y"))).toBeLessThan(1);
        expect(Math.abs(actualNorm(rtA, "HeadLine.y"))).toBeLessThan(1);
        const endHeld = a.debugState().heldHead as { x: number; y: number } | null;
        const endBand = rtA.debugDynamics()?.headBand ?? null;
        expect(endHeld).not.toBeNull();
        expect(endBand).not.toBeNull();
        expect(endHeld!.x).toBeCloseTo(endBand!.x.max, 6);
        expect(endHeld!.y).toBeCloseTo(endBand!.y.max, 6);
        expect(endHeld!.y).toBeGreaterThanOrEqual(endBudget!.factor - 1e-9);

        // 停止说话待增益淡出后，目标头线与全程无说话的对照一致（无基线漂移）。
        expect(a.setSpeechAudio(null, false)).toBe(true);
        advance(a, rtA, 500);
        advance(c, rtC, 500);
        expect(a.snapshot().speechActive).toBe(false);
        expect(targetNorm(rtA, "HeadLine.y")).toBeCloseTo(targetNorm(rtC, "HeadLine.y"), 6);
    });
});

// 真实 bodyCatalog + 追加一个 enter 曲线形 `enterSolo`：enter 阶段目标由 anchorPhaseNorms 锚定 capture
// （target = path + (capture - pathBase) * remain）。进入形时 playful 的显示基线在低位（≈0）；
// 独显 posture 把显示拉到高位（playful 姿态 case 头线≈+1）；退出独显后若仍沿用进入形时的旧 capture，
// enter 目标会停在低位；按独显显示基线重捕则应回到高位。
const soloCatalog: BodyCatalog = {
    ...bodyCatalog,
    forms: [
        ...bodyCatalog.forms,
        {
            id: "enterSolo", label: "独显恢复测试形", mode: "offset",
            enter: {
                from: { kind: "spirit", id: "playful" },
                how: { type: "curve", durationMs: 500 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0 }, { atMs: 500, value: 0.8 }] },
            },
            stay: {
                path: { "HeadLine.y": [{ atMs: 0, value: 0.8 }, { atMs: 100, value: 0.8 }] },
                durationMs: 100,
                loop: false,
            },
            exit: {
                to: { kind: "formless" },
                how: { type: "curve", durationMs: 50 },
                path: { "HeadLine.y": [{ atMs: 0, value: 0.8 }, { atMs: 50, value: 0 }] },
            },
        },
    ],
};

describe("独显恢复以当前显示基线重新捕获", () => {
    it("enter 阶段进入独显：退出后以独显显示基线重新锚定，不沿用进入独显前的旧 capture", () => {
        const rt = fakeRuntime();
        const body = new BodyRuntime(rt, { catalog: soloCatalog, initialSpirit: "playful", initialSpiritPriority: 0, profile: "anime", dynamicForms: false, rng: () => 0.5 });
        const step = (ms: number) => {
            body.tick(ms);
            rt.tick(ms / 1000);
        };
        step(160);
        expect(body.enterForm("enterSolo", { priority: 0 })).toBe(true);
        for (let i = 0; i < 4; i += 1) step(16);
        expect(body.snapshot().formPhase).toBe("enter");
        const beforeSolo = targetNorm(rt, "HeadLine.y");
        // 进入形时 playful 显示刚从静止起步，capture（实际显示）≈0.08 在低位；enter 目标≈0.70 由路径/基准给出。
        expect(beforeSolo).toBeGreaterThan(0.6);
        expect(actualNorm(rt, "HeadLine.y")).toBeLessThan(0.25);

        expect(body.setSoloLayer("posture")).toBe(true);
        for (let i = 0; i < 20; i += 1) step(16);
        expect(body.snapshot().form).toBeNull();
        // 独显 posture 把显示拉到另一基线（高位≈+1）。
        const soloBaseline = actualNorm(rt, "HeadLine.y");
        expect(soloBaseline).toBeGreaterThan(0.6);

        expect(body.setSoloLayer(null)).toBe(true);
        step(16);
        expect(body.snapshot().form).toBe("enterSolo");
        expect(body.snapshot().formPhase).toBe("enter");
        const afterSolo = targetNorm(rt, "HeadLine.y");
        // 新 capture = soloBaseline（≈+1）→ enter 目标被锚回高位（≈1.0，实测 1）；
        // 旧实现沿用进入形时的旧 capture（≈0.08）→ 目标停在 0.714 附近，与独显显示不连续。
        expect(afterSolo).toBeGreaterThan(0.9);
        expect(afterSolo).toBeGreaterThan(beforeSolo + 0.2);
    });
});
