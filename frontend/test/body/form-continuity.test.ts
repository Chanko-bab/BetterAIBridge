import { describe, expect, it } from "vitest";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import { DEBUG_EMOTION_KEYS } from "../../src/emotion-visual/body/shared/debug-emotion";
import {
    compileLibraryDynamic,
    compileLibraryForm,
    listLibraryActions,
    pathDurationMs,
} from "../../src/emotion-visual/body/forms/form-library";
import { retimePath } from "../../src/emotion-visual/body/forms/form-plan";
import type { FormPath, FormSpec } from "../../src/emotion-visual/body/shared/types";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { DynamicsLayer, type ProfileName } from "../../src/emotion-visual/tether/dynamics";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";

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

const PROFILES: ProfileName[] = ["realistic", "anime", "streamer"];
const SPIRITS = [...DEBUG_EMOTION_KEYS, "calm"];

function edgeValue(path: FormPath | undefined, key: string, edge: "start" | "end"): number {
    const curve = path?.[key];
    if (!curve || curve.length === 0) return 0;
    return edge === "start" ? curve[0].value : curve[curve.length - 1].value;
}

function phaseGap(pathA: FormPath | undefined, pathB: FormPath | undefined, key: string): number {
    return Math.abs(edgeValue(pathA, key, "end") - edgeValue(pathB, key, "start"));
}

function* allPathKeys(form: FormSpec): Generator<string> {
    const keys = new Set<string>();
    for (const phase of [form.enter, form.stay, form.exit]) {
        for (const key of Object.keys(phase?.path ?? {})) keys.add(key);
    }
    for (const key of keys) yield key;
}

function durationOf(form: FormSpec, phase: "enter" | "stay" | "exit"): number {
    if (phase === "stay") return form.stay?.durationMs ?? 0;
    return form[phase]?.how?.durationMs ?? 0;
}

function boundaryProblems(form: FormSpec, label: string): string[] {
    const problems: string[] = [];
    for (const phase of ["enter", "stay", "exit"] as const) {
        const path = form[phase]?.path;
        const expected = durationOf(form, phase);
        if (!path) {
            if (expected > 0) problems.push(`${label} ${phase}: 缺少 path，但相位时长 ${expected}ms`);
            continue;
        }
        const actual = pathDurationMs(path);
        if (Math.abs(actual - expected) > 1e-3) {
            problems.push(`${label} ${phase}: path ${actual}ms != 相位 ${expected}ms`);
        }
    }
    for (const key of allPathKeys(form)) {
        // 眼线是允许的跳眼通道；其余提线在相位边界不得有断点。
        if (key.startsWith("EyeLine.")) continue;
        const gaps: Array<[string, number]> = [
            ["enter→stay", phaseGap(form.enter?.path, form.stay?.path, key)],
            ["stay→exit", phaseGap(form.stay?.path, form.exit?.path, key)],
        ];
        if ((form.mode ?? "offset") === "offset") {
            // MouthLine.open 在形库数据中本身就是以 -1 表示闭合的绝对嘴型通道，
            // 其余 offset 通道退出收敛到 0。两者都必须回到各自的静息值。
            const rest = key === "MouthLine.open" ? -1 : 0;
            gaps.push([`exit→rest(${rest})`, Math.abs(edgeValue(form.exit?.path, key, "end") - rest)]);
        }
        for (const [edge, gap] of gaps) {
            if (gap > 1e-3) problems.push(`${label} ${edge} ${key}: gap=${gap.toFixed(6)}`);
        }
    }
    if (form.stay?.loop) {
        for (const key of Object.keys(form.stay.path ?? {})) {
            if (key.startsWith("EyeLine.")) continue;
            const gap = Math.abs(edgeValue(form.stay.path, key, "start") - edgeValue(form.stay.path, key, "end"));
            if (gap > 1e-3) problems.push(`${label} stay loop ${key}: gap=${gap.toFixed(6)}`);
        }
    }
    return problems;
}

describe("全量形相位边界与时长一致性", () => {
    it("所有动作/说话编译后相位时长与位置连续", () => {
        const problems: string[] = [];
        for (const profile of PROFILES) {
            const actions = listLibraryActions(profile, null, { ignorePolicy: true });
            expect(actions.length).toBeGreaterThan(0);
            for (const action of actions) {
                const compiled = compileLibraryForm("action", action.id, profile, null, { ignorePolicy: true });
                if (!compiled) {
                    problems.push(`${profile}/${action.id}: 调试放开策略仍无法编译`);
                    continue;
                }
                problems.push(...boundaryProblems(compiled.form, `${profile}/${action.id}`));
            }
            const speech = compileLibraryForm("speech", "speech", profile, null);
            expect(speech).not.toBeNull();
            if (speech) problems.push(...boundaryProblems(speech.form, `${profile}/speech`));
            // 带神策略/档位修饰的样本：覆盖每档每个神的说话形与一个动作形。
            for (const spirit of SPIRITS) {
                const spiritSpeech = compileLibraryForm("speech", "speech", profile, spirit);
                if (spiritSpeech) problems.push(...boundaryProblems(spiritSpeech.form, `${profile}/${spirit}/speech`));
                const spiritAction = compileLibraryForm("action", "small_nod", profile, spirit, { ignorePolicy: true });
                if (spiritAction) problems.push(...boundaryProblems(spiritAction.form, `${profile}/${spirit}/small_nod`));
            }
        }
        expect(problems, problems.slice(0, 20).join("\n")).toEqual([]);
    });

    it("13 神×三档动态形相位时长一致且边界无断点", () => {
        const problems: string[] = [];
        for (const profile of PROFILES) {
            for (const spirit of SPIRITS) {
                const compiled = compileLibraryDynamic(spirit, profile, spirit);
                if (!compiled) {
                    problems.push(`${profile}/${spirit}: 动态形无法编译`);
                    continue;
                }
                problems.push(...boundaryProblems(compiled.form, `${profile}/${spirit}`));
            }
        }
        expect(problems, problems.slice(0, 20).join("\n")).toEqual([]);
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
        step(body, rt);
        const second = normalizedState(rt);
        expect(maxDelta(first, second)).toBeGreaterThan(0);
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
        // 前景形结束后还会走一段换神无形过渡：非眼/视线提线也必须连续，
        // 不能从愤怒表情直接掉到 rest 再弹到喜悦表情。
        let transitionPrev = normalizedState(rt);
        let transitionMax = 0;
        for (let i = 0; i < 120; i += 1) {
            step(body, rt);
            const next = normalizedState(rt);
            transitionMax = Math.max(transitionMax, maxDelta(transitionPrev, next));
            transitionPrev = next;
        }
        expect(transitionMax).toBeLessThan(0.08);
        for (let i = 0; i < 200; i += 1) step(body, rt);
        expect(body.snapshot().emotionSpirit).toBe("joy");
    });
});
