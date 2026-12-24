import {describe, expect, it} from "vitest";
import {CoordRuntime, type RuntimeHost} from "../../src/emotion-visual/tether/runtime/runtime";
import {DynamicsLayer} from "../../src/emotion-visual/tether/dynamics";
import {BodyRuntime} from "../../src/emotion-visual/body";
import {createDebugEmotionValues} from "../../src/emotion-visual/body/shared/debug-emotion";
import {compileLibraryForm, type CompiledLibraryForm} from "../../src/emotion-visual/body/forms/form-library";
import {sampleCurve} from "../../src/emotion-visual/body/shared/curve";
import {
    createSpeechOverlay,
    SPEECH_BODY_FADE,
    SPEECH_OVERLAY,
    speechOverlayNorms,
    tickSpeechOverlay,
} from "../../src/emotion-visual/body/runtime/speech-layer";

function fakeAnalyser(amplitude: number): AnalyserNode {
    return {
        fftSize: 256,
        getFloatTimeDomainData(arr: Float32Array) {
            arr.fill(amplitude);
        },
    } as unknown as AnalyserNode;
}

function fakeRuntime(): CoordRuntime {
    const host: RuntimeHost = {hasParam: () => true, writeParam: () => undefined};
    return new CoordRuntime(host, undefined, undefined, {}, new DynamicsLayer());
}

function speakingBody() {
    const rt = fakeRuntime();
    const body = new BodyRuntime(rt, {profile: "anime", formlessMs: 50, dynamicForms: true, rng: () => 0.5});
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", {priority: 0})).toBe(true);
    return {body, rt};
}

function speechTiming(compiled: CompiledLibraryForm): {path: Record<string, Parameters<typeof sampleCurve>[0]>; durationMs: number} {
    const form = compiled.form;
    return {
        path: (form.stay?.path ?? form.enter.path ?? form.exit.path ?? {}) as Record<string, Parameters<typeof sampleCurve>[0]>,
        durationMs: Math.max(1, form.stay?.durationMs ?? form.durationMs ?? 1),
    };
}

function overlayAt(compiled: CompiledLibraryForm, energy: number, elapsedMs: number) {
    const overlay = createSpeechOverlay(compiled, null);
    overlay.energy = energy;
    overlay.elapsedMs = elapsedMs;
    return overlay;
}

function syntheticSpeech(keys: Record<string, number>): CompiledLibraryForm {
    const path: Record<string, Array<{atMs: number; value: number}>> = {};
    for (const [key, value] of Object.entries(keys)) {
        path[key] = [{atMs: 0, value}, {atMs: 1000, value}];
    }
    return {
        form: {
            id: "synthetic-speech",
            durationMs: 1000,
            stay: {durationMs: 1000, path},
        },
        templateId: "synthetic-speech",
        kind: "speech",
        label: "合成说话形",
        category: "说话",
        visualSpirit: null,
    } as unknown as CompiledLibraryForm;
}

