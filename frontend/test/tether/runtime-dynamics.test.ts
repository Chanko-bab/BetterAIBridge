import { describe, expect, it, vi } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import type { DofCalib } from "../../src/emotion-visual/tether/core/coordinateSystem";

function fakeHost(): { host: RuntimeHost; values: Map<string, number> } {
    const values = new Map<string, number>();
    return {
        values,
        host: {
            hasParam: () => true,
            writeParam: (id, value) => values.set(id, value),
        },
    };
}

describe("CoordRuntime × 动态拟真", () => {
    it("没有动态层时保持旧语义：目标即输出", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host);
        rt.setMany({ HeadLine: { x: 12 } });
        rt.tick();
        expect(rt.state().HeadLine.x).toBe(12);
    });

    it("静止时嘴型默认闭合，不被写成半张", () => {
        const { host, values } = fakeHost();
        const rt = new CoordRuntime(host);
        rt.tick();
        expect(values.get("ParamMouthOpenY")).toBeCloseTo(0, 6);
    });

    it("动态层下语义目标经弹簧下落，不在一帧内跳到目标", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        rt.setMany({ HeadLine: { x: 24 } });
        expect(rt.state().HeadLine.x).toBe(0);
        rt.tick(1 / 60);
        const first = rt.state().HeadLine.x;
        expect(Math.abs(first)).toBeLessThan(3);
        for (let i = 0; i < 120; i++) rt.tick(1 / 60);
        expect(rt.state().HeadLine.x).toBeGreaterThan(18);
    });

    it("人工接管关闭动态层后输出冻结，重新开启从当前姿态继续", () => {
        const { host, values } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        rt.setMany({ HeadLine: { x: 20 } });
        for (let i = 0; i < 30; i++) rt.tick(1 / 60);
        const frozen = rt.state().HeadLine.x;
        rt.setDynamicsEnabled(false);
        for (let i = 0; i < 30; i++) rt.tick(1 / 60);
        expect(rt.state().HeadLine.x).toBeCloseTo(frozen, 9);
        rt.setDynamicsEnabled(true);
        rt.tick(1 / 60);
        expect(Math.abs(rt.state().HeadLine.x - frozen)).toBeLessThan(1);
        expect(rt.debugDynamics()?.enabled).toBe(true);
        expect(values.size).toBeGreaterThan(0);
    });

    it("驱动关掉后常驻残差收回语义目标", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        for (let i = 0; i < 180; i++) rt.tick(1 / 60);
        rt.setDriversEnabled(false);
        for (let i = 0; i < 180; i++) rt.tick(1 / 60);
        const dbg = rt.debugDynamics();
        expect(dbg?.drivers["breath"]).toEqual({ value: 0 });
        expect(Math.abs(rt.state().BreathLine.y)).toBeLessThan(0.5);
    });

    it("authority=0 可锁住单个 DOF 的自主残差", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        rt.setDynamicsAuthority({ "BreathLine.y": 0 });
        for (let i = 0; i < 120; i++) rt.tick(1 / 60);
        expect(rt.debugDynamics()?.residual["BreathLine.y"] ?? 0).toBe(0);
    });

    it("滑条直写会把弹簧钉到该值，不会被下一帧弹回", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        rt.setDof("HeadLine", "x", 15);
        const afterWrite = rt.state().HeadLine.x;
        rt.tick(1 / 60);
        expect(Math.abs(rt.state().HeadLine.x - afterWrite)).toBeLessThan(1.5);
    });

    it("切档位只影响动态响应，不改变语义目标", () => {
        const { host } = fakeHost();
        const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
        rt.setMany({ HeadLine: { x: 18 } });
        rt.setDynamicsProfile("anime");
        rt.tick(1 / 60);
        const anime = rt.debugDynamics()?.values["HeadLine.x"] ?? 0;
        rt.setDynamicsProfile("realistic");
        rt.tick(1 / 60);
        expect(rt.targetState().HeadLine.x).toBe(18);
        expect(rt.debugDynamics()?.profile).toBe("realistic");
        expect(Number.isFinite(anime)).toBe(true);
    });

    it("标定替换后立刻用新映射写参", () => {
        const { host, values } = fakeHost();
        const rt = new CoordRuntime(host);
        const calib: Record<string, DofCalib> = {
            "HeadLine.x": { e: 0, f: 0.5, g: 1, pol: 1 },
        };
        rt.setCalib(calib);
        rt.setMany({ HeadLine: { x: 0 } });
        rt.tick();
        expect(rt.calibrated).toBe(true);
        expect(values.get("ParamAngleX")).toBeCloseTo(0.5, 6);
    });

    it("motionChainGain 默认 1，setter 将值截断到 0..2", () => {
        const { host } = fakeHost();
        const layer = new DynamicsLayer();
        const step = vi.spyOn(layer, "step");
        const rt = new CoordRuntime(host, undefined, undefined, {}, layer);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionChainGain).toBe(1);
        rt.setDynamicsMotionGain(0.5);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionChainGain).toBe(0.5);
        rt.setDynamicsMotionGain(9);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionChainGain).toBe(2);
        rt.setDynamicsMotionGain(-3);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionChainGain).toBe(0);
        rt.setDynamicsMotionGain(Number.NaN);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionChainGain).toBe(1);
    });

    it("motionHeadGain 默认 1，setter 截断到 0..1，非有限值回 1", () => {
        const { host } = fakeHost();
        const layer = new DynamicsLayer();
        const step = vi.spyOn(layer, "step");
        const rt = new CoordRuntime(host, undefined, undefined, {}, layer);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionHeadGain).toBe(1);
        expect(step.mock.calls.at(-1)?.[1]?.headBand).toBeUndefined();
        expect(rt.debugDynamics()?.motionHeadGain).toBe(1);
        expect(rt.debugDynamics()?.headBand).toBeNull();
        const frame = step.mock.results.at(-1)?.value;
        expect(rt.debugDynamics()?.values["HeadLine.x"]).toBe(frame.values["HeadLine.x"]);
        rt.setDynamicsMotionHeadGain(0.25);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionHeadGain).toBe(0.25);
        expect(rt.debugDynamics()?.motionHeadGain).toBe(0.25);
        rt.setDynamicsMotionHeadGain(9);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionHeadGain).toBe(1);
        expect(rt.debugDynamics()?.motionHeadGain).toBe(1);
        rt.setDynamicsMotionHeadGain(-1);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionHeadGain).toBe(0);
        expect(rt.debugDynamics()?.motionHeadGain).toBe(0);
        rt.setDynamicsMotionHeadGain(Number.NaN);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.motionHeadGain).toBe(1);
        expect(rt.debugDynamics()?.motionHeadGain).toBe(1);
    });

    it("headBand 传入 step 与 snap，null 清除，debugDynamics 同步当前值", () => {
        const { host } = fakeHost();
        const layer = new DynamicsLayer();
        const step = vi.spyOn(layer, "step");
        const snap = vi.spyOn(layer, "snap");
        const rt = new CoordRuntime(host, undefined, undefined, {}, layer);
        const band = { x: { min: -0.1, max: 0.1 }, y: { min: -0.2, max: 0.2 } };
        rt.setDynamicsHeadBand(band);
        // lastDynamics 为空时走回退分支，也要带上当前值。
        const beforeTick = rt.debugDynamics();
        expect(beforeTick?.motionHeadGain).toBe(1);
        expect(beforeTick?.headBand).toEqual(band);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.headBand).toEqual(band);
        expect(rt.debugDynamics()?.headBand).toEqual(band);
        rt.setDynamicsHeadBand(null);
        expect(rt.debugDynamics()?.headBand).toEqual(band);
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.headBand).toBeUndefined();
        expect(rt.debugDynamics()?.headBand).toBeNull();
        // 清空后再次开启时，snapDynamics 也不再传 headBand。
        snap.mockClear();
        rt.setDynamicsEnabled(false);
        rt.setDynamicsEnabled(true);
        expect(snap.mock.calls.at(-1)?.[1]).toBeUndefined();
    });

    it("setDynamicsHeadBand 丢弃非有限、空轴与 min>max 的轴，零宽带保留", () => {
        const { host } = fakeHost();
        const layer = new DynamicsLayer();
        const step = vi.spyOn(layer, "step");
        const rt = new CoordRuntime(host, undefined, undefined, {}, layer);
        rt.setDynamicsHeadBand({ x: { min: Number.NaN, max: 0.1 }, y: { min: -0.2, max: 0.2 } });
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.headBand).toEqual({ y: { min: -0.2, max: 0.2 } });
        expect(rt.debugDynamics()?.headBand).toEqual({ y: { min: -0.2, max: 0.2 } });
        rt.setDynamicsHeadBand({
            x: {} as { min: number; max: number },
            y: { min: Number.POSITIVE_INFINITY, max: 0.2 },
        });
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.headBand).toBeUndefined();
        expect(rt.debugDynamics()?.headBand).toBeNull();
        rt.setDynamicsHeadBand({ x: { min: 0.3, max: 0.1 } });
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.headBand).toBeUndefined();
        rt.setDynamicsHeadBand({ x: { min: 0.1, max: 0.1 } });
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.headBand).toEqual({ x: { min: 0.1, max: 0.1 } });
        expect(rt.debugDynamics()?.headBand).toEqual({ x: { min: 0.1, max: 0.1 } });
        rt.setDynamicsHeadBand({});
        rt.tick(1 / 60);
        expect(step.mock.calls.at(-1)?.[1]?.headBand).toBeUndefined();
        expect(rt.debugDynamics()?.headBand).toBeNull();
    });

    it("resetDynamics 把 headBand 传给 snap，重新钉住头线并立即停在带内", () => {
        const { host } = fakeHost();
        const layer = new DynamicsLayer();
        const snap = vi.spyOn(layer, "snap");
        const rt = new CoordRuntime(host, undefined, undefined, {}, layer);
        rt.setMany({ HeadLine: { x: 12 } });
        for (let i = 0; i < 120; i += 1) rt.tick(1 / 60);
        expect(rt.state().HeadLine.x).toBeGreaterThan(9);
        const band = { x: { min: -0.1, max: 0.1 } };
        rt.setDynamicsHeadBand(band);
        snap.mockClear();
        rt.resetDynamics();
        expect(snap).toHaveBeenCalledTimes(1);
        expect(snap.mock.calls.at(-1)?.[1]).toEqual(band);
        rt.tick(1 / 60);
        const x = rt.state().HeadLine.x;
        expect(x).toBeGreaterThan(2.9);
        expect(x).toBeLessThanOrEqual(3.000001);
        const dbg = rt.debugDynamics();
        expect(dbg?.values["HeadLine.x"]).toBeLessThanOrEqual(0.1 + 1e-9);
        expect(dbg?.desired["HeadLine.x"]).toBeLessThanOrEqual(0.1 + 1e-9);
        expect(dbg?.headBand).toEqual(band);
    });

    it("直写层在动态层之后覆盖输出，debugDynamics 反映最终值而非带内值", () => {
        const { host } = fakeHost();
        const layer = new DynamicsLayer();
        const rt = new CoordRuntime(host, undefined, undefined, {}, layer);
        const band = { x: { min: -0.1, max: 0.1 } };
        rt.setDynamicsHeadBand(band);
        rt.setDirectNorms({ "HeadLine.x": 0.9 });
        rt.tick(1 / 60);
        const dbg = rt.debugDynamics();
        expect(dbg?.values["HeadLine.x"]).toBeCloseTo(0.9, 6);
        expect(dbg?.values["HeadLine.x"]).toBeGreaterThan(0.1);
        expect(rt.state().HeadLine.x).toBeCloseTo(27, 6);
        expect(dbg?.desired["HeadLine.x"]).toBeLessThanOrEqual(0.1 + 1e-9);
        expect(dbg?.headBand).toEqual(band);
    });

    it("动态层关闭时 debugDynamics 回退分支也带当前 motionHeadGain/headBand", () => {
        const { host } = fakeHost();
        const layer = new DynamicsLayer();
        const rt = new CoordRuntime(host, undefined, undefined, {}, layer);
        rt.setDynamicsMotionHeadGain(0.4);
        rt.setDynamicsHeadBand({ x: { min: -0.1, max: 0.1 } });
        rt.setDynamicsEnabled(false);
        rt.tick(1 / 60);
        const dbg = rt.debugDynamics();
        expect(dbg?.enabled).toBe(false);
        expect(dbg?.motionHeadGain).toBe(0.4);
        expect(dbg?.headBand).toEqual({ x: { min: -0.1, max: 0.1 } });
        expect(new CoordRuntime(host).debugDynamics()).toBeNull();
    });
});
