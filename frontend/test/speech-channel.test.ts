import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../src/emotion-visual/tether/runtime";
import { DynamicsLayer } from "../src/emotion-visual/tether/dynamics";
import { BodyRuntime } from "../src/emotion-visual/body";
import { createDebugEmotionValues } from "../src/emotion-visual/body/debug-emotion";
import { previewMouthLevel, SPEECH_PREVIEW } from "../src/emotion-visual/body/speech-layer";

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

function geometry(rt: CoordRuntime, line: string, dof: string): number {
    const state = rt.targetState()[line as keyof ReturnType<CoordRuntime["targetState"]>] as Record<string, number> | undefined;
    return state?.[dof] ?? 0;
}

function speakingBody() {
    const rt = fakeRuntime();
    // 固定下位抽签随机源：同一用例里的 a/b 对照必须落到同一组下位神（否则 HeadLine.y 静息基线不同）。
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true, rng: () => 0.5 });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return { body, rt };
}

describe("说话双槽", () => {
    it("纯函数预览嘴型在 0.11..0.56 间按 320ms 周期变化", () => {
        const at = (elapsedMs: number) => previewMouthLevel({ elapsedMs } as never);
        expect(SPEECH_PREVIEW).toEqual({ periodMs: 320, minOpen: 0.11, maxOpen: 0.56 });
        expect(at(0)).toBeCloseTo(0.11, 6);
        expect(at(160)).toBeCloseTo(0.56, 6);
        expect(at(80)).toBeCloseTo(0.335, 6);
        expect(at(320)).toBeCloseTo(0.11, 6);
        expect(at(400)).toBeCloseTo(at(80), 8);
        for (const t of [0, 17, 63, 159, 160, 250, 319, 320, 777]) {
            const v = at(t);
            expect(v).toBeGreaterThanOrEqual(0.11 - 1e-9);
            expect(v).toBeLessThanOrEqual(0.56 + 1e-9);
        }
    });

    it("真实 TTS 与调试预览分槽，互不覆盖；source 按 TTS 优先", () => {
        const { body } = speakingBody();
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview" });
        expect(body.previewMouthLevel()).not.toBeNull();

        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts" });

        // 停 TTS 不清预览；停预览不清 TTS
        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "preview" });
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.setSpeechActive(false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts", speechOverlay: { templateId: "speech" } });

        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot()).toMatchObject({ speechActive: false, speechSource: "none" });
        expect(body.snapshot().speechOverlay).toBeUndefined();
        expect(body.previewMouthLevel()).toBeNull();
    });
});

/** 真实帧管线：body 与 tether 同帧推进；默认给足 224ms > 220ms，让说话身体增益从 0 线性淡入到 1。 */
function advance(body: BodyRuntime, rt: CoordRuntime, ms: number, frameMs = 16): void {
    let left = ms;
    while (left > 0) {
        const dt = Math.min(frameMs, left);
        body.tick(dt);
        rt.tick(dt / 1000);
        left -= dt;
    }
}

function stepPair(a: BodyRuntime, rtA: CoordRuntime, b: BodyRuntime, rtB: CoordRuntime, ms: number): void {
    a.tick(ms);
    rtA.tick(ms / 1000);
    b.tick(ms);
    rtB.tick(ms / 1000);
}

function gainOf(body: BodyRuntime): number {
    return body.debugState().speechBodyGain as number;
}

function lowValues() {
    const low = createDebugEmotionValues();
    for (const key of Object.keys(low) as Array<keyof typeof low>) low[key] = 4900;
    return low;
}