describe("说话形幅度微缩（O-01）", () => {
    it("统一系数 0.92（0.90~0.95），满/低/静音按旧公式 ×0.92；不加 ±0.5 上限、嘴型不缩", () => {
        expect(SPEECH_OVERLAY.amplitudeScale).toBeGreaterThanOrEqual(0.90);
        expect(SPEECH_OVERLAY.amplitudeScale).toBeLessThanOrEqual(0.95);
        expect(SPEECH_OVERLAY.amplitudeScale).toBeCloseTo(0.92, 6);
        // 原公式结构保留：能量 0..1 → 原幅度 0.35..1.0。
        expect(SPEECH_OVERLAY.baseAmplitude).toBeCloseTo(0.35, 9);
        expect(SPEECH_OVERLAY.energyAmplitude).toBeCloseTo(0.65, 9);
        expect(Object.keys(SPEECH_OVERLAY).some((key) => /max|limit|cap|clamp/i.test(key))).toBe(false);

        // 合成 1.0 峰值：0.92 > 0.5，证明没有 ±0.5 硬上限。
        const compiled = syntheticSpeech({"HeadLine.x": 1, "BodyLine.x": 0.5, "MouthLine.open": 1, "MouthLine.other": 1});
        const full = speechOverlayNorms(overlayAt(compiled, 1, 0));
        const low = speechOverlayNorms(overlayAt(compiled, 0.2, 0));
        const silent = speechOverlayNorms(overlayAt(compiled, 0, 0));

        expect(full.get("HeadLine.x")).toBeCloseTo(0.92, 9);
        expect(full.get("HeadLine.x")!).toBeGreaterThan(0.5);
        expect(low.get("HeadLine.x")).toBeCloseTo((0.35 + 0.65 * 0.2) * 0.92, 9);
        expect(silent.get("HeadLine.x")).toBeCloseTo(0.35 * 0.92, 9);
        expect(silent.get("HeadLine.x")!).toBeGreaterThan(0);
        expect(full.get("HeadLine.x")!).toBeGreaterThan(low.get("HeadLine.x")!);
        expect(low.get("HeadLine.x")!).toBeGreaterThan(silent.get("HeadLine.x")!);
        // 相对层次不变：同一帧里 HeadLine.x 仍是 BodyLine.x 的 2 倍。
        expect(full.get("HeadLine.x")! / full.get("BodyLine.x")!).toBeCloseTo(2, 9);
        // 嘴型线不由说话层输出，不跟着缩。
        expect(full.has("MouthLine.open")).toBe(false);
        expect(full.has("MouthLine.other")).toBe(false);
    });

    it("真实说话形：满/低能量逐线为旧幅度 ×0.92（只乘一次），线集与相对层次不变", () => {
        const compiled = compileLibraryForm("speech", "speech", "anime", "joy")!;
        expect(compiled).toBeTruthy();
        const {path, durationMs} = speechTiming(compiled);
        const nonMouth = Object.keys(path).filter((key) => key !== "MouthLine" && !key.startsWith("MouthLine."));
        expect(nonMouth.length).toBeGreaterThan(0);

        for (const energy of [1, 0.2, 0]) {
            let unclamped = 0;
            for (let i = 0; i < 24; i += 1) {
                const atMs = (durationMs * i) / 24;
                const overlay = overlayAt(compiled, energy, atMs);
                const got = speechOverlayNorms(overlay);
                expect([...got.keys()].sort()).toEqual([...nonMouth].sort());
                const t = ((atMs % durationMs) + durationMs) % durationMs;
                const oldAmplitude = SPEECH_OVERLAY.baseAmplitude + SPEECH_OVERLAY.energyAmplitude * energy;
                for (const [key, curve] of Object.entries(path)) {
                    if (key === "MouthLine" || key.startsWith("MouthLine.")) continue;
                    const oldRaw = sampleCurve(curve, t) * oldAmplitude;
                    const expected = Math.max(-1, Math.min(1, oldRaw * SPEECH_OVERLAY.amplitudeScale));
                    expect(got.get(key)!).toBeCloseTo(expected, 9);
                    // 未触到 ±1 的样本：相对旧值恰为 0.92（若乘两次会变成 0.8464）。
                    if (Math.abs(oldRaw) > 1e-6 && Math.abs(oldRaw * SPEECH_OVERLAY.amplitudeScale) < 0.999) {
                        expect(got.get(key)! / oldRaw).toBeCloseTo(0.92, 9);
                        unclamped += 1;
                    }
                }
            }
            expect(unclamped).toBeGreaterThan(0);
        }
    });

    it("静音 analyser：能量衰减到 0 附近后仍保留 0.35×0.92 的基线层，不硬归零、不失控", () => {
        const compiled = compileLibraryForm("speech", "speech", "anime", "joy")!;
        const silent = createSpeechOverlay(compiled, fakeAnalyser(0));
        for (let i = 0; i < 120; i += 1) tickSpeechOverlay(silent, 16);
        expect(silent.energy).toBeLessThan(0.001);
        silent.elapsedMs = 400;

        const got = speechOverlayNorms(silent);
        const {path, durationMs} = speechTiming(compiled);
        const t = ((400 % durationMs) + durationMs) % durationMs;
        const amplitude = (SPEECH_OVERLAY.baseAmplitude + SPEECH_OVERLAY.energyAmplitude * silent.energy)
            * SPEECH_OVERLAY.amplitudeScale;
        expect(amplitude).toBeCloseTo(0.35 * 0.92, 3);
        for (const [key, curve] of Object.entries(path)) {
            if (key === "MouthLine" || key.startsWith("MouthLine.")) continue;
            const expected = Math.max(-1, Math.min(1, sampleCurve(curve, t) * amplitude));
            expect(got.get(key) ?? 0).toBeCloseTo(expected, 3);
        }
        expect([...got.keys()].some((key) => key === "MouthLine" || key.startsWith("MouthLine."))).toBe(false);
        expect([...got.values()].some((value) => Math.abs(value) > 1e-6)).toBe(true);
        for (const value of got.values()) {
            expect(Number.isFinite(value)).toBe(true);
            expect(Math.abs(value)).toBeLessThanOrEqual(1);
        }
    });

    it("淡入淡出沿用原时序（220ms/120ms），系数不写进 speechBodyGain、不重复缩放", () => {
        expect(SPEECH_BODY_FADE).toEqual({inMs: 220, outMs: 120});
        const {body} = speakingBody();
        expect(body.setSpeechAudio(fakeAnalyser(0.5), true)).toBe(true);

        // 淡入：首帧只拿到部分增益，220ms 后到 1。
        body.tick(16);
        const midIn = body.debugState().speechBodyGain as number;
        expect(midIn).toBeGreaterThan(0);
        expect(midIn).toBeLessThan(1);
        expect(midIn).toBeCloseTo(16 / SPEECH_BODY_FADE.inMs, 6);
        body.tick(SPEECH_BODY_FADE.inMs);
        expect(body.debugState().speechBodyGain).toBe(1);

        // 淡出：进入前景动作后 120ms 内线性到 0；语音槽仍在，只是身体叠加被淡出。
        expect(body.enterLibraryAction("small_nod", {priority: 0, ignorePolicy: true})).toBe(true);
        body.tick(16);
        const midOut = body.debugState().speechBodyGain as number;
        expect(midOut).toBeGreaterThan(0);
        expect(midOut).toBeLessThan(1);
        body.tick(SPEECH_BODY_FADE.outMs);
        expect(body.debugState().speechBodyGain).toBe(0);
        expect(body.snapshot().speechActive).toBe(true);
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");
    });
});
