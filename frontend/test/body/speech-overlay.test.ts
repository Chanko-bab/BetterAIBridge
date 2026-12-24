import { describe, expect, it } from "vitest";
import { CoordRuntime, type RuntimeHost } from "../../src/emotion-visual/tether/runtime/runtime";
import { DynamicsLayer } from "../../src/emotion-visual/tether/dynamics";
import { cs } from "../../src/emotion-visual/tether/core/coordinateSystem";
import { BodyRuntime } from "../../src/emotion-visual/body";
import { createDebugEmotionValues } from "../../src/emotion-visual/body/shared/debug-emotion";
import { compileLibraryForm } from "../../src/emotion-visual/body/forms/form-library";
import { createSpeechOverlay, speechOverlayNorms, tickSpeechOverlay } from "../../src/emotion-visual/body/runtime/speech-layer";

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
    const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: true });
    const values = createDebugEmotionValues();
    values.joy = 8000;
    body.setEmotions(values);
    body.setAutoSpirit(false);
    expect(body.setEmotionSpirit("joy", { priority: 0 })).toBe(true);
    return { body, rt };
}

describe("TTS 说话叠加层", () => {
    it("setSpeechAudio 开启叠加但不占用前景，动作形同时继续推进", () => {
        const { body } = speakingBody();
        expect(body.setSpeechAudio(fakeAnalyser(0.4), true)).toBe(true);
        expect(body.snapshot()).toMatchObject({
            speechActive: true,
            libraryForm: null,
            speechOverlay: { templateId: "speech" },
        });
        expect(body.snapshot().form).not.toBe("lib_speech_speech");

        expect(body.enterLibraryAction("small_nod", { priority: 0, ignorePolicy: true })).toBe(true);
        expect(body.snapshot().libraryForm).toMatchObject({ kind: "action", templateId: "small_nod" });
        const elapsed = body.snapshot().formElapsedMs ?? 0;
        body.tick(320);
        expect(body.snapshot().libraryForm).toMatchObject({ kind: "action", templateId: "small_nod" });
        expect(body.snapshot().formElapsedMs ?? 0).toBeGreaterThan(elapsed);
        expect(body.snapshot().speechActive).toBe(true);
    });

    it("停止音频后叠加归零，不产生退出曲线也不重启说话前景", () => {
        const rt = fakeRuntime();
        const body = new BodyRuntime(rt, { profile: "anime", formlessMs: 50, dynamicForms: false });
        const base = geometry(rt, "HeadLine", "y");
        expect(body.setSpeechAudio(fakeAnalyser(0.5), true)).toBe(true);
        body.tick(16);
        const during = geometry(rt, "HeadLine", "y");
        expect(Math.abs(during - base)).toBeGreaterThan(0.001);

        expect(body.setSpeechAudio(null, false)).toBe(true);
        expect(body.snapshot().speechActive).toBe(false);
        expect(body.snapshot().speechOverlay).toBeUndefined();
        body.tick(16);
        expect(geometry(rt, "HeadLine", "y")).toBeCloseTo(base, 8);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().form).not.toBe("lib_speech_speech");
    });

    it("同一时刻更高音频包络产生更大叠加，且不包含嘴型线", () => {
        const compiled = compileLibraryForm("speech", "speech", "anime", "joy")!;
        const loud = createSpeechOverlay(compiled, fakeAnalyser(0.5));
        const quiet = createSpeechOverlay(compiled, fakeAnalyser(0.02));
        for (let i = 0; i < 20; i += 1) {
            tickSpeechOverlay(loud, 16);
            tickSpeechOverlay(quiet, 16);
        }
        expect(loud.energy).toBeGreaterThan(quiet.energy);
        loud.elapsedMs = 400;
        quiet.elapsedMs = 400;
        const loudNorms = speechOverlayNorms(loud);
        const quietNorms = speechOverlayNorms(quiet);
        const magnitude = (m: Map<string, number>) =>
            [...m.values()].reduce((sum, v) => sum + Math.abs(v), 0);
        expect(magnitude(loudNorms)).toBeGreaterThan(magnitude(quietNorms));
        expect([...loudNorms.keys()].some((key) => key === "MouthLine" || key.startsWith("MouthLine."))).toBe(false);
    });

    it("调试模拟说话不占前景；独显下说话身体叠加暂停且嘴型 suppressed", () => {
        const { body } = speakingBody();
        expect(body.setSpeechActive(true)).toBe(true);
        expect(body.snapshot().libraryForm).toBeNull();
        expect(body.snapshot().speechOverlay?.templateId).toBe("speech");
        expect(body.setSoloLayer("posture")).toBe(true);
        body.tick(16);
        expect(body.snapshot().soloLayer).toBe("posture");
        expect(body.snapshot().speechActive).toBe(true);
        expect(body.snapshot().speechBodyGain).toBe(0);
        expect(body.snapshot().speechSource).toBe("preview");
        expect(body.mouthOwner()).toBe("suppressed");
        expect(body.previewMouthLevel()).toBeNull();
        expect(body.setSoloLayer(null)).toBe(true);
        body.tick(220);
        expect(body.snapshot().speechBodyGain).toBe(1);
        expect(body.mouthOwner()).toBe("preview");
        expect(body.setSpeechActive(false)).toBe(true);
        expect(body.snapshot().speechOverlay).toBeUndefined();
        expect(body.mouthOwner()).toBe("action");
    });
});