describe("说话 × 前景动作（speechBodyGain）", () => {
    it("无前景形时完整叠加；动作开始 120ms 内淡出到 0，期间头线不被说话带偏", () => {
        const { body: a, rt: rtA } = speakingBody();
        const { body: b, rt: rtB } = speakingBody();
        expect(a.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        advance(a, rtA, 224);
        advance(b, rtB, 224);
        expect(gainOf(a)).toBe(1);
        const baseY = geometry(rtA, "HeadLine", "y");
        expect(Math.abs(baseY - geometry(rtB, "HeadLine", "y"))).toBeGreaterThan(0.001);

        expect(a.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(b.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        stepPair(a, rtA, b, rtB, 16);
        const fadeMid = gainOf(a);
        expect(fadeMid).toBeGreaterThan(0.5);
        expect(fadeMid).toBeLessThan(1);
        stepPair(a, rtA, b, rtB, 110);
        expect(gainOf(a)).toBe(0);
        // 淡出完成后说话叠加零增量。动作 enter 起点用 displayedNorms() 捕获（state - overlay*gain），
        // 而动态层弹簧对说话叠加有滞后，capture 会带一点与 overlay 无关的残差；enter 阶段锚定起点，
        // 等 enter 结束、两者都回到同一条动作路径后，有 TTS 的 a 与无说话的 b 头线必须完全一致。
        let guard = 0;
        while ((a.snapshot().formPhase === "enter" || b.snapshot().formPhase === "enter") && guard < 60) {
            stepPair(a, rtA, b, rtB, 16);
            guard += 1;
        }
        expect(a.snapshot().formPhase).not.toBe("enter");
        expect(geometry(rtA, "HeadLine", "y")).toBeCloseTo(geometry(rtB, "HeadLine", "y"), 6);
        expect(Math.abs(geometry(rtA, "HeadLine", "y") - baseY)).toBeGreaterThan(0.001);
        expect(a.snapshot()).toMatchObject({ speechActive: true, speechSource: "tts" });
    });

    it("动作自然 exit 后 220ms 内淡入恢复；动作期间说话叠加为零", () => {
        const { body: a, rt: rtA } = speakingBody();
        const { body: b, rt: rtB } = speakingBody();
        expect(a.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(a.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(b.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        stepPair(a, rtA, b, rtB, 200);
        expect(gainOf(a)).toBe(0);
        let guard = 0;
        while (a.snapshot().libraryForm !== null && guard < 400) {
            stepPair(a, rtA, b, rtB, 16);
            guard += 1;
        }
        expect(a.snapshot().libraryForm).toBeNull();
        expect(b.snapshot().libraryForm).toBeNull();
        stepPair(a, rtA, b, rtB, 110);
        const recovering = gainOf(a);
        expect(recovering).toBeGreaterThan(0.3);
        expect(recovering).toBeLessThan(0.8);
        expect(Math.abs(geometry(rtA, "HeadLine", "y") - geometry(rtB, "HeadLine", "y"))).toBeGreaterThan(0.001);
        stepPair(a, rtA, b, rtB, 120);
        expect(gainOf(a)).toBe(1);
    });

    it("静态核对（独显下位神）暂停说话身体叠加；取消后重新淡入", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        const lower = body.catalog.lowerSpirits!.find((l) =>
            l.emotionId === "disgust" && l.technicalDimension === "expression")!;
        expect(body.setLowerSpirit(lower.id, { priority: 0, staticPose: true })).toBe(true);
        expect(body.snapshot().inspectHold).toBe(true);
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);
        expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
        expect(body.snapshot().inspectHold).toBeFalsy();
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
    });

    it("低态暂停说话身体叠加", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        body.setEmotions(lowValues());
        body.setAutoSpirit(true);
        expect(body.snapshot().lowState).toBe(true);
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);
    });

    it("独显层暂停说话身体叠加；退出独显后 220ms 内淡入恢复", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        expect(body.setSoloLayer("posture")).toBe(true);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);
        expect(body.setSoloLayer(null)).toBe(true);
        body.tick(220);
        expect(gainOf(body)).toBe(1);
    });

    it("换神过渡期间暂停说话身体叠加", () => {
        const { body, rt } = speakingBody();
        body.setSpeechAudio(fakeAnalyser(0.4), true);
        advance(body, rt, 224);
        expect(gainOf(body)).toBe(1);
        expect(body.requestEmotionSpirit("love", { priority: 0 })).toBe(true);
        expect(body.debugState().transition).not.toBeNull();
        expect(gainOf(body)).toBe(0);
        body.tick(16);
        expect(gainOf(body)).toBe(0);
    });
});
