import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import { buildSpeechPlan, speechPlanAt } from "../../src/emotion-visual/body/runtime/speech-plan";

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

function target(rt: CoordRuntime, line: string, dof: string): number {
    const state = rt.targetState()[line as keyof ReturnType<CoordRuntime["targetState"]>] as Record<string, number> | undefined;
    return state?.[dof] ?? 0;
}
const RANGE: Record<string, number> = {
    "HeadLine.x": 30, "HeadLine.y": 20,
    "BodyLine.x": 30, "BodyLine.y": 20,
    "CaptureLine.x": 40, "CaptureLine.y": 20,
    "EyeLine.x": 28, "EyeLine.y": 18,
};

function setup(dynamicForms: boolean) {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms, rng: () => 0.5 });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return { body, rt };
}

const CUE = {
    id: "voice-test-1",
    text: "你今天开心吗？……哈哈，真的真的太好了！",
    durationMs: 8000,
    segmentIndex: 0,
    segmentCount: 1,
};

describe("文本说话行为层（BodyRuntime 集成）", () => {
    it("有 cue 时以文本行为计划覆盖动态层，说话目标 = 姿态基线 + 当前计划 offset", () => {
        const a = setup(true);
        let clock = 0;
        expect(a.body.setSpeechAudio(fakeAnalyser(0.4), true, CUE, () => clock)).toBe(true);
        // 推进 600ms：enter 完成、计划时间按真实播放时钟取样。
        for (let i = 0; i < 60; i += 1) {
            clock += 10;
            a.body.tick(10);
            a.rt.tick(0.01);
        }
        const snap = a.body.snapshot();
        expect(snap.speechBehavior).toMatchObject({ active: true, phase: "stay", atMs: 600 });
        expect(snap.speechBehavior!.kind).toBeTruthy();
        expect(snap.speechBehavior!.units).toBeGreaterThan(1);
        expect(snap.dynamicMode?.modeId).toBeTruthy();
        expect(snap.dynamicMode?.spiritId).toBe("joy");

        const plan = buildSpeechPlan(CUE, { profile: "anime", spiritId: "joy", seed: 0 });
        const sample = speechPlanAt(plan, 600, 0.78 + 0.22 * snap.speechOverlay!.energy)!;
        expect(sample).not.toBeNull();
        const baseline: Record<string, number> = {};
        for (const [line, dof] of [["HeadLine", "y"], ["BodyLine", "x"], ["CaptureLine", "y"], ["EyeLine", "x"]] as const) {
            const key = `${line}.${dof}`;
            baseline[key] = target(a.rt, line, dof)
                - Math.max(-1, Math.min(1, sample.offsets[key] ?? 0)) * RANGE[key];
        }
        // 再推进 400ms：动态层自身仍在走，但说话目标必须始终等于同一「基线 + 新计划 offset」。
        for (let i = 0; i < 40; i += 1) {
            clock += 10;
            a.body.tick(10);
            a.rt.tick(0.01);
        }
        const snap2 = a.body.snapshot();
        const sample2 = speechPlanAt(plan, 1000, 0.78 + 0.22 * snap2.speechOverlay!.energy)!;
        expect(snap2.speechBehavior!.kind).toBe(sample2.unit.kind);
        for (const [line, dof] of [["HeadLine", "y"], ["BodyLine", "x"], ["CaptureLine", "y"], ["EyeLine", "x"]] as const) {
            const key = `${line}.${dof}`;
            const rebuiltBase = target(a.rt, line, dof)
                - Math.max(-1, Math.min(1, sample2.offsets[key] ?? 0)) * RANGE[key];
            expect(rebuiltBase, `${line}.${dof} base`).toBeCloseTo(baseline[key], 4);
        }
    });

    it("动作打断：说话形退出；动作期间嘴型/表情继续；动作完成后从动作终点重新 enter，按当前文本位置选下一行为", () => {
        const a = setup(true);
        let clock = 0;
        expect(a.body.setSpeechAudio(fakeAnalyser(0.4), true, CUE, () => clock)).toBe(true);
        for (let i = 0; i < 80; i += 1) {
            clock += 10;
            a.body.tick(10);
            a.rt.tick(0.01);
        }
        expect(a.body.snapshot().speechBehavior).toMatchObject({ active: true, phase: "stay" });
        expect(a.body.snapshot().mouthOwner).toBe("tts");
        const plan = buildSpeechPlan(CUE, { profile: "anime", spiritId: "joy", seed: 0 });

        // 动作打断说话形。
        expect(a.body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(a.body.snapshot().libraryForm?.kind).toBe("action");
        expect(a.body.snapshot().speechBehavior?.phase).toBe("exited");
        expect(a.body.snapshot().speechBehavior?.active).toBe(false);
        // 动作期间：TTS 嘴型和语音仍继续；说话层只停在 exited（不带旧进度回归）。
        expect(a.body.snapshot().speechActive).toBe(true);
        expect(a.body.snapshot().mouthOwner).toBe("tts");
        let reentry: ReturnType<BodyRuntime["snapshot"]> | null = null;
        for (let i = 0; i < 500 && !reentry; i += 1) {
            clock += 10;
            a.body.tick(10);
            a.rt.tick(0.01);
            if (a.body.snapshot().libraryForm === null) reentry = a.body.snapshot();
        }
        expect(reentry).not.toBeNull();
        const snap = reentry!;
        expect(snap.libraryForm).toBeNull();
        expect(snap.speechBehavior).toMatchObject({ active: true, phase: "enter" });
        expect(snap.speechBehavior!.atMs).toBe(clock);
        expect(snap.speechBehavior!.kind).toBe(speechPlanAt(plan, clock)!.unit.kind);
        // 从动作终点进入：下一帧目标贴近动作结束的展示值，不跳回旧说话进度。
        const before = snap.speechBehavior!.enterProgress;
        expect(before).toBeLessThan(0.2);
        // 再推进到 enter 完成，说话目标恢复为基线 + 当前文本计划 offset。
        for (let i = 0; i < 30; i += 1) {
            clock += 10;
            a.body.tick(10);
            a.rt.tick(0.01);
        }
        const after = a.body.snapshot();
        expect(after.speechBehavior).toMatchObject({ active: true, phase: "stay" });
        expect(after.speechBehavior!.atMs).toBe(clock);
        expect(after.speechBehavior!.kind).toBe(speechPlanAt(plan, clock)!.unit.kind);
        // 直接停语音：说话行为层消失，动态立即回归。
        expect(a.body.setSpeechAudio(null, false)).toBe(true);
        expect(a.body.snapshot().speechBehavior).toBeNull();
        expect(a.body.snapshot().speechActive).toBe(false);
    });

    it("换神过渡/无形期间说话形让位，结束后从当前姿态重新 enter；无 cue 预览保留旧兜底", () => {
        const a = setup(true);
        let clock = 0;
        expect(a.body.setSpeechAudio(fakeAnalyser(0.4), true, CUE, () => clock)).toBe(true);
        for (let i = 0; i < 60; i += 1) {
            clock += 10;
            a.body.tick(10);
            a.rt.tick(0.01);
        }
        expect(a.body.snapshot().speechBehavior?.active).toBe(true);
        expect(a.body.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(a.body.snapshot().speechBehavior?.phase).toBe("exited");
        for (let i = 0; i < 200; i += 1) {
            clock += 10;
            a.body.tick(10);
            a.rt.tick(0.01);
        }
        const snap = a.body.snapshot();
        expect(snap.emotionSpirit).toBe("love");
        expect(snap.speechBehavior).toMatchObject({ active: true });
        expect(snap.speechBehavior!.phase).not.toBe("exited");
        expect(snap.speechBehavior!.atMs).toBe(clock);

        // 预览仍走旧 overlay（无 cue、无文本行为层）。
        const p = setup(true);
        expect(p.body.setSpeechActive(true)).toBe(true);
        expect(p.body.snapshot().speechBehavior).toBeNull();
        expect(p.body.snapshot().speechOverlay?.templateId).toBe("speech");
    });
});
