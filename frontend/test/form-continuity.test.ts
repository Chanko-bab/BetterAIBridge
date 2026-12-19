import { describe, expect, it } from "vitest";
import { BodyRuntime } from "../src/emotion-visual/body";
import { createDebugEmotionValues } from "../src/emotion-visual/body/debug-emotion";
import { retimePath } from "../src/emotion-visual/body/form-plan";
import type { FormPath } from "../src/emotion-visual/body/types";
import { cs } from "../src/emotion-visual/tether/coordinateSystem";
import { DynamicsLayer } from "../src/emotion-visual/tether/dynamics";
import { CoordRuntime, type RuntimeHost } from "../src/emotion-visual/tether/runtime";

describe("形时间重采样", () => {
    it("retimePath 将关键帧时间缩放到实际相位时长并保留值", () => {
        const path: FormPath = {
            "HeadLine.y": [
                { atMs: 0, value: 0 },
                { atMs: 100, value: 0.8 },
                { atMs: 200, value: 0 },
            ],
        };
        const retimed = retimePath(path, 360)!;
        expect(retimed["HeadLine.y"].map((k) => k.atMs)).toEqual([0, 180, 360]);
        expect(retimed["HeadLine.y"].map((k) => k.value)).toEqual([0, 0.8, 0]);
    });
});

// 眼线与眼睑是允许快速变化的“跳眼/眨眼”通道；其余身体、头、嘴、眉、捕线等
// 在形进入/退出/相位交界/形结束交接时都不得瞬跳。
const CONTINUITY_KEYS = cs.lines.flatMap((line) => line.dofs.map((dof) => `${line.id}.${dof.key}`))
    .filter((key) => !key.startsWith("EyeLine.") && !key.startsWith("LeftEyeLine.") && !key.startsWith("RightEyeLine."));

function normalizedState(rt: CoordRuntime): number[] {
    // 看实际可见值（含动力层输出），而不是提线目标；动力层的呼吸/漂移本来就会贡献目标差。
    const state = rt.state() as unknown as Record<string, Record<string, number>>;
    return CONTINUITY_KEYS.map((key) => {
        const dot = key.indexOf(".");
        const lineId = key.slice(0, dot);
        const dofKey = key.slice(dot + 1);
        const line = cs.lines.find((item) => item.id === lineId);
        const dof = line?.dofs.find((item) => item.key === dofKey);
        if (!dof) return 0;
        const [lo, hi] = dof.range;
        const value = state[lineId]?.[dofKey] ?? 0;
        return ((value - (lo + hi) / 2) / ((hi - lo) / 2)) || 0;
    });
}

function step(body: BodyRuntime, rt: CoordRuntime, ms = 16): void {
    body.tick(ms);
    rt.tick(ms / 1000);
}

function maxDelta(a: number[], b: number[]): number {
    return a.reduce((max, value, index) => Math.max(max, Math.abs(value - (b[index] ?? 0))), 0);
}

function angerWithDynamic(profile: "realistic" | "anime" | "streamer" = "anime") {
    const host: RuntimeHost = { hasParam: () => true, writeParam: () => undefined };
    const rt = new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
    const body = new BodyRuntime(rt, { profile, formlessMs: 50, dynamicForms: true });
    const values = createDebugEmotionValues();
    values.anger = 10000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("anger", { priority: 0 })).toBe(true);
    // 推进到默认动态形 firm_breath 的停留段，让动态偏移真实存在。
    for (let i = 0; i < 80; i += 1) step(body, rt);
    expect(body.snapshot().formKind).toBe("dynamic");
    expect(body.snapshot().formPhase).toBe("stay");
    return { body, rt };
}

function playUntilActionGone(body: BodyRuntime, rt: CoordRuntime, maxSteps = 400): { max: number; steps: number } {
    let prev = normalizedState(rt);
    let max = 0;
    let frames = 0;
    for (let i = 0; i < maxSteps && body.snapshot().libraryForm; i += 1) {
        step(body, rt);
        const next = normalizedState(rt);
        max = Math.max(max, maxDelta(prev, next));
        prev = next;
        frames += 1;
    }
    return { max, steps: frames };
}

describe("形过渡连续性", () => {
    it("愤怒下播放 chin_raise：进入时不从零起步，整段与回到动态形连续", () => {
        const { body, rt } = angerWithDynamic();
        const before = normalizedState(rt);
        expect(body.enterLibraryAction("chin_raise", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().form?.startsWith("lib_action_chin_raise")).toBe(true);
        step(body, rt);
        const first = normalizedState(rt);
        expect(maxDelta(before, first)).toBeLessThan(0.08);
        let prev = first;
        let max = 0;
        for (let i = 0; i < 400 && body.snapshot().libraryForm; i += 1) {
            step(body, rt);
            const next = normalizedState(rt);
            max = Math.max(max, maxDelta(prev, next));
            prev = next;
        }
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().formKind).toBe("dynamic");
        expect(max).toBeLessThan(0.08);
    });

    it("动作停留中取消：退出段不跳变", () => {
        const { body, rt } = angerWithDynamic();
        expect(body.enterLibraryAction("chin_raise", { priority: 0, ignorePolicy: true })).toBe(true);
        for (let i = 0; i < 30; i += 1) step(body, rt);
        expect(body.snapshot().formPhase).toBe("stay");
        const prev = normalizedState(rt);
        expect(body.cancelForm()).toBe(true);
        step(body, rt);
        expect(maxDelta(prev, normalizedState(rt))).toBeLessThan(0.08);
        const result = playUntilActionGone(body, rt);
        expect(result.max).toBeLessThan(0.08);
        expect(body.snapshot().libraryForm).toBeNull();
    });

    it("动作停留中请求换神：退出段不跳变，前景结束后仍切到目标神", () => {
        const { body, rt } = angerWithDynamic();
        expect(body.enterLibraryAction("chin_raise", { priority: 0, ignorePolicy: true })).toBe(true);
        for (let i = 0; i < 30; i += 1) step(body, rt);
        expect(body.snapshot().formPhase).toBe("stay");
        const prev = normalizedState(rt);
        expect(body.requestEmotionSpirit("joy", { priority: 0 })).toBe(true);
        step(body, rt);
        expect(maxDelta(prev, normalizedState(rt))).toBeLessThan(0.08);
        const result = playUntilActionGone(body, rt);
        expect(result.max).toBeLessThan(0.08);
        expect(body.snapshot().libraryForm).toBeNull();
        for (let i = 0; i < 200; i += 1) step(body, rt);
        expect(body.snapshot().emotionSpirit).toBe("joy");
    });
});
