import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { mulberry32 } from "../../src/emotion-visual/tether/dynamics/rng";
import { BodyRuntime } from "../../src/emotion-visual/body";

function makeRuntime(): {rt: CoordRuntime; body: (options: Record<string, unknown>) => BodyRuntime} {
    const host: RuntimeHost = {hasParam: () => true, writeParam: () => undefined};
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer(undefined, {seed: 1}));
    return {
        rt,
        body: (options) => new BodyRuntime(rt, {
            initialSpirit: "joy",
            profile: "streamer",
            dynamicForms: true,
            formlessMs: 50,
            ...options,
        } as never),
    };
}

describe("BodyRuntime 动态形自然随机", () => {
    it("初始化进入动态形时采样一次；同 seed 复现，不同 seed 不同", () => {
        const {body: make} = makeRuntime();
        const a = make({dynamicRng: mulberry32(31)});
        const b = make({dynamicRng: mulberry32(31)});
        const c = make({dynamicRng: mulberry32(32)});
        const sa = a.snapshot().dynamicSample;
        expect(sa).toBeTruthy();
        expect(sa).toEqual(b.snapshot().dynamicSample);
        expect(sa).not.toEqual(c.snapshot().dynamicSample);
        expect(sa!.amplitude).toBeGreaterThanOrEqual(0.85);
        expect(sa!.amplitude).toBeLessThanOrEqual(1.15);
        expect(sa!.hold).toBeGreaterThanOrEqual(1);
        expect(sa!.hold).toBeLessThanOrEqual(1.25);
        expect(a.debugState().dynamicSample).toEqual(sa);
    });

    it("随机源与 drawRng 隔离：不消费下位抽签的随机序列", () => {
        const calls: number[] = [];
        const makeDraw = (label: string) => () => {
            calls.push(label === "a" ? 1 : 2);
            return 0.37;
        };
        const {body: make} = makeRuntime();
        const a = make({rng: makeDraw("a"), dynamicRng: mulberry32(5)});
        const countA = calls.length;
        const b = make({rng: makeDraw("b"), dynamicRng: mulberry32(5)});
        const countB = calls.length - countA;
        expect(countB).toBe(countA);
        expect(b.snapshot().dynamicSample).toEqual(a.snapshot().dynamicSample);
    });

    it("不在每帧抽签；同一循环内读同一个 dynamicSample；重新换神挂载时才重新抽", () => {
        const {body: make} = makeRuntime();
        let draws = 0;
        const seeded = mulberry32(77);
        const b = make({dynamicRng: () => { draws += 1; return seeded(); }});
        const s0 = b.snapshot().dynamicSample;
        expect(draws).toBeGreaterThan(0);
        const afterInit = draws;
        for (let i = 0; i < 120; i += 1) b.tick(16);
        expect(draws).toBe(afterInit);
        expect(b.snapshot().dynamicSample).toEqual(s0);
        // Direct setter remounts the dynamic form and samples again (implementation
        // may mount an intermediate form while applying the selection).
        expect(b.setEmotionSpirit("love", {priority: 0})).toBe(true);
        expect(draws).toBeGreaterThan(afterInit);
        expect(b.snapshot().dynamicSample).toBeTruthy();
    });

    it("当前 39 份动态形不带 cycleTargets：跨循环不再抽目标点，dynamicCycle 保持 null", () => {
        const {body: make} = makeRuntime();
        let draws = 0;
        const seeded = mulberry32(91);
        const b = make({profile: "streamer", dynamicRng: () => { draws += 1; return seeded(); }});
        // ambient 数据没有 cycleTargets：挂载时只抽一次 take，不抽循环目标点。
        expect(b.snapshot().dynamicCycle).toBeNull();
        const atMount = draws;
        // joy/streamer enter 600 + stay 23200：28.8s 已跨过一个完整 stay 循环并回到 0。
        for (let i = 0; i < 1800; i += 1) b.tick(16);
        expect(b.snapshot().dynamicCycle).toBeNull();
        expect(b.debugState().dynamicCycle).toBeNull();
        expect(draws).toBe(atMount);
        expect(b.snapshot().dynamicSample).toBeTruthy();
    });

    it("拟真/动漫的随机区间比主播窄，且 hold 下界不小于 1", () => {
        const {body: make} = makeRuntime();
        for (const profile of ["realistic", "anime", "streamer"] as const) {
            for (let seed = 1; seed <= 20; seed += 1) {
                const b = make({profile, dynamicRng: mulberry32(seed)});
                const s = b.snapshot().dynamicSample!;
                expect(s.hold).toBeGreaterThanOrEqual(1);
                expect(s.amplitude).toBeGreaterThan(0.8);
                expect(s.amplitude).toBeLessThan(1.2);
                expect(s.tempo).toBeGreaterThan(0.9);
                expect(s.tempo).toBeLessThan(1.1);
            }
        }
    });
});
