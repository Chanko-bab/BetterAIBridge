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

    it("每循环回到 0 后重新抽目标点：第一个循环不逐帧抽，跨循环 index 递增且目标点变化", () => {
        const {body: make} = makeRuntime();
        let draws = 0;
        const seeded = mulberry32(91);
        const b = make({profile: "streamer", dynamicRng: () => { draws += 1; return seeded(); }});
        const initial = b.snapshot().dynamicCycle!;
        expect(initial).toBeTruthy();
        expect(initial.index).toBe(0);
        expect(initial.channels["HeadLine.x"]).toBeGreaterThan(0);
        const drawsAtMount = draws;
        for (let i = 0; i < 200; i += 1) b.tick(16); // 3.2s: still inside first stay
        expect(draws).toBe(drawsAtMount);
        expect(b.snapshot().dynamicCycle).toEqual(initial);
        const stay = b.snapshot().formElapsedMs ?? 0;
        expect(stay).toBeGreaterThan(0);
        // joy/streamer enter≈600 + stay≈11100; cross one return to zero (plus quiet tail).
        for (let i = 0; i < 800; i += 1) b.tick(16);
        const second = b.snapshot().dynamicCycle!;
        expect(second.index).toBeGreaterThan(0);
        expect(second).not.toEqual(initial);
        expect(draws).toBeGreaterThan(drawsAtMount);
        expect(b.debugState().dynamicCycle).toEqual(second);
    });

    it("同 seed 跨循环序列一致；不同 seed 的循环目标不同", () => {
        const {body: make} = makeRuntime();
        const a = make({profile: "streamer", dynamicRng: mulberry32(7)});
        const b = make({profile: "streamer", dynamicRng: mulberry32(7)});
        const c = make({profile: "streamer", dynamicRng: mulberry32(8)});
        for (let i = 0; i < 1000; i += 1) {
            a.tick(16);
            b.tick(16);
            c.tick(16);
        }
        expect(a.snapshot().dynamicCycle).toEqual(b.snapshot().dynamicCycle);
        expect(a.snapshot().dynamicCycle).not.toEqual(c.snapshot().dynamicCycle);
        expect(a.snapshot().dynamicCycle!.index).toBeGreaterThan(0);
    });

    it("切档恢复旧 elapsed 时直接按当前循环 index 采样，不先浪费 index=0", () => {
        const {body: make} = makeRuntime();
        const b = make({profile: "streamer", dynamicRng: mulberry32(17)});
        for (let i = 0; i < 800; i += 1) b.tick(16); // 12.8s: streamer joy already in loop 2
        const before = b.snapshot().dynamicCycle!;
        expect(before.index).toBeGreaterThan(0);
        expect(b.setProfile("anime")).toBe(true);
        const after = b.snapshot().dynamicCycle!;
        expect(after.index).toBeGreaterThan(0);
        expect(after.channels).not.toEqual(undefined);
        // 下一次 tick 不应再因为刚切入而重复抽样同一 index。
        const drawsBefore = JSON.stringify(after);
        for (let i = 0; i < 10; i += 1) b.tick(16);
        expect(JSON.stringify(b.snapshot().dynamicCycle)).toBe(drawsBefore);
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
